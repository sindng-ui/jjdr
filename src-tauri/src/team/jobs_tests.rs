use super::*;
use uuid::Uuid;

fn mk_job(
    id: &str,
    proj: &str,
    pr: u64,
    sha: &str,
    phase: AutoReviewJobPhase,
    created_ms: i64,
) -> AutoReviewJob {
    AutoReviewJob {
        request_id: id.to_string(),
        repo_url: "github.corp.com/team/jjdr".to_string(),
        project_id: proj.to_string(),
        project_name: proj.to_string(),
        repo_path: format!("K:/repos/{}", proj),
        fetch_remote: Some("origin".to_string()),
        pr_number: pr,
        pr_url: format!("https://github.corp.com/team/jjdr/pull/{}", pr),
        pr_title: format!("PR #{}", pr),
        base_branch: "main".to_string(),
        head_branch: format!("feat/pr-{}", pr),
        head_sha: sha.to_string(),
        author_id: "alice".to_string(),
        worktree_path: Some(format!("K:/repos/{}-rev-pr{}-abc", proj, pr)),
        report_path: Some(format!(
            "K:/repos/{}-rev-pr{}-abc/.jjdr-review/pr-{}.md",
            proj, pr, pr
        )),
        terminal_address: Some("t1".to_string()),
        agent_id: "claude".to_string(),
        model: String::new(),
        phase,
        fallback_used: false,
        resume_attempts: 0,
        last_error: None,
        created_ms,
        updated_ms: created_ms,
        is_rereview: false,
        review_round: 1,
        previous_reviewed_sha: None,
        requested_at_ms: created_ms,
        review_verified: None,
        completion_evidence: None,
        requested_tier: ReviewModelTier::Medium,
        actual_tier: ReviewModelTier::Medium,
        review_started_ms: None,
        review_duration_ms: None,
        cleanup_stage: None,
        cleanup_worktree_path: None,
        retry_count: 0,
        next_retry_ms: None,
        baseline_review_ids: Vec::new(),
        baseline_comment_ids: Vec::new(),
        user_triggered: false,
        ready_for_ack_since_ms: None,
    }
}

