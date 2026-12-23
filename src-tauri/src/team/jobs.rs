use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::store::team_settings::{ReviewModelTier, MAX_GLOBAL_AUTO_REVIEW_WORKERS};
use crate::team::disk_io::schedule_atomic_json_write;
use crate::team::report_archive::remove_archived_report_sync;
use crate::team::types::make_github_request_id;

pub const MAX_AUTO_RESUME_ATTEMPTS: u32 = 2;
/// Interrupted reviews older than 1 hour on PC reboot are aborted & cleaned up instead of auto-resuming.
pub const MAX_REBOOT_RESUME_AGE_MS: i64 = 60 * 60 * 1000;
/// Bounded cap for completed (`Acked`) review history records retained on disk.
pub const MAX_ACKED_HISTORY: usize = 100;
/// Baseline maximum number of ephemeral auto-review worktrees allowed on disk simultaneously.
/// When exceeded, oldest non-active (`ReadyForAck` / `Failed`) worktrees are auto-cleaned
/// (with review reports archived first) to prevent unbounded disk usage during absences.
pub const MAX_AUTO_REVIEW_WORKTREES: usize = 10;
/// Hard upper ceiling on simultaneously retained auto-review worktrees regardless of settings.
pub const MAX_AUTO_REVIEW_WORKTREES_HARD_CEILING: usize = 16;
/// Minimum non-active worktree headroom preserved alongside active concurrent workers.
pub const AUTO_REVIEW_WORKTREE_BUFFER: usize = 6;

