use std::collections::BTreeMap;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use crate::team::author_assign::{
    assign_reviewers_with_partial_fallback, ensure_pr_is_open, filter_out_pr_author,
};
use crate::git::inspect::run_git;
use crate::git::repoless_worktree::{
    count_repoless_repos_missing_origin, ensure_bare_origin_remote, managed_bare_repo_dir,
};
use crate::store::team_settings::{ReviewModelTier, TeamOrchestrationSettings};
use crate::team::authored_tracker::{
    merge_body_marker_with_recent_tracker, AuthoredPrTracker,
};
use crate::team::completion::{
    classify_terminal_outcome_with_draft, find_latest_gh_issue_comment_evidence_excluding,
    find_latest_gh_review_evidence_excluding, TerminalCompletionOutcome,
};
use crate::team::duplicate_guard::partition_reviewers_for_request;
use crate::team::github_api::{
    GhRestBranchRef, GhRestIssueComment, GhRestPull, GhRestReview, GhRestUser, GithubApiClient,
};
use crate::team::jobs::{
    decide_incoming_job_action_with_force, pick_next_queued_job_filtered, AutoReviewJob,
    AutoReviewJobPhase, IncomingJobDecision,
};
use crate::team::marker::{
    parse_jjdr_review_marker, upsert_jjdr_review_marker_full,
    upsert_jjdr_review_marker_with_tiers,
};
use crate::team::poller_cache::resolve_pr_reviews_fetch_error;
use crate::team::poller_classifier::{
    build_authored_review_entry_with_fallback_marker_at,
    build_authored_review_entry_with_marker_override_at, extract_incoming_request_for_me,
};
use crate::team::preflight::{enrich_github_test_with_preflight, resolve_tier_binary_name};
use crate::team::reject::{assemble_auto_review_argv, ensure_non_git_workspace_cli_flags};
use crate::team::reviewers::build_reviewer_candidates_excluding;
use crate::team::types::{GithubTestResult, ReviewAssignmentStatus};

fn sample_pr(author: &str, draft: bool, body: Option<String>, requested: &[&str]) -> GhRestPull {
    GhRestPull {
        number: 77,
        html_url: "https://github.com/org/repo/pull/77".into(),
        title: "Hardening regression PR".into(),
        body,
        state: "open".into(),
        draft,
        created_at: "2026-12-18T00:00:00Z".into(),
        updated_at: "2026-12-18T01:00:10Z".into(),
        user: Some(GhRestUser {
            login: author.into(),
            name: None,
            avatar_url: None,
        }),
        base: GhRestBranchRef {
            ref_name: "main".into(),
            sha: "base000".into(),
        },
        head: GhRestBranchRef {
            ref_name: "feat/hardening".into(),
            sha: "head111".into(),
        },
        labels: vec![],
        requested_reviewers: requested
            .iter()
            .map(|r| GhRestUser {
                login: (*r).into(),
                name: None,
                avatar_url: None,
            })
            .collect(),
    }
}

fn sample_job(id: &str, user_triggered: bool, created_ms: i64) -> AutoReviewJob {
    AutoReviewJob {
        request_id: id.into(),
        repo_url: "github.com/org/repo".into(),
        project_id: "p1".into(),
        project_name: "repo".into(),
        repo_path: "K:/repos/repo".into(),
        fetch_remote: Some("origin".into()),
        pr_number: 77,
        pr_url: "https://github.com/org/repo/pull/77".into(),
        pr_title: "PR #77".into(),
        base_branch: "main".into(),
        head_branch: "feat/hardening".into(),
        head_sha: "head111".into(),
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
        user_triggered,
        ready_for_ack_since_ms: None,
    }
}