#[test]
fn decides_same_sha_rerequest_vs_duplicate_cleanly() {
    let mut acked = mk_job("r1", "p1", 42, "sha_v1", AutoReviewJobPhase::Acked, 10_000);
    acked.review_verified = Some(true);

    // Same timestamp -> already handled
    assert_eq!(
        decide_incoming_job_action(
            &[acked.clone()],
            "github.corp.com/team/jjdr",
            42,
            "sha_v1",
            10_000,
            ReviewModelTier::Medium
        ),
        IncomingJobDecision::SkipAlreadyHandled
    );

    // Newer re-request on same SHA with SAME tier after verified comment -> BLOCKED to save tokens!
    assert_eq!(
        decide_incoming_job_action(
            &[acked.clone()],
            "github.corp.com/team/jjdr",
            42,
            "sha_v1",
            20_000,
            ReviewModelTier::Medium
        ),
        IncomingJobDecision::SkipAlreadyReviewedSameSha
    );

    // Newer re-request on same SHA with UPGRADED model tier -> ALLOWED!
    assert_eq!(
        decide_incoming_job_action(
            &[acked.clone()],
            "github.corp.com/team/jjdr",
            42,
            "sha_v1",
            20_000,
            ReviewModelTier::High
        ),
        IncomingJobDecision::AcceptSameShaRerequest {
            prior_phase: AutoReviewJobPhase::Acked
        }
    );

    // Failed job + newer explicit re-request (same tier) -> ALLOWED!
    let failed = mk_job("r2", "p1", 42, "sha_v1", AutoReviewJobPhase::Failed, 15_000);
    assert_eq!(
        decide_incoming_job_action(
            &[failed],
            "github.corp.com/team/jjdr",
            42,
            "sha_v1",
            20_000,
            ReviewModelTier::Medium
        ),
        IncomingJobDecision::AcceptSameShaRerequest {
            prior_phase: AutoReviewJobPhase::Failed
        }
    );

    // ReadyForAck (verified comment posted, not yet stamped):
    // - Same tier newer timestamp -> blocked (`SkipAlreadyReviewedSameSha`)
    // - Upgraded tier newer timestamp -> accepted immediately!
    let mut ready = mk_job("r3", "p1", 42, "sha_v1", AutoReviewJobPhase::ReadyForAck, 10_000);
    ready.review_verified = Some(true);
    assert_eq!(
        decide_incoming_job_action(
            &[ready.clone()],
            "github.corp.com/team/jjdr",
            42,
            "sha_v1",
            10_000,
            ReviewModelTier::Medium
        ),
        IncomingJobDecision::SkipAlreadyHandled
    );
    assert_eq!(
        decide_incoming_job_action(
            &[ready.clone()],
            "github.corp.com/team/jjdr",
            42,
            "sha_v1",
            99_000,
            ReviewModelTier::Medium
        ),
        IncomingJobDecision::SkipAlreadyReviewedSameSha
    );
    assert_eq!(
        decide_incoming_job_action(
            &[ready],
            "github.corp.com/team/jjdr",
            42,
            "sha_v1",
            99_000,
            ReviewModelTier::High
        ),
        IncomingJobDecision::AcceptSameShaRerequest {
            prior_phase: AutoReviewJobPhase::ReadyForAck
        }
    );

    // In-flight Reviewing job for same SHA -> always skipped to prevent duplicate concurrent work
    let running = mk_job("r4", "p1", 42, "sha_v1", AutoReviewJobPhase::Reviewing, 10_000);
    assert_eq!(
        decide_incoming_job_action(
            &[running],
            "github.corp.com/team/jjdr",
            42,
            "sha_v1",
            99_000,
            ReviewModelTier::High
        ),
        IncomingJobDecision::SkipActiveOrReady
    );

    // Brand new SHA -> AcceptNew
    assert_eq!(
        decide_incoming_job_action(
            &[acked],
            "github.corp.com/team/jjdr",
            42,
            "sha_v2",
            20_000,
            ReviewModelTier::Medium
        ),
        IncomingJobDecision::AcceptNew
    );

    let new_id = make_rerequest_job_id("github.corp.com/team/jjdr", 42, "ABCDEF1234567890", 20_000);
    assert_eq!(new_id, "gh:github.corp.com/team/jjdr#42@abcdef123456:req-20000");
}

#[test]
fn enforces_dual_global_and_per_project_caps_with_fifo_order() {
    let jobs = vec![
        mk_job("j1", "proj-a", 1, "sha1", AutoReviewJobPhase::Reviewing, 100),
        mk_job("j2", "proj-a", 2, "sha2", AutoReviewJobPhase::Queued, 200),
        mk_job("j3", "proj-b", 3, "sha3", AutoReviewJobPhase::Queued, 300),
    ];

    assert!(can_start_job(&jobs, "proj-a", 3, 3));
    assert_eq!(
        pick_next_queued_job(&jobs, 3, 3).map(|j| j.request_id.as_str()),
        Some("j2")
    );

    assert!(!can_start_job(&jobs, "proj-a", 2, 1));
    assert!(can_start_job(&jobs, "proj-b", 2, 1));
    assert_eq!(
        pick_next_queued_job(&jobs, 2, 1).map(|j| j.request_id.as_str()),
        Some("j3")
    );
}

#[test]
fn detects_superseded_stale_sha_jobs_without_touching_ready_for_ack() {
    let jobs = vec![
        mk_job("old-run", "p1", 412, "sha_v1", AutoReviewJobPhase::Reviewing, 100),
        mk_job("old-q", "p1", 412, "sha_v1", AutoReviewJobPhase::Queued, 150),
        mk_job("done-ack", "p1", 412, "sha_v0", AutoReviewJobPhase::ReadyForAck, 50),
    ];
    let superseded =
        find_superseded_request_ids(&jobs, "github.corp.com/team/jjdr", 412, "sha_v2");
    assert_eq!(superseded, vec!["old-run".to_string(), "old-q".to_string()]);
}