/// Compute the bounded disk cap for ephemeral auto-review worktrees from the configured
/// global worker concurrency cap (`1..=6`):
/// - `global_cap <= 4` -> `10` (preserves legacy behavior)
/// - `global_cap == 5` -> `11`
/// - `global_cap == 6` -> `12`
/// Strictly clamped to `MAX_AUTO_REVIEW_WORKTREES..=MAX_AUTO_REVIEW_WORKTREES_HARD_CEILING`.
pub fn effective_auto_review_worktree_cap(global_max_workers: u32) -> usize {
    let clamped_workers = global_max_workers.clamp(1, MAX_GLOBAL_AUTO_REVIEW_WORKERS) as usize;
    clamped_workers
        .saturating_add(AUTO_REVIEW_WORKTREE_BUFFER)
        .clamp(MAX_AUTO_REVIEW_WORKTREES, MAX_AUTO_REVIEW_WORKTREES_HARD_CEILING)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutoReviewJobPhase {
    Queued,
    CreatingWt,
    Reviewing,
    ReadyForAck,
    Acked,
    CleaningUp,
    Failed,
}

impl AutoReviewJobPhase {
    /// Returns true if this job currently holds a concurrency worker slot.
    pub fn occupies_worker_slot(self) -> bool {
        matches!(self, Self::CreatingWt | Self::Reviewing)
    }

    /// Returns true if this job is still actively pending or executing.
    pub fn is_in_flight(self) -> bool {
        matches!(self, Self::Queued | Self::CreatingWt | Self::Reviewing)
    }
}

fn default_job_review_round() -> u32 {
    1
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AutoReviewJob {
    pub request_id: String,
    pub repo_url: String,
    pub project_id: String,
    pub project_name: String,
    pub repo_path: String,
    /// Git remote name (`origin`/`upstream`) or transport-matched parent URL used for PR fetch.
    #[serde(default)]
    pub fetch_remote: Option<String>,
    pub pr_number: u64,
    pub pr_url: String,
    pub pr_title: String,
    pub base_branch: String,
    pub head_branch: String,
    pub head_sha: String,
    pub author_id: String,
    pub worktree_path: Option<String>,
    pub report_path: Option<String>,
    pub terminal_address: Option<String>,
    pub agent_id: String,
    pub model: String,
    pub phase: AutoReviewJobPhase,
    pub fallback_used: bool,
    pub resume_attempts: u32,
    pub last_error: Option<String>,
    pub created_ms: i64,
    pub updated_ms: i64,
    /// True when my GitHub ID had already reviewed this PR previously (2nd+ review).
    #[serde(default)]
    pub is_rereview: bool,
    /// 1-based review round for my GitHub ID on this PR (1 = first review, 2+ = re-review).
    #[serde(default = "default_job_review_round")]
    pub review_round: u32,
    /// Previous commit SHA reviewed by my GitHub ID on this PR (if known).
    #[serde(default)]
    pub previous_reviewed_sha: Option<String>,
    /// Per-reviewer `jjdr` request timestamp (epoch ms) from the PR body marker.
    #[serde(default)]
    pub requested_at_ms: i64,
    /// Completion verification result: `Some(true)` when substantive MD report and/or GitHub review
    /// was verified; `Some(false)` when unverified/failed; `None` for legacy persisted records.
    #[serde(default)]
    pub review_verified: Option<bool>,
    /// Verified completion evidence badge: `"gh_and_md" | "gh_only" | "md_only"`.
    #[serde(default)]
    pub completion_evidence: Option<String>,
    /// Model tier originally requested by the PR author (`high` / `medium` / `low`).
    #[serde(default)]
    pub requested_tier: ReviewModelTier,
    /// Actual model tier running/completed on this reviewer PC (`low` if fallback triggered).
    #[serde(default)]
    pub actual_tier: ReviewModelTier,
    /// Epoch ms when the AI worker actually started reviewing (preserved across fallback retries).
    #[serde(default)]
    pub review_started_ms: Option<i64>,
    /// Verified elapsed review duration in ms (recorded on completion).
    #[serde(default)]
    pub review_duration_ms: Option<i64>,
    /// Live cleanup stage while stopping session / deleting ephemeral worktree / retrying after lock.
    /// Values: `"stopping_session" | "deleting_worktree" | "retrying_delete" | "delete_failed"`.
    #[serde(default)]
    pub cleanup_stage: Option<String>,
    /// Worktree path currently being cleaned up or retried in the background (kept separate from
    /// `worktree_path` so `Acked` history and `MAX_AUTO_REVIEW_WORKTREES` stay unaffected).
    #[serde(default)]
    pub cleanup_worktree_path: Option<String>,
    /// Number of automatic backoff retries already scheduled after transient launch/fetch errors.
    #[serde(default)]
    pub retry_count: u32,
    /// Earliest epoch ms when a backoff-deferred `Queued` job may be launched automatically.
    /// `None` means immediately eligible as soon as a concurrency slot is available.
    #[serde(default)]
    pub next_retry_ms: Option<i64>,
    /// Snapshot of my pre-existing GitHub PR review IDs at job launch (excluded from completion evidence
    /// so fast re-reviews or tier upgrades cannot falsely match a prior round's review).
    #[serde(default)]
    pub baseline_review_ids: Vec<u64>,
    /// Snapshot of my pre-existing GitHub PR issue comment IDs at job launch.
    #[serde(default)]
    pub baseline_comment_ids: Vec<u64>,
    /// True when the user explicitly triggered this job locally (e.g. manual `[Re-Review]`),
    /// allowing queued dispatch even while automatic incoming receiving is paused.
    #[serde(default)]
    pub user_triggered: bool,
    /// Epoch ms when this job entered verified `ReadyForAck` (or was last deferred while viewed/working).
    /// Used for 10-minute automatic ack & cleanup; falls back to `updated_ms` for legacy records.
    #[serde(default)]
    pub ready_for_ack_since_ms: Option<i64>,
}

/// Deterministic decision when an incoming GitHub review request arrives for `(repo, pr, head_sha)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IncomingJobDecision {
    /// No existing job for this SHA — enqueue normally with canonical `request_id`.
    AcceptNew,
    /// Only terminal (`Acked` / `Failed`) jobs exist for this SHA, and the author explicitly
    /// re-requested with a strictly newer `requested_at_ms` — enqueue with a collision-free ID.
    AcceptSameShaRerequest { prior_phase: AutoReviewJobPhase },
    /// An active or `ReadyForAck` / `CleaningUp` job already exists for this SHA.
    SkipActiveOrReady,
    /// Already completed or failed for this same request timestamp (no newer re-request).
    SkipAlreadyHandled,
    /// Already posted a verified GitHub review comment on this exact SHA with the same model tier.
    SkipAlreadyReviewedSameSha,
}

/// Pure classifier deciding whether an incoming review request for `(repo, pr, head_sha)` should
/// be skipped or accepted (including explicit same-SHA re-requests after `Failed` or tier upgrade).
pub fn decide_incoming_job_action(
    jobs: &[AutoReviewJob],
    repo_url: &str,
    pr_number: u64,
    head_sha: &str,
    requested_at_ms: i64,
    requested_tier: ReviewModelTier,
) -> IncomingJobDecision {
    decide_incoming_job_action_with_force(
        jobs,
        repo_url,
        pr_number,
        head_sha,
        requested_at_ms,
        requested_tier,
        false,
    )
}

/// Extended classifier that additionally honors an author's explicit one-shot `force_rerequest`
/// when `requested_at_ms` strictly advances past the latest handled run (preventing loops).
pub fn decide_incoming_job_action_with_force(
    jobs: &[AutoReviewJob],
    repo_url: &str,
    pr_number: u64,
    head_sha: &str,
    requested_at_ms: i64,
    requested_tier: ReviewModelTier,
    force_rerequest: bool,
) -> IncomingJobDecision {
    let mut latest_terminal: Option<(i64, AutoReviewJobPhase)> = None;
    let mut has_verified_same_sha_same_tier = false;

    for job in jobs {
        if !job.repo_url.eq_ignore_ascii_case(repo_url)
            || job.pr_number != pr_number
            || !job.head_sha.eq_ignore_ascii_case(head_sha)
        {
            continue;
        }
        match job.phase {
            AutoReviewJobPhase::Queued
            | AutoReviewJobPhase::CreatingWt
            | AutoReviewJobPhase::Reviewing => {
                return IncomingJobDecision::SkipActiveOrReady;
            }
            AutoReviewJobPhase::CleaningUp => {
                // Active cleanup blocks duplicate launch, but a stuck `delete_failed` job
                // (Windows file-lock) must not permanently block newer re-requests for this PR.
                if job.cleanup_stage.as_deref() != Some("delete_failed") {
                    return IncomingJobDecision::SkipActiveOrReady;
                }
                let job_req_ts = if job.requested_at_ms > 0 {
                    job.requested_at_ms
                } else {
                    job.created_ms
                };
                match latest_terminal {
                    Some((prev_ts, _)) if prev_ts >= job_req_ts => {}
                    _ => latest_terminal = Some((job_req_ts, job.phase)),
                }
            }
            AutoReviewJobPhase::ReadyForAck
            | AutoReviewJobPhase::Acked
            | AutoReviewJobPhase::Failed => {
                if matches!(
                    job.phase,
                    AutoReviewJobPhase::ReadyForAck | AutoReviewJobPhase::Acked
                ) && job.review_verified == Some(true)
                    && job.requested_tier == requested_tier
                {
                    has_verified_same_sha_same_tier = true;
                }
                let job_req_ts = if job.requested_at_ms > 0 {
                    job.requested_at_ms
                } else {
                    job.created_ms
                };
                match latest_terminal {
                    Some((prev_ts, _)) if prev_ts >= job_req_ts => {}
                    _ => latest_terminal = Some((job_req_ts, job.phase)),
                }
            }
        }
    }

    match latest_terminal {
        None => IncomingJobDecision::AcceptNew,
        Some((latest_ts, prior_phase)) => {
            if requested_at_ms > 0 && requested_at_ms > latest_ts {
                if has_verified_same_sha_same_tier && !force_rerequest {
                    IncomingJobDecision::SkipAlreadyReviewedSameSha
                } else {
                    IncomingJobDecision::AcceptSameShaRerequest { prior_phase }
                }
            } else {
                IncomingJobDecision::SkipAlreadyHandled
            }
        }
    }
}

/// Generate a collision-free request ID for an explicit same-SHA re-request so existing
/// `Acked` history records and archived Markdown reports are preserved intact.
pub fn make_rerequest_job_id(
    repo_url: &str,
    pr_number: u64,
    head_sha: &str,
    requested_at_ms: i64,
) -> String {
    let base = make_github_request_id(repo_url, pr_number, head_sha);
    let ts_suffix = requested_at_ms.unsigned_abs() % 1_000_000_000;
    format!("{}:req-{}", base, ts_suffix)
}

/// Persistent disk journal (`%APPDATA%/jjdr/auto_review_jobs.json`) for crash-safe reboot resume.
pub struct AutoReviewJobStore {
    config_dir: PathBuf,
    path: PathBuf,
    jobs: Vec<AutoReviewJob>,
}

impl AutoReviewJobStore {
    pub fn load(config_dir: &Path) -> Self {
        let path = config_dir.join("auto_review_jobs.json");
        let jobs = std::fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<Vec<AutoReviewJob>>(&raw).ok())
            .unwrap_or_default();
        Self {
            config_dir: config_dir.to_path_buf(),
            path,
            jobs,
        }
    }

    pub fn jobs(&self) -> &[AutoReviewJob] {
        &self.jobs
    }

    pub fn find(&self, request_id: &str) -> Option<&AutoReviewJob> {
        self.jobs.iter().find(|j| j.request_id == request_id)
    }

    pub fn find_mut(&mut self, request_id: &str) -> Option<&mut AutoReviewJob> {
        self.jobs.iter_mut().find(|j| j.request_id == request_id)
    }

    /// Returns true if we already tracked or completed this exact `(repo_url, pr_number, head_sha)`.
    pub fn has_pr_sha(&self, repo_url: &str, pr_number: u64, head_sha: &str) -> bool {
        self.jobs.iter().any(|j| {
            j.repo_url.eq_ignore_ascii_case(repo_url)
                && j.pr_number == pr_number
                && j.head_sha.eq_ignore_ascii_case(head_sha)
        })
    }

    pub fn upsert(&mut self, job: AutoReviewJob) {
        const MAX_FAILED_HISTORY: usize = 50;

        if let Some(existing) = self.jobs.iter_mut().find(|j| j.request_id == job.request_id) {
            *existing = job;
        } else {
            self.jobs.push(job);
        }

        let mut evicted_reports: Vec<String> = Vec::new();
        for (target_phase, cap) in [
            (AutoReviewJobPhase::Acked, MAX_ACKED_HISTORY),
            (AutoReviewJobPhase::Failed, MAX_FAILED_HISTORY),
        ] {
            let evictable = |j: &&AutoReviewJob| {
                j.phase == target_phase
                    && j.worktree_path
                        .as_deref()
                        .map(|s| s.trim().is_empty())
                        .unwrap_or(true)
                    && j.cleanup_worktree_path
                        .as_deref()
                        .map(|s| s.trim().is_empty())
                        .unwrap_or(true)
            };
            let count = self.jobs.iter().filter(evictable).count();
            if count > cap {
                let mut ids: Vec<(i64, String)> = self
                    .jobs
                    .iter()
                    .filter(evictable)
                    .map(|j| (j.updated_ms, j.request_id.clone()))
                    .collect();
                ids.sort_by_key(|(ts, _)| *ts);
                let to_drop = count - cap;
                let drop_set: std::collections::HashSet<String> = ids
                    .into_iter()
                    .take(to_drop)
                    .map(|(_, id)| id)
                    .collect();
                for evicted in self.jobs.iter().filter(|j| drop_set.contains(&j.request_id)) {
                    if let Some(rp) = evicted.report_path.clone() {
                        evicted_reports.push(rp);
                    }
                }
                self.jobs.retain(|j| !drop_set.contains(&j.request_id));
            }
        }

        if !evicted_reports.is_empty() {
            let cfg_dir = self.config_dir.clone();
            if let Ok(handle) = tokio::runtime::Handle::try_current() {
                handle.spawn_blocking(move || {
                    for rp in evicted_reports {
                        remove_archived_report_sync(&cfg_dir, Some(&rp));
                    }
                });
            } else {
                for rp in evicted_reports {
                    remove_archived_report_sync(&cfg_dir, Some(&rp));
                }
            }
        }
        self.persist();
    }

    pub fn remove(&mut self, request_id: &str) -> Option<AutoReviewJob> {
        let idx = self.jobs.iter().position(|j| j.request_id == request_id)?;
        let removed = self.jobs.remove(idx);
        self.persist();
        Some(removed)
    }

    /// Atomically claim a specific `Queued` job by transitioning it to `CreatingWt` inside the
    /// single journal lock only if both global and per-project caps have capacity.
    /// Prevents TOCTOU double-launches across concurrent poller / manual rerun / queue dispatchers.
    pub fn try_claim_for_launch(
        &mut self,
        request_id: &str,
        global_cap: u32,
        per_project_cap: u32,
        now_ms: i64,
    ) -> Option<AutoReviewJob> {
        let idx = self
            .jobs
            .iter()
            .position(|j| j.request_id == request_id && j.phase == AutoReviewJobPhase::Queued)?;
        let project_id = self.jobs[idx].project_id.clone();
        if !can_start_job(&self.jobs, &project_id, global_cap, per_project_cap) {
            return None;
        }
        self.jobs[idx].phase = AutoReviewJobPhase::CreatingWt;
        self.jobs[idx].next_retry_ms = None;
        self.jobs[idx].updated_ms = now_ms;
        let claimed = self.jobs[idx].clone();
        self.persist();
        Some(claimed)
    }

    /// Atomically pick and claim the earliest FIFO `Queued` job that is due at `now_ms` and fits under both caps.
    pub fn try_claim_next_queued(
        &mut self,
        global_cap: u32,
        per_project_cap: u32,
        now_ms: i64,
    ) -> Option<AutoReviewJob> {
        self.try_claim_next_queued_filtered(global_cap, per_project_cap, now_ms, false)
    }

    /// Variant that can restrict claims to `user_triggered` jobs (e.g. manual `[Re-Review]`
    /// queued while automatic incoming receiving is paused).
    pub fn try_claim_next_queued_filtered(
        &mut self,
        global_cap: u32,
        per_project_cap: u32,
        now_ms: i64,
        user_triggered_only: bool,
    ) -> Option<AutoReviewJob> {
        let next_id = pick_next_queued_job_filtered(
            &self.jobs,
            global_cap,
            per_project_cap,
            now_ms,
            user_triggered_only,
        )
        .map(|j| j.request_id.clone())?;
        self.try_claim_for_launch(&next_id, global_cap, per_project_cap, now_ms)
    }

    pub fn persist(&self) {
        if let Ok(text) = serde_json::to_string(&self.jobs) {
            schedule_atomic_json_write(self.path.clone(), text);
        }
    }
}

