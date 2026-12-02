use std::collections::HashMap;

use chrono::Utc;

use crate::team::baseline::BASELINE_CLOCK_SKEW_GRACE_MS;
use crate::team::github_api::{parse_rfc3339_ms, GhRestPull, GhRestReview};
use crate::team::marker::parse_jjdr_review_marker;
use crate::team::types::{
    make_github_request_id, normalize_github_id, ReviewAssignmentStatus, ReviewAssignmentView,
    ReviewRequestPayload, ReviewRequestWithAssignments,
};

/// Returns true if the PR body carries a hidden `<!-- jjdr:auto-review {...} -->` marker
/// with at least one reviewer requested through `jjdr`.
pub fn has_jjdr_requested_reviewers(pr: &GhRestPull) -> bool {
    pr.body
        .as_deref()
        .and_then(parse_jjdr_review_marker)
        .map(|m| !m.reviewers.is_empty())
        .unwrap_or(false)
}

/// Pure classifier: convert a GitHub REST Pull + its reviews into a `ReviewRequestWithAssignments`
/// for the author's Outgoing Reviews dashboard & card status bar.
///
/// Only reviewers explicitly requested through `jjdr` (recorded in the hidden
/// `<!-- jjdr:auto-review {...} -->` PR body marker) are included in `assignments`,
/// filtering out CODEOWNERS / regular GitHub PR reviewers.
pub fn build_authored_review_entry(
    repo_url: &str,
    pr: &GhRestPull,
    reviews: &[GhRestReview],
) -> ReviewRequestWithAssignments {
    let created_ms = parse_rfc3339_ms(&pr.created_at).unwrap_or_else(|| Utc::now().timestamp_millis());
    let updated_ms = parse_rfc3339_ms(&pr.updated_at).unwrap_or(created_ms);
    let author_id = pr
        .user
        .as_ref()
        .and_then(|u| normalize_github_id(&u.login))
        .unwrap_or_default();
    let request_id = make_github_request_id(repo_url, pr.number, &pr.head.sha);

    let jjdr_marker = pr
        .body
        .as_deref()
        .and_then(parse_jjdr_review_marker)
        .filter(|m| !m.reviewers.is_empty());

    let mut assignments: Vec<ReviewAssignmentView> = Vec::new();

    if let Some(marker) = jjdr_marker {
        let mut latest_by_reviewer: HashMap<String, (ReviewAssignmentStatus, i64, Option<String>)> =
            HashMap::new();

        // 1. Apply submitted GitHub reviews in chronological order (latest verdict wins per reviewer),
        //    restricted strictly to reviewers requested through `jjdr`.
        for rev in reviews {
            let Some(login) = rev.user.as_ref().and_then(|u| normalize_github_id(&u.login)) else {
                continue;
            };
            if login == author_id || !marker.includes_reviewer(&login) {
                continue;
            }
            let status = match rev.state.trim().to_ascii_uppercase().as_str() {
                "APPROVED" => ReviewAssignmentStatus::Approved,
                "CHANGES_REQUESTED" => ReviewAssignmentStatus::ChangesRequested,
                "COMMENTED" => ReviewAssignmentStatus::Commented,
                "DISMISSED" => ReviewAssignmentStatus::Dismissed,
                _ => continue,
            };
            let ts = rev
                .submitted_at
                .as_deref()
                .and_then(parse_rfc3339_ms)
                .unwrap_or(updated_ms);
            let commit_matches = rev
                .commit_id
                .as_deref()
                .map(|c| c.eq_ignore_ascii_case(&pr.head.sha))
                .unwrap_or(true);
            let detail = if commit_matches {
                None
            } else {
                Some("Reviewed older commit".to_string())
            };
            match latest_by_reviewer.get(&login) {
                Some((_, prev_ts, _)) if *prev_ts > ts => {}
                _ => {
                    latest_by_reviewer.insert(login, (status, ts, detail));
                }
            }
        }

        // 2. Any currently pending `requested_reviewers` that were requested via `jjdr`
        //    override older verdicts back to `Requested` (e.g. re-requested after pushing fixes).
        for req_user in &pr.requested_reviewers {
            let Some(login) = normalize_github_id(&req_user.login) else {
                continue;
            };
            if login == author_id || !marker.includes_reviewer(&login) {
                continue;
            }
            latest_by_reviewer.insert(login, (ReviewAssignmentStatus::Requested, updated_ms, None));
        }

        assignments = latest_by_reviewer
            .into_iter()
            .map(|(reviewer_id, (status, ts, detail))| ReviewAssignmentView {
                request_id: request_id.clone(),
                reviewer_id,
                status,
                detail,
                updated_ms: ts,
            })
            .collect();
        assignments.sort_by(|a, b| a.reviewer_id.cmp(&b.reviewer_id));
    }

    let request = ReviewRequestPayload {
        request_id,
        repo_url: repo_url.to_string(),
        pr_number: pr.number,
        pr_url: pr.html_url.clone(),
        pr_title: pr.title.clone(),
        base_branch: pr.base.ref_name.clone(),
        head_branch: pr.head.ref_name.clone(),
        head_sha: pr.head.sha.clone(),
        author_id,
        created_ms,
        updated_ms,
        is_draft: pr.draft,
        labels: pr.labels.iter().map(|l| l.name.clone()).collect(),
        is_rereview: false,
        review_round: 1,
        previous_reviewed_sha: None,
    };

    ReviewRequestWithAssignments {
        request,
        assignments,
    }
}