#[test]
fn startup_reconcile_covers_reboot_and_offline_cutoff_cases() {
    let mut job = mk_job("r1", "p1", 10, "sha1", AutoReviewJobPhase::Reviewing, 100);
    let now_quick = 100 + 10 * 60 * 1000;
    let now_next_day = 100 + 12 * 60 * 60 * 1000;

    assert_eq!(
        decide_startup_reconcile_action(&job, true, true, false, now_quick),
        StartupReconcileAction::KeepAttached
    );
    assert_eq!(
        decide_startup_reconcile_action(&job, false, true, true, now_next_day),
        StartupReconcileAction::PromoteToReadyForAck
    );
    assert_eq!(
        decide_startup_reconcile_action(&job, false, true, false, now_quick),
        StartupReconcileAction::ResumeReview
    );
    assert_eq!(
        decide_startup_reconcile_action(&job, false, true, false, now_next_day),
        StartupReconcileAction::AbortExpiredAfterOffline
    );

    job.resume_attempts = MAX_AUTO_RESUME_ATTEMPTS;
    assert_eq!(
        decide_startup_reconcile_action(&job, false, true, false, now_quick),
        StartupReconcileAction::MarkResumeLimitFailed
    );

    job.phase = AutoReviewJobPhase::ReadyForAck;
    assert_eq!(
        decide_startup_reconcile_action(&job, false, true, true, now_next_day),
        StartupReconcileAction::PreserveReadyForAck
    );
}