/// Count currently active (slot-occupying) jobs globally and for a given project.
pub fn count_active_slots(jobs: &[AutoReviewJob], project_id: &str) -> (usize, usize) {
    let mut global_active = 0usize;
    let mut project_active = 0usize;
    for j in jobs {
        if j.phase.occupies_worker_slot() {
            global_active += 1;
            if j.project_id == project_id {
                project_active += 1;
            }
        }
    }
    (global_active, project_active)
}

/// Dual hard-cap check: both global cap AND per-project cap must have free capacity.
pub fn can_start_job(
    jobs: &[AutoReviewJob],
    project_id: &str,
    global_cap: u32,
    per_project_cap: u32,
) -> bool {
    let g_cap = global_cap.max(1) as usize;
    let p_cap = per_project_cap.max(1) as usize;
    let (g_active, p_active) = count_active_slots(jobs, project_id);
    g_active < g_cap && p_active < p_cap
}

/// Pick the earliest FIFO `Queued` job eligible at `now_ms` whose project has capacity under both caps.
pub fn pick_next_queued_job_at<'a>(
    jobs: &'a [AutoReviewJob],
    global_cap: u32,
    per_project_cap: u32,
    now_ms: i64,
) -> Option<&'a AutoReviewJob> {
    pick_next_queued_job_filtered(jobs, global_cap, per_project_cap, now_ms, false)
}

