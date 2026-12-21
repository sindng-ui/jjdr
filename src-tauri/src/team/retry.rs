#[cfg(not(test))]
use std::sync::Arc;

#[cfg(not(test))]
use chrono::Utc;
#[cfg(not(test))]
use serde_json::json;
#[cfg(not(test))]
use tauri::AppHandle;
#[cfg(not(test))]
use tracing::{info, warn};

use crate::team::jobs::{can_start_job, AutoReviewJob, AutoReviewJobPhase};
#[cfg(not(test))]
use crate::team::orchestrator::AutoReviewOrchestrator;
use crate::team::rate_limit::is_rate_limit_error_text;

/// Maximum automatic backoff retries for transient launch / `git fetch` / `herdr` errors.
pub const MAX_TRANSIENT_LAUNCH_RETRIES: u32 = 3;
/// Exponential backoff schedule: 1 min -> 3 min -> 10 min.
pub const TRANSIENT_RETRY_DELAYS_SECS: [u64; 3] = [60, 180, 600];
/// Short settle delay when expediting backoff retries after Windows unlock / power resume.
#[cfg(not(test))]
const SYSTEM_WAKE_RETRY_DELAY_MS: i64 = 3_000;

/// Returns true when a worktree preparation / launch error is likely transient
/// (network timeout, corporate GHE/VPN blip, git lock contention, or herdr reconnect)
/// and safe to retry automatically with exponential backoff.
pub fn is_transient_launch_error(err: &str) -> bool {
    let low = err.to_ascii_lowercase();
    if low.is_empty() {
        return false;
    }

    // GitHub HTTP 403/429 rate-limit errors are ALWAYS transient and must retry with backoff.
    if is_rate_limit_error_text(&low) {
        return true;
    }

    // Permanent configuration, auth, or repository errors should fail fast so the user sees them.
    let is_permanent = low.contains("invalid git fetch remote")
        || low.contains("not a git repository")
        || low.contains("path does not exist")
        || low.contains("authentication failed")
        || low.contains("could not read username")
        || low.contains("could not read password")
        || low.contains("terminal prompts disabled")
        || low.contains("permission denied")
        || low.contains("repository not found")
        || low.contains("hc binary not found")
        || low.contains("http 401")
        || low.contains("http 403")
        || low.contains("http 404")
        || low.contains("couldn't find remote ref")
        || low.contains("no such remote ref");
    if is_permanent {
        return false;
    }

    low.contains("timed out")
        || low.contains("timeout")
        || low.contains("context deadline exceeded")
        || low.contains("i/o timeout")
        || low.contains("tls handshake timeout")
        || low.contains("graphql")
        || low.contains("http2")
        || low.contains("unexpected eof")
        || low.contains("could not resolve host")
        || low.contains("failed to connect")
        || low.contains("unable to access")
        || low.contains("connection reset")
        || low.contains("connection refused")
        || low.contains("network is unreachable")
        || low.contains("broken pipe")
        || low.contains("early eof")
        || low.contains("rpc failed")
        || low.contains("the remote end hung up")
        || low.contains("index.lock")
        || low.contains("fetch_head")
        || low.contains("another git process")
        || low.contains("temporarily unavailable")
        || low.contains("not connected to herdr-core")
        || low.contains("http 500")
        || low.contains("http 502")
        || low.contains("http 503")
        || low.contains("http 504")
}

/// Returns the backoff delay in seconds for the given 1-based retry attempt (`1..=3`),
/// or `None` once `MAX_TRANSIENT_LAUNCH_RETRIES` has been exhausted.
pub fn compute_transient_retry_delay_secs(next_retry_count: u32) -> Option<u64> {
    if next_retry_count == 0 || next_retry_count > MAX_TRANSIENT_LAUNCH_RETRIES {
        return None;
    }
    TRANSIENT_RETRY_DELAYS_SECS
        .get((next_retry_count - 1) as usize)
        .copied()
}

