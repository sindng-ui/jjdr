use crate::team::duplicate_guard::partition_reviewers_for_request;
use crate::team::github_api::{
    parse_rfc3339_ms, GhRestBranchRef, GhRestIssueComment, GhRestPull, GhRestReview, GhRestUser,
};
use crate::team::marker::{parse_jjdr_review_marker, upsert_jjdr_review_marker, JjdrReviewMarker};
use crate::team::poller_authored::has_formal_review_still_in_requested;
use crate::team::poller_classifier::{
    build_authored_review_entry_with_comments, build_authored_review_entry_with_fallback_marker_at,
};
use crate::team::types::ReviewAssignmentStatus;

fn mk_pull(
    author: &str,
    requested: &[&str],
    updated_at: &str,
    head_sha: &str,
    body: Option<String>,
) -> GhRestPull {
    GhRestPull {
        number: 108,
        html_url: "https://github.corp.com/org/app/pull/108".into(),
        title: "Harden outgoing review status".into(),
        body,
        state: "open".into(),
        draft: false,
        created_at: "2026-12-22T09:00:00Z".into(),
        updated_at: updated_at.into(),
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
            ref_name: "feat/review-status".into(),
            sha: head_sha.into(),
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

fn mk_review(
    id: u64,
    login: &str,
    state: &str,
    commit_id: Option<&str>,
    submitted_at: &str,
    body: Option<&str>,
) -> GhRestReview {
    GhRestReview {
        id,
        user: Some(GhRestUser {
            login: login.into(),
            name: None,
            avatar_url: None,
        }),
        state: state.into(),
        body: body.map(str::to_string),
        commit_id: commit_id.map(str::to_string),
        submitted_at: Some(submitted_at.into()),
    }
}

fn mk_issue_comment(
    id: u64,
    login: &str,
    created_at: &str,
    body: &str,
) -> GhRestIssueComment {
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

#[test]
fn s1_s2_s3_inline_commented_review_stays_commented_until_push_or_rerequest() {
    let t_req = parse_rfc3339_ms("2026-12-22T10:00:00Z").unwrap();
    let body = upsert_jjdr_review_marker("PR summary", &["bob".into()], "sha_v1", t_req);

    // S1: Reviewer posts inline diff comment / single comment / GHE COMMENT review;
    // GitHub keeps bob in `requested_reviewers` and PR updated_at advances after footer edit.
    let pr_v1 = mk_pull("alice", &["bob"], "2026-12-22T10:05:03Z", "sha_v1", Some(body.clone()));
    let reviews = vec![mk_review(
        1,
        "bob",
        "COMMENTED",
        Some("sha_v1"),
        "2026-12-22T10:05:00Z",
        Some(""),
    )];
    let entry_v1 = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_v1,
        &reviews,
        &[],
    );
    assert_eq!(entry_v1.assignments.len(), 1);
    assert_eq!(entry_v1.assignments[0].status, ReviewAssignmentStatus::Commented);

    // S2: Author pushes new commit `sha_v2` without clicking Re-req -> reverts to Requested.
    let pr_v2 = mk_pull("alice", &["bob"], "2026-12-22T10:15:00Z", "sha_v2", Some(body));
    let entry_v2 = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_v2,
        &reviews,
        &[],
    );
    assert_eq!(entry_v2.assignments[0].status, ReviewAssignmentStatus::Requested);

    // S3: Author explicitly clicks jjdr Re-req on the same `sha_v1` -> marker_ts advances -> Requested.
    let t_rereq = parse_rfc3339_ms("2026-12-22T10:20:00Z").unwrap();
    let rereq_body = upsert_jjdr_review_marker("PR summary", &["bob".into()], "sha_v1", t_rereq);
    let pr_rereq = mk_pull(
        "alice",
        &["bob"],
        "2026-12-22T10:20:00Z",
        "sha_v1",
        Some(rereq_body),
    );
    let entry_rereq = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_rereq,
        &reviews,
        &[],
    );
    assert_eq!(entry_rereq.assignments[0].status, ReviewAssignmentStatus::Requested);
}

