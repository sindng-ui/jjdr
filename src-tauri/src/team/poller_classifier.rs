use std::collections::HashMap;

use chrono::Utc;

use crate::team::baseline::BASELINE_CLOCK_SKEW_GRACE_MS;
use crate::team::github_api::{parse_rfc3339_ms, GhRestIssueComment, GhRestPull, GhRestReview};
use crate::team::marker::parse_jjdr_review_marker;
use crate::team::types::{
    make_github_request_id, normalize_github_id, ReviewAssignmentStatus, ReviewAssignmentView,
    ReviewRequestPayload, ReviewRequestWithAssignments,
};

/// Grace margin (ms) when comparing a new explicit re-request timestamp against a previously
/// submitted GitHub review timestamp on the same SHA.
pub const REREVIEW_SAME_SHA_GRACE_MS: i64 = 2_000;

/// Small clock-skew tolerance (ms) when comparing a newly submitted review/comment timestamp
/// against the author's local re-request marker timestamp.
const CLOCK_SKEW_GRACE_MS: i64 = 5_000;

struct ReviewerVerdictState {
    status: ReviewAssignmentStatus,
    ts: i64,
    detail: Option<String>,
    is_issue_comment: bool,
    commit_matches: bool,
}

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
pub fn build_authored_review_entry(
    repo_url: &str,
    pr: &GhRestPull,
    reviews: &[GhRestReview],
) -> ReviewRequestWithAssignments {
    build_authored_review_entry_with_comments(repo_url, pr, reviews, &[])
}

