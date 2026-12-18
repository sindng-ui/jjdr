use super::*;
use crate::team::github_api::{GhRestBranchRef, GhRestUser};
use crate::team::marker::{remove_reviewer_from_jjdr_marker, upsert_jjdr_review_marker};

fn sample_pull(
    author: &str,
    reviewers: &[&str],
    updated_at: &str,
    head_sha: &str,
    body: Option<String>,
) -> GhRestPull {
    GhRestPull {
        number: 42,
        html_url: "https://github.corp.com/org/app/pull/42".into(),
        title: "Add ETag polling".into(),
        state: "open".into(),
        draft: false,
        body,
        created_at: updated_at.into(),
        updated_at: updated_at.into(),
        user: Some(GhRestUser {
            login: author.into(),
            name: None,
            avatar_url: None,
        }),
        base: GhRestBranchRef {
            ref_name: "main".into(),
            sha: "base111".into(),
        },
        head: GhRestBranchRef {
            ref_name: "feat/etag".into(),
            sha: head_sha.into(),
        },
        labels: vec![],
        requested_reviewers: reviewers
            .iter()
            .map(|r| GhRestUser {
                login: (*r).into(),
                name: None,
                avatar_url: None,
            })
            .collect(),
    }
}

#[test]
fn requires_jjdr_marker_and_blocks_pre_enable_or_manual_github_requests() {
    let enabled_ms = parse_rfc3339_ms("2026-12-01T12:00:00Z").unwrap();
    let now_ms = enabled_ms + 60_000;

    // 1. Plain PR requested on GitHub Web (no jjdr hidden marker) -> REJECTED
    let manual_pr = sample_pull(
        "alice",
        &["bob"],
        "2026-12-01T12:00:30Z",
        "head999",
        Some("Plain PR".into()),
    );
    assert!(extract_incoming_request_for_me(
        "github.corp.com/org/app",
        &manual_pr,
        "bob",
        now_ms,
        Some(enabled_ms),
        false
    )
    .is_none());

    // 2. PR with jjdr marker only for bob, while charlie was added on GitHub Web -> bob OK, charlie REJECTED
    let post_body = upsert_jjdr_review_marker("Summary", &["bob".into()], "head999", enabled_ms + 10_000);
    let post_pr = sample_pull(
        "alice",
        &["bob", "charlie"],
        "2026-12-01T12:00:10Z",
        "head999",
        Some(post_body),
    );
    let bob_req = extract_incoming_request_for_me(
        "github.corp.com/org/app",
        &post_pr,
        "bob",
        now_ms,
        Some(enabled_ms),
        false,
    )
    .expect("bob accepted");
    assert_eq!(bob_req.requested_at_ms, enabled_ms + 10_000);
    assert!(extract_incoming_request_for_me(
        "github.corp.com/org/app",
        &post_pr,
        "charlie",
        now_ms,
        Some(enabled_ms),
        false
    )
    .is_none());

    // 3. Pre-enable jjdr PR (ts < enabled_ms, same SHA), even if commented later -> REJECTED
    let pre_body = upsert_jjdr_review_marker("Old PR", &["bob".into()], "head999", enabled_ms - 60_000);
    let pre_pr = sample_pull(
        "alice",
        &["bob"],
        "2026-12-01T12:00:45Z",
        "head999",
        Some(pre_body.clone()),
    );
    assert!(extract_incoming_request_for_me(
        "github.corp.com/org/app",
        &pre_pr,
        "bob",
        now_ms,
        Some(enabled_ms),
        false
    )
    .is_none());
    assert!(extract_incoming_request_for_me(
        "github.corp.com/org/app",
        &pre_pr,
        "bob",
        now_ms,
        Some(enabled_ms),
        true
    )
    .is_none());

    // 4. 2nd review round: author pushes new commit `head_v2` after enable -> ACCEPTED
    let round2_pr = sample_pull(
        "alice",
        &["bob"],
        "2026-12-01T12:00:45Z",
        "head_v2",
        Some(pre_body),
    );
    assert!(extract_incoming_request_for_me(
        "github.corp.com/org/app",
        &round2_pr,
        "bob",
        now_ms,
        Some(enabled_ms),
        false
    )
    .is_some());

    // 5. PR was in baseline then explicitly requested via jjdr after enable -> ACCEPTED
    let retro_body = upsert_jjdr_review_marker(
        "Created earlier",
        &["bob".into()],
        "head999",
        enabled_ms + 30_000,
    );
    let retro_pr = sample_pull(
        "alice",
        &["bob"],
        "2026-12-01T12:00:30Z",
        "head999",
        Some(retro_body),
    );
    assert!(extract_incoming_request_for_me(
        "github.corp.com/org/app",
        &retro_pr,
        "bob",
        now_ms,
        Some(enabled_ms),
        true
    )
    .is_some());
}