/// P0 #1: Zero-Project bare repos MUST have a token-free `origin` remote so `gh` CLI works.
#[tokio::test]
async fn p0_1_repoless_bare_repo_sets_and_repairs_origin_remote_without_token() {
    let root = std::env::temp_dir().join(format!(
        "jjdr_p0_origin_test_{}",
        uuid::Uuid::new_v4()
    ));
    let bare = managed_bare_repo_dir(&root, "github.com/org/app");
    std::fs::create_dir_all(&bare).unwrap();
    run_git(&bare, &["init", "--bare"]).await.unwrap();

    // Before repair: missing origin is detected by pre-flight scanner
    assert_eq!(count_repoless_repos_missing_origin(&root), 1);

    let clone_url = "https://github.com/org/app.git";
    ensure_bare_origin_remote(&bare, clone_url).await.unwrap();

    assert_eq!(count_repoless_repos_missing_origin(&root), 0);
    let configured = run_git(&bare, &["remote", "get-url", "origin"])
        .await
        .unwrap();
    assert_eq!(configured.trim(), clone_url);
    assert!(!configured.contains("gho_") && !configured.contains("@"));

    // Idempotent second call updates cleanly if URL changed
    let next_url = "https://github.sec.samsung.net/org/app.git";
    ensure_bare_origin_remote(&bare, next_url).await.unwrap();
    let updated = run_git(&bare, &["remote", "get-url", "origin"])
        .await
        .unwrap();
    assert_eq!(updated.trim(), next_url);

    let _ = std::fs::remove_dir_all(&root);
}

/// P0 #2 & P2 #20: Server-aligned cutoff and `now_server_ms` prevent clock skew drops & false warnings.
#[test]
fn p0_2_clock_skew_alignment_preserves_post_enable_requests_and_grace_window() {
    // Scenario: Reviewer local PC clock is +45s faster than GitHub server.
    // Server time at enable = T_server; local cutoff_ms = T_server + 45_000; offset = -45_000.
    let t_server: i64 = 1_766_019_600_000; // 2025-12-18T01:00:00Z
    let local_cutoff_ms = t_server + 45_000;
    let clock_offset_ms = -45_000;
    let cutoff_server_ms = local_cutoff_ms + clock_offset_ms; // equals t_server

    // Author requests review 5 seconds AFTER reviewer enabled receiving (server time = t_server + 5s)
    let req_ts = t_server + 5_000;
    let body = upsert_jjdr_review_marker_with_tiers("PR body", &["bob".into()], None, "head111", req_ts);
    let pr = sample_pr("alice", false, Some(body), &["bob"]);

    // With uncorrected local_cutoff_ms, this brand-new request would be dropped (req_ts < local_cutoff_ms - 5s)
    assert!(extract_incoming_request_for_me(
        "github.com/org/repo",
        &pr,
        "bob",
        t_server + 10_000,
        Some(local_cutoff_ms),
        false,
    )
    .is_none());

    // With server-aligned cutoff_server_ms, the request is accepted!
    let accepted = extract_incoming_request_for_me(
        "github.com/org/repo",
        &pr,
        "bob",
        t_server + 10_000,
        Some(cutoff_server_ms),
        false,
    );
    assert!(accepted.is_some());

    // P2 #20: Outgoing classifier with server-aligned now_server_ms does NOT show false unconfirmed warning
    let pr_lag = sample_pr("alice", false, pr.body.clone(), &[]);
    let entry = build_authored_review_entry_with_fallback_marker_at(
        "github.com/org/repo",
        &pr_lag,
        &[],
        &[],
        None,
        req_ts + 10_000, // 10s server elapsed (well within 180s grace even if local clock is +5m fast)
    );
    assert_eq!(entry.assignments.len(), 1);
    assert_eq!(entry.assignments[0].status, ReviewAssignmentStatus::Requested);
    assert!(entry.assignments[0].detail.is_none());
}

/// P0 #3: Strict `/reviews` error handling NEVER falls back to stale `vec![]` cache.
#[test]
fn p0_3_strict_reviews_fetch_never_returns_stale_empty_cache_on_error() {
    let stale_empty = Some(Vec::<GhRestReview>::new());
    let strict_res = resolve_pr_reviews_fetch_error(
        false,
        stale_empty.clone(),
        "GitHub rate limit circuit breaker open".into(),
    );
    assert!(strict_res.is_err());

    let lenient_res = resolve_pr_reviews_fetch_error(
        true,
        stale_empty,
        "transient network timeout".into(),
    );
    assert!(lenient_res.is_ok());
}