/// Pick the earliest FIFO `Queued` job eligible at `now_ms`, optionally restricting to
/// `user_triggered` jobs so manual `[Re-Review]` still drains when `auto_review_paused` is true.
pub fn pick_next_queued_job_filtered<'a>(
    jobs: &'a [AutoReviewJob],
    global_cap: u32,
    per_project_cap: u32,
    now_ms: i64,
    user_triggered_only: bool,
) -> Option<&'a AutoReviewJob> {
    let mut queued: Vec<&AutoReviewJob> = jobs
        .iter()
        .filter(|j| {
            j.phase == AutoReviewJobPhase::Queued
                && (!user_triggered_only || j.user_triggered)
                && j.next_retry_ms.map(|due| now_ms >= due).unwrap_or(true)
        })
        .collect();
    queued.sort_by_key(|j| j.created_ms);
    queued
        .into_iter()
        .find(|j| can_start_job(jobs, &j.project_id, global_cap, per_project_cap))
}

/// Pick the earliest FIFO `Queued` job whose project has capacity under both caps (ignoring backoff).
pub fn pick_next_queued_job<'a>(
    jobs: &'a [AutoReviewJob],
    global_cap: u32,
    per_project_cap: u32,
) -> Option<&'a AutoReviewJob> {
    pick_next_queued_job_at(jobs, global_cap, per_project_cap, i64::MAX)
}