#[test]
fn adding_or_cancelling_another_teammate_never_retriggers_pre_enable_baseline_reviewer() {
    let enabled_ms = parse_rfc3339_ms("2026-12-01T12:00:00Z").unwrap();
    let now_ms = enabled_ms + 60_000;

    // Bob was requested BEFORE bob enabled Auto-Review -> captured in baseline
    let body1 = upsert_jjdr_review_marker("Old PR", &["bob".into()], "head999", enabled_ms - 60_000);
    // Author adds Charlie AFTER bob enabled Auto-Review
    let body2 = upsert_jjdr_review_marker(&body1, &["charlie".into()], "head999", enabled_ms + 20_000);
    let pr_with_charlie = sample_pull(
        "alice",
        &["bob", "charlie"],
        "2026-12-01T12:00:20Z",
        "head999",
        Some(body2.clone()),
    );
    // Bob must stay skipped (his own timestamp is still enabled_ms - 60_000), while Charlie is accepted!
    assert!(extract_incoming_request_for_me(
        "github.corp.com/org/app",
        &pr_with_charlie,
        "bob",
        now_ms,
        Some(enabled_ms),
        true
    )
    .is_none());
    assert!(extract_incoming_request_for_me(
        "github.corp.com/org/app",
        &pr_with_charlie,
        "charlie",
        now_ms,
        Some(enabled_ms),
        false
    )
    .is_some());

    // Author later cancels Charlie -> Bob must STILL stay skipped!
    let body3 = remove_reviewer_from_jjdr_marker(&body2, "charlie", enabled_ms + 40_000);
    let pr_after_cancel = sample_pull(
        "alice",
        &["bob"],
        "2026-12-01T12:00:40Z",
        "head999",
        Some(body3),
    );
    assert!(extract_incoming_request_for_me(
        "github.corp.com/org/app",
        &pr_after_cancel,
        "bob",
        now_ms,
        Some(enabled_ms),
        true
    )
    .is_none());
}

#[test]
fn explicit_same_sha_rerequest_bypasses_already_reviewed_when_newer_than_submission() {
    let submitted_ms = parse_rfc3339_ms("2026-12-01T12:00:00Z").unwrap();
    let reviews = vec![GhRestReview {
        id: 1,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        state: "COMMENTED".into(),
        body: None,
        commit_id: Some("sha_v1".into()),
        submitted_at: Some("2026-12-01T12:00:00Z".into()),
    }];

    // Request timestamp older than or within 2s of submitted review -> still considered already reviewed
    assert!(has_already_reviewed_sha_since(&reviews, "bob", "sha_v1", submitted_ms - 5_000));
    assert!(has_already_reviewed_sha_since(&reviews, "bob", "sha_v1", submitted_ms + 1_000));
    // Author explicitly re-requested 10s AFTER bob's review -> allowed to run again!
    assert!(!has_already_reviewed_sha_since(&reviews, "bob", "sha_v1", submitted_ms + 10_000));
}