/// Rate-limit-aware retry backoff: when an error is a GitHub primary/secondary rate limit
/// and we know the circuit-breaker deadline (`blocked_until_ms`) or quota reset (`reset_ms`),
/// waits until that reset (+5s safety buffer, clamped to `[60, 900]` seconds) if longer than
/// the standard exponential schedule so retries do not hammer a depleted bucket prematurely.
pub fn compute_rate_limit_aware_retry_delay_secs(
    next_retry_count: u32,
    err: &str,
    blocked_until_ms: i64,
    reset_ms: Option<i64>,
    server_now_ms: i64,
) -> Option<u64> {
    let base = compute_transient_retry_delay_secs(next_retry_count)?;
    if !is_rate_limit_error_text(err) {
        return Some(base);
    }
    let deadline_ms = if blocked_until_ms > server_now_ms {
        Some(blocked_until_ms)
    } else {
        reset_ms.filter(|&r| r > server_now_ms)
    };
    if let Some(target_ms) = deadline_ms {
        let wait_secs = ((target_ms - server_now_ms + 999) / 1_000).saturating_add(5) as u64;
        return Some(base.max(wait_secs).clamp(60, 900));
    }
    Some(base.max(120))
}

/// Format backoff delay into concise Korean text for UI & diagnostic messages.
pub fn format_retry_delay_ko(delay_secs: u64) -> String {
    if delay_secs >= 60 && delay_secs % 60 == 0 {
        format!("{}분", delay_secs / 60)
    } else if delay_secs >= 60 {
        format!("{}분 {}초", delay_secs / 60, delay_secs % 60)
    } else {
        format!("{}초", delay_secs)
    }
}

/// Compute how many milliseconds until the earliest backoff-deferred `Queued` job becomes due.
/// Returns `Some(0)` if at least one deferred job is already due at `now_ms`, or `None` when
/// no backoff-deferred jobs exist (allowing the orchestrator loop to sleep at 0% CPU).
pub fn next_due_retry_delay_ms(jobs: &[AutoReviewJob], now_ms: i64) -> Option<u64> {
    let mut earliest_due: Option<i64> = None;
    for j in jobs {
        if j.phase != AutoReviewJobPhase::Queued {
            continue;
        }
        let Some(due_ms) = j.next_retry_ms else {
            continue;
        };
        earliest_due = Some(match earliest_due {
            Some(prev) => prev.min(due_ms),
            None => due_ms,
        });
    }
    earliest_due.map(|due| due.saturating_sub(now_ms).max(0) as u64)
}

/// Compute how many milliseconds until the earliest launchable `Queued` job (either immediate
/// `next_retry_ms == None` or backoff-deferred `next_retry_ms == Some(due)`) can be dispatched
/// under `(global_cap, per_project_cap)`. Returns `Some(0)` if an immediate or expired queued job
/// has free capacity now, or `None` when no queued job can make progress (0% CPU sleep).
pub fn next_due_queued_delay_ms(
    jobs: &[AutoReviewJob],
    now_ms: i64,
    global_cap: u32,
    per_project_cap: u32,
) -> Option<u64> {
    let mut earliest_due: Option<i64> = None;
    for j in jobs {
        if j.phase != AutoReviewJobPhase::Queued {
            continue;
        }
        if !can_start_job(jobs, &j.project_id, global_cap, per_project_cap) {
            continue;
        }
        let Some(due_ms) = j.next_retry_ms else {
            return Some(0);
        };
        earliest_due = Some(match earliest_due {
            Some(prev) => prev.min(due_ms),
            None => due_ms,
        });
    }
    earliest_due.map(|due| due.saturating_sub(now_ms).max(0) as u64)
}