/// P0 #4: Baseline review/comment ID exclusion prevents fast re-review crash from matching round #1.
#[test]
fn p0_4_rereview_excludes_prior_round_baseline_review_and_comment_ids() {
    let since_ms = 1_766_019_610_000; // Round #2 launched 10s after Round #1
    let prior_review = GhRestReview {
        id: 5001,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        state: "COMMENTED".into(),
        body: Some("Round 1 review".into()),
        commit_id: Some("head111".into()),
        submitted_at: Some("2025-12-18T01:00:00Z".into()),
    };
    let new_review = GhRestReview {
        id: 5002,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        state: "APPROVED".into(),
        body: Some("Round 2 review".into()),
        commit_id: Some("head111".into()),
        submitted_at: Some("2025-12-18T01:00:25Z".into()),
    };

    // Round #2 crashed with only Round #1's review present -> MUST NOT match
    assert!(find_latest_gh_review_evidence_excluding(
        std::slice::from_ref(&prior_review),
        "bob",
        "head111",
        since_ms,
        &[5001],
    )
    .is_none());

    // Once Round #2 posts review 5002 -> matches 5002
    let combined_reviews = [prior_review, new_review];
    let matched = find_latest_gh_review_evidence_excluding(
        &combined_reviews,
        "bob",
        "head111",
        since_ms,
        &[5001],
    );
    assert_eq!(matched.map(|r| r.id), Some(5002));

    // Same exclusion for issue comments (`gh pr comment`)
    let prior_cmt = GhRestIssueComment {
        id: 9001,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        body: Some("Round 1 comment".into()),
        created_at: "2025-12-18T01:00:00Z".into(),
        updated_at: "2025-12-18T01:00:00Z".into(),
    };
    assert!(find_latest_gh_issue_comment_evidence_excluding(
        &[prior_cmt],
        "bob",
        since_ms,
        &[9001],
    )
    .is_none());
}

/// P1 #7 & #8: Draft PRs are blocked before mutation, and PR author is excluded even on others' PRs.
#[test]
fn p1_7_and_8_blocks_draft_pr_and_excludes_pr_author_from_candidates() {
    let draft_pr = sample_pr("alice", true, None, &[]);
    let err = ensure_pr_is_open(&draft_pr, 77).unwrap_err();
    assert!(err.contains("Draft PR"));

    let ready_pr = sample_pr("alice", false, None, &[]);
    assert!(ensure_pr_is_open(&ready_pr, 77).is_ok());

    // Current user `charlie` requests review on `alice`'s PR -> both `charlie` and `alice` excluded
    let users = vec![
        GhRestUser { login: "alice".into(), name: None, avatar_url: None },
        GhRestUser { login: "bob".into(), name: None, avatar_url: None },
        GhRestUser { login: "charlie".into(), name: None, avatar_url: None },
    ];
    let cands = build_reviewer_candidates_excluding(users, "collaborator", Some("charlie"), Some("alice"), &[]);
    assert_eq!(cands.len(), 1);
    assert_eq!(cands[0].login, "bob");

    let filtered = filter_out_pr_author(&["alice".into(), "bob".into()], Some("Alice"));
    assert_eq!(filtered, vec!["bob"]);
}