#[test]
fn builds_authored_review_statuses_only_for_jjdr_requested_reviewers() {
    let plain_pr = sample_pull(
        "alice",
        &["formal_lead", "charlie"],
        "2026-12-01T11:30:00Z",
        "head999",
        Some("Normal PR body without jjdr marker".into()),
    );
    let reviews = vec![
        GhRestReview {
            id: 1,
            user: Some(GhRestUser {
                login: "bob".into(),
                name: None,
                avatar_url: None,
            }),
            state: "APPROVED".into(),
            body: None,
            commit_id: Some("head999".into()),
            submitted_at: Some("2026-12-01T11:40:00Z".into()),
        },
        GhRestReview {
            id: 2,
            user: Some(GhRestUser {
                login: "charlie".into(),
                name: None,
                avatar_url: None,
            }),
            state: "CHANGES_REQUESTED".into(),
            body: None,
            commit_id: Some("oldsha".into()),
            submitted_at: Some("2026-12-01T11:00:00Z".into()),
        },
        GhRestReview {
            id: 3,
            user: Some(GhRestUser {
                login: "formal_approver".into(),
                name: None,
                avatar_url: None,
            }),
            state: "APPROVED".into(),
            body: None,
            commit_id: Some("head999".into()),
            submitted_at: Some("2026-12-01T11:45:00Z".into()),
        },
    ];

    assert!(!has_jjdr_requested_reviewers(&plain_pr));
    let plain_entry = build_authored_review_entry("github.corp.com/org/app", &plain_pr, &reviews);
    assert!(plain_entry.assignments.is_empty());

    let marked_body = upsert_jjdr_review_marker(
        "PR body",
        &["bob".into(), "charlie".into()],
        "head999",
        1_700_000_000_000,
    );
    let marked_pr = sample_pull(
        "alice",
        &["formal_lead", "charlie"],
        "2026-12-01T11:30:00Z",
        "head999",
        Some(marked_body.clone()),
    );
    assert!(has_jjdr_requested_reviewers(&marked_pr));

    let entry = build_authored_review_entry("github.corp.com/org/app", &marked_pr, &reviews);
    assert_eq!(entry.assignments.len(), 2);
    assert_eq!(entry.assignments[0].reviewer_id, "bob");
    assert_eq!(entry.assignments[0].status, ReviewAssignmentStatus::Approved);
    assert_eq!(entry.assignments[1].reviewer_id, "charlie");
    assert_eq!(entry.assignments[1].status, ReviewAssignmentStatus::Requested);

    let removed_body = remove_reviewer_from_jjdr_marker(&marked_body, "charlie", 1_700_000_005_000);
    let after_remove_pr = sample_pull(
        "alice",
        &["formal_lead", "charlie"],
        "2026-12-01T11:35:00Z",
        "head999",
        Some(removed_body),
    );
    let after_entry = build_authored_review_entry("github.corp.com/org/app", &after_remove_pr, &reviews);
    assert_eq!(after_entry.assignments.len(), 1);
    assert_eq!(after_entry.assignments[0].reviewer_id, "bob");

    assert!(has_already_reviewed_sha(&reviews, "bob", "head999"));
    assert!(!has_already_reviewed_sha(&reviews, "charlie", "head999"));
}

#[test]
fn retains_jjdr_marked_reviewer_with_hint_when_absent_from_github_requested_reviewers() {
    let body = upsert_jjdr_review_marker("PR", &["ghost".into()], "head999", 1_700_000_000_000);
    let pr = sample_pull("alice", &["formal_only"], "2026-12-01T11:30:00Z", "head999", Some(body));
    let entry = build_authored_review_entry("github.corp.com/org/app", &pr, &[]);
    assert_eq!(entry.assignments.len(), 1);
    assert_eq!(entry.assignments[0].reviewer_id, "ghost");
    assert_eq!(entry.assignments[0].status, ReviewAssignmentStatus::Requested);
    assert!(
        entry.assignments[0]
            .detail
            .as_deref()
            .unwrap_or_default()
            .contains("GitHub 요청 목록에서 확인되지 않음"),
        "Expected informative tooltip detail when absent past 180s grace window"
    );
}

#[test]
fn recognizes_pending_draft_review_as_requested_in_progress() {
    let req_ms = parse_rfc3339_ms("2026-12-01T12:00:00Z").unwrap();
    let body = upsert_jjdr_review_marker("PR body", &["bob".into()], "head999", req_ms);
    let pr = sample_pull("alice", &[], "2026-12-01T12:05:00Z", "head999", Some(body));
    let reviews = vec![GhRestReview {
        id: 101,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        state: "PENDING".into(),
        body: None,
        commit_id: Some("head999".into()),
        submitted_at: None,
    }];

    let entry = build_authored_review_entry("github.corp.com/org/app", &pr, &reviews);
    assert_eq!(entry.assignments.len(), 1);
    assert_eq!(entry.assignments[0].reviewer_id, "bob");
    assert_eq!(entry.assignments[0].status, ReviewAssignmentStatus::Requested);
    assert_eq!(
        entry.assignments[0].detail.as_deref(),
        Some("Review draft in progress")
    );
}