/// Pure check: returns true if `me` already submitted a non-dismissed review on `head_sha`.
pub fn has_already_reviewed_sha(
    reviews: &[GhRestReview],
    my_github_id: &str,
    head_sha: &str,
) -> bool {
    reviews.iter().any(|r| {
        let same_user = r
            .user
            .as_ref()
            .and_then(|u| normalize_github_id(&u.login))
            .as_deref()
            == Some(my_github_id);
        let same_sha = r
            .commit_id
            .as_deref()
            .map(|c| c.eq_ignore_ascii_case(head_sha))
            .unwrap_or(false);
        let substantive = matches!(
            r.state.trim().to_ascii_uppercase().as_str(),
            "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED"
        );
        same_user && same_sha && substantive
    })
}

/// Pure check: decide whether a PR that disappeared from `requested_reviewers` should cancel
/// a local in-flight auto-review job.
///
/// Returns `false` when the PR is still open and `my_github_id` has already submitted a
/// substantive review on either the PR's current `head.sha` or the previously tracked `head_sha`
/// — because GitHub automatically removes a reviewer from `requested_reviewers` the moment
/// they submit a review comment/approval.
pub fn should_cancel_dropped_incoming_review(
    open_pr: Option<&GhRestPull>,
    reviews: &[GhRestReview],
    my_github_id: &str,
    tracked_head_sha: Option<&str>,
) -> bool {
    let Some(pr) = open_pr else {
        return true;
    };
    if !pr.state.eq_ignore_ascii_case("open") {
        return true;
    }
    if has_already_reviewed_sha(reviews, my_github_id, &pr.head.sha) {
        return false;
    }
    if let Some(prev_sha) = tracked_head_sha.filter(|s| !s.is_empty()) {
        if has_already_reviewed_sha(reviews, my_github_id, prev_sha) {
            return false;
        }
    }
    true
}