#[test]
fn s4_s5_s6_tagged_issue_comment_after_push_matches_duplicate_guard_and_survives_short_reply() {
    let t_req = parse_rfc3339_ms("2026-12-22T10:00:00Z").unwrap();
    // Marker recorded `sha_v1`, then author pushed `sha_v2` without clicking Re-req.
    let body = upsert_jjdr_review_marker("PR summary", &["bob".into()], "sha_v1", t_req);
    let marker = parse_jjdr_review_marker(&body).unwrap();

    let cmt_v2 = mk_issue_comment(
        501,
        "bob",
        "2026-12-22T10:25:00Z",
        "Looks great!\n<!-- jjdr:review-meta -->\n<!-- jjdr:review-sha sha_v2 -->",
    );
    let pr_v2 = mk_pull("alice", &["bob"], "2026-12-22T10:25:02Z", "sha_v2", Some(body.clone()));

    // S4: Classifier recognizes `<!-- jjdr:review-sha sha_v2 -->` as Commented even though
    // `marker.effective_sha_for("bob")` is still `sha_v1` and bob remains in `requested_reviewers`.
    let entry_v2 = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_v2,
        &[],
        std::slice::from_ref(&cmt_v2),
    );
    assert_eq!(entry_v2.assignments[0].status, ReviewAssignmentStatus::Commented);

    // Cross-consistency with `duplicate_guard`: both agree bob already reviewed `sha_v2`.
    let dup = partition_reviewers_for_request(
        &["bob".into()],
        "sha_v2",
        Some(&marker),
        None,
        &[],
        std::slice::from_ref(&cmt_v2),
    );
    assert!(dup.allowed.is_empty());
    assert_eq!(dup.skipped_already_reviewed, vec!["bob"]);

    // S5: Bob leaves an untagged short follow-up reply 1 minute later -> still Commented!
    let cmt_followup = mk_issue_comment(502, "bob", "2026-12-22T10:26:00Z", "추가 확인 완료!");
    let pr_v2_reply = mk_pull(
        "alice",
        &["bob"],
        "2026-12-22T10:26:00Z",
        "sha_v2",
        Some(body.clone()),
    );
    let entry_reply = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_v2_reply,
        &[],
        &[cmt_v2.clone(), cmt_followup.clone()],
    );
    assert_eq!(entry_reply.assignments[0].status, ReviewAssignmentStatus::Commented);

    // S6: Author pushes `sha_v3` -> `sha_v2` tag no longer matches `sha_v3` -> reverts to Requested.
    let pr_v3 = mk_pull("alice", &["bob"], "2026-12-22T10:35:00Z", "sha_v3", Some(body.clone()));
    let entry_v3 = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_v3,
        &[],
        &[cmt_v2, cmt_followup],
    );
    assert_eq!(entry_v3.assignments[0].status, ReviewAssignmentStatus::Requested);

    // Explicitly tagged old-SHA comment (`sha_v1`) must NEVER stay sticky on `sha_v2`.
    let cmt_old_v1 = mk_issue_comment(
        503,
        "bob",
        "2026-12-22T10:05:00Z",
        "Old review\n<!-- jjdr:review-sha sha_v1 -->",
    );
    let entry_old_tag = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_v2,
        &[],
        &[cmt_old_v1],
    );
    assert_eq!(entry_old_tag.assignments[0].status, ReviewAssignmentStatus::Requested);
}

#[test]
fn s8_s9_same_second_formal_verdict_lag_vs_manual_github_web_rerequest() {
    let t_req = parse_rfc3339_ms("2026-12-22T12:00:00Z").unwrap();
    let body = upsert_jjdr_review_marker("PR summary", &["bob".into()], "sha_v1", t_req);

    // S8: Formal APPROVED submitted at 12:05:00Z; stale `/pulls` snapshot has exact same-second
    // `updated_at = 12:05:00Z` and still includes bob in `requested_reviewers`.
    let pr_same_sec = mk_pull("alice", &["bob"], "2026-12-22T12:05:00Z", "sha_v1", Some(body.clone()));
    let approved = vec![mk_review(
        10,
        "bob",
        "APPROVED",
        Some("sha_v1"),
        "2026-12-22T12:05:00Z",
        Some("LGTM"),
    )];
    let entry_lag = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_same_sec,
        &approved,
        &[],
    );
    assert_eq!(entry_lag.assignments[0].status, ReviewAssignmentStatus::Approved);

    let changes = vec![mk_review(
        11,
        "bob",
        "CHANGES_REQUESTED",
        Some("sha_v1"),
        "2026-12-22T12:05:00Z",
        Some("Please fix null check"),
    )];
    let entry_changes_lag = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_same_sec,
        &changes,
        &[],
    );
    assert_eq!(
        entry_changes_lag.assignments[0].status,
        ReviewAssignmentStatus::ChangesRequested
    );

    // S9: Author later clicks GitHub Web manual Re-request (pr.updated_at advances strictly past
    // submitted_at without bumping jjdr marker_ts) -> MUST transition back to Requested.
    let pr_manual_rereq = mk_pull("alice", &["bob"], "2026-12-22T12:06:00Z", "sha_v1", Some(body));
    let entry_web_rereq = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_manual_rereq,
        &approved,
        &[],
    );
    assert_eq!(entry_web_rereq.assignments[0].status, ReviewAssignmentStatus::Requested);
}