#[test]
fn restores_outgoing_review_from_fallback_marker_when_pr_body_marker_stripped() {
    use std::collections::BTreeMap;
    use crate::store::team_settings::ReviewModelTier;
    use crate::team::marker::JjdrReviewMarker;

    let req_ms = Utc::now().timestamp_millis() - 30_000;
    let mut rts = BTreeMap::new();
    rts.insert("bob".into(), req_ms);
    let mut rtiers = BTreeMap::new();
    rtiers.insert("bob".into(), ReviewModelTier::High);
    let fallback = JjdrReviewMarker {
        v: 2,
        reviewers: vec!["bob".into()],
        sha: "head999".into(),
        ts: req_ms,
        reviewer_ts: rts,
        reviewer_tiers: rtiers,
        reviewer_sha: BTreeMap::new(),
        reviewer_force_ts: BTreeMap::new(),
    };

    // PR body had its hidden jjdr marker stripped by `gh pr edit --body`
    let pr = sample_pull(
        "alice",
        &["bob"],
        "2026-12-01T12:05:00Z",
        "head999",
        Some("Updated PR description without marker".into()),
    );
    let entry = build_authored_review_entry_with_fallback_marker(
        "github.corp.com/org/app",
        &pr,
        &[],
        &[],
        Some(&fallback),
    );
    assert_eq!(entry.assignments.len(), 1);
    assert_eq!(entry.assignments[0].reviewer_id, "bob");
    assert_eq!(entry.assignments[0].status, ReviewAssignmentStatus::Requested);
    assert_eq!(entry.assignments[0].requested_tier, Some(ReviewModelTier::High));
    assert_eq!(entry.assignments[0].requested_at_ms, req_ms);
    assert!(
        entry.assignments[0]
            .detail
            .as_deref()
            .unwrap_or_default()
            .contains("본문 마커 유실로 로컬 추적 메타 복원됨")
    );
}

#[test]
fn does_not_cancel_in_flight_job_when_reviewer_just_submitted_review_comment() {
    let open_pr = sample_pull("alice", &[], "2026-12-01T12:10:00Z", "sha_v2", None);
    let submitted_v2 = vec![GhRestReview {
        id: 1,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        state: "COMMENTED".into(),
        body: None,
        commit_id: Some("sha_v2".into()),
        submitted_at: Some("2026-12-01T12:09:50Z".into()),
    }];

    assert!(!should_cancel_dropped_incoming_review(
        Some(&open_pr),
        &submitted_v2,
        "bob",
        Some("sha_v2")
    ));

    let newer_pr = sample_pull("alice", &[], "2026-12-01T12:11:00Z", "sha_v3", None);
    assert!(!should_cancel_dropped_incoming_review(
        Some(&newer_pr),
        &submitted_v2,
        "bob",
        Some("sha_v2")
    ));

    assert!(should_cancel_dropped_incoming_review(
        Some(&open_pr),
        &[],
        "bob",
        Some("sha_v2")
    ));

    assert!(should_cancel_dropped_incoming_review(
        None,
        &submitted_v2,
        "bob",
        Some("sha_v2")
    ));
}

#[test]
fn propagates_per_reviewer_model_tiers_to_outgoing_and_incoming_payloads() {
    use std::collections::BTreeMap;
    use crate::store::team_settings::ReviewModelTier;
    use crate::team::marker::upsert_jjdr_review_marker_with_tiers;

    let enabled_ms = 1_700_000_000_000i64;
    let mut tiers = BTreeMap::new();
    tiers.insert("bob".into(), ReviewModelTier::High);
    tiers.insert("charlie".into(), ReviewModelTier::Low);

    let body = upsert_jjdr_review_marker_with_tiers(
        "PR description",
        &["bob".into(), "charlie".into()],
        Some(&tiers),
        "head999",
        enabled_ms + 5_000,
    );
    let pr = sample_pull(
        "alice",
        &["bob", "charlie"],
        "2026-12-01T12:00:00Z",
        "head999",
        Some(body),
    );

    let outgoing = build_authored_review_entry("github.corp.com/org/app", &pr, &[]);
    assert_eq!(outgoing.assignments.len(), 2);
    assert_eq!(outgoing.assignments[0].reviewer_id, "bob");
    assert_eq!(outgoing.assignments[0].requested_tier, Some(ReviewModelTier::High));
    assert_eq!(outgoing.assignments[1].reviewer_id, "charlie");
    assert_eq!(outgoing.assignments[1].requested_tier, Some(ReviewModelTier::Low));

    let bob_incoming = extract_incoming_request_for_me(
        "github.corp.com/org/app",
        &pr,
        "bob",
        enabled_ms + 10_000,
        Some(enabled_ms),
        false,
    )
    .expect("bob incoming");
    assert_eq!(bob_incoming.requested_tier, ReviewModelTier::High);

    let charlie_incoming = extract_incoming_request_for_me(
        "github.corp.com/org/app",
        &pr,
        "charlie",
        enabled_ms + 10_000,
        Some(enabled_ms),
        false,
    )
    .expect("charlie incoming");
    assert_eq!(charlie_incoming.requested_tier, ReviewModelTier::Low);
}