/// Extended classifier that also incorporates PR issue comments (`gh pr comment` path) and
/// guarantees every reviewer in the `jjdr` marker stays tracked even during GitHub API lag.
pub fn build_authored_review_entry_with_comments(
    repo_url: &str,
    pr: &GhRestPull,
    reviews: &[GhRestReview],
    issue_comments: &[GhRestIssueComment],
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
    let mut pr_requested_at_ms: i64 = 0;

    if let Some(marker) = jjdr_marker {
        pr_requested_at_ms = marker
            .reviewers
            .iter()
            .map(|r| marker.effective_ts_for(r))
            .max()
            .unwrap_or(marker.ts)
            .max(0);

        let mut latest_by_reviewer: HashMap<String, ReviewerVerdictState> = HashMap::new();

        // 1. Apply submitted GitHub PR reviews in chronological order (latest verdict wins per reviewer),
        //    restricted strictly to reviewers requested through `jjdr`.
        for rev in reviews {
            let Some(login) = rev.user.as_ref().and_then(|u| normalize_github_id(&u.login)) else {
                continue;
            };
            if login == author_id || !marker.includes_reviewer(&login) {
                continue;
            }
            let state_trimmed = rev.state.trim();
            let status = if state_trimmed.eq_ignore_ascii_case("APPROVED") {
                ReviewAssignmentStatus::Approved
            } else if state_trimmed.eq_ignore_ascii_case("CHANGES_REQUESTED") {
                ReviewAssignmentStatus::ChangesRequested
            } else if state_trimmed.eq_ignore_ascii_case("COMMENTED") {
                ReviewAssignmentStatus::Commented
            } else if state_trimmed.eq_ignore_ascii_case("DISMISSED") {
                ReviewAssignmentStatus::Dismissed
            } else {
                continue;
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
            let marker_ts = marker.effective_ts_for(&login);
            match latest_by_reviewer.get(&login) {
                Some(prev) => {
                    if prev.ts > ts {
                        // Older review never overrides a newer verdict
                    } else if status == ReviewAssignmentStatus::Commented
                        && matches!(
                            prev.status,
                            ReviewAssignmentStatus::Approved
                                | ReviewAssignmentStatus::ChangesRequested
                        )
                    {
                        // Allow a newer COMMENTED review to supersede a prior-round or older-commit
                        // formal verdict so re-requested reviews never stay stuck on stale Changes/Approved.
                        let prev_is_prior_round = (marker_ts > 0
                            && prev.ts < marker_ts
                            && ts >= marker_ts.saturating_sub(CLOCK_SKEW_GRACE_MS))
                            || (!prev.commit_matches && commit_matches);
                        if ts > prev.ts && prev_is_prior_round {
                            latest_by_reviewer.insert(
                                login,
                                ReviewerVerdictState {
                                    status,
                                    ts,
                                    detail,
                                    is_issue_comment: false,
                                    commit_matches,
                                },
                            );
                        }
                    } else {
                        latest_by_reviewer.insert(
                            login,
                            ReviewerVerdictState {
                                status,
                                ts,
                                detail,
                                is_issue_comment: false,
                                commit_matches,
                            },
                        );
                    }
                }
                None => {
                    latest_by_reviewer.insert(
                        login,
                        ReviewerVerdictState {
                            status,
                            ts,
                            detail,
                            is_issue_comment: false,
                            commit_matches,
                        },
                    );
                }
            }
        }

        // 1b. Also incorporate PR issue comments (`gh pr comment` path) from `jjdr` reviewers
        //     so comments posted via issue-comments API are never missed by the author.
        //     Use `created_at` first so comment edits/reactions never bump the timestamp and re-alert.
        for cmt in issue_comments {
            let Some(login) = cmt.user.as_ref().and_then(|u| normalize_github_id(&u.login)) else {
                continue;
            };
            if login == author_id || !marker.includes_reviewer(&login) {
                continue;
            }
            let raw_ts = if !cmt.created_at.trim().is_empty() {
                cmt.created_at.as_str()
            } else {
                cmt.updated_at.as_str()
            };
            let ts = parse_rfc3339_ms(raw_ts).unwrap_or(updated_ms);
            let marker_ts = marker.effective_ts_for(&login);
            match latest_by_reviewer.get(&login) {
                Some(prev) => {
                    if prev.ts >= ts {
                        continue;
                    }
                    if matches!(
                        prev.status,
                        ReviewAssignmentStatus::Approved | ReviewAssignmentStatus::ChangesRequested
                    ) {
                        let prev_is_prior_round = (marker_ts > 0
                            && prev.ts < marker_ts
                            && ts >= marker_ts.saturating_sub(CLOCK_SKEW_GRACE_MS))
                            || !prev.commit_matches;
                        if prev_is_prior_round {
                            latest_by_reviewer.insert(
                                login,
                                ReviewerVerdictState {
                                    status: ReviewAssignmentStatus::Commented,
                                    ts,
                                    detail: Some("PR comment posted".to_string()),
                                    is_issue_comment: true,
                                    commit_matches: true,
                                },
                            );
                        }
                    } else {
                        latest_by_reviewer.insert(
                            login,
                            ReviewerVerdictState {
                                status: ReviewAssignmentStatus::Commented,
                                ts,
                                detail: Some("PR comment posted".to_string()),
                                is_issue_comment: true,
                                commit_matches: true,
                            },
                        );
                    }
                }
                None => {
                    latest_by_reviewer.insert(
                        login,
                        ReviewerVerdictState {
                            status: ReviewAssignmentStatus::Commented,
                            ts,
                            detail: Some("PR comment posted".to_string()),
                            is_issue_comment: true,
                            commit_matches: true,
                        },
                    );
                }
            }
        }

        // 2. Any currently pending `requested_reviewers` that were requested via `jjdr`
        //    override older verdicts back to `Requested` (e.g. re-requested after pushing fixes),
        //    EXCEPT when:
        //    - the PR snapshot is stale relative to a newer submitted review (`prev.ts > updated_ms`), OR
        //    - the verdict came from an issue comment (`gh pr comment` leaves the reviewer in
        //      `requested_reviewers` on GitHub) posted at/after the latest `jjdr` request on this SHA.
        for req_user in &pr.requested_reviewers {
            let Some(login) = normalize_github_id(&req_user.login) else {
                continue;
            };
            if login == author_id || !marker.includes_reviewer(&login) {
                continue;
            }
            let marker_ts = marker.effective_ts_for(&login);
            if let Some(prev) = latest_by_reviewer.get(&login) {
                let stale_pr_snapshot = matches!(
                    prev.status,
                    ReviewAssignmentStatus::Approved
                        | ReviewAssignmentStatus::ChangesRequested
                        | ReviewAssignmentStatus::Commented
                ) && prev.ts > updated_ms
                    && (marker_ts == 0 || prev.ts >= marker_ts);
                let sticky_issue_comment = prev.is_issue_comment
                    && marker_ts > 0
                    && prev.ts >= marker_ts
                    && (marker.sha.is_empty() || marker.sha.eq_ignore_ascii_case(&pr.head.sha));
                if stale_pr_snapshot || sticky_issue_comment {
                    continue;
                }
            }
            let req_ts = if marker_ts > 0 {
                marker_ts.max(updated_ms)
            } else {
                updated_ms
            };
            latest_by_reviewer.insert(
                login,
                ReviewerVerdictState {
                    status: ReviewAssignmentStatus::Requested,
                    ts: req_ts,
                    detail: None,
                    is_issue_comment: false,
                    commit_matches: true,
                },
            );
        }

        // 3. Fallback: keep recently-requested reviewers (within 90s of marker timestamp) even if
        //    GitHub's `requested_reviewers` or `/reviews` briefly lagged behind `PATCH /pulls/{n}`,
        //    including re-requests after an older `Commented`/`Approved`/`ChangesRequested` verdict
        //    when `marker_ts > prev.ts`, while still omitting older manually unrequested reviewers.
        let now_ms = Utc::now().timestamp_millis();
        for raw_rev in &marker.reviewers {
            let Some(login) = normalize_github_id(raw_rev) else {
                continue;
            };
            if login == author_id {
                continue;
            }
            let marker_ts = marker.effective_ts_for(&login);
            if marker_ts <= 0 || now_ms.saturating_sub(marker_ts) > 90_000 {
                continue;
            }
            let should_promote = match latest_by_reviewer.get(&login) {
                None => true,
                Some(prev) => {
                    prev.status != ReviewAssignmentStatus::Requested && marker_ts > prev.ts
                }
            };
            if should_promote {
                latest_by_reviewer.insert(
                    login,
                    ReviewerVerdictState {
                        status: ReviewAssignmentStatus::Requested,
                        ts: marker_ts,
                        detail: None,
                        is_issue_comment: false,
                        commit_matches: true,
                    },
                );
            }
        }

        assignments = latest_by_reviewer
            .into_iter()
            .map(|(reviewer_id, state)| {
                let requested_tier = marker.explicit_tier_for(&reviewer_id);
                let requested_at_ms = marker.effective_ts_for(&reviewer_id).max(0);
                ReviewAssignmentView {
                    request_id: request_id.clone(),
                    reviewer_id,
                    status: state.status,
                    detail: state.detail,
                    updated_ms: state.ts,
                    requested_at_ms,
                    requested_tier,
                }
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
        requested_at_ms: pr_requested_at_ms,
        requested_tier: crate::store::team_settings::ReviewModelTier::Medium,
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
    latest_substantive_review_ts_for_sha(reviews, my_github_id, head_sha).is_some()
}

/// Pure check: returns true if `me` already submitted a substantive review on `head_sha`
/// AND there is no strictly newer explicit `jjdr` re-request (`requested_at_ms`) after that review.
///
/// When the author explicitly re-requests the reviewer on the exact same SHA via `jjdr`,
/// GitHub puts `me` back in `requested_reviewers` and `requested_at_ms` advances past the
/// prior review's `submitted_at`, allowing the explicit re-request to proceed.
pub fn has_already_reviewed_sha_since(
    reviews: &[GhRestReview],
    my_github_id: &str,
    head_sha: &str,
    requested_at_ms: i64,
) -> bool {
    let Some(latest_submitted_opt) =
        latest_substantive_review_ts_for_sha(reviews, my_github_id, head_sha)
    else {
        return false;
    };
    if requested_at_ms > 0 {
        if let Some(submitted_ms) = latest_submitted_opt {
            if requested_at_ms > submitted_ms + REREVIEW_SAME_SHA_GRACE_MS {
                return false;
            }
        }
    }
    true
}

/// Returns `Some(latest_submitted_ms_opt)` if `my_github_id` submitted at least one substantive
/// review (`APPROVED | CHANGES_REQUESTED | COMMENTED`) on `head_sha`.
fn latest_substantive_review_ts_for_sha(
    reviews: &[GhRestReview],
    my_github_id: &str,
    head_sha: &str,
) -> Option<Option<i64>> {
    let my_norm = normalize_github_id(my_github_id)?;
    let mut found = false;
    let mut latest_ts: Option<i64> = None;

    for r in reviews {
        let same_user = r
            .user
            .as_ref()
            .and_then(|u| normalize_github_id(&u.login))
            .as_deref()
            == Some(my_norm.as_str());
        let same_sha = r
            .commit_id
            .as_deref()
            .map(|c| c.eq_ignore_ascii_case(head_sha))
            .unwrap_or(false);
        let substantive = matches!(
            r.state.trim().to_ascii_uppercase().as_str(),
            "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED"
        );
        if same_user && same_sha && substantive {
            found = true;
            if let Some(ts) = r.submitted_at.as_deref().and_then(parse_rfc3339_ms) {
                latest_ts = Some(match latest_ts {
                    Some(prev) => prev.max(ts),
                    None => ts,
                });
            }
        }
    }

    found.then_some(latest_ts)
}

/// Pure check: decide whether a PR that disappeared from `requested_reviewers` should cancel
/// a local in-flight auto-review job.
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
/// 3. The reviewer's effective request timestamp occurred at/after `enabled_since_ms` (with minor
///    cross-PC clock-skew tolerance via GitHub server `updated_ms`) or a new commit was pushed
///    after enable on an already-marked PR, and was not captured in the pre-enable baseline snapshot.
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
    let effective_ts = marker.effective_ts_for(my_github_id);

    if let Some(cutoff_ms) = enabled_since_ms {
        let fresh_explicit_request = effective_ts > cutoff_ms + BASELINE_CLOCK_SKEW_GRACE_MS
            || (effective_ts >= cutoff_ms - BASELINE_CLOCK_SKEW_GRACE_MS
                && updated_ms > cutoff_ms + BASELINE_CLOCK_SKEW_GRACE_MS);
        if is_baseline_skipped && !fresh_explicit_request {
            return None;
        }
        let is_fresh_marker = effective_ts >= cutoff_ms
            || (effective_ts >= cutoff_ms - BASELINE_CLOCK_SKEW_GRACE_MS
                && updated_ms >= cutoff_ms);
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
    let requested_tier = marker.effective_tier_for(my_github_id);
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
        requested_at_ms: effective_ts.max(0),
        requested_tier,
    })
}

#[cfg(test)]
#[path = "poller_classifier_tests.rs"]
mod tests;