#[test]
fn s10_s11_s12_prior_round_pre_request_dismissed_legacy_and_clock_skew_boundaries() {
    // S10: CHANGES_REQUESTED -> jjdr Re-req -> COMMENTED review while bob remains in requested_reviewers
    let t_rereq = parse_rfc3339_ms("2026-12-22T11:10:00Z").unwrap();
    let body_rereq = upsert_jjdr_review_marker("PR", &["bob".into()], "sha_v1", t_rereq);
    let pr_s10 = mk_pull("alice", &["bob"], "2026-12-22T11:15:02Z", "sha_v1", Some(body_rereq));
    let revs_s10 = vec![
        mk_review(1, "bob", "CHANGES_REQUESTED", Some("sha_v1"), "2026-12-22T11:00:00Z", None),
        mk_review(2, "bob", "COMMENTED", Some("sha_v1"), "2026-12-22T11:15:00Z", Some("Looks fixed")),
    ];
    let entry_s10 = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_s10,
        &revs_s10,
        &[],
    );
    assert_eq!(entry_s10.assignments[0].status, ReviewAssignmentStatus::Commented);

    // S11: Pre-jjdr manual COMMENTED review BEFORE first jjdr request -> MUST be Requested
    let t_first_req = parse_rfc3339_ms("2026-12-22T10:10:00Z").unwrap();
    let body_s11 = upsert_jjdr_review_marker("PR", &["bob".into()], "sha_v1", t_first_req);
    let pr_s11 = mk_pull("alice", &["bob"], "2026-12-22T10:10:00Z", "sha_v1", Some(body_s11));
    let revs_s11 = vec![mk_review(
        3,
        "bob",
        "COMMENTED",
        Some("sha_v1"),
        "2026-12-22T10:00:00Z",
        Some("Early manual note"),
    )];
    let entry_s11 = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_s11,
        &revs_s11,
        &[],
    );
    assert_eq!(entry_s11.assignments[0].status, ReviewAssignmentStatus::Requested);

    // S12: APPROVED then DISMISSED with bob re-added to requested_reviewers -> Requested
    let t_s12 = parse_rfc3339_ms("2026-12-22T10:00:00Z").unwrap();
    let body_s12 = upsert_jjdr_review_marker("PR", &["bob".into()], "sha_v1", t_s12);
    let pr_s12 = mk_pull("alice", &["bob"], "2026-12-22T10:20:00Z", "sha_v1", Some(body_s12));
    let revs_s12 = vec![
        mk_review(4, "bob", "APPROVED", Some("sha_v1"), "2026-12-22T10:05:00Z", None),
        mk_review(5, "bob", "DISMISSED", Some("sha_v1"), "2026-12-22T10:15:00Z", None),
    ];
    let entry_s12 = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_s12,
        &revs_s12,
        &[],
    );
    assert_eq!(entry_s12.assignments[0].status, ReviewAssignmentStatus::Requested);

    // Legacy/corrupted marker with ts == 0 still recognizes issue comment on matching head_sha
    let legacy_zero_body =
        "PR\n\n<!-- jjdr:auto-review {\"v\":1,\"reviewers\":[\"bob\"],\"sha\":\"sha_v1\",\"ts\":0} -->";
    let pr_zero = mk_pull(
        "alice",
        &["bob"],
        "2026-12-22T10:06:00Z",
        "sha_v1",
        Some(legacy_zero_body.into()),
    );
    let cmt_zero = mk_issue_comment(6, "bob", "2026-12-22T10:05:00Z", "LGTM");
    let entry_zero = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_zero,
        &[],
        &[cmt_zero],
    );
    assert_eq!(entry_zero.assignments[0].status, ReviewAssignmentStatus::Commented);

    // Step 3 clock-skew boundary: review timestamp 2s before marker_ts (within 5s grace) must NOT
    // be demoted back to Requested during the 180s lag grace window.
    let req_ms = parse_rfc3339_ms("2026-12-22T14:00:02Z").unwrap();
    let body_skew = upsert_jjdr_review_marker("PR", &["bob".into()], "sha_v1", req_ms);
    let pr_skew = mk_pull("alice", &[], "2026-12-22T14:00:02Z", "sha_v1", Some(body_skew));
    let rev_skew = vec![mk_review(
        7,
        "bob",
        "COMMENTED",
        Some("sha_v1"),
        "2026-12-22T14:00:00Z",
        Some("Fast review"),
    )];
    let entry_skew = build_authored_review_entry_with_fallback_marker_at(
        "github.corp.com/org/app",
        &pr_skew,
        &rev_skew,
        &[],
        None,
        req_ms + 10_000,
    );
    assert_eq!(entry_skew.assignments[0].status, ReviewAssignmentStatus::Commented);
}

