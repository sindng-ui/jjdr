#[cfg(not(test))]
use std::sync::Arc;
#[cfg(not(test))]
use std::time::{Duration, Instant};

#[cfg(not(test))]
use chrono::Utc;
#[cfg(not(test))]
use serde_json::json;
#[cfg(not(test))]
use tauri::AppHandle;
#[cfg(not(test))]
use tracing::{info, warn};

#[cfg(not(test))]
use crate::team::comment_footer::{
    append_footer_to_local_report_file, append_review_meta_footer, build_review_duration_footer,
};
#[cfg(not(test))]
use crate::team::completion::{
    classify_terminal_outcome_with_draft, compute_idle_gh_backoff_secs,
    find_latest_gh_issue_comment_evidence_excluding, find_latest_gh_review_evidence_excluding,
    has_pending_draft_review, TerminalCompletionOutcome, MIN_LIVE_DONE_AGE_MS,
    ZOMBIE_MISSING_TERMINAL_SECS,
};
#[cfg(not(test))]
use crate::team::github_api::parse_rfc3339_ms;
#[cfg(not(test))]
use crate::team::jobs::{AutoReviewJob, AutoReviewJobPhase};
#[cfg(not(test))]
use crate::team::orchestrator::AutoReviewOrchestrator;
#[cfg(not(test))]
use crate::team::poller_cache::fetch_pr_reviews_uncached_strict;
#[cfg(not(test))]
use crate::team::rate_limit::is_rate_limit_error_text;
#[cfg(not(test))]
use crate::team::reject::{
    detect_folder_trust_prompt, detect_github_rate_limit_in_terminal, detect_quota_exhausted,
};
#[cfg(not(test))]
use crate::team::report_archive::report_file_is_substantive_async;
#[cfg(not(test))]
use crate::team::stuck_guard::compute_review_activity_sig;

#[cfg(not(test))]
const COMMENT_MISSING_GRACE_SECS: u64 = 8;

#[cfg(not(test))]
pub(crate) enum MatchedGhEvidence {
    Review {
        id: u64,
        body: String,
        timestamp_ms: Option<i64>,
    },
    IssueComment {
        id: u64,
        body: String,
        timestamp_ms: Option<i64>,
    },
}

#[cfg(not(test))]
pub(crate) struct GhEvidenceProbe {
    pub(crate) matched: Option<MatchedGhEvidence>,
    pub(crate) has_pending_draft: bool,
}

#[cfg(not(test))]
impl MatchedGhEvidence {
    fn timestamp_ms(&self) -> Option<i64> {
        match self {
            Self::Review { timestamp_ms, .. } | Self::IssueComment { timestamp_ms, .. } => {
                *timestamp_ms
            }
        }
    }
}