/// Count queued jobs currently waiting in local FIFO queue.
pub fn count_queued_jobs(jobs: &[AutoReviewJob]) -> usize {
    jobs.iter()
        .filter(|j| j.phase == AutoReviewJobPhase::Queued)
        .count()
}

/// Find older active/queued jobs for the same `(repo_url, pr_number)` with a different `head_sha`
/// so they can be superseded cleanly without wasting tokens on stale commits.
pub fn find_superseded_request_ids(
    jobs: &[AutoReviewJob],
    repo_url: &str,
    pr_number: u64,
    new_head_sha: &str,
) -> Vec<String> {
    jobs.iter()
        .filter(|j| {
            j.repo_url.eq_ignore_ascii_case(repo_url)
                && j.pr_number == pr_number
                && !j.head_sha.eq_ignore_ascii_case(new_head_sha)
                && j.phase.is_in_flight()
        })
        .map(|j| j.request_id.clone())
        .collect()
}

/// Select oldest non-active (`ReadyForAck` / `Failed`) jobs holding a worktree on disk
/// so that after reserving `reserve_slots` for upcoming worktree creation, at most
/// `max_worktrees` auto-review worktrees exist simultaneously.
/// Never evicts in-flight (`CreatingWt` / `Reviewing` / `CleaningUp` / `Queued`) jobs.
pub fn select_worktree_eviction_targets(
    jobs: &[AutoReviewJob],
    max_worktrees: usize,
    reserve_slots: usize,
    exclude_request_id: Option<&str>,
) -> Vec<(String, AutoReviewJobPhase)> {
    let existing_count = jobs
        .iter()
        .filter(|j| {
            exclude_request_id != Some(j.request_id.as_str())
                && (j.phase == AutoReviewJobPhase::CreatingWt
                    || j.worktree_path
                        .as_deref()
                        .map(|p| !p.trim().is_empty())
                        .unwrap_or(false))
        })
        .count();
    let allowed_existing = max_worktrees.saturating_sub(reserve_slots);
    if existing_count <= allowed_existing {
        return Vec::new();
    }
    let need_evict = existing_count - allowed_existing;
    let mut candidates: Vec<(u8, i64, i64, String, AutoReviewJobPhase)> = jobs
        .iter()
        .filter(|j| {
            exclude_request_id != Some(j.request_id.as_str())
                && matches!(
                    j.phase,
                    AutoReviewJobPhase::ReadyForAck | AutoReviewJobPhase::Failed
                )
                && j.worktree_path
                    .as_deref()
                    .map(|p| !p.trim().is_empty())
                    .unwrap_or(false)
        })
        .map(|j| {
            // Preserve `gh_missing` worktrees (unposted review comments) as last-resort eviction
            // candidates so already-posted `ReadyForAck` worktrees are always cleaned up first.
            let priority_rank = if j.phase == AutoReviewJobPhase::Failed
                && j.completion_evidence.as_deref() == Some("gh_missing")
            {
                1u8
            } else {
                0u8
            };
            (
                priority_rank,
                j.updated_ms.max(j.created_ms),
                j.created_ms,
                j.request_id.clone(),
                j.phase,
            )
        })
        .collect();
    candidates.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
            .then_with(|| a.3.cmp(&b.3))
    });
    candidates
        .into_iter()
        .take(need_evict)
        .map(|(_, _, _, id, phase)| (id, phase))
        .collect()
}