/// P1 #9: Multi-reviewer HTTP 422 triggers per-reviewer partial fallback and rewrites marker cleanly.
#[tokio::test]
async fn p1_9_partial_422_fallback_assigns_valid_reviewer_and_reports_invalid() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let host = format!("127.0.0.1:{}", addr.port());

    let server = tokio::spawn(async move {
        // Expect 4 requests:
        // 1. POST batch ["bob", "outsider"] -> 422
        // 2. POST single ["bob"] -> 201
        // 3. POST single ["outsider"] -> 422
        // 4. PATCH PR body with pruned marker containing ONLY "bob" -> 200
        let mut last_patch_body = String::new();
        for step in 0..4 {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let n = stream.read(&mut buf).await.unwrap();
            let req_text = String::from_utf8_lossy(&buf[..n]).to_string();
            let resp = match step {
                0 => "HTTP/1.1 422 Unprocessable Entity\r\nContent-Length: 27\r\nConnection: close\r\n\r\n{\"message\":\"not collab 422\"}",
                1 => "HTTP/1.1 201 Created\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
                2 => "HTTP/1.1 422 Unprocessable Entity\r\nContent-Length: 27\r\nConnection: close\r\n\r\n{\"message\":\"not collab 422\"}",
                _ => {
                    last_patch_body = req_text;
                    "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}"
                }
            };
            stream.write_all(resp.as_bytes()).await.unwrap();
        }
        last_patch_body
    });

    let api = GithubApiClient::new();
    api.seed_test_token(&host, "tok");
    let norm_repo = format!("{}/org/repo", host);
    let mut tiers = BTreeMap::new();
    tiers.insert("bob".into(), ReviewModelTier::High);
    tiers.insert("outsider".into(), ReviewModelTier::Medium);
    let initial_written = upsert_jjdr_review_marker_with_tiers(
        "orig body",
        &["bob".into(), "outsider".into()],
        Some(&tiers),
        "head111",
        1_766_019_600_000,
    );

    let outcome = assign_reviewers_with_partial_fallback(
        &api,
        &norm_repo,
        77,
        &["bob".into(), "outsider".into()],
        Some(&tiers),
        "head111",
        1_766_019_600_000,
        "orig body",
        initial_written,
        None,
        true,
        None,
    )
    .await
    .unwrap();

    assert_eq!(outcome.assigned, vec!["bob"]);
    assert_eq!(outcome.failed, vec!["outsider"]);
    assert!(outcome.warning.as_deref().unwrap_or("").contains("@outsider"));
    let parsed_final = parse_jjdr_review_marker(&outcome.final_body).unwrap();
    assert!(parsed_final.includes_reviewer("bob"));
    assert!(parsed_final.is_force_rerequest_for("bob"));
    assert!(!parsed_final.includes_reviewer("outsider"));

    let patch_req = server.await.unwrap();
    assert!(patch_req.contains("bob") && !patch_req.contains("outsider"));
}

/// P1 #10 & P2 #24: Custom CLI options retain safety flags (`--no-daemon`, `-i`) and `gh_only` injects `--skip-git-repo-check`.
#[test]
fn p1_10_and_p2_24_preserves_mandatory_cli_flags_for_codex_and_agy() {
    let mut codex_argv = assemble_auto_review_argv(
        "codex",
        "gpt-5-codex",
        false,
        false,
        Some(&["--yolo".into()]),
        Some("Read prompt.md".into()),
    );
    assert!(codex_argv.iter().any(|a| a == "--no-daemon"));
    assert!(codex_argv.iter().any(|a| a == "--no-alt-screen"));
    ensure_non_git_workspace_cli_flags(&mut codex_argv);
    assert!(codex_argv.iter().any(|a| a == "--skip-git-repo-check"));
    assert_eq!(codex_argv.last().map(String::as_str), Some("Read prompt.md"));

    let agy_argv = assemble_auto_review_argv(
        "agy",
        "gemini-2.5-pro",
        false,
        false,
        Some(&["--yolo".into()]),
        Some("Read prompt.md".into()),
    );
    let i_pos = agy_argv.iter().position(|a| a == "-i").expect("agy must keep -i");
    assert_eq!(agy_argv.get(i_pos + 1).map(String::as_str), Some("Read prompt.md"));
}

/// P1 #12: `PENDING` draft review without local MD is classified as `CommentMissing` (triggers Nudge, not duplicate Low fallback).
#[test]
fn p1_12_pending_draft_without_local_md_returns_comment_missing() {
    let outcome = classify_terminal_outcome_with_draft(
        false,
        None,
        None,
        "done",
        None,
        &[],
        15_000,
        false,
        false,
        true,
    );
    assert!(matches!(
        outcome,
        TerminalCompletionOutcome::CommentMissing {
            has_local_report: false,
            ..
        }
    ));
}

/// P2 #16: Short casual human issue comments do not falsely trip the duplicate request guard.
#[test]
fn p2_16_casual_short_comment_does_not_block_duplicate_guard() {
    let body = upsert_jjdr_review_marker_with_tiers(
        "PR body",
        &["bob".into()],
        None,
        "head111",
        1_766_016_000_000,
    );
    let marker = parse_jjdr_review_marker(&body).unwrap();
    let casual = vec![GhRestIssueComment {
        id: 101,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        body: Some("잠시 뒤 볼게요!".into()),
        created_at: "2026-12-18T01:00:00Z".into(),
        updated_at: "2026-12-18T01:00:00Z".into(),
    }];

    let res = partition_reviewers_for_request(
        &["bob".into()],
        "head111",
        Some(&marker),
        None,
        &[],
        &casual,
    );
    assert_eq!(res.allowed, vec!["bob"]);
    assert!(res.skipped_already_reviewed.is_empty());
}