#[test]
fn issue_comment_keeps_commented_status_and_uses_created_at_until_explicit_rerequest() {
    use crate::team::github_api::GhRestIssueComment;

    let req_ms = parse_rfc3339_ms("2026-12-01T12:00:00Z").unwrap();
    let comment_created_ms = parse_rfc3339_ms("2026-12-01T12:05:00Z").unwrap();
    let body = upsert_jjdr_review_marker("PR body", &["bob".into()], "head999", req_ms);
    // PR updated_at is AFTER comment_created_at (e.g. another activity) and bob remains in requested_reviewers
    let pr = sample_pull(
        "alice",
        &["bob"],
        "2026-12-01T12:06:00Z",
        "head999",
        Some(body),
    );
    let comments = vec![GhRestIssueComment {
        id: 10,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        body: None,
        created_at: "2026-12-01T12:05:00Z".into(),
        updated_at: "2026-12-01T12:08:00Z".into(),
    }];

    let entry = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr,
        &[],
        &comments,
    );
    assert_eq!(entry.assignments.len(), 1);
    assert_eq!(entry.assignments[0].status, ReviewAssignmentStatus::Commented);
    // Timestamp uses created_at, not edited updated_at
    assert_eq!(entry.assignments[0].updated_ms, comment_created_ms);

    // When author explicitly re-requests bob after the comment, marker_ts advances -> returns to Requested
    let rereq_ms = parse_rfc3339_ms("2026-12-01T12:10:00Z").unwrap();
    let rereq_body = upsert_jjdr_review_marker("PR body", &["bob".into()], "head999", rereq_ms);
    let rereq_pr = sample_pull(
        "alice",
        &["bob"],
        "2026-12-01T12:10:00Z",
        "head999",
        Some(rereq_body),
    );
    let rereq_entry = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &rereq_pr,
        &[],
        &comments,
    );
    assert_eq!(rereq_entry.assignments[0].status, ReviewAssignmentStatus::Requested);
}

#[test]
fn recent_rerequest_promotes_previously_commented_reviewer_during_github_replica_lag() {
    let now_ms = Utc::now().timestamp_millis();
    let comment_ms = now_ms - 60_000;
    let rereq_ms = now_ms - 2_000;
    let comment_iso = chrono::DateTime::from_timestamp_millis(comment_ms)
        .unwrap()
        .to_rfc3339();
    let rereq_iso = chrono::DateTime::from_timestamp_millis(rereq_ms)
        .unwrap()
        .to_rfc3339();

    // Marker has fresh re-request timestamp, but GitHub's `/pulls` read-replica has NOT yet
    // propagated `bob` into `requested_reviewers`!
    let body = upsert_jjdr_review_marker("PR body", &["bob".into()], "head999", rereq_ms);
    let pr = sample_pull("alice", &[], &rereq_iso, "head999", Some(body));
    let reviews = vec![GhRestReview {
        id: 77,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        state: "COMMENTED".into(),
        body: None,
        commit_id: Some("head999".into()),
        submitted_at: Some(comment_iso),
    }];

    let entry = build_authored_review_entry("github.corp.com/org/app", &pr, &reviews);
    assert_eq!(entry.assignments.len(), 1);
    assert_eq!(
        entry.assignments[0].status,
        ReviewAssignmentStatus::Requested,
        "Fresh re-request within 90s lag window must override older Commented verdict"
    );
}

