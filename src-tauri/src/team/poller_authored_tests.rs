use super::*;
use crate::store::team_settings::ReviewModelTier;
use crate::team::github_api::{GhRestBranchRef, GhRestUser};
use crate::team::types::{ReviewAssignmentStatus, ReviewAssignmentView, ReviewRequestPayload};

fn mk_comment(id: u64, login: &str, created_at: &str, body: &str) -> GhRestIssueComment {
    GhRestIssueComment {
        id,
        user: Some(GhRestUser {
            login: login.into(),
            name: None,
            avatar_url: None,
        }),
        body: Some(body.into()),
        created_at: created_at.into(),
        updated_at: created_at.into(),
    }
}

fn mk_pr(author: &str, requested: &[&str]) -> GhRestPull {
    GhRestPull {
        number: 42,
        html_url: "https://github.corp.com/org/app/pull/42".into(),
        title: "Test PR".into(),
        body: None,
        state: "open".into(),
        draft: false,
        created_at: "2026-12-01T10:00:00Z".into(),
        updated_at: "2026-12-01T10:05:00Z".into(),
        user: Some(GhRestUser {
            login: author.into(),
            name: None,
            avatar_url: None,
        }),
        base: GhRestBranchRef::default(),
        head: GhRestBranchRef::default(),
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

fn mk_entry(repo: &str, pr_number: u64, reviewer: &str) -> ReviewRequestWithAssignments {
    let req_id = format!("gh:{}#{}@abc123", repo, pr_number);
    ReviewRequestWithAssignments {
        request: ReviewRequestPayload {
            request_id: req_id.clone(),
            repo_url: repo.into(),
            pr_number,
            pr_url: format!("https://{}/pull/{}", repo, pr_number),
            pr_title: format!("PR #{}", pr_number),
            base_branch: "main".into(),
            head_branch: "feat/x".into(),
            head_sha: "abc123".into(),
            author_id: "alice".into(),
            created_ms: 1000,
            updated_ms: 2000,
            is_draft: false,
            labels: vec![],
            is_rereview: false,
            review_round: 1,
            previous_reviewed_sha: None,
            requested_at_ms: 2000,
            requested_tier: ReviewModelTier::Medium,
            force_rerequest: false,
        },
        assignments: vec![ReviewAssignmentView {
            request_id: req_id,
            reviewer_id: reviewer.into(),
            status: ReviewAssignmentStatus::Requested,
            detail: None,
            updated_ms: 2000,
            requested_at_ms: 2000,
            requested_tier: Some(ReviewModelTier::Medium),
        }],
    }
}

#[test]
fn merges_issue_comments_by_id_deduplicating_and_updating_in_place() {
    let base = vec![
        mk_comment(1, "bob", "2026-12-01T10:00:00Z", "first"),
        mk_comment(2, "bob", "2026-12-01T10:05:00Z", "second"),
    ];
    let extra = vec![
        mk_comment(2, "bob", "2026-12-01T10:05:00Z", "second edited"),
        mk_comment(3, "charlie", "2026-12-01T10:10:00Z", "third"),
    ];
    let merged = merge_issue_comments_by_id(base, extra);
    assert_eq!(merged.len(), 3);
    assert_eq!(merged[0].id, 1);
    assert_eq!(merged[1].body.as_deref(), Some("second edited"));
    assert_eq!(merged[2].id, 3);
}

#[test]
fn detects_unconfirmed_marker_reviewer_across_all_github_surfaces() {
    let marker = JjdrReviewMarker {
        v: 2,
        reviewers: vec!["bob".into(), "charlie".into()],
        sha: "abc".into(),
        ts: 1000,
        reviewer_ts: std::collections::BTreeMap::new(),
        reviewer_tiers: std::collections::BTreeMap::new(),
        reviewer_sha: std::collections::BTreeMap::new(),
        reviewer_force_ts: std::collections::BTreeMap::new(),
    };
    let pr_only_bob = mk_pr("alice", &["bob"]);
    assert!(has_unconfirmed_marker_reviewer(&pr_only_bob, &marker, &[], &[]));

    let comments = vec![mk_comment(10, "charlie", "2026-12-01T10:06:00Z", "LGTM")];
    assert!(!has_unconfirmed_marker_reviewer(
        &pr_only_bob,
        &marker,
        &[],
        &comments
    ));
}

#[test]
fn merges_concurrent_optimistic_upserts_and_cancellations_by_generation() {
    let mut next = vec![
        mk_entry("github.corp.com/org/app", 10, "bob"),
        mk_entry("github.corp.com/org/app", 20, "bob"),
    ];
    let mut optimistic = HashMap::new();
    // Older mutation (gen <= 5) MUST NOT override fresh poll result
    optimistic.insert(
        ("github.corp.com/org/app".into(), 10),
        (4u64, Some(mk_entry("github.corp.com/org/app", 10, "stale"))),
    );
    // Newer optimistic request (gen > 5) MUST be preserved
    optimistic.insert(
        ("github.corp.com/org/app".into(), 30),
        (6u64, Some(mk_entry("github.corp.com/org/app", 30, "charlie"))),
    );
    // Newer optimistic cancellation (gen > 5, None) MUST remove PR #20
    optimistic.insert(("github.corp.com/org/app".into(), 20), (7u64, None));

    merge_concurrent_optimistic_authored(&mut next, &optimistic, 5);
    assert_eq!(next.len(), 2);
    let pr10 = next.iter().find(|e| e.request.pr_number == 10).unwrap();
    assert_eq!(pr10.assignments[0].reviewer_id, "bob");
    assert!(next.iter().all(|e| e.request.pr_number != 20));
    let pr30 = next.iter().find(|e| e.request.pr_number == 30).unwrap();
    assert_eq!(pr30.assignments[0].reviewer_id, "charlie");
}

#[test]
fn fetches_issue_comments_in_bg_only_while_a_reviewer_is_still_requested() {
    let marker = JjdrReviewMarker {
        v: 2,
        reviewers: vec!["bob".into()],
        sha: "abc".into(),
        ts: 1000,
        reviewer_ts: std::collections::BTreeMap::new(),
        reviewer_tiers: std::collections::BTreeMap::new(),
        reviewer_sha: std::collections::BTreeMap::new(),
        reviewer_force_ts: std::collections::BTreeMap::new(),
    };
    let pr_req = mk_pr("alice", &["bob"]);
    let entry_req = mk_entry("github.corp.com/org/app", 42, "bob");
    assert!(should_fetch_issue_comments_in_bg(&pr_req, Some(&marker), Some(&entry_req)));

    let mut entry_done = entry_req.clone();
    entry_done.assignments[0].status = ReviewAssignmentStatus::Commented;
    let pr_none_req = mk_pr("alice", &[]);
    assert!(!should_fetch_issue_comments_in_bg(
        &pr_none_req,
        Some(&marker),
        Some(&entry_done)
    ));
    // Still fetches if no previous snapshot exists yet
    assert!(should_fetch_issue_comments_in_bg(&pr_none_req, Some(&marker), None));
}

#[test]
fn detects_per_pr_snapshot_change_by_sha_or_updated_at() {
    let mut pr = mk_pr("alice", &["bob"]);
    pr.head.sha = "abc123".into();
    pr.updated_at = "2026-12-21T10:00:00Z".into();

    let mut prev = mk_entry("github.corp.com/org/app", 42, "bob");
    prev.request.head_sha = "abc123".into();
    prev.request.updated_ms = parse_rfc3339_ms("2026-12-21T10:00:00Z").unwrap();

    // Missing prior snapshot -> changed
    assert!(is_outgoing_pr_snapshot_changed(&pr, None));
    // Identical SHA and updated_at -> unchanged (skips sub-resource fan-out on unrelated repo PR edits)
    assert!(!is_outgoing_pr_snapshot_changed(&pr, Some(&prev)));

    // Newer updated_at -> changed
    let mut pr_newer = pr.clone();
    pr_newer.updated_at = "2026-12-21T10:05:00Z".into();
    assert!(is_outgoing_pr_snapshot_changed(&pr_newer, Some(&prev)));

    // Different head SHA -> changed
    let mut pr_sha = pr.clone();
    pr_sha.head.sha = "def456".into();
    assert!(is_outgoing_pr_snapshot_changed(&pr_sha, Some(&prev)));

    // Reviewer removed from `requested_reviewers` (e.g. just submitted review) even when
    // `pr.updated_at` is behind an optimistic `prev.request.updated_ms` -> MUST detect change!
    let mut prev_ahead = prev.clone();
    prev_ahead.request.updated_ms += 10_000;
    let mut pr_submitted = pr.clone();
    pr_submitted.requested_reviewers.clear();
    assert!(is_outgoing_pr_snapshot_changed(&pr_submitted, Some(&prev_ahead)));

    // New reviewer added to `requested_reviewers` while `updated_ms` is unchanged -> changed!
    let mut pr_added = pr.clone();
    pr_added.requested_reviewers.push(GhRestUser {
        login: "charlie".into(),
        name: None,
        avatar_url: None,
    });
    assert!(is_outgoing_pr_snapshot_changed(&pr_added, Some(&prev_ahead)));
}