/// Pure deterministic decision for crash/reboot reconciliation of a persisted job.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupReconcileAction {
    KeepAttached,
    PromoteToReadyForAck,
    ResumeReview,
    RecreateAndStart,
    PreserveReadyForAck,
    AbortAndCleanup,
    AbortExpiredAfterOffline,
    MarkResumeLimitFailed,
    KeepQueued,
}

pub fn decide_startup_reconcile_action(
    job: &AutoReviewJob,
    has_live_terminal: bool,
    worktree_exists: bool,
    report_exists_non_empty: bool,
    now_ms: i64,
) -> StartupReconcileAction {
    if job.phase == AutoReviewJobPhase::CleaningUp {
        return StartupReconcileAction::AbortAndCleanup;
    }

    if matches!(
        job.phase,
        AutoReviewJobPhase::ReadyForAck | AutoReviewJobPhase::Acked | AutoReviewJobPhase::Failed
    ) {
        return StartupReconcileAction::PreserveReadyForAck;
    }

    if has_live_terminal {
        return StartupReconcileAction::KeepAttached;
    }

    if report_exists_non_empty {
        return StartupReconcileAction::PromoteToReadyForAck;
    }

    let age_ms = now_ms - job.updated_ms.max(job.created_ms);
    if age_ms > MAX_REBOOT_RESUME_AGE_MS {
        return StartupReconcileAction::AbortExpiredAfterOffline;
    }

    if job.phase == AutoReviewJobPhase::Queued {
        return StartupReconcileAction::KeepQueued;
    }

    if job.resume_attempts >= MAX_AUTO_RESUME_ATTEMPTS {
        return StartupReconcileAction::MarkResumeLimitFailed;
    }

    if job.phase == AutoReviewJobPhase::CreatingWt || !worktree_exists {
        return StartupReconcileAction::RecreateAndStart;
    }

    StartupReconcileAction::ResumeReview
}

#[cfg(test)]
#[path = "jobs_tests.rs"]
mod tests;