/// Pure check: extract incoming `ReviewRequestPayload` if and only if:
/// 1. `pr` is open, authored by someone else, and currently requests `my_github_id` on GitHub.
/// 2. `pr.body` carries a hidden `<!-- jjdr:auto-review {...} -->` marker that includes `my_github_id`
///    (guaranteeing manual GitHub Web review requests never trigger automated AI reviews).
/// 3. The request occurred at/after `enabled_since_ms` (or a new commit was pushed after enable on
///    an already-marked PR) and was not captured in the pre-enable baseline snapshot.
pub fn extract_incoming_request_for_me(
    repo_url: &str,
    pr: &GhRestPull,
    my_github_id: &str,
    now_ms: i64,
    enabled_since_ms: Option<i64>,
    is_baseline_skipped: bool,
) -> Option<ReviewRequestPayload> {
    if !pr.state.eq_ignore_ascii_case("open") || pr.number == 0 || pr.head.sha.trim().is_empty() {
        return None;
    }
    let author_id = pr
        .user
        .as_ref()
        .and_then(|u| normalize_github_id(&u.login))
        .unwrap_or_default();
    if author_id == my_github_id {
        return None;
    }

    let requested_me = pr.requested_reviewers.iter().any(|u| {
        normalize_github_id(&u.login).as_deref() == Some(my_github_id)
    });
    if !requested_me {
        return None;
    }

    // Only PRs explicitly requested via `jjdr` (hidden HTML comment marker) qualify for auto-review.
    let marker = pr.body.as_deref().and_then(parse_jjdr_review_marker)?;
    if !marker.includes_reviewer(my_github_id) {
        return None;
    }

    let created_ms = parse_rfc3339_ms(&pr.created_at).unwrap_or(now_ms);
    let updated_ms = parse_rfc3339_ms(&pr.updated_at).unwrap_or(created_ms);

    if let Some(cutoff_ms) = enabled_since_ms {
        let fresh_explicit_request = marker.ts > cutoff_ms + BASELINE_CLOCK_SKEW_GRACE_MS;
        if is_baseline_skipped && !fresh_explicit_request {
            return None;
        }
        let is_fresh_marker = marker.ts >= cutoff_ms;
        let is_new_commit_after_enable = !marker.sha.is_empty()
            && !marker.sha.eq_ignore_ascii_case(&pr.head.sha)
            && updated_ms >= cutoff_ms;
        if !is_fresh_marker && !is_new_commit_after_enable {
            return None;
        }
    } else if is_baseline_skipped {
        return None;
    }

    let request_id = make_github_request_id(repo_url, pr.number, &pr.head.sha);
    Some(ReviewRequestPayload {
        request_id,
        repo_url: repo_url.to_string(),
        pr_number: pr.number,
        pr_url: pr.html_url.clone(),
        pr_title: pr.title.clone(),
        base_branch: pr.base.ref_name.clone(),
        head_branch: pr.head.ref_name.clone(),
        head_sha: pr.head.sha.clone(),
        author_id,
        created_ms,
        updated_ms,
        is_draft: pr.draft,
        labels: pr.labels.iter().map(|l| l.name.clone()).collect(),
        is_rereview: false,
        review_round: 1,
        previous_reviewed_sha: None,
    })
}