/// P2 #25: User-triggered manual re-review drains even when `user_triggered_only` (Receiving OFF) is active.
#[test]
fn p2_25_user_triggered_rereview_is_picked_while_receiving_paused() {
    let auto_job = sample_job("auto-1", false, 1_000);
    let manual_job = sample_job("manual-1", true, 2_000);
    let jobs = vec![auto_job, manual_job];

    let picked_paused = pick_next_queued_job_filtered(&jobs, 2, 1, 5_000, true);
    assert_eq!(picked_paused.map(|j| j.request_id.as_str()), Some("manual-1"));

    let picked_active = pick_next_queued_job_filtered(&jobs, 2, 1, 5_000, false);
    assert_eq!(picked_active.map(|j| j.request_id.as_str()), Some("auto-1"));
}

/// Idea #1: Pre-flight diagnostics populate clock skew, 3-Tier CLI checks, and repoless origin issues.
#[tokio::test]
async fn idea_1_preflight_enriches_github_test_result() {
    assert_eq!(resolve_tier_binary_name("codex --flag", "claude"), "codex");
    assert_eq!(resolve_tier_binary_name("", "gemini"), "gemini");
    assert_eq!(resolve_tier_binary_name("", ""), "claude");

    let root = std::env::temp_dir().join(format!(
        "jjdr_preflight_test_{}",
        uuid::Uuid::new_v4()
    ));
    let bare = managed_bare_repo_dir(&root, "github.com/org/missing-origin");
    std::fs::create_dir_all(&bare).unwrap();
    run_git(&bare, &["init", "--bare"]).await.unwrap();

    let api = GithubApiClient::new();
    let mut team = TeamOrchestrationSettings::default();
    team.model_tier_high.agent = "definitely-nonexistent-cli-xyz-9999".into();

    let mut res = GithubTestResult {
        ok: true,
        latency_ms: 42,
        github_id: Some("alice".into()),
        api_host: Some("github.com".into()),
        watched_repos_count: 1,
        rate_limit_remaining: Some(4999),
        error: None,
        server_clock_skew_secs: None,
        cli_checks: Vec::new(),
        repoless_cache_origin_issues: 0,
        authenticated_hosts: Vec::new(),
    };

    enrich_github_test_with_preflight(&mut res, &team, Some("claude"), &api, &root).await;

    assert!(res.server_clock_skew_secs.is_some());
    assert_eq!(res.cli_checks.len(), 3);
    assert_eq!(res.cli_checks[0].tier, "high");
    assert!(!res.cli_checks[0].available);
    assert_eq!(res.repoless_cache_origin_issues, 1);

    let _ = std::fs::remove_dir_all(&root);
}