#[test]
fn changes_requested_then_rerequest_then_commented_review_transitions_to_commented() {
    let t1_changes = "2026-12-01T12:00:00Z";
    let t2_rereq = parse_rfc3339_ms("2026-12-01T12:10:00Z").unwrap();
    let t3_comment = "2026-12-01T12:15:00Z";
    let t3_comment_ms = parse_rfc3339_ms(t3_comment).unwrap();

    let body = upsert_jjdr_review_marker("PR body", &["bob".into()], "head999", t2_rereq);
    let pr = sample_pull("alice", &[], t3_comment, "head999", Some(body));
    let reviews = vec![
        GhRestReview {
            id: 1,
            user: Some(GhRestUser {
                login: "bob".into(),
                name: None,
                avatar_url: None,
            }),
            state: "CHANGES_REQUESTED".into(),
            body: None,
            commit_id: Some("head999".into()),
            submitted_at: Some(t1_changes.into()),
        },
        GhRestReview {
            id: 2,
            user: Some(GhRestUser {
                login: "bob".into(),
                name: None,
                avatar_url: None,
            }),
            state: "COMMENTED".into(),
            body: None,
            commit_id: Some("head999".into()),
            submitted_at: Some(t3_comment.into()),
        },
    ];

    let entry = build_authored_review_entry("github.corp.com/org/app", &pr, &reviews);
    assert_eq!(entry.request.requested_at_ms, t2_rereq);
    assert_eq!(entry.assignments.len(), 1);
    assert_eq!(entry.assignments[0].status, ReviewAssignmentStatus::Commented);
    assert_eq!(entry.assignments[0].updated_ms, t3_comment_ms);
    assert_eq!(entry.assignments[0].requested_at_ms, t2_rereq);
}

#[test]
fn changes_requested_then_rerequest_then_issue_comment_transitions_to_commented() {
    use crate::team::github_api::GhRestIssueComment;

    let t1_changes = "2026-12-01T12:00:00Z";
    let t2_rereq = parse_rfc3339_ms("2026-12-01T12:10:00Z").unwrap();
    let t3_comment = "2026-12-01T12:15:00Z";
    let t3_comment_ms = parse_rfc3339_ms(t3_comment).unwrap();

    let body = upsert_jjdr_review_marker("PR body", &["bob".into()], "head999", t2_rereq);
    // Reviewer stays in requested_reviewers when posting via `gh pr comment`
    let pr = sample_pull("alice", &["bob"], t3_comment, "head999", Some(body));
    let reviews = vec![GhRestReview {
        id: 1,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        state: "CHANGES_REQUESTED".into(),
        body: None,
        commit_id: Some("head999".into()),
        submitted_at: Some(t1_changes.into()),
    }];
    let comments = vec![GhRestIssueComment {
        id: 99,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        body: Some("LGTM after fixes".into()),
        created_at: t3_comment.into(),
        updated_at: t3_comment.into(),
    }];

    let entry = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr,
        &reviews,
        &comments,
    );
    assert_eq!(entry.assignments.len(), 1);
    assert_eq!(entry.assignments[0].status, ReviewAssignmentStatus::Commented);
    assert_eq!(entry.assignments[0].updated_ms, t3_comment_ms);
    assert_eq!(entry.assignments[0].requested_at_ms, t2_rereq);
}

#[test]
fn changes_requested_on_older_commit_then_commented_on_head_transitions_to_commented() {
    let t0_req = parse_rfc3339_ms("2026-12-01T11:50:00Z").unwrap();
    let t1_changes = "2026-12-01T12:00:00Z";
    let t3_comment = "2026-12-01T12:20:00Z";
    let t3_comment_ms = parse_rfc3339_ms(t3_comment).unwrap();

    let body = upsert_jjdr_review_marker("PR body", &["bob".into()], "old_sha", t0_req);
    let pr = sample_pull("alice", &[], t3_comment, "new_head_sha", Some(body));
    let reviews = vec![
        GhRestReview {
            id: 1,
            user: Some(GhRestUser {
                login: "bob".into(),
                name: None,
                avatar_url: None,
            }),
            state: "CHANGES_REQUESTED".into(),
            body: None,
            commit_id: Some("old_sha".into()),
            submitted_at: Some(t1_changes.into()),
        },
        GhRestReview {
            id: 2,
            user: Some(GhRestUser {
                login: "bob".into(),
                name: None,
                avatar_url: None,
            }),
            state: "COMMENTED".into(),
            body: None,
            commit_id: Some("new_head_sha".into()),
            submitted_at: Some(t3_comment.into()),
        },
    ];

    let entry = build_authored_review_entry("github.corp.com/org/app", &pr, &reviews);
    assert_eq!(entry.assignments.len(), 1);
    assert_eq!(entry.assignments[0].status, ReviewAssignmentStatus::Commented);
    assert_eq!(entry.assignments[0].updated_ms, t3_comment_ms);
}