#[test]
fn persists_and_reloads_job_journal() {
    let dir = std::env::temp_dir().join(format!("jjdr_jobs_test_{}", Uuid::new_v4()));
    let mut store = AutoReviewJobStore::load(&dir);
    store.upsert(mk_job("r1", "p1", 10, "sha1", AutoReviewJobPhase::Reviewing, 100));
    assert!(store.has_pr_sha("github.corp.com/team/jjdr", 10, "SHA1"));

    let reloaded = AutoReviewJobStore::load(&dir);
    assert_eq!(reloaded.jobs().len(), 1);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn evicting_old_acked_history_removes_archived_report_file() {
    use crate::team::report_archive::archive_review_report_sync;

    let dir = std::env::temp_dir().join(format!("jjdr_jobs_evict_{}", Uuid::new_v4()));
    let src_dir = dir.join("tmp_src");
    std::fs::create_dir_all(&src_dir).unwrap();
    let src_md = src_dir.join("pr-1.md");
    std::fs::write(&src_md, "# Review Report\nAll checks passed.").unwrap();

    let mut store = AutoReviewJobStore::load(&dir);
    let oldest_archived = archive_review_report_sync(&dir, "r-0", 0, src_md.to_str().unwrap())
        .expect("archived report");
    assert!(Path::new(&oldest_archived).is_file());

    let mut first = mk_job("r-0", "p1", 0, "sha0", AutoReviewJobPhase::Acked, 1);
    first.worktree_path = None;
    first.report_path = Some(oldest_archived.clone());
    store.upsert(first);

    for i in 1..=(MAX_ACKED_HISTORY + 1) {
        let mut j = mk_job(
            &format!("r-{}", i),
            "p1",
            i as u64,
            &format!("sha{}", i),
            AutoReviewJobPhase::Acked,
            (i + 10) as i64,
        );
        j.worktree_path = None;
        j.report_path = None;
        store.upsert(j);
    }

    assert!(store.find("r-0").is_none());
    assert!(!Path::new(&oldest_archived).exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn atomic_claim_prevents_double_launch_and_enforces_worker_caps() {
    let dir = std::env::temp_dir().join(format!("jjdr_jobs_claim_{}", Uuid::new_v4()));
    let mut store = AutoReviewJobStore::load(&dir);
    store.upsert(mk_job("q1", "p1", 1, "sha1", AutoReviewJobPhase::Queued, 100));
    store.upsert(mk_job("q2", "p1", 2, "sha2", AutoReviewJobPhase::Queued, 200));

    // First caller claims q1 -> transitions to CreatingWt atomically
    let claimed = store
        .try_claim_for_launch("q1", 1, 1, 500)
        .expect("q1 claimed");
    assert_eq!(claimed.phase, AutoReviewJobPhase::CreatingWt);

    // Second concurrent caller for q1 MUST fail (already CreatingWt)
    assert!(store.try_claim_for_launch("q1", 3, 3, 501).is_none());

    // Queue dispatcher under global_cap=1 MUST NOT exceed cap while q1 is CreatingWt
    assert!(store.try_claim_next_queued(1, 1, 502).is_none());

    // Under global_cap=2, per_project_cap=2, next FIFO job q2 is claimed atomically
    let claimed2 = store
        .try_claim_next_queued(2, 2, 503)
        .expect("q2 claimed");
    assert_eq!(claimed2.request_id, "q2");
    assert_eq!(claimed2.phase, AutoReviewJobPhase::CreatingWt);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn worktree_cap_evicts_oldest_non_active_jobs_and_never_evicts_running_jobs() {
    let mut jobs: Vec<AutoReviewJob> = Vec::new();
    for i in 1..=2 {
        let mut j = mk_job(
            &format!("run-{i}"),
            "p1",
            i as u64,
            "sha",
            AutoReviewJobPhase::Reviewing,
            i as i64 * 10,
        );
        j.worktree_path = Some(format!("K:/repo-rev-pr{i}-run"));
        jobs.push(j);
    }
    for i in 3..=10 {
        let phase = if i == 4 {
            AutoReviewJobPhase::Failed
        } else {
            AutoReviewJobPhase::ReadyForAck
        };
        let mut j = mk_job(
            &format!("done-{i}"),
            "p1",
            i as u64,
            "sha",
            phase,
            i as i64 * 100,
        );
        j.worktree_path = Some(format!("K:/repo-rev-pr{i}-done"));
        jobs.push(j);
    }

    assert!(select_worktree_eviction_targets(&jobs, MAX_AUTO_REVIEW_WORKTREES, 0, None).is_empty());

    let targets = select_worktree_eviction_targets(&jobs, MAX_AUTO_REVIEW_WORKTREES, 1, None);
    assert_eq!(targets, vec![("done-3".to_string(), AutoReviewJobPhase::ReadyForAck)]);

    let targets3 = select_worktree_eviction_targets(&jobs, MAX_AUTO_REVIEW_WORKTREES, 3, None);
    assert_eq!(
        targets3,
        vec![
            ("done-3".to_string(), AutoReviewJobPhase::ReadyForAck),
            ("done-4".to_string(), AutoReviewJobPhase::Failed),
            ("done-5".to_string(), AutoReviewJobPhase::ReadyForAck),
        ]
    );
}

#[test]
fn worktree_cap_counts_creating_wt_jobs_toward_limit() {
    let mut jobs = Vec::new();
    // 9 ReadyForAck with worktrees + 1 CreatingWt (worktree_path still None) = 10 occupied slots
    for i in 1..=9 {
        let mut j = mk_job(
            &format!("done-{i}"),
            "p1",
            i as u64,
            "sha",
            AutoReviewJobPhase::ReadyForAck,
            i as i64 * 100,
        );
        j.worktree_path = Some(format!("K:/repo-rev-pr{i}-done"));
        jobs.push(j);
    }
    let creating = mk_job(
        "creating-10",
        "p1",
        10,
        "sha",
        AutoReviewJobPhase::CreatingWt,
        1_000,
    );
    jobs.push(creating);

    // Reserving 1 more slot must evict the oldest ReadyForAck (done-1)
    let targets = select_worktree_eviction_targets(&jobs, MAX_AUTO_REVIEW_WORKTREES, 1, None);
    assert_eq!(
        targets,
        vec![("done-1".to_string(), AutoReviewJobPhase::ReadyForAck)]
    );
}

#[test]
fn worktree_cap_protects_gh_missing_failed_worktrees_until_ready_for_ack_evicted() {
    let mut jobs = Vec::new();
    // Oldest job is a `gh_missing` Failed job (worktree must be preserved as last resort)
    let mut missing = mk_job("missing-1", "p1", 1, "sha1", AutoReviewJobPhase::Failed, 100);
    missing.completion_evidence = Some("gh_missing".to_string());
    missing.worktree_path = Some("K:/repo-rev-pr1-missing".to_string());
    jobs.push(missing);

    for i in 2..=10 {
        let mut j = mk_job(
            &format!("ready-{i}"),
            "p1",
            i as u64,
            "sha",
            AutoReviewJobPhase::ReadyForAck,
            i as i64 * 100,
        );
        j.worktree_path = Some(format!("K:/repo-rev-pr{i}-ready"));
        jobs.push(j);
    }

    let targets = select_worktree_eviction_targets(&jobs, MAX_AUTO_REVIEW_WORKTREES, 1, None);
    assert_eq!(
        targets,
        vec![("ready-2".to_string(), AutoReviewJobPhase::ReadyForAck)]
    );
}

#[test]
fn effective_worktree_cap_scales_safely_with_global_workers_and_bounds() {
    assert_eq!(effective_auto_review_worktree_cap(0), 10);
    assert_eq!(effective_auto_review_worktree_cap(1), 10);
    assert_eq!(effective_auto_review_worktree_cap(3), 10);
    assert_eq!(effective_auto_review_worktree_cap(4), 10);
    assert_eq!(effective_auto_review_worktree_cap(5), 11);
    assert_eq!(effective_auto_review_worktree_cap(6), 12);
    assert_eq!(effective_auto_review_worktree_cap(99), 12);
    assert_eq!(effective_auto_review_worktree_cap(u32::MAX), 12);
    assert!(effective_auto_review_worktree_cap(u32::MAX) <= MAX_AUTO_REVIEW_WORKTREES_HARD_CEILING);
}

#[test]
fn dynamic_worktree_cap_at_6_workers_preserves_headroom_and_evicts_oldest_ready_first() {
    let cap = effective_auto_review_worktree_cap(6);
    assert_eq!(cap, 12);

    let mut jobs = Vec::new();
    // 6 active Reviewing jobs (must NEVER be evicted)
    for i in 1..=6 {
        let mut j = mk_job(
            &format!("run-{i}"),
            "p1",
            i as u64,
            "sha",
            AutoReviewJobPhase::Reviewing,
            i as i64 * 10,
        );
        j.worktree_path = Some(format!("K:/repo-rev-pr{i}-run"));
        jobs.push(j);
    }
    // 1 oldest Failed(gh_missing) (must be protected behind ReadyForAck)
    let mut missing = mk_job("missing-7", "p1", 7, "sha", AutoReviewJobPhase::Failed, 70);
    missing.completion_evidence = Some("gh_missing".to_string());
    missing.worktree_path = Some("K:/repo-rev-pr7-missing".to_string());
    jobs.push(missing);

    // 5 ReadyForAck jobs -> total 12 worktrees (exactly at cap)
    for i in 8..=12 {
        let mut j = mk_job(
            &format!("ready-{i}"),
            "p1",
            i as u64,
            "sha",
            AutoReviewJobPhase::ReadyForAck,
            i as i64 * 100,
        );
        j.worktree_path = Some(format!("K:/repo-rev-pr{i}-ready"));
        jobs.push(j);
    }

    assert!(select_worktree_eviction_targets(&jobs, cap, 0, None).is_empty());
    assert_eq!(
        select_worktree_eviction_targets(&jobs, cap, 1, None),
        vec![("ready-8".to_string(), AutoReviewJobPhase::ReadyForAck)]
    );
}

#[test]
fn pick_next_queued_job_at_defers_backoff_jobs_until_due_time_and_allows_others() {
    let mut deferred = mk_job("j-deferred", "p1", 343, "sha1", AutoReviewJobPhase::Queued, 100);
    deferred.retry_count = 1;
    deferred.next_retry_ms = Some(60_000);

    let ready = mk_job("j-ready", "p1", 344, "sha2", AutoReviewJobPhase::Queued, 200);

    // Before due time, `j-deferred` is skipped and `j-ready` is picked immediately
    let pair = [deferred.clone(), ready];
    let picked = pick_next_queued_job_at(&pair, 3, 3, 20_000);
    assert_eq!(picked.map(|j| j.request_id.as_str()), Some("j-ready"));

    // Only deferred job present: not eligible before 60_000, eligible at/after 60_000
    let single = [deferred];
    assert!(pick_next_queued_job_at(&single, 3, 3, 59_999).is_none());
    assert_eq!(
        pick_next_queued_job_at(&single, 3, 3, 60_000).map(|j| j.request_id.as_str()),
        Some("j-deferred")
    );
}

#[test]
fn cleaning_up_delete_failed_does_not_permanently_block_newer_rerequest() {
    let mut active_cleanup = mk_job("c-active", "p1", 50, "sha1", AutoReviewJobPhase::CleaningUp, 1_000);
    active_cleanup.requested_at_ms = 1_000;
    active_cleanup.cleanup_stage = Some("stopping_session".to_string());
    assert_eq!(
        decide_incoming_job_action(
            &[active_cleanup],
            "github.corp.com/team/jjdr",
            50,
            "sha1",
            5_000,
            ReviewModelTier::Medium,
        ),
        IncomingJobDecision::SkipActiveOrReady
    );

    let mut stuck_delete = mk_job("c-stuck", "p1", 50, "sha1", AutoReviewJobPhase::CleaningUp, 1_000);
    stuck_delete.requested_at_ms = 1_000;
    stuck_delete.cleanup_stage = Some("delete_failed".to_string());
    assert_eq!(
        decide_incoming_job_action(
            &[stuck_delete.clone()],
            "github.corp.com/team/jjdr",
            50,
            "sha1",
            1_000,
            ReviewModelTier::Medium,
        ),
        IncomingJobDecision::SkipAlreadyHandled
    );
    assert_eq!(
        decide_incoming_job_action(
            &[stuck_delete],
            "github.corp.com/team/jjdr",
            50,
            "sha1",
            5_000,
            ReviewModelTier::Medium,
        ),
        IncomingJobDecision::AcceptSameShaRerequest {
            prior_phase: AutoReviewJobPhase::CleaningUp
        }
    );
}

#[test]
fn journal_eviction_never_drops_jobs_still_holding_worktree_paths() {
    let dir = std::env::temp_dir().join(format!(
        "jjdr_journal_evict_wt_{}",
        uuid::Uuid::new_v4()
    ));
    let mut journal = AutoReviewJobStore::load(&dir);

    let mut held_failed = mk_job(
        "held-wt-fail",
        "p1",
        1,
        "sha1",
        AutoReviewJobPhase::Failed,
        10,
    );
    held_failed.worktree_path = Some("K:/repos/jjdr-rev-pr1-abc123".to_string());
    journal.upsert(held_failed);

    let mut held_cleanup = mk_job(
        "held-cleanup-fail",
        "p1",
        2,
        "sha2",
        AutoReviewJobPhase::Failed,
        20,
    );
    held_cleanup.worktree_path = None;
    held_cleanup.cleanup_worktree_path = Some("K:/repos/jjdr-rev-pr2-def456".to_string());
    journal.upsert(held_cleanup);

    // Insert 55 plain failed jobs without worktree paths to trigger MAX_FAILED_HISTORY (50) eviction.
    for i in 0..55u64 {
        let mut j = mk_job(
            &format!("plain-fail-{}", i),
            "p1",
            100 + i,
            &format!("sha-{}", i),
            AutoReviewJobPhase::Failed,
            1000 + i as i64,
        );
        j.worktree_path = None;
        journal.upsert(j);
    }

    assert!(
        journal.find("held-wt-fail").is_some(),
        "job holding worktree_path must not be evicted"
    );
    assert!(
        journal.find("held-cleanup-fail").is_some(),
        "job holding cleanup_worktree_path must not be evicted"
    );
    assert!(
        journal.find("plain-fail-0").is_none(),
        "oldest plain failed job should be evicted"
    );

    let _ = std::fs::remove_dir_all(&dir);
}