#[cfg(not(test))]
impl AutoReviewOrchestrator {
    /// On launch / `git fetch` / worktree failure, automatically schedule a backoff retry
    /// (`Queued` with `next_retry_ms`) for transient errors up to `MAX_TRANSIENT_LAUNCH_RETRIES`,
    /// releasing the worker slot immediately for other PRs. Permanent or exhausted errors
    /// transition to `Failed` with a diagnostic record.
    pub(crate) async fn schedule_transient_retry_or_fail(
        self: &Arc<Self>,
        app: &AppHandle,
        job: &AutoReviewJob,
        err: String,
        stage: &str,
    ) {
        let next_retry_count = job.retry_count.saturating_add(1);
        if is_transient_launch_error(&err) {
            let effective_blocked_until = self
                .api
                .blocked_until_ms()
                .max(self.api.graphql_blocked_until_ms());
            if let Some(delay_secs) = compute_rate_limit_aware_retry_delay_secs(
                next_retry_count,
                &err,
                effective_blocked_until,
                self.api.effective_reset_ms(),
                self.api.estimated_server_now_ms(),
            ) {
                let now_ms = Utc::now().timestamp_millis();
                let next_due = now_ms.saturating_add((delay_secs as i64) * 1_000);
                let delay_label = format_retry_delay_ko(delay_secs);
                let old_terminal_addr = job.terminal_address.clone();

                let mut deferred = job.clone();
                deferred.phase = AutoReviewJobPhase::Queued;
                deferred.terminal_address = None;
                deferred.review_started_ms = None;
                deferred.retry_count = next_retry_count;
                deferred.next_retry_ms = Some(next_due);
                deferred.last_error = Some(format!(
                    "일시 오류로 {} 후 자동 재시도 ({}/{}) — {}",
                    delay_label, next_retry_count, MAX_TRANSIENT_LAUNCH_RETRIES, err
                ));
                deferred.updated_ms = now_ms;

                let committed = if let Ok(mut guard) = self.jobs.lock() {
                    let still_active = guard
                        .find(&job.request_id)
                        .map(|cur| {
                            matches!(
                                cur.phase,
                                AutoReviewJobPhase::CreatingWt | AutoReviewJobPhase::Reviewing
                            )
                        })
                        .unwrap_or(false);
                    if still_active {
                        guard.upsert(deferred);
                        true
                    } else {
                        false
                    }
                } else {
                    false
                };
                if !committed {
                    info!(
                        "Skipping transient retry scheduling for PR #{} ({}): job was cancelled or superseded",
                        job.pr_number, job.request_id
                    );
                    self.sync_review_keep_awake();
                    self.trigger_dispatch_next_queued(app);
                    return;
                }
                if let Some(old_addr) = old_terminal_addr {
                    let _ = self
                        .herdr
                        .call("terminal.kill", json!({ "terminal": old_addr }))
                        .await;
                    let _ = self
                        .herdr
                        .call("terminal.rm", json!({ "terminal": old_addr }))
                        .await;
                    self.hub.sync_terminals_now(&self.herdr).await;
                }
                if let Ok(mut g) = self.trust_attempts.lock() {
                    g.remove(&job.request_id);
                }
                if let Ok(mut g) = self.missing_terminal_since.lock() {
                    g.remove(&job.request_id);
                }
                if let Ok(mut g) = self.idle_gh_check_backoff.lock() {
                    g.remove(&job.request_id);
                }
                if let Ok(mut g) = self.comment_missing_grace.lock() {
                    g.remove(&job.request_id);
                }
                if let Ok(mut g) = self.comment_nudge_attempts.lock() {
                    g.remove(&job.request_id);
                }
                if let Ok(mut g) = self.stuck_tracker.lock() {
                    g.remove(&job.request_id);
                }
                warn!(
                    "Auto-review PR #{} ({}) hit transient {} error — scheduling retry {}/{} in {}s: {}",
                    job.pr_number,
                    job.request_id,
                    stage,
                    next_retry_count,
                    MAX_TRANSIENT_LAUNCH_RETRIES,
                    delay_secs,
                    err
                );
                self.diagnostics.record(
                    "launcher",
                    "retry_scheduled",
                    &job.repo_url,
                    job.pr_number,
                    stage,
                    Some(format!(
                        "{} 후 자동 재시도 ({}/{}) · {}",
                        delay_label, next_retry_count, MAX_TRANSIENT_LAUNCH_RETRIES, err
                    )),
                );
                self.sync_review_keep_awake();
                self.emit_jobs(app);
                self.poll_wakeup.notify_one();
                self.trigger_dispatch_next_queued(app);
                return;
            }
        }

        self.diagnostics.record(
            "launcher",
            "failed",
            &job.repo_url,
            job.pr_number,
            stage,
            Some(err.clone()),
        );
        self.fail_job(app, job, err).await;
    }