/// R1: Explicit force re-request writes `reviewer_force_ts`, preserves sibling reviewers via
/// `fallback_marker` when body marker was stripped, and accepts one-shot incoming re-run without loops.
#[test]
fn r1_force_rerequest_marker_roundtrip_and_one_shot_incoming_acceptance() {
    let t1 = 1_766_019_600_000i64;
    let t2 = t1 + 60_000;
    let orig_body = upsert_jjdr_review_marker_with_tiers(
        "PR body",
        &["bob".into(), "carol".into()],
        None,
        "head111",
        t1,
    );
    let fallback = parse_jjdr_review_marker(&orig_body).unwrap();

    // PR body had its marker stripped; force re-requesting ONLY bob must keep carol intact
    let forced_body = upsert_jjdr_review_marker_full(
        "Edited PR body without marker",
        &["bob".into()],
        None,
        "head111",
        t2,
        true,
        Some(&fallback),
    );
    let parsed = parse_jjdr_review_marker(&forced_body).unwrap();
    assert!(parsed.includes_reviewer("bob"));
    assert!(parsed.includes_reviewer("carol"));
    assert!(parsed.is_force_rerequest_for("bob"));
    assert!(!parsed.is_force_rerequest_for("carol"));

    let pr = sample_pr("alice", false, Some(forced_body), &["bob", "carol"]);
    let incoming_bob = extract_incoming_request_for_me(
        "github.com/org/repo",
        &pr,
        "bob",
        t2 + 1_000,
        Some(t1 - 10_000),
        false,
    )
    .expect("bob incoming accepted");
    assert!(incoming_bob.force_rerequest);

    let mut done_job = sample_job("job-1", false, t1);
    done_job.phase = AutoReviewJobPhase::Acked;
    done_job.review_verified = Some(true);
    done_job.requested_at_ms = t1;

    // Normal same-SHA same-tier request is blocked; explicit force with newer ts is accepted once
    assert_eq!(
        decide_incoming_job_action_with_force(
            std::slice::from_ref(&done_job),
            "github.com/org/repo",
            77,
            "head111",
            t2,
            ReviewModelTier::Medium,
            false,
        ),
        IncomingJobDecision::SkipAlreadyReviewedSameSha
    );
    assert!(matches!(
        decide_incoming_job_action_with_force(
            std::slice::from_ref(&done_job),
            "github.com/org/repo",
            77,
            "head111",
            t2,
            ReviewModelTier::Medium,
            true,
        ),
        IncomingJobDecision::AcceptSameShaRerequest { .. }
    ));

    // Once that forced timestamp `t2` is already handled, re-polling NEVER loops
    done_job.requested_at_ms = t2;
    assert_eq!(
        decide_incoming_job_action_with_force(
            &[done_job],
            "github.com/org/repo",
            77,
            "head111",
            t2,
            ReviewModelTier::Medium,
            true,
        ),
        IncomingJobDecision::SkipAlreadyHandled
    );
}

/// R1b: When PR body marker was stripped and prior review lacks `review-tier`, explicit tier change
/// (`High`) is allowed while default `Medium` stays guarded.
#[test]
fn r1_stripped_marker_explicit_tier_upgrade_not_blocked_by_untagged_review() {
    let untagged_review = GhRestReview {
        id: 7001,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        state: "COMMENTED".into(),
        body: Some("Reviewed!\n<!-- jjdr:review-meta -->\n<!-- jjdr:review-sha head111 -->".into()),
        commit_id: Some("head111".into()),
        submitted_at: Some("2026-12-18T01:00:00Z".into()),
    };
    let mut med = BTreeMap::new();
    med.insert("bob".into(), ReviewModelTier::Medium);
    let blocked = partition_reviewers_for_request(
        &["bob".into()],
        "head111",
        None,
        Some(&med),
        std::slice::from_ref(&untagged_review),
        &[],
    );
    assert!(blocked.allowed.is_empty());
    assert_eq!(blocked.skipped_already_reviewed, vec!["bob"]);

    let mut high = BTreeMap::new();
    high.insert("bob".into(), ReviewModelTier::High);
    let allowed = partition_reviewers_for_request(
        &["bob".into()],
        "head111",
        None,
        Some(&high),
        &[untagged_review],
        &[],
    );
    assert_eq!(allowed.allowed, vec!["bob"]);
    assert!(allowed.skipped_already_reviewed.is_empty());
}