#[test]
fn same_round_inline_comment_after_changes_requested_without_rerequest_keeps_changes_requested() {
    let t0_req = parse_rfc3339_ms("2026-12-01T11:50:00Z").unwrap();
    let t1_changes = "2026-12-01T12:00:00Z";
    let t1_reply = "2026-12-01T12:00:05Z";

    let body = upsert_jjdr_review_marker("PR body", &["bob".into()], "head999", t0_req);
    let pr = sample_pull("alice", &[], t1_reply, "head999", Some(body));
    let reviews = vec![
        GhRestReview {
            id: 1,
            user: Some(GhRestUser {
                login: "bob".into(),
                name: None,
                avatar_url: None,
            }),
            state: "CHANGES_REQUESTED".into(),
            body: None,
            commit_id: Some("head999".into()),
            submitted_at: Some(t1_changes.into()),
        },
        GhRestReview {
            id: 2,
            user: Some(GhRestUser {
                login: "bob".into(),
                name: None,
                avatar_url: None,
            }),
            state: "COMMENTED".into(),
            body: None,
            commit_id: Some("head999".into()),
            submitted_at: Some(t1_reply.into()),
        },
    ];

    let entry = build_authored_review_entry("github.corp.com/org/app", &pr, &reviews);
    assert_eq!(entry.assignments.len(), 1);
    assert_eq!(
        entry.assignments[0].status,
        ReviewAssignmentStatus::ChangesRequested
    );
}

#[test]
fn per_reviewer_effective_sha_gates_sticky_issue_comment_and_new_commit_push() {
    use crate::team::github_api::GhRestIssueComment;

    let t0_bob_req = parse_rfc3339_ms("2026-12-01T10:00:00Z").unwrap();
    let t1_bob_cmt = "2026-12-01T10:05:00Z";
    let t2_cutoff = parse_rfc3339_ms("2026-12-01T10:10:00Z").unwrap();
    let t3_carol_req = parse_rfc3339_ms("2026-12-01T10:20:00Z").unwrap();

    // 1. Bob requested on sha_v1, then Carol requested later on sha_v2 (marker global sha becomes sha_v2
    //    while bob's per-reviewer sha remains sha_v1).
    let body1 = upsert_jjdr_review_marker("PR body", &["bob".into()], "sha_v1", t0_bob_req);
    let body2 = upsert_jjdr_review_marker(&body1, &["carol".into()], "sha_v2", t3_carol_req);

    let pr = sample_pull(
        "alice",
        &["bob", "carol"],
        "2026-12-01T10:20:00Z",
        "sha_v2",
        Some(body2),
    );
    let comments = vec![GhRestIssueComment {
        id: 21,
        user: Some(GhRestUser {
            login: "bob".into(),
            name: None,
            avatar_url: None,
        }),
        body: Some("Reviewed sha_v1".into()),
        created_at: t1_bob_cmt.into(),
        updated_at: t1_bob_cmt.into(),
    }];

    // Outgoing: bob's sha_v1 issue comment must NOT stay sticky as Commented on sha_v2
    // while bob is still in requested_reviewers.
    let outgoing =
        build_authored_review_entry_with_comments("github.corp.com/org/app", &pr, &[], &comments);
    let bob_assign = outgoing
        .assignments
        .iter()
        .find(|a| a.reviewer_id == "bob")
        .expect("bob assignment");
    assert_eq!(bob_assign.status, ReviewAssignmentStatus::Requested);

    // Incoming: bob's effective_sha_for("bob") == sha_v1 != sha_v2, so new commit push after cutoff
    // qualifies bob for auto-review even though global marker.sha == sha_v2!
    let bob_incoming = extract_incoming_request_for_me(
        "github.corp.com/org/app",
        &pr,
        "bob",
        t3_carol_req + 5_000,
        Some(t2_cutoff),
        false,
    );
    assert!(
        bob_incoming.is_some(),
        "Expected bob to receive incoming auto-review for new commit sha_v2"
    );
}
