use crate::team::jobs::{AutoReviewJob, AutoReviewJobPhase};

/// Automatically acknowledge & clean up verified `ReadyForAck` auto-reviews after 10 minutes
/// so idle AI CLI processes and ephemeral worktrees never accumulate in RAM/disk.
pub const READY_FOR_ACK_AUTO_ACK_DELAY_MS: i64 = 10 * 60 * 1000;

/// Returns `true` when `job` is eligible for automatic 10-minute ack & cleanup under `ack_teardown_mode`.
/// Strictly requires:
/// - `ack_teardown_mode` is `"on_ack"` (10m auto-ack default) or `"immediate"` (safety net) — never `"manual"`
/// - `job.phase == ReadyForAck`
/// - `job.review_verified == Some(true)`
/// - GitHub comment evidence (`"gh_and_md"` or `"gh_only"`) — NEVER `"md_only"`, `"gh_missing"`, or `None`
/// - Not already in a cleanup/retry stage (`cleanup_stage.is_none()`)
pub fn is_auto_ack_eligible(job: &AutoReviewJob, ack_teardown_mode: &str) -> bool {
    if !matches!(ack_teardown_mode, "on_ack" | "immediate") {
        return false;
    }
    if job.phase != AutoReviewJobPhase::ReadyForAck {
        return false;
    }
    if job.review_verified != Some(true) {
        return false;
    }
    if !matches!(
        job.completion_evidence.as_deref(),
        Some("gh_and_md") | Some("gh_only")
    ) {
        return false;
    }
    job.cleanup_stage.is_none()
}

/// Epoch ms when `job` entered `ReadyForAck` (falls back to `updated_ms` for legacy records).
pub fn auto_ack_since_ms(job: &AutoReviewJob) -> i64 {
    job.ready_for_ack_since_ms.unwrap_or(job.updated_ms)
}

/// Epoch ms when `job` becomes eligible for automatic ack & cleanup.
pub fn auto_ack_deadline_ms(job: &AutoReviewJob) -> i64 {
    auto_ack_since_ms(job).saturating_add(READY_FOR_ACK_AUTO_ACK_DELAY_MS)
}

/// Collect request IDs of all eligible `ReadyForAck` jobs whose 10-minute deadline has elapsed,
/// sorted oldest-first by deadline.
pub fn collect_due_auto_ack_ids(
    jobs: &[AutoReviewJob],
    ack_teardown_mode: &str,
    now_ms: i64,
) -> Vec<String> {
    let mut due: Vec<(i64, &str)> = jobs
        .iter()
        .filter(|j| is_auto_ack_eligible(j, ack_teardown_mode) && now_ms >= auto_ack_deadline_ms(j))
        .map(|j| (auto_ack_deadline_ms(j), j.request_id.as_str()))
        .collect();
    due.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(b.1)));
    due.into_iter().map(|(_, id)| id.to_string()).collect()
}