    /// Immediately launch a backoff-deferred `Queued` job (invoked by the UI `[지금 재시도]` button).
    pub async fn retry_job_now(
        self: &Arc<Self>,
        app: &AppHandle,
        request_id: &str,
    ) -> Result<(), String> {
        let team = self.store.get_settings().await.team;
        if !team.enabled {
            return Err("팀 자동 리뷰가 비활성화되어 있습니다.".to_string());
        }
        let now_ms = Utc::now().timestamp_millis();
        let claimed = {
            let mut guard = self
                .jobs
                .lock()
                .map_err(|_| "Auto-review job lock poisoned".to_string())?;
            let Some(job) = guard.find_mut(request_id) else {
                return Err(format!("Auto-review job not found: {}", request_id));
            };
            if job.phase != AutoReviewJobPhase::Queued {
                return Err("대기 중인 재시도 작업이 아닙니다.".to_string());
            }
            job.next_retry_ms = None;
            job.updated_ms = now_ms;
            guard.try_claim_for_launch(
                request_id,
                team.global_max_auto_review_workers,
                team.per_project_max_workers,
                now_ms,
            )
        };
        self.sync_review_keep_awake();
        self.emit_jobs(app);

        if let Some(claimed_job) = claimed {
            info!(
                "Manual immediate retry triggered for PR #{} ({})",
                claimed_job.pr_number, claimed_job.request_id
            );
            let orch = Arc::clone(self);
            let app_c = app.clone();
            let id_c = claimed_job.request_id;
            tauri::async_runtime::spawn(async move {
                orch.launch_job(&app_c, &id_c, false, None).await;
            });
        } else {
            self.poll_wakeup.notify_one();
        }
        Ok(())
    }