#[cfg(not(test))]
impl AutoReviewOrchestrator {
    pub(crate) async fn poll_active_jobs(self: &Arc<Self>, app: &AppHandle) {
        let team = self.store.get_settings().await.team;

        let reviewing: Vec<AutoReviewJob> = self
            .jobs
            .lock()
            .map(|g| {
                g.jobs()
                    .iter()
                    .filter(|j| j.phase == AutoReviewJobPhase::Reviewing)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();

        for job in reviewing {
            let Some(ref addr) = job.terminal_address else {
                continue;
            };
            let (term_opt, preview_opt) = self.hub.get_terminal_and_preview(addr).await;

            // 0. Zombie terminal recovery when `term == None` persists for >= 10s
            let Some(term) = term_opt.as_ref() else {
                let expired = self
                    .missing_terminal_since
                    .lock()
                    .ok()
                    .map(|mut map| {
                        if map.len() >= 128 && !map.contains_key(&job.request_id) {
                            map.clear();
                        }
                        let first_seen = map
                            .entry(job.request_id.clone())
                            .or_insert_with(Instant::now);
                        first_seen.elapsed() >= Duration::from_secs(ZOMBIE_MISSING_TERMINAL_SECS)
                    })
                    .unwrap_or(false);
                if expired {
                    if let Ok(mut map) = self.missing_terminal_since.lock() {
                        map.remove(&job.request_id);
                    }
                    let report_ok =
                        report_file_is_substantive_async(job.report_path.as_deref()).await;
                    let probe = match self.check_github_review_evidence(&job, &team).await {
                        Ok(p) => p,
                        Err(api_err) => {
                            warn!(
                                "Zombie terminal GitHub evidence check failed for PR #{} ({}): {}",
                                job.pr_number, job.request_id, api_err
                            );
                            continue;
                        }
                    };
                    let gh_ok = probe.matched.is_some();
                    if gh_ok {
                        let evidence = if report_ok { "gh_and_md" } else { "gh_only" };
                        info!(
                            "Recovered missing terminal for PR #{} ({}) with verified evidence={}",
                            job.pr_number, job.request_id, evidence
                        );
                        self.diagnostics.record(
                            "monitor",
                            "zombie_recovered",
                            &job.repo_url,
                            job.pr_number,
                            evidence,
                            Some("터미널 연결 유실 후 GitHub 코멘트 확인되어 완료 복구".to_string()),
                        );
                        self.mark_job_verified_complete(
                            app,
                            &job,
                            evidence,
                            false,
                            None,
                            probe.matched,
                            &team,
                        )
                        .await;
                    } else if report_ok {
                        let mut msg = "터미널 연결이 유실되었으며 로컬 리포트는 있으나 GitHub PR 코멘트가 등록되지 않았습니다.".to_string();
                        if probe.has_pending_draft {
                            msg.push_str(" (GitHub에 미제출 PENDING 드래프트 리뷰가 남아있습니다 — Submit 필요)");
                        }
                        self.diagnostics.record(
                            "monitor",
                            "failed",
                            &job.repo_url,
                            job.pr_number,
                            if probe.has_pending_draft {
                                "pending_draft_not_submitted"
                            } else {
                                "gh_comment_missing"
                            },
                            Some(msg.clone()),
                        );
                        self.fail_job_comment_missing(app, &job, msg).await;
                    } else {
                        let msg =
                            "리뷰 터미널 세션 연결이 유실되었습니다 (산출물 없음).".to_string();
                        self.diagnostics.record(
                            "monitor",
                            "zombie_recovered",
                            &job.repo_url,
                            job.pr_number,
                            "terminal_lost",
                            Some(msg.clone()),
                        );
                        self.fail_job(app, &job, msg).await;
                    }
                }
                continue;
            };

            if let Ok(mut map) = self.missing_terminal_since.lock() {
                map.remove(&job.request_id);
            }

            let preview_lines: Vec<String> = preview_opt.map(|p| p.lines).unwrap_or_default();
            let status_msg = term.status.as_ref().and_then(|s| s.msg.as_deref());
            let status_state = term
                .status
                .as_ref()
                .map(|s| s.state.as_str())
                .unwrap_or("");
            let is_finished = term.state != "live";

            // 1. Auto-confirm Folder Trust prompt on our own ephemeral detached PR worktree
            if !is_finished && detect_folder_trust_prompt(status_msg, &preview_lines) {
                let should_send = self
                    .trust_attempts
                    .lock()
                    .ok()
                    .map(|mut map| {
                        if map.len() >= 128 && !map.contains_key(&job.request_id) {
                            map.clear();
                        }
                        let entry = map
                            .entry(job.request_id.clone())
                            .or_insert((0, Instant::now() - Duration::from_secs(30)));
                        if entry.0 < 2 && entry.1.elapsed() >= Duration::from_secs(5) {
                            entry.0 += 1;
                            entry.1 = Instant::now();
                            true
                        } else {
                            false
                        }
                    })
                    .unwrap_or(false);
                if should_send {
                    info!(
                        "Auto-confirming Folder Trust prompt for ephemeral auto-review PR #{} ({})",
                        job.pr_number, addr
                    );
                    let _ = crate::herdr::smart_approve::execute_smart_approve(&self.herdr, addr)
                        .await;
                    self.hub.notify_gemini_user_approved(addr).await;
                    continue;
                }
            }

            // 2. Check for rate-limit / quota exhaustion -> automatic 1-time Low-tier Fallback switch
            if let Some(quota_msg) = detect_quota_exhausted(status_msg, &preview_lines) {
                if self
                    .try_fallback_to_low_tier(app, &job, &team, "quota_exhausted", &quota_msg)
                    .await
                {
                    continue;
                }
                let msg = format!("AI quota exhausted: {}", quota_msg);
                self.diagnostics.record(
                    "monitor",
                    "failed",
                    &job.repo_url,
                    job.pr_number,
                    "quota_exhausted",
                    Some(msg.clone()),
                );
                self.fail_job(app, &job, msg).await;
                continue;
            }

            // 2b. Unattended stall guard: if preview & status remain frozen for >= 10m while
            //     neither `done` nor `blocked`, force a fresh screen read & record a diagnostic.
            let stall_eligible = !is_finished && !matches!(status_state, "done" | "blocked" | "error");
            let activity_sig = compute_review_activity_sig(status_state, &preview_lines);
            let stalled_secs = self
                .stuck_tracker
                .lock()
                .ok()
                .and_then(|mut t| t.observe(&job.request_id, activity_sig, stall_eligible, Instant::now()));
            if let Some(secs) = stalled_secs {
                self.hub.mark_preview_force_recheck(addr);
                self.hub.request_preview_urgent(addr.clone());
                self.diagnostics.record(
                    "monitor",
                    "stalled",
                    &job.repo_url,
                    job.pr_number,
                    "preview_stalled_10m",
                    Some(format!("{}분 이상 화면 출력 무변화 감지 — 강제 프리뷰 재스캔 수행", secs / 60)),
                );
            }

            // 3. Verify completion when terminal exited, errored, settled into `done`, OR
            //    returned to `idle` with a substantive report already written (so once the PR
            //    comment is posted, the job transitions to `ReadyForAck` immediately and can
            //    accept re-review requests without waiting for manual exit).
            let elapsed_ms = Utc::now()
                .timestamp_millis()
                .saturating_sub(job.updated_ms.max(job.created_ms));
            // Check cheap terminal state BEFORE touching disk for report file verification
            let needs_report_check = is_finished
                || status_state.eq_ignore_ascii_case("error")
                || (status_state == "done" && elapsed_ms >= MIN_LIVE_DONE_AGE_MS)
                || (status_state == "idle" && elapsed_ms >= 20_000);
            if !needs_report_check {
                continue;
            }
            let report_ok = report_file_is_substantive_async(job.report_path.as_deref()).await;
            let idle_with_report =
                status_state == "idle" && report_ok && elapsed_ms >= 20_000;
            let candidate_terminal = is_finished
                || status_state.eq_ignore_ascii_case("error")
                || (status_state == "done" && elapsed_ms >= MIN_LIVE_DONE_AGE_MS)
                || idle_with_report;
            if !candidate_terminal {
                continue;
            }

            // Back off uncached GitHub evidence checks when the terminal is merely `idle`
            // with a local report OR after a transient GitHub API error.
            let is_idle_report_probe = idle_with_report && !is_finished && status_state == "idle";
            {
                let now_inst = Instant::now();
                let should_skip = self
                    .idle_gh_check_backoff
                    .lock()
                    .ok()
                    .and_then(|map| map.get(&job.request_id).copied())
                    .map(|(next_at, _)| now_inst < next_at)
                    .unwrap_or(false);
                if should_skip {
                    continue;
                }
            }

            // Skip GitHub verification cleanly while rate-limit circuit breaker is open
            if self.api.is_rate_limited_now().is_some() {
                continue;
            }

            // One-shot GitHub verification ONLY at completion transition (zero cost while running)
            let probe = match self.check_github_review_evidence(&job, &team).await {
                Ok(p) => p,
                Err(api_err) => {
                    warn!(
                        "GitHub evidence check error for PR #{} ({}): {} — backing off",
                        job.pr_number, job.request_id, api_err
                    );
                    if let Ok(mut map) = self.idle_gh_check_backoff.lock() {
                        if map.len() >= 128 && !map.contains_key(&job.request_id) {
                            map.clear();
                        }
                        let attempts = map.get(&job.request_id).map(|(_, a)| *a).unwrap_or(0) + 1;
                        let delay_secs = compute_idle_gh_backoff_secs(attempts);
                        map.insert(
                            job.request_id.clone(),
                            (Instant::now() + Duration::from_secs(delay_secs), attempts),
                        );
                    }
                    continue;
                }
            };
            let gh_ok = probe.matched.is_some();
            if is_idle_report_probe {
                if gh_ok {
                    if let Ok(mut map) = self.idle_gh_check_backoff.lock() {
                        map.remove(&job.request_id);
                    }
                    self.diagnostics.record(
                        "monitor",
                        "completed",
                        &job.repo_url,
                        job.pr_number,
                        "gh_and_md",
                        Some("PR 코멘트 등록 확인 — 즉시 재-리뷰 수신 가능 상태 전환".to_string()),
                    );
                    self.mark_job_verified_complete(
                        app,
                        &job,
                        "gh_and_md",
                        true,
                        None,
                        probe.matched,
                        &team,
                    )
                    .await;
                } else if let Ok(mut map) = self.idle_gh_check_backoff.lock() {
                    if map.len() >= 128 && !map.contains_key(&job.request_id) {
                        map.clear();
                    }
                    let attempts = map.get(&job.request_id).map(|(_, a)| *a).unwrap_or(0) + 1;
                    let delay_secs = compute_idle_gh_backoff_secs(attempts);
                    map.insert(
                        job.request_id.clone(),
                        (Instant::now() + Duration::from_secs(delay_secs), attempts),
                    );
                }
                continue;
            }
            if let Ok(mut map) = self.idle_gh_check_backoff.lock() {
                map.remove(&job.request_id);
            }

            match classify_terminal_outcome_with_draft(
                is_finished,
                term.exit_code,
                term.signal,
                status_state,
                status_msg,
                &preview_lines,
                elapsed_ms,
                report_ok,
                gh_ok,
                probe.has_pending_draft,
            ) {
                TerminalCompletionOutcome::StillRunning => {}
                TerminalCompletionOutcome::VerifiedComplete {
                    evidence,
                    allow_immediate_ack,
                    warning,
                } => {
                    self.diagnostics.record(
                        "monitor",
                        "completed",
                        &job.repo_url,
                        job.pr_number,
                        evidence,
                        warning.clone(),
                    );
                    self.mark_job_verified_complete(
                        app,
                        &job,
                        evidence,
                        allow_immediate_ack,
                        warning,
                        probe.matched,
                        &team,
                    )
                    .await;
                }
                TerminalCompletionOutcome::CommentMissing {
                    has_local_report,
                    reason,
                } => {
                    // 8-second grace window absorbs GitHub API propagation lag before nudging/failing.
                    // Back off idle_gh_check_backoff for the remaining grace duration so the 2s monitor
                    // loop checks GitHub once after grace expires instead of 4x in 8 seconds.
                    let remaining_grace = self
                        .comment_missing_grace
                        .lock()
                        .ok()
                        .map(|mut map| {
                            if map.len() >= 128 && !map.contains_key(&job.request_id) {
                                map.clear();
                            }
                            let first_seen = map
                                .entry(job.request_id.clone())
                                .or_insert_with(Instant::now);
                            Duration::from_secs(COMMENT_MISSING_GRACE_SECS)
                                .saturating_sub(first_seen.elapsed())
                        })
                        .unwrap_or(Duration::ZERO);
                    if !remaining_grace.is_zero() {
                        if let Ok(mut map) = self.idle_gh_check_backoff.lock() {
                            if map.len() >= 128 && !map.contains_key(&job.request_id) {
                                map.clear();
                            }
                            map.insert(job.request_id.clone(), (Instant::now() + remaining_grace, 0));
                        }
                        continue;
                    }

                    // Extra Proposal #1: 1-time automatic nudge when live terminal wrote local report
                    // but forgot to post the GitHub comment.
                    let nudge_count = self
                        .comment_nudge_attempts
                        .lock()
                        .ok()
                        .and_then(|map| map.get(&job.request_id).copied())
                        .unwrap_or(0);
                    if !is_finished && (has_local_report || probe.has_pending_draft) && nudge_count == 0 {
                        if let Ok(mut map) = self.comment_nudge_attempts.lock() {
                            if map.len() >= 128 && !map.contains_key(&job.request_id) {
                                map.clear();
                            }
                            map.insert(job.request_id.clone(), 1);
                        }
                        if let Ok(mut map) = self.comment_missing_grace.lock() {
                            map.remove(&job.request_id);
                        }
                        let report_hint = job
                            .report_path
                            .as_deref()
                            .unwrap_or(".jjdr-review/report.md");
                        let nudge_prompt = if probe.has_pending_draft {
                            if has_local_report {
                                format!(
                                    "PR #{}에 미제출(PENDING) 드래프트 리뷰가 남아있습니다. 작성된 리뷰({})를 지금 GitHub PR #{}에 최종 Submit(등록)해 주세요.",
                                    job.pr_number, report_hint, job.pr_number
                                )
                            } else {
                                format!(
                                    "PR #{}에 미제출(PENDING) 드래프트 리뷰가 남아있습니다. 현재 작성된 GitHub PR #{} 드래프트 리뷰를 지금 즉시 최종 Submit(등록)해 주세요.",
                                    job.pr_number, job.pr_number
                                )
                            }
                        } else {
                            format!(
                                "로컬 리뷰 리포트({})는 작성되었지만 GitHub PR #{}에 아직 리뷰 코멘트가 등록되지 않았습니다. 작성된 리뷰 내용을 지금 GitHub PR #{}에 등록해 주세요.",
                                report_hint, job.pr_number, job.pr_number
                            )
                        };
                        info!(
                            "Auto-nudging live auto-review terminal {} for PR #{} to post missing GitHub comment",
                            addr, job.pr_number
                        );
                        let _ = self
                            .herdr
                            .call(
                                "terminal.send",
                                json!({
                                    "terminal": addr,
                                    "text": nudge_prompt,
                                    "force": true
                                }),
                            )
                            .await;
                        tokio::time::sleep(Duration::from_millis(140)).await;
                        let _ = self
                            .herdr
                            .call(
                                "terminal.keys",
                                json!({
                                    "terminal": addr,
                                    "keys": ["enter"]
                                }),
                            )
                            .await;
                        self.hub.notify_gemini_user_prompt_submitted(addr).await;
                        self.hub.notify_codex_user_input(addr).await;
                        // Give the nudged AI CLI 25s to transition back to `working` and post
                        // the missing GitHub comment before re-evaluating CommentMissing.
                        if let Ok(mut map) = self.idle_gh_check_backoff.lock() {
                            if map.len() >= 128 && !map.contains_key(&job.request_id) {
                                map.clear();
                            }
                            map.insert(
                                job.request_id.clone(),
                                (Instant::now() + Duration::from_secs(25), 0),
                            );
                        }
                        self.diagnostics.record(
                            "monitor",
                            "comment_nudge",
                            &job.repo_url,
                            job.pr_number,
                            if probe.has_pending_draft {
                                "auto_nudge_submit_pending_draft"
                            } else {
                                "auto_nudge_post_comment"
                            },
                            Some("로컬 리포트 확인됨 — GitHub 코멘트 등록 자동 1회 넛지 전송".to_string()),
                        );
                        continue;
                    }

                    // Confirmed missing: NEVER transition to Completed and NEVER delete worktree!
                    let mut full_reason = reason;
                    if probe.has_pending_draft {
                        full_reason.push_str(
                            " (GitHub에 미제출 PENDING 드래프트 리뷰가 남아있습니다 — Submit 필요)",
                        );
                    }
                    warn!(
                        "Auto-review PR #{} ({}) did not post a GitHub comment — preserving worktree as gh_missing: {}",
                        job.pr_number, job.request_id, full_reason
                    );
                    self.diagnostics.record(
                        "monitor",
                        "failed",
                        &job.repo_url,
                        job.pr_number,
                        if probe.has_pending_draft {
                            "pending_draft_not_submitted"
                        } else {
                            "gh_comment_missing"
                        },
                        Some(full_reason.clone()),
                    );
                    self.fail_job_comment_missing(app, &job, full_reason).await;
                }
                TerminalCompletionOutcome::Failed { reason } => {
                    if let Some(gh_rl) =
                        detect_github_rate_limit_in_terminal(status_msg, &preview_lines)
                            .or_else(|| is_rate_limit_error_text(&reason).then(|| reason.clone()))
                    {
                        self.schedule_transient_retry_or_fail(app, &job, gh_rl, "gh_rate_limit")
                            .await;
                        continue;
                    }
                    if !report_ok
                        && !gh_ok
                        && self
                            .try_fallback_to_low_tier(
                                app,
                                &job,
                                &team,
                                "verification_failed",
                                &reason,
                            )
                            .await
                    {
                        continue;
                    }
                    warn!(
                        "Auto-review PR #{} ({}) failed completion verification: {}",
                        job.pr_number, job.request_id, reason
                    );
                    self.diagnostics.record(
                        "monitor",
                        "failed",
                        &job.repo_url,
                        job.pr_number,
                        "verification_failed",
                        Some(reason.clone()),
                    );
                    self.fail_job(app, &job, reason).await;
                }
            }
        }

        {
            let now_ms = Utc::now().timestamp_millis();
            let has_due_queued = self
                .jobs
                .lock()
                .map(|g| {
                    g.jobs().iter().any(|j| {
                        j.phase == AutoReviewJobPhase::Queued
                            && (!team.auto_review_paused || j.user_triggered)
                            && j.next_retry_ms.map(|due| now_ms >= due).unwrap_or(true)
                    })
                })
                .unwrap_or(false);
            if has_due_queued {
                self.trigger_dispatch_next_queued(app);
            }
        }
    }

    pub(crate) async fn check_github_review_evidence(
        &self,
        job: &AutoReviewJob,
        team: &crate::store::team_settings::TeamOrchestrationSettings,
    ) -> Result<GhEvidenceProbe, String> {
        let Some(my_id) = self.resolve_effective_github_id(team).await else {
            return Err("GitHub ID not resolved".to_string());
        };
        let anchor_local_ms = job.review_started_ms.unwrap_or(job.created_ms);
        let since_ms = anchor_local_ms.saturating_add(self.api.server_clock_offset_ms());
        let mut has_pending_draft = false;
        let mut reviews_err: Option<String> = None;

        match fetch_pr_reviews_uncached_strict(
            &self.api,
            &self.shared_caches.reviews_cache,
            &job.repo_url,
            job.pr_number,
        )
        .await
        {
            Ok(reviews) => {
                has_pending_draft = has_pending_draft_review(&reviews, &my_id);
                if let Some(rev) = find_latest_gh_review_evidence_excluding(
                    &reviews,
                    &my_id,
                    &job.head_sha,
                    since_ms,
                    &job.baseline_review_ids,
                ) {
                    return Ok(GhEvidenceProbe {
                        matched: Some(MatchedGhEvidence::Review {
                            id: rev.id,
                            body: rev.body.clone().unwrap_or_default(),
                            timestamp_ms: rev.submitted_at.as_deref().and_then(parse_rfc3339_ms),
                        }),
                        has_pending_draft,
                    });
                }
            }
            Err(err) => {
                reviews_err = Some(err);
            }
        }

        // Use `?since=` filter with a generous 120s floor so minor clock skew never clips
        // newly posted comments while still skipping 300+ older comments in a single request.
        let floor_ms = since_ms.saturating_sub(120_000);
        let comments_res = if let Some(dt) = chrono::DateTime::<Utc>::from_timestamp_millis(floor_ms)
        {
            let since_rfc = dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
            self.api
                .fetch_pr_issue_comments_since(&job.repo_url, job.pr_number, &since_rfc)
                .await
        } else {
            self.api
                .fetch_pr_issue_comments(&job.repo_url, job.pr_number)
                .await
        };

        match comments_res {
            Ok(comments) => {
                if let Some(cmt) = find_latest_gh_issue_comment_evidence_excluding(
                    &comments,
                    &my_id,
                    since_ms,
                    &job.baseline_comment_ids,
                ) {
                    return Ok(GhEvidenceProbe {
                        matched: Some(MatchedGhEvidence::IssueComment {
                            id: cmt.id,
                            body: cmt.body.clone().unwrap_or_default(),
                            timestamp_ms: parse_rfc3339_ms(&cmt.created_at)
                                .or_else(|| parse_rfc3339_ms(&cmt.updated_at)),
                        }),
                        has_pending_draft,
                    });
                }
                if let Some(err) = reviews_err {
                    // Reviews API failed while comments had no match -> propagate transient API error
                    return Err(err);
                }
                Ok(GhEvidenceProbe {
                    matched: None,
                    has_pending_draft,
                })
            }
            Err(cmt_err) => {
                if reviews_err.is_some() {
                    Err(cmt_err)
                } else {
                    // Reviews API succeeded (no match), comments API failed -> propagate transient error
                    Err(cmt_err)
                }
            }
        }
    }

    pub(crate) async fn attach_duration_footer_best_effort(
        &self,
        job: &AutoReviewJob,
        duration_ms: i64,
        matched_gh: Option<MatchedGhEvidence>,
    ) {
        let footer = build_review_duration_footer(job, duration_ms);
        if let Some(report_path) = job.report_path.clone() {
            let footer_local = footer.clone();
            let _ = tokio::task::spawn_blocking(move || {
                append_footer_to_local_report_file(Some(&report_path), &footer_local);
            })
            .await;
        }

        let Some(gh) = matched_gh else {
            return;
        };
        match gh {
            MatchedGhEvidence::Review { id, body, .. } if id > 0 => {
                if let Some(next_body) = append_review_meta_footer(&body, &footer) {
                    if let Err(err) = self
                        .api
                        .update_pr_review_body(&job.repo_url, job.pr_number, id, &next_body)
                        .await
                    {
                        warn!(
                            "Failed to append review duration footer to PR #{} review {}: {}",
                            job.pr_number, id, err
                        );
                    }
                }
            }
            MatchedGhEvidence::IssueComment { id, body, .. } if id > 0 => {
                if let Some(next_body) = append_review_meta_footer(&body, &footer) {
                    if let Err(err) = self
                        .api
                        .update_issue_comment_body(&job.repo_url, id, &next_body)
                        .await
                    {
                        warn!(
                            "Failed to append review duration footer to PR #{} issue comment {}: {}",
                            job.pr_number, id, err
                        );
                    }
                }
            }
            _ => {}
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn mark_job_verified_complete(
        self: &Arc<Self>,
        app: &AppHandle,
        job: &AutoReviewJob,
        evidence: &str,
        allow_immediate_ack: bool,
        warning: Option<String>,
        matched_gh: Option<MatchedGhEvidence>,
        team: &crate::store::team_settings::TeamOrchestrationSettings,
    ) {
        if let Ok(mut map) = self.trust_attempts.lock() {
            map.remove(&job.request_id);
        }
        if let Ok(mut map) = self.missing_terminal_since.lock() {
            map.remove(&job.request_id);
        }
        if let Ok(mut map) = self.idle_gh_check_backoff.lock() {
            map.remove(&job.request_id);
        }
        if let Ok(mut map) = self.comment_missing_grace.lock() {
            map.remove(&job.request_id);
        }
        if let Ok(mut map) = self.comment_nudge_attempts.lock() {
            map.remove(&job.request_id);
        }
        if let Ok(mut map) = self.stuck_tracker.lock() {
            map.remove(&job.request_id);
        }

        let now_ms = Utc::now().timestamp_millis();
        let start_ms = job.review_started_ms.unwrap_or(job.created_ms);
        let clock_offset = self.api.server_clock_offset_ms();
        let end_ms = matched_gh
            .as_ref()
            .and_then(MatchedGhEvidence::timestamp_ms)
            .map(|server_ts| server_ts.saturating_sub(clock_offset))
            .filter(|&local_ts| local_ts >= start_ms)
            .unwrap_or(now_ms);
        let duration_ms = (end_ms - start_ms).max(1_000);

        let mut updated = job.clone();
        updated.phase = AutoReviewJobPhase::ReadyForAck;
        updated.review_verified = Some(true);
        updated.completion_evidence = Some(evidence.to_string());
        updated.last_error = warning;
        updated.review_duration_ms = Some(duration_ms);
        updated.updated_ms = now_ms;
        updated.ready_for_ack_since_ms = Some(now_ms);
        if let Ok(mut guard) = self.jobs.lock() {
            guard.upsert(updated.clone());
        }
        self.sync_review_keep_awake();
        self.emit_jobs(app);

        self.attach_duration_footer_best_effort(&updated, duration_ms, matched_gh)
            .await;

        if allow_immediate_ack && team.ack_teardown_mode == "immediate" {
            let _ = self.ack_job(app, &updated.request_id).await;
        } else {
            self.poll_wakeup.notify_one();
            self.trigger_dispatch_next_queued(app);
        }
    }
}