/// R2: Stale `/pulls` read-replica marker must NOT regress `AuthoredPrTracker` or revert
/// `Requested` back to `Commented` within the 180s lag window.
#[test]
fn r2_read_replica_lag_preserves_recent_rerequest_and_monotonic_tracker() {
    let dir = std::env::temp_dir().join(format!("jjdr_r2_replica_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();

    let t_old = 1_766_019_000_000i64;
    let t_comment = t_old + 60_000;
    let t_rereq = t_comment + 30_000;
    let t_poll = t_rereq + 2_000;

    let mut tracker = AuthoredPrTracker::load(&dir);
    let mut high_tiers = BTreeMap::new();
    high_tiers.insert("bob".into(), ReviewModelTier::High);
    tracker.track_with_meta(
        "github.com/org/repo",
        77,
        &["bob".into()],
        t_rereq,
        Some(&high_tiers),
        "head_v2",
        t_rereq,
    );

    // Delayed verify poll receives stale `/pulls` body with old `t_old` marker and empty `requested_reviewers`
    let stale_body =
        upsert_jjdr_review_marker_with_tiers("PR body", &["bob".into()], None, "head_v1", t_old);
    let stale_marker = parse_jjdr_review_marker(&stale_body).unwrap();
    tracker.sync_from_marker("github.com/org/repo", 77, &stale_marker, "head_v1", t_poll);

    let tracked = tracker
        .snapshot_map()
        .get(&("github.com/org/repo".to_string(), 77))
        .cloned()
        .expect("tracked entry preserved");
    assert_eq!(tracked.reviewer_ts.get("bob").copied(), Some(t_rereq));
    assert_eq!(
        tracked.reviewer_tiers.get("bob").copied(),
        Some(ReviewModelTier::High)
    );

    let (merged, lagged) = merge_body_marker_with_recent_tracker(&stale_marker, &tracked, t_poll);
    assert!(lagged);
    assert_eq!(merged.effective_ts_for("bob"), t_rereq);

    let stale_pr = sample_pr("alice", false, Some(stale_body), &[]);
    let comment_iso = chrono::DateTime::from_timestamp_millis(t_comment)
        .unwrap()
        .to_rfc3339();
    let reviews = vec![GhRestReview {
        id: 8001,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        state: "COMMENTED".into(),
        body: Some("Prior round comment".into()),
        commit_id: Some("head_v1".into()),
        submitted_at: Some(comment_iso),
    }];
    let entry = build_authored_review_entry_with_marker_override_at(
        "github.com/org/repo",
        &stale_pr,
        &reviews,
        &[],
        Some(&merged),
        tracked.to_fallback_marker().as_ref(),
        t_poll,
    );
    assert_eq!(entry.assignments.len(), 1);
    assert_eq!(entry.assignments[0].status, ReviewAssignmentStatus::Requested);
    assert_eq!(
        entry.assignments[0].requested_tier,
        Some(ReviewModelTier::High)
    );

    let _ = std::fs::remove_dir_all(&dir);
}

/// R3: `POST /requested_reviewers` returning HTTP 201 without the reviewer in `requested_reviewers`
/// surfaces a clear warning while empty `{}` responses remain compatible.
#[tokio::test]
async fn r3_post_requested_reviewers_detects_silently_dropped_reviewer() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let host = format!("127.0.0.1:{}", addr.port());

    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buf = vec![0u8; 4096];
        let _ = stream.read(&mut buf).await.unwrap();
        let body = r#"{"number":77,"requested_reviewers":[]}"#;
        let resp = format!(
            "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        stream.write_all(resp.as_bytes()).await.unwrap();
    });

    let api = GithubApiClient::new();
    api.seed_test_token(&host, "tok");
    let norm_repo = format!("{}/org/repo", host);
    let outcome = assign_reviewers_with_partial_fallback(
        &api,
        &norm_repo,
        77,
        &["bob".into()],
        None,
        "head111",
        1_766_019_600_000,
        "orig",
        "written".into(),
        None,
        false,
        None,
    )
    .await
    .unwrap();

    assert_eq!(outcome.unconfirmed, vec!["bob"]);
    assert!(outcome
        .warning
        .as_deref()
        .unwrap_or("")
        .contains("@bob"));
    server.await.unwrap();
}

/// R4: Reviews/comments with missing timestamps fall back to `created_ms` (not `updated_ms`)
/// so `sticky_issue_comment` never blocks an explicit re-request from becoming `Requested`.
#[test]
fn r4_missing_timestamps_fallback_to_created_ms_so_rerequest_becomes_requested() {
    let rereq_ms = 1_766_025_000_000i64;
    let body = upsert_jjdr_review_marker_with_tiers(
        "PR body",
        &["bob".into()],
        None,
        "head111",
        rereq_ms,
    );
    let mut pr = sample_pr("alice", false, Some(body), &["bob"]);
    pr.created_at = "2025-12-18T00:00:00Z".into();
    pr.updated_at = chrono::DateTime::from_timestamp_millis(rereq_ms)
        .unwrap()
        .to_rfc3339();

    let comments = vec![GhRestIssueComment {
        id: 999,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        body: Some("Legacy comment without timestamp".into()),
        created_at: String::new(),
        updated_at: String::new(),
    }];

    let entry = build_authored_review_entry_with_fallback_marker_at(
        "github.com/org/repo",
        &pr,
        &[],
        &comments,
        None,
        rereq_ms + 1_000,
    );
    assert_eq!(entry.assignments.len(), 1);
    assert_eq!(entry.assignments[0].status, ReviewAssignmentStatus::Requested);
}