#[cfg(test)]
mod tests {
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
        let manual_pr = sample_pull("alice", &["bob"], "2026-12-01T12:00:30Z", "head999", Some("Plain PR".into()));
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &manual_pr, "bob", now_ms, Some(enabled_ms), false).is_none());

        // 2. PR with jjdr marker only for bob, while charlie was added on GitHub Web -> bob OK, charlie REJECTED
        let post_body = upsert_jjdr_review_marker("Summary", &["bob".into()], "head999", enabled_ms + 10_000);
        let post_pr = sample_pull("alice", &["bob", "charlie"], "2026-12-01T12:00:10Z", "head999", Some(post_body));
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &post_pr, "bob", now_ms, Some(enabled_ms), false).is_some());
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &post_pr, "charlie", now_ms, Some(enabled_ms), false).is_none());

        // 3. Pre-enable jjdr PR (ts < enabled_ms, same SHA), even if commented later -> REJECTED
        let pre_body = upsert_jjdr_review_marker("Old PR", &["bob".into()], "head999", enabled_ms - 60_000);
        let pre_pr = sample_pull("alice", &["bob"], "2026-12-01T12:00:45Z", "head999", Some(pre_body.clone()));
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &pre_pr, "bob", now_ms, Some(enabled_ms), false).is_none());
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &pre_pr, "bob", now_ms, Some(enabled_ms), true).is_none());

        // 4. 2nd review round: author pushes new commit `head_v2` after enable -> ACCEPTED
        let round2_pr = sample_pull("alice", &["bob"], "2026-12-01T12:00:45Z", "head_v2", Some(pre_body));
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &round2_pr, "bob", now_ms, Some(enabled_ms), false).is_some());

        // 5. PR was in baseline (requested on GitHub Web before enable) then explicitly requested via jjdr after enable -> ACCEPTED
        let retro_body = upsert_jjdr_review_marker("Created earlier", &["bob".into()], "head999", enabled_ms + 30_000);
        let retro_pr = sample_pull("alice", &["bob"], "2026-12-01T12:00:30Z", "head999", Some(retro_body));
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &retro_pr, "bob", now_ms, Some(enabled_ms), true).is_some());
    }

    #[test]
    fn builds_authored_review_statuses_only_for_jjdr_requested_reviewers() {
        // Regular PR without jjdr marker: even if GitHub formal reviewers & reviews exist, assignments must be empty.
        let plain_pr = sample_pull(
            "alice",
            &["formal_lead", "charlie"],
            "2026-12-01T11:30:00Z",
            "head999",
            Some("Normal PR body without jjdr marker".into()),
        );
        let reviews = vec![
            GhRestReview {
                user: Some(GhRestUser {
                    login: "bob".into(),
                    name: None,
                    avatar_url: None,
                }),
                state: "APPROVED".into(),
                commit_id: Some("head999".into()),
                submitted_at: Some("2026-12-01T11:40:00Z".into()),
            },
            GhRestReview {
                user: Some(GhRestUser {
                    login: "charlie".into(),
                    name: None,
                    avatar_url: None,
                }),
                state: "CHANGES_REQUESTED".into(),
                commit_id: Some("oldsha".into()),
                submitted_at: Some("2026-12-01T11:00:00Z".into()),
            },
            GhRestReview {
                user: Some(GhRestUser {
                    login: "formal_approver".into(),
                    name: None,
                    avatar_url: None,
                }),
                state: "APPROVED".into(),
                commit_id: Some("head999".into()),
                submitted_at: Some("2026-12-01T11:45:00Z".into()),
            },
        ];

        assert!(!has_jjdr_requested_reviewers(&plain_pr));
        let plain_entry = build_authored_review_entry("github.corp.com/org/app", &plain_pr, &reviews);
        assert!(plain_entry.assignments.is_empty());

        // PR with jjdr marker requesting only `bob` and `charlie` (while `formal_lead` & `formal_approver` are non-jjdr).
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

        // Removing `charlie` from jjdr marker removes them from chips even if still listed on GitHub.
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
    fn omits_jjdr_marked_reviewer_who_was_unrequested_without_submitting_review() {
        let body = upsert_jjdr_review_marker("PR", &["ghost".into()], "head999", 1_700_000_000_000);
        let pr = sample_pull("alice", &["formal_only"], "2026-12-01T11:30:00Z", "head999", Some(body));
        let entry = build_authored_review_entry("github.corp.com/org/app", &pr, &[]);
        assert!(entry.assignments.is_empty());
    }

    #[test]
    fn does_not_cancel_in_flight_job_when_reviewer_just_submitted_review_comment() {
        let open_pr = sample_pull("alice", &[], "2026-12-01T12:10:00Z", "sha_v2", None);
        let submitted_v2 = vec![GhRestReview {
            user: Some(GhRestUser {
                login: "bob".into(),
                name: None,
                avatar_url: None,
            }),
            state: "COMMENTED".into(),
            commit_id: Some("sha_v2".into()),
            submitted_at: Some("2026-12-01T12:09:50Z".into()),
        }];

        // 1. Bob submitted COMMENTED review on current SHA -> GitHub removed bob from requested_reviewers -> MUST NOT cancel
        assert!(!should_cancel_dropped_incoming_review(
            Some(&open_pr),
            &submitted_v2,
            "bob",
            Some("sha_v2")
        ));

        // 2. Author pushed sha_v3 right after bob reviewed sha_v2 -> tracked SHA still protects bob's review
        let newer_pr = sample_pull("alice", &[], "2026-12-01T12:11:00Z", "sha_v3", None);
        assert!(!should_cancel_dropped_incoming_review(
            Some(&newer_pr),
            &submitted_v2,
            "bob",
            Some("sha_v2")
        ));

        // 3. Author genuinely unrequested bob without any review submitted on sha_v2 -> SHOULD cancel
        assert!(should_cancel_dropped_incoming_review(
            Some(&open_pr),
            &[],
            "bob",
            Some("sha_v2")
        ));

        // 4. PR closed/merged (not in open pulls) -> SHOULD cancel (handled with report safety net in lifecycle)
        assert!(should_cancel_dropped_incoming_review(
            None,
            &submitted_v2,
            "bob",
            Some("sha_v2")
        ));
    }
}