#[test]
fn old_sha_tagged_issue_comment_does_not_clobber_changes_requested_after_new_push() {
    let t_req = parse_rfc3339_ms("2026-12-22T10:00:00Z").unwrap();
    let body = upsert_jjdr_review_marker("PR", &["bob".into()], "sha_v1", t_req);
    let pr_v2 = mk_pull("alice", &[], "2026-12-22T10:20:00Z", "sha_v2", Some(body));
    let reviews = vec![mk_review(
        20,
        "bob",
        "CHANGES_REQUESTED",
        Some("sha_v1"),
        "2026-12-22T10:05:00Z",
        Some("Need fix"),
    )];
    let old_cmt = mk_issue_comment(
        21,
        "bob",
        "2026-12-22T10:05:30Z",
        "Extra note\n<!-- jjdr:review-sha sha_v1 -->",
    );
    let entry = build_authored_review_entry_with_comments(
        "github.corp.com/org/app",
        &pr_v2,
        &reviews,
        &[old_cmt],
    );
    assert_eq!(entry.assignments[0].status, ReviewAssignmentStatus::ChangesRequested);
}

#[test]
fn detects_lagging_formal_review_still_in_requested_without_false_positives() {
    let t_req = parse_rfc3339_ms("2026-12-22T12:00:00Z").unwrap();
    let marker = JjdrReviewMarker {
        v: 2,
        reviewers: vec!["bob".into()],
        sha: "sha_v1".into(),
        ts: t_req,
        reviewer_ts: std::collections::BTreeMap::new(),
        reviewer_tiers: std::collections::BTreeMap::new(),
        reviewer_sha: std::collections::BTreeMap::new(),
        reviewer_force_ts: std::collections::BTreeMap::new(),
    };

    // 1. APPROVED at same second as pr.updated_at while still in requested_reviewers -> TRUE
    let pr_lag = mk_pull("alice", &["bob"], "2026-12-22T12:05:00Z", "sha_v1", None);
    let approved = vec![mk_review(
        1,
        "bob",
        "APPROVED",
        Some("sha_v1"),
        "2026-12-22T12:05:00Z",
        None,
    )];
    assert!(has_formal_review_still_in_requested(&pr_lag, &marker, &approved));

    // 2. Manual GitHub Web re-request later (pr.updated_at > submitted_at) -> FALSE
    let pr_web_rereq = mk_pull("alice", &["bob"], "2026-12-22T12:06:00Z", "sha_v1", None);
    assert!(!has_formal_review_still_in_requested(&pr_web_rereq, &marker, &approved));

    // 3. COMMENTED review (intentionally does not trigger extra fetch_pr_detail) -> FALSE
    let commented = vec![mk_review(
        2,
        "bob",
        "COMMENTED",
        Some("sha_v1"),
        "2026-12-22T12:05:00Z",
        None,
    )];
    assert!(!has_formal_review_still_in_requested(&pr_lag, &marker, &commented));

    // 4. Older commit SHA -> FALSE
    let old_sha_approved = vec![mk_review(
        3,
        "bob",
        "APPROVED",
        Some("old_sha"),
        "2026-12-22T12:05:00Z",
        None,
    )];
    assert!(!has_formal_review_still_in_requested(&pr_lag, &marker, &old_sha_approved));

    // 5. Non-marker reviewer -> FALSE
    let pr_other = mk_pull("alice", &["charlie"], "2026-12-22T12:05:00Z", "sha_v1", None);
    let charlie_approved = vec![mk_review(
        4,
        "charlie",
        "APPROVED",
        Some("sha_v1"),
        "2026-12-22T12:05:00Z",
        None,
    )];
    assert!(!has_formal_review_still_in_requested(&pr_other, &marker, &charlie_approved));

    // 6. APPROVED superseded by same-second DISMISSED -> FALSE (latest non-PENDING is DISMISSED)
    let dismissed_same_sec = vec![
        mk_review(5, "bob", "APPROVED", Some("sha_v1"), "2026-12-22T12:05:00Z", None),
        mk_review(6, "bob", "DISMISSED", Some("sha_v1"), "2026-12-22T12:05:00Z", None),
    ];
    assert!(!has_formal_review_still_in_requested(&pr_lag, &marker, &dismissed_same_sec));
}