    /// When Windows unlocks (`WTS_SESSION_UNLOCK`) or resumes from standby (`PBT_APMRESUME*`),
    /// pull forward any backoff-deferred jobs to retry after a short 3s network settle delay.
    pub fn expedite_pending_retries_on_system_wake(&self, app: &AppHandle) {
        let now_ms = Utc::now().timestamp_millis();
        let target_due = now_ms.saturating_add(SYSTEM_WAKE_RETRY_DELAY_MS);
        let mut expedited_count = 0usize;
        if let Ok(mut guard) = self.jobs.lock() {
            let ids_to_update: Vec<String> = guard
                .jobs()
                .iter()
                .filter(|j| {
                    j.phase == AutoReviewJobPhase::Queued
                        && j.next_retry_ms.map(|due| due > target_due).unwrap_or(false)
                })
                .map(|j| j.request_id.clone())
                .collect();
            for id in ids_to_update {
                if let Some(mut updated) = guard.find(&id).cloned() {
                    updated.next_retry_ms = Some(target_due);
                    updated.updated_ms = now_ms;
                    guard.upsert(updated);
                    expedited_count += 1;
                }
            }
        }
        if expedited_count > 0 {
            info!(
                "Expedited {} backoff-deferred auto-review job(s) after OS unlock/resume",
                expedited_count
            );
            self.emit_jobs(app);
            self.poll_wakeup.notify_one();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::team_settings::ReviewModelTier;

    fn mk_queued_job(id: &str, next_retry_ms: Option<i64>) -> AutoReviewJob {
        AutoReviewJob {
            request_id: id.into(),
            repo_url: "github.corp.com/team/jjdr".into(),
            project_id: "p1".into(),
            project_name: "jjdr".into(),
            repo_path: "K:/repos/jjdr".into(),
            fetch_remote: Some("origin".into()),
            pr_number: 343,
            pr_url: "https://github.corp.com/team/jjdr/pull/343".into(),
            pr_title: "PR #343".into(),
            base_branch: "main".into(),
            head_branch: "feat/retry".into(),
            head_sha: "abc123".into(),
            author_id: "alice".into(),
            worktree_path: None,
            report_path: None,
            terminal_address: None,
            agent_id: "claude".into(),
            model: String::new(),
            phase: AutoReviewJobPhase::Queued,
            fallback_used: false,
            resume_attempts: 0,
            last_error: None,
            created_ms: 1000,
            updated_ms: 1000,
            is_rereview: false,
            review_round: 1,
            previous_reviewed_sha: None,
            requested_at_ms: 1000,
            review_verified: None,
            completion_evidence: None,
            requested_tier: ReviewModelTier::Medium,
            actual_tier: ReviewModelTier::Medium,
            review_started_ms: None,
            review_duration_ms: None,
            cleanup_stage: None,
            cleanup_worktree_path: None,
            retry_count: if next_retry_ms.is_some() { 1 } else { 0 },
            next_retry_ms,
            baseline_review_ids: Vec::new(),
            baseline_comment_ids: Vec::new(),
            user_triggered: false,
            ready_for_ack_since_ms: None,
        }
    }

    #[test]
    fn classifies_transient_vs_permanent_launch_errors() {
        assert!(is_transient_launch_error(
            "git fetch PR #343 from origin failed: git command timed out (90s)"
        ));
        assert!(is_transient_launch_error(
            "fatal: unable to access 'https://github.corp.com/org/repo.git/': Could not resolve host"
        ));
        assert!(is_transient_launch_error(
            "fatal: Unable to create 'K:/repo/.git/index.lock': File exists."
        ));
        assert!(is_transient_launch_error(
            "Failed to launch review AI session: not connected to herdr-core"
        ));
        assert!(is_transient_launch_error(
            "GitHub HTTP 403: API rate limit exceeded for user"
        ));
        assert!(is_transient_launch_error(
            "GitHub HTTP 429: You have exceeded a secondary rate limit"
        ));

        assert!(!is_transient_launch_error(
            "fatal: Authentication failed for 'https://github.corp.com/org/repo.git'"
        ));
        assert!(!is_transient_launch_error(
            "fatal: could not read Username for 'https://github.corp.com': terminal prompts disabled"
        ));
        assert!(!is_transient_launch_error("Invalid git fetch remote: '--bad'"));
        assert!(!is_transient_launch_error("hc binary not found in PATH"));
        assert!(!is_transient_launch_error("fatal: couldn't find remote ref pull/343/head"));
    }

    #[test]
    fn computes_exponential_backoff_delays_and_due_timers() {
        assert_eq!(compute_transient_retry_delay_secs(0), None);
        assert_eq!(compute_transient_retry_delay_secs(1), Some(60));
        assert_eq!(compute_transient_retry_delay_secs(2), Some(180));
        assert_eq!(compute_transient_retry_delay_secs(3), Some(600));
        assert_eq!(compute_transient_retry_delay_secs(4), None);

        assert_eq!(format_retry_delay_ko(60), "1분");
        assert_eq!(format_retry_delay_ko(180), "3분");
        assert_eq!(format_retry_delay_ko(600), "10분");
        assert_eq!(format_retry_delay_ko(45), "45초");

        let jobs = vec![
            mk_queued_job("j0", None),
            mk_queued_job("j1", Some(120_000)),
            mk_queued_job("j2", Some(90_000)),
        ];
        assert_eq!(next_due_retry_delay_ms(&jobs, 50_000), Some(40_000));
        assert_eq!(next_due_retry_delay_ms(&jobs, 95_000), Some(0));

        let no_deferred = vec![mk_queued_job("j0", None)];
        assert_eq!(next_due_retry_delay_ms(&no_deferred, 50_000), None);

        // `next_due_queued_delay_ms` wakes immediately for `Queued(None)` when capacity is free
        assert_eq!(next_due_queued_delay_ms(&no_deferred, 50_000, 3, 2), Some(0));

        // When worker cap is already occupied by a `CreatingWt` job, returns None (no spin-loop)
        let mut creating = mk_queued_job("c0", None);
        creating.phase = AutoReviewJobPhase::CreatingWt;
        let capped = vec![creating, mk_queued_job("j0", None)];
        assert_eq!(next_due_queued_delay_ms(&capped, 50_000, 1, 1), None);
        assert_eq!(next_due_queued_delay_ms(&capped, 50_000, 2, 2), Some(0));
    }

    #[test]
    fn rate_limit_aware_retry_delay_respects_reset_and_new_transient_patterns() {
        let now = 1_700_000_000_000;
        assert!(is_transient_launch_error("Post https://api.github.com/graphql: context deadline exceeded"));
        assert!(is_transient_launch_error("stream error: HTTP2 protocol error"));

        // Non-rate-limit transient error keeps standard exponential delay (60s)
        assert_eq!(
            compute_rate_limit_aware_retry_delay_secs(1, "git fetch timed out", 0, None, now),
            Some(60)
        );
        // Rate-limit error with active circuit-breaker deadline waits until blocked_until + 5s
        assert_eq!(
            compute_rate_limit_aware_retry_delay_secs(
                1,
                "GitHub API rate limit exceeded",
                now + 240_000,
                None,
                now
            ),
            Some(245)
        );
        // Rate-limit error with reset_ms capped at 900s
        assert_eq!(
            compute_rate_limit_aware_retry_delay_secs(
                1,
                "HTTP 429 too many requests",
                0,
                Some(now + 2_000_000),
                now
            ),
            Some(900)
        );
    }
}