/// Compute milliseconds until the earliest eligible `ReadyForAck` job becomes due for auto-ack.
/// Returns `Some(0)` if at least one job is already due, or `None` when no eligible jobs exist
/// (allowing the orchestrator monitor loop to sleep at 0% CPU).
pub fn next_due_auto_ack_delay_ms(
    jobs: &[AutoReviewJob],
    ack_teardown_mode: &str,
    now_ms: i64,
) -> Option<u64> {
    let mut earliest_deadline: Option<i64> = None;
    for j in jobs {
        if !is_auto_ack_eligible(j, ack_teardown_mode) {
            continue;
        }
        let deadline = auto_ack_deadline_ms(j);
        earliest_deadline = Some(match earliest_deadline {
            Some(prev) => prev.min(deadline),
            None => deadline,
        });
    }
    earliest_deadline.map(|deadline| deadline.saturating_sub(now_ms).max(0) as u64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::team_settings::ReviewModelTier;

    fn mk_job(
        id: &str,
        phase: AutoReviewJobPhase,
        verified: Option<bool>,
        evidence: Option<&str>,
        updated_ms: i64,
        ready_since_ms: Option<i64>,
    ) -> AutoReviewJob {
        AutoReviewJob {
            request_id: id.to_string(),
            repo_url: "https://github.com/org/repo".to_string(),
            project_id: "p1".to_string(),
            project_name: "Repo".to_string(),
            repo_path: "C:/repo".to_string(),
            fetch_remote: None,
            pr_number: 42,
            pr_url: "https://github.com/org/repo/pull/42".to_string(),
            pr_title: "Test PR".to_string(),
            base_branch: "main".to_string(),
            head_branch: "feat/x".to_string(),
            head_sha: "abc1234".to_string(),
            author_id: "alice".to_string(),
            worktree_path: Some("C:/repo-rev-pr42-abc".to_string()),
            report_path: Some("C:/repo-rev-pr42-abc/.jjdr-review/pr-42.md".to_string()),
            terminal_address: Some("term-1".to_string()),
            agent_id: "claude".to_string(),
            model: "sonnet".to_string(),
            phase,
            fallback_used: false,
            resume_attempts: 0,
            last_error: None,
            created_ms: 1_000,
            updated_ms,
            is_rereview: false,
            review_round: 1,
            previous_reviewed_sha: None,
            requested_at_ms: 1_000,
            review_verified: verified,
            completion_evidence: evidence.map(String::from),
            requested_tier: ReviewModelTier::Medium,
            actual_tier: ReviewModelTier::Medium,
            review_started_ms: Some(1_000),
            review_duration_ms: Some(5_000),
            cleanup_stage: None,
            cleanup_worktree_path: None,
            retry_count: 0,
            next_retry_ms: None,
            baseline_review_ids: Vec::new(),
            baseline_comment_ids: Vec::new(),
            user_triggered: false,
            ready_for_ack_since_ms: ready_since_ms,
        }
    }

    #[test]
    fn allows_only_verified_gh_comment_ready_for_ack_jobs() {
        let gh_and_md = mk_job("j1", AutoReviewJobPhase::ReadyForAck, Some(true), Some("gh_and_md"), 10_000, Some(10_000));
        let gh_only = mk_job("j2", AutoReviewJobPhase::ReadyForAck, Some(true), Some("gh_only"), 10_000, Some(10_000));
        assert!(is_auto_ack_eligible(&gh_and_md, "on_ack"));
        assert!(is_auto_ack_eligible(&gh_only, "on_ack"));
        assert!(is_auto_ack_eligible(&gh_and_md, "immediate"));
        assert!(!is_auto_ack_eligible(&gh_and_md, "manual"));

        let md_only = mk_job("j3", AutoReviewJobPhase::ReadyForAck, Some(true), Some("md_only"), 10_000, Some(10_000));
        let gh_missing = mk_job("j4", AutoReviewJobPhase::Failed, Some(false), Some("gh_missing"), 10_000, None);
        let unverified = mk_job("j5", AutoReviewJobPhase::ReadyForAck, None, Some("gh_and_md"), 10_000, Some(10_000));
        let reviewing = mk_job("j6", AutoReviewJobPhase::Reviewing, Some(true), Some("gh_and_md"), 10_000, None);
        let acked = mk_job("j7", AutoReviewJobPhase::Acked, Some(true), Some("gh_and_md"), 10_000, None);
        let mut cleaning = gh_and_md.clone();
        cleaning.cleanup_stage = Some("deleting_worktree".to_string());

        for bad in [&md_only, &gh_missing, &unverified, &reviewing, &acked, &cleaning] {
            assert!(!is_auto_ack_eligible(bad, "on_ack"), "should reject {}", bad.request_id);
        }
    }

    #[test]
    fn respects_exact_10m_boundary_and_legacy_updated_ms_fallback() {
        let with_ready_ts = mk_job("new", AutoReviewJobPhase::ReadyForAck, Some(true), Some("gh_and_md"), 50_000, Some(20_000));
        let legacy = mk_job("legacy", AutoReviewJobPhase::ReadyForAck, Some(true), Some("gh_only"), 10_000, None);
        let jobs = vec![with_ready_ts, legacy];

        // 1ms before legacy deadline (10_000 + 600_000 = 610_000)
        assert!(collect_due_auto_ack_ids(&jobs, "on_ack", 609_999).is_empty());
        assert_eq!(next_due_auto_ack_delay_ms(&jobs, "on_ack", 609_999), Some(1));

        // Exactly at legacy deadline -> only legacy due
        assert_eq!(collect_due_auto_ack_ids(&jobs, "on_ack", 610_000), vec!["legacy"]);
        assert_eq!(next_due_auto_ack_delay_ms(&jobs, "on_ack", 610_000), Some(0));

        // Both due -> sorted oldest deadline first (legacy 610_000 before new 620_000)
        assert_eq!(
            collect_due_auto_ack_ids(&jobs, "on_ack", 620_000),
            vec!["legacy", "new"]
        );
    }

    #[test]
    fn returns_none_delay_for_zero_cpu_sleep_when_no_eligible_jobs_or_manual() {
        let ready = mk_job("r1", AutoReviewJobPhase::ReadyForAck, Some(true), Some("gh_and_md"), 10_000, Some(10_000));
        assert_eq!(next_due_auto_ack_delay_ms(&[], "on_ack", 100_000), None);
        assert_eq!(next_due_auto_ack_delay_ms(&[ready.clone()], "manual", 999_999), None);
        assert_eq!(
            next_due_auto_ack_delay_ms(&[ready], "on_ack", 10_000 + 120_000),
            Some(480_000)
        );
    }
}
