use std::collections::HashMap;

use chrono::Utc;

use crate::team::baseline::BASELINE_CLOCK_SKEW_GRACE_MS;
use crate::team::comment_footer::extract_reviewed_sha_from_comment;
use crate::team::github_api::{parse_rfc3339_ms, GhRestIssueComment, GhRestPull, GhRestReview};
use crate::team::marker::{parse_jjdr_review_marker, JjdrReviewMarker};
use crate::team::poller_authored_helpers::FORMAL_VERDICT_FOOTER_EDIT_GRACE_MS;
use crate::team::types::{
    make_github_request_id, normalize_github_id, ReviewAssignmentStatus, ReviewAssignmentView,
    ReviewRequestPayload, ReviewRequestWithAssignments,
};

/// Grace margin (ms) when comparing a new explicit re-request timestamp against a previously
/// submitted GitHub review timestamp on the same SHA.
pub const REREVIEW_SAME_SHA_GRACE_MS: i64 = 2_000;

/// Grace window (ms) after a `jjdr` request/re-request during which GitHub read-replica lag
/// on `requested_reviewers` is treated as a normal pending request without warnings.
pub const AUTHORED_REQUEST_LAG_GRACE_MS: i64 = 180_000;

/// Small clock-skew tolerance (ms) when comparing a newly submitted review/comment timestamp
/// against the author's local re-request marker timestamp.
const CLOCK_SKEW_GRACE_MS: i64 = 5_000;

/// Tolerance (ms) for recognizing a fresh untagged issue comment posted right around `pr.updated_at`
/// after a new commit push without clicking Re-req (avoids wiping live replies back to Requested
/// while still reverting older pre-push comments on subsequent pushes).
const UNTAGGED_COMMENT_PR_SYNC_GRACE_MS: i64 = 15_000;

const FALLBACK_MARKER_DETAIL: &str =
    "본문 마커 유실로 로컬 추적 메타 복원됨 · Re-req 시 마커 자동 재부착";
const UNCONFIRMED_GH_REQUEST_DETAIL: &str =
    "GitHub 요청 목록에서 확인되지 않음 · 필요 시 Re-req 또는 ×로 정리";
const NEW_COMMIT_PUSHED_DETAIL: &str = "새 커밋 push 감지 · 재리뷰 대기 중";

struct ReviewerVerdictState {
    status: ReviewAssignmentStatus,
    ts: i64,
    /// Original timestamp of the governing formal verdict (`APPROVED`/`CHANGES_REQUESTED`) so
    /// subsequent follow-up comments can advance display `ts` without breaking S9 Web re-request detection.
    verdict_ts: i64,
    detail: Option<String>,
    is_issue_comment: bool,
    is_pending_draft: bool,
    commit_matches: bool,
    /// True when GitHub `commit_id` or `<!-- jjdr:review-sha -->` explicitly matched `pr.head.sha`
    /// (as opposed to an omitted/empty commit SHA defaulting `commit_matches = true`).
    commit_explicitly_matched: bool,
    /// Monotonic per-round proof (`ts >= marker_ts - 5s`) that this reviewer posted at least one
    /// non-dismissed review or `<!-- jjdr:review-sha <pr.head.sha> -->` comment for `pr.head.sha`.
    has_head_sha_evidence: bool,
    /// Override for `requested_at_ms` when reverting to `Requested` after a new commit push so
    /// elapsed/stale calculations anchor to the push rather than a stale prior request timestamp.
    requested_at_override_ms: Option<i64>,
}

impl ReviewerVerdictState {
    fn new(
        status: ReviewAssignmentStatus,
        ts: i64,
        detail: Option<String>,
        is_issue_comment: bool,
        is_pending_draft: bool,
        commit_matches: bool,
        commit_explicitly_matched: bool,
        has_head_sha_evidence: bool,
    ) -> Self {
        Self {
            status,
            ts,
            verdict_ts: ts,
            detail,
            is_issue_comment,
            is_pending_draft,
            commit_matches,
            commit_explicitly_matched,
            has_head_sha_evidence,
            requested_at_override_ms: None,
        }
    }

    fn requested(ts: i64, detail: Option<String>, override_ms: Option<i64>) -> Self {
        Self {
            requested_at_override_ms: override_ms,
            ..Self::new(
                ReviewAssignmentStatus::Requested,
                ts,
                detail,
                false,
                false,
                true,
                false,
                false,
            )
        }
    }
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
    build_authored_review_entry_with_fallback_marker(repo_url, pr, reviews, issue_comments, None)
}

/// Full classifier supporting local `AuthoredPrTracker` fallback markers when a PR body's hidden
/// HTML marker is stripped/overwritten (e.g. `gh pr edit --body` or GitHub Web edit), recognizing
/// `PENDING` draft reviews, and guaranteeing active `jjdr`-requested reviewers never vanish.
pub fn build_authored_review_entry_with_fallback_marker(
    repo_url: &str,
    pr: &GhRestPull,
    reviews: &[GhRestReview],
    issue_comments: &[GhRestIssueComment],
    fallback_marker: Option<&JjdrReviewMarker>,
) -> ReviewRequestWithAssignments {
    build_authored_review_entry_with_fallback_marker_at(
        repo_url,
        pr,
        reviews,
        issue_comments,
        fallback_marker,
        Utc::now().timestamp_millis(),
    )
}

/// Clock-aligned variant accepting GitHub-server-aligned `now_server_ms` so local clock skew
/// never prematurely triggers the 180s unconfirmed-request warning.
pub fn build_authored_review_entry_with_fallback_marker_at(
    repo_url: &str,
    pr: &GhRestPull,
    reviews: &[GhRestReview],
    issue_comments: &[GhRestIssueComment],
    fallback_marker: Option<&JjdrReviewMarker>,
    now_server_ms: i64,
) -> ReviewRequestWithAssignments {
    build_authored_review_entry_with_marker_override_at(
        repo_url,
        pr,
        reviews,
        issue_comments,
        None,
        fallback_marker,
        now_server_ms,
    )
}

/// Full classifier supporting an explicit `effective_marker_override` (e.g. a body marker merged
/// with fresher local tracker timestamps during GitHub `/pulls` read-replica lag).
pub fn build_authored_review_entry_with_marker_override_at(
    repo_url: &str,
    pr: &GhRestPull,
    reviews: &[GhRestReview],
    issue_comments: &[GhRestIssueComment],
    effective_marker_override: Option<&JjdrReviewMarker>,
    fallback_marker: Option<&JjdrReviewMarker>,
    now_server_ms: i64,
) -> ReviewRequestWithAssignments {
    let created_ms = parse_rfc3339_ms(&pr.created_at).unwrap_or_else(|| Utc::now().timestamp_millis());
    let updated_ms = parse_rfc3339_ms(&pr.updated_at).unwrap_or(created_ms);
    let author_id = pr
        .user
        .as_ref()
        .and_then(|u| normalize_github_id(&u.login))
        .unwrap_or_default();
    let request_id = make_github_request_id(repo_url, pr.number, &pr.head.sha);

    let (jjdr_marker, used_fallback_marker) = if let Some(override_m) =
        effective_marker_override.filter(|m| !m.reviewers.is_empty())
    {
        (Some(override_m.clone()), false)
    } else {
        let body_marker = pr
            .body
            .as_deref()
            .and_then(parse_jjdr_review_marker)
            .filter(|m| !m.reviewers.is_empty());
        match body_marker {
            Some(m) => (Some(m), false),
            None => (
                fallback_marker
                    .filter(|m| !m.reviewers.is_empty())
                    .cloned(),
                true,
            ),
        }
    };

    let mut assignments: Vec<ReviewAssignmentView> = Vec::new();
    let mut pr_requested_at_ms: i64 = 0;
    let mut has_unrequested_new_commit = false;

    if let Some(marker) = jjdr_marker {
        pr_requested_at_ms = marker
            .reviewers
            .iter()
            .map(|r| marker.effective_ts_for(r))
            .max()
            .unwrap_or(marker.ts)
            .max(0);

        let head_sha_trim = pr.head.sha.trim();
        let mut latest_by_reviewer: HashMap<String, ReviewerVerdictState> = HashMap::new();

        // 1. Apply GitHub PR reviews in chronological order (latest verdict wins per reviewer),
        //    restricted strictly to reviewers requested through `jjdr`.
        for rev in reviews {
            let Some(login) = rev.user.as_ref().and_then(|u| normalize_github_id(&u.login)) else {
                continue;
            };
            if login == author_id || !marker.includes_reviewer(&login) {
                continue;
            }
            let state_trimmed = rev.state.trim();
            let is_pending_draft = state_trimmed.eq_ignore_ascii_case("PENDING");
            let status = if state_trimmed.eq_ignore_ascii_case("APPROVED") {
                ReviewAssignmentStatus::Approved
            } else if state_trimmed.eq_ignore_ascii_case("CHANGES_REQUESTED") {
                ReviewAssignmentStatus::ChangesRequested
            } else if state_trimmed.eq_ignore_ascii_case("COMMENTED") {
                ReviewAssignmentStatus::Commented
            } else if state_trimmed.eq_ignore_ascii_case("DISMISSED") {
                ReviewAssignmentStatus::Dismissed
            } else if is_pending_draft {
                ReviewAssignmentStatus::Requested
            } else {
                continue;
            };
            let marker_ts = marker.effective_ts_for(&login);
            let ts = rev
                .submitted_at
                .as_deref()
                .and_then(parse_rfc3339_ms)
                .unwrap_or_else(|| {
                    if is_pending_draft && marker_ts > 0 {
                        marker_ts.max(updated_ms)
                    } else {
                        created_ms
                    }
                });
            let tagged_sha = rev
                .body
                .as_deref()
                .and_then(extract_reviewed_sha_from_comment);
            let raw_commit = rev
                .commit_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(tagged_sha.as_deref());
            let after_marker =
                marker_ts == 0 || ts >= marker_ts.saturating_sub(CLOCK_SKEW_GRACE_MS);
            let commit_explicitly_matched = !head_sha_trim.is_empty()
                && raw_commit.is_some_and(|c| c.eq_ignore_ascii_case(head_sha_trim));
            // When GitHub omits `commit_id` (e.g. force-pushed orphaned review), only treat it as
            // matching the current head if it arrived in the current request round (`after_marker`).
            let commit_matches = raw_commit
                .map(|c| c.eq_ignore_ascii_case(head_sha_trim))
                .unwrap_or(after_marker);
            let this_head_evidence = !is_pending_draft
                && status != ReviewAssignmentStatus::Dismissed
                && commit_explicitly_matched
                && after_marker;
            let detail = if is_pending_draft {
                Some("Review draft in progress".to_string())
            } else if commit_matches {
                None
            } else {
                Some("Reviewed older commit".to_string())
            };
            match latest_by_reviewer.get_mut(&login) {
                Some(prev) => {
                    if is_pending_draft {
                        // A pending draft review should never clobber an already submitted
                        // same-round verdict; only apply if previous entry was older/prior-round.
                        let supersedes_prior = prev.is_pending_draft
                            || (marker_ts > 0 && prev.ts < marker_ts)
                            || (!prev.commit_matches && commit_matches);
                        if supersedes_prior {
                            *prev = ReviewerVerdictState::new(
                                status, ts, detail, false, true, commit_matches,
                                commit_explicitly_matched, false,
                            );
                        }
                    } else if prev.is_pending_draft {
                        // Any submitted verdict supersedes a pending draft review
                        *prev = ReviewerVerdictState::new(
                            status, ts, detail, false, false, commit_matches,
                            commit_explicitly_matched, this_head_evidence,
                        );
                    } else if prev.ts > ts {
                        // Older review never overrides a newer verdict, but preserve current-round head SHA proof
                        if this_head_evidence && prev.status != ReviewAssignmentStatus::Dismissed {
                            prev.has_head_sha_evidence = true;
                        }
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
                            *prev = ReviewerVerdictState::new(
                                status, ts, detail, false, false, commit_matches,
                                commit_explicitly_matched, this_head_evidence,
                            );
                        } else {
                            // Keep same-round Approved/ChangesRequested verdict intact while
                            // advancing display/notifier `ts` to the latest follow-up comment.
                            if ts > prev.ts {
                                prev.ts = ts;
                            }
                            if this_head_evidence {
                                prev.has_head_sha_evidence = true;
                            }
                        }
                    } else {
                        let carried_head_evidence = if status == ReviewAssignmentStatus::Dismissed
                            || prev.status == ReviewAssignmentStatus::Dismissed
                        {
                            false
                        } else {
                            prev.has_head_sha_evidence
                        };
                        *prev = ReviewerVerdictState::new(
                            status, ts, detail, false, false, commit_matches,
                            commit_explicitly_matched, carried_head_evidence || this_head_evidence,
                        );
                    }
                }
                None => {
                    latest_by_reviewer.insert(
                        login,
                        ReviewerVerdictState::new(
                            status, ts, detail, false, is_pending_draft, commit_matches,
                            commit_explicitly_matched, this_head_evidence,
                        ),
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
            let ts = parse_rfc3339_ms(raw_ts).unwrap_or(created_ms);
            let marker_ts = marker.effective_ts_for(&login);
            let tagged_sha = cmt
                .body
                .as_deref()
                .and_then(extract_reviewed_sha_from_comment);
            let comment_commit_matches = tagged_sha
                .as_deref()
                .map(|s| s.eq_ignore_ascii_case(head_sha_trim))
                .unwrap_or(true);
            let comment_explicitly_matches_head = !head_sha_trim.is_empty()
                && tagged_sha
                    .as_deref()
                    .is_some_and(|s| s.eq_ignore_ascii_case(head_sha_trim));
            let after_marker =
                marker_ts == 0 || ts >= marker_ts.saturating_sub(CLOCK_SKEW_GRACE_MS);
            let this_head_evidence = comment_explicitly_matches_head && after_marker;

            match latest_by_reviewer.get_mut(&login) {
                Some(prev) => {
                    if !prev.is_pending_draft && prev.ts >= ts {
                        if this_head_evidence && prev.status != ReviewAssignmentStatus::Dismissed {
                            prev.has_head_sha_evidence = true;
                        }
                        continue;
                    }
                    if matches!(
                        prev.status,
                        ReviewAssignmentStatus::Approved | ReviewAssignmentStatus::ChangesRequested
                    ) {
                        // Only supersede an existing formal Approved/ChangesRequested verdict via
                        // an issue comment when an explicit new round was requested OR the comment
                        // carries an explicit `<!-- jjdr:review-sha <head_sha> -->` tag.
                        let prev_is_prior_round = (marker_ts > 0
                            && prev.ts < marker_ts
                            && ts >= marker_ts.saturating_sub(CLOCK_SKEW_GRACE_MS))
                            || (!prev.commit_matches && comment_explicitly_matches_head);
                        if prev_is_prior_round {
                            *prev = ReviewerVerdictState::new(
                                ReviewAssignmentStatus::Commented, ts,
                                Some("PR comment posted".to_string()), true, false,
                                comment_commit_matches, comment_explicitly_matches_head,
                                this_head_evidence,
                            );
                        } else {
                            // Preserve Approved/ChangesRequested while updating `ts` so elapsed time
                            // and `useReviewCommentNotifier` reflect the newer follow-up comment.
                            if ts > prev.ts {
                                prev.ts = ts;
                            }
                            if this_head_evidence {
                                prev.has_head_sha_evidence = true;
                            }
                        }
                    } else {
                        let carried_head_evidence = if prev.status
                            == ReviewAssignmentStatus::Dismissed
                            || prev.is_pending_draft
                        {
                            false
                        } else {
                            prev.has_head_sha_evidence
                        };
                        *prev = ReviewerVerdictState::new(
                            ReviewAssignmentStatus::Commented, ts,
                            Some("PR comment posted".to_string()), true, false,
                            comment_commit_matches, comment_explicitly_matches_head,
                            carried_head_evidence || this_head_evidence,
                        );
                    }
                }
                None => {
                    latest_by_reviewer.insert(
                        login,
                        ReviewerVerdictState::new(
                            ReviewAssignmentStatus::Commented, ts,
                            Some("PR comment posted".to_string()), true, false,
                            comment_commit_matches, comment_explicitly_matches_head,
                            this_head_evidence,
                        ),
                    );
                }
            }
        }

        // Compute earliest timestamp proving `head_sha_trim` already existed on this PR
        // (from any reviewer's marker SHA, any non-PENDING review on `head_sha`, or any
        // `<!-- jjdr:review-sha head_sha -->` comment) so untagged comments posted after that
        // point stay `Commented` even when sibling activity later advances `pr.updated_at`.
        let head_sha_known_ts: Option<i64> = if head_sha_trim.is_empty() {
            None
        } else {
            let from_marker = marker.reviewers.iter().filter_map(|r| {
                let eff = marker.effective_sha_for(r);
                let ts = marker.effective_ts_for(r);
                (ts > 0 && eff.eq_ignore_ascii_case(head_sha_trim)).then_some(ts)
            });
            let from_reviews = reviews.iter().filter_map(|rev| {
                if rev.state.trim().eq_ignore_ascii_case("PENDING") {
                    return None;
                }
                let tagged = rev
                    .body
                    .as_deref()
                    .and_then(extract_reviewed_sha_from_comment);
                let sha = rev
                    .commit_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .or(tagged.as_deref())?;
                if !sha.eq_ignore_ascii_case(head_sha_trim) {
                    return None;
                }
                rev.submitted_at.as_deref().and_then(parse_rfc3339_ms)
            });
            let from_comments = issue_comments.iter().filter_map(|cmt| {
                let sha = cmt
                    .body
                    .as_deref()
                    .and_then(extract_reviewed_sha_from_comment)?;
                if !sha.eq_ignore_ascii_case(head_sha_trim) {
                    return None;
                }
                let raw = if !cmt.created_at.trim().is_empty() {
                    cmt.created_at.as_str()
                } else {
                    cmt.updated_at.as_str()
                };
                parse_rfc3339_ms(raw)
            });
            from_marker.chain(from_reviews).chain(from_comments).min()
        };

        // 2. Any currently pending `requested_reviewers` that were requested via `jjdr`
        //    override older verdicts back to `Requested` (e.g. re-requested after pushing fixes),
        //    EXCEPT when:
        //    - the PR snapshot is stale relative to a submitted review (`verdict_ts + 15s >= updated_ms`), OR
        //    - the verdict came from an issue comment (`gh pr comment`) matching `pr.head.sha`
        //      (explicit `<!-- jjdr:review-sha -->`, untagged while marker SHA == head, or posted
        //      at/after `head_sha_known_ts` / within 15s of `pr.updated_at`), OR
        //    - the verdict came from a `COMMENTED` PR review submitted at/after the latest `jjdr`
        //      request for the current `pr.head.sha`.
        for req_user in &pr.requested_reviewers {
            let Some(login) = normalize_github_id(&req_user.login) else {
                continue;
            };
            if login == author_id || !marker.includes_reviewer(&login) {
                continue;
            }
            let marker_ts = marker.effective_ts_for(&login);
            let mut preserved_draft_detail: Option<String> = None;
            let mut push_reverted_override_ms: Option<i64> = None;
            if let Some(prev) = latest_by_reviewer.get(&login) {
                let after_marker_req = marker_ts == 0
                    || prev.ts >= marker_ts.saturating_sub(CLOCK_SKEW_GRACE_MS);
                let eff_sha = marker.effective_sha_for(&login);
                let marker_sha_matches_head =
                    eff_sha.is_empty() || eff_sha.eq_ignore_ascii_case(head_sha_trim);

                let stale_pr_snapshot = matches!(
                    prev.status,
                    ReviewAssignmentStatus::Approved
                        | ReviewAssignmentStatus::ChangesRequested
                        | ReviewAssignmentStatus::Commented
                ) && prev
                    .verdict_ts
                    .saturating_add(FORMAL_VERDICT_FOOTER_EDIT_GRACE_MS)
                    >= updated_ms
                    && after_marker_req
                    && (prev.commit_matches || prev.has_head_sha_evidence);

                let after_known_head_sha = head_sha_known_ts
                    .is_some_and(|h_ts| prev.ts >= h_ts.saturating_sub(CLOCK_SKEW_GRACE_MS));
                let fresh_untagged_on_current_pr = prev.commit_matches
                    && (prev
                        .ts
                        .saturating_add(UNTAGGED_COMMENT_PR_SYNC_GRACE_MS)
                        >= updated_ms
                        || after_known_head_sha);
                let sticky_issue_comment = prev.is_issue_comment
                    && after_marker_req
                    && (prev.has_head_sha_evidence
                        || (prev.commit_matches && marker_sha_matches_head)
                        || fresh_untagged_on_current_pr);

                let sticky_commented_review = prev.status == ReviewAssignmentStatus::Commented
                    && !prev.is_issue_comment
                    && after_marker_req
                    && (prev.commit_explicitly_matched
                        || prev.has_head_sha_evidence
                        || (prev.commit_matches && marker_sha_matches_head));

                if stale_pr_snapshot || sticky_issue_comment || sticky_commented_review {
                    continue;
                }
                if prev.is_pending_draft {
                    preserved_draft_detail = prev.detail.clone();
                } else if prev.status != ReviewAssignmentStatus::Dismissed
                    && !marker_sha_matches_head
                    && !eff_sha.is_empty()
                {
                    // Reverted to Requested because the author pushed a new commit without Re-req:
                    // anchor requested_at_ms to the push time so UI never shows a false 7h stale warning.
                    push_reverted_override_ms = Some(updated_ms.max(marker_ts));
                }
            }
            let req_ts = if let Some(ov) = push_reverted_override_ms {
                ov
            } else if marker_ts > 0 {
                marker_ts
            } else {
                updated_ms
            };
            let req_detail = preserved_draft_detail
                .or_else(|| {
                    push_reverted_override_ms
                        .map(|_| NEW_COMMIT_PUSHED_DETAIL.to_string())
                })
                .or_else(|| {
                    used_fallback_marker.then(|| FALLBACK_MARKER_DETAIL.to_string())
                });
            latest_by_reviewer.insert(
                login,
                ReviewerVerdictState::requested(req_ts, req_detail, push_reverted_override_ms),
            );
        }

        // 3. Authoritative marker retention: NEVER silently drop a reviewer listed in the `jjdr`
        //    marker (or persisted fallback metadata) for an open PR.
        //    - Within 180s of a re-request, promote older verdicts back to `Requested` to absorb
        //      GitHub read-replica lag.
        //    - If absent from GitHub's `requested_reviewers`, `/reviews`, and `/issues/comments`,
        //      retain as `Requested` (attaching an informative tooltip hint after 180s or when
        //      restored via fallback metadata) so in-progress reviews never vanish from My Open PRs.
        let now_ms = now_server_ms;
        for raw_rev in &marker.reviewers {
            let Some(login) = normalize_github_id(raw_rev) else {
                continue;
            };
            if login == author_id {
                continue;
            }
            let marker_ts = marker.effective_ts_for(&login);
            let age_ms = if marker_ts > 0 {
                now_ms.saturating_sub(marker_ts)
            } else {
                i64::MAX
            };
            let past_grace = age_ms > AUTHORED_REQUEST_LAG_GRACE_MS;

            match latest_by_reviewer.get(&login) {
                Some(prev) => {
                    if prev.status != ReviewAssignmentStatus::Requested
                        && marker_ts > 0
                        && prev.ts < marker_ts.saturating_sub(CLOCK_SKEW_GRACE_MS)
                    {
                        // Never silently resurrect a stale prior-round verdict after 180s grace;
                        // retain Requested and attach the unconfirmed hint once grace expires.
                        let detail = match (used_fallback_marker, past_grace) {
                            (true, true) => Some(format!(
                                "{} / {}",
                                FALLBACK_MARKER_DETAIL, UNCONFIRMED_GH_REQUEST_DETAIL
                            )),
                            (true, false) => Some(FALLBACK_MARKER_DETAIL.to_string()),
                            (false, true) => Some(UNCONFIRMED_GH_REQUEST_DETAIL.to_string()),
                            (false, false) => None,
                        };
                        latest_by_reviewer.insert(
                            login,
                            ReviewerVerdictState::requested(marker_ts, detail, None),
                        );
                    } else if used_fallback_marker
                        && prev.status == ReviewAssignmentStatus::Requested
                        && prev.detail.is_none()
                    {
                        if let Some(slot) = latest_by_reviewer.get_mut(&login) {
                            slot.detail = Some(FALLBACK_MARKER_DETAIL.to_string());
                        }
                    }
                }
                None => {
                    let detail = match (used_fallback_marker, past_grace) {
                        (true, true) => Some(format!(
                            "{} / {}",
                            FALLBACK_MARKER_DETAIL, UNCONFIRMED_GH_REQUEST_DETAIL
                        )),
                        (true, false) => Some(FALLBACK_MARKER_DETAIL.to_string()),
                        (false, true) => Some(UNCONFIRMED_GH_REQUEST_DETAIL.to_string()),
                        (false, false) => None,
                    };
                    let req_ts = if marker_ts > 0 { marker_ts } else { updated_ms };
                    latest_by_reviewer.insert(
                        login,
                        ReviewerVerdictState::requested(req_ts, detail, None),
                    );
                }
            }
        }

        let all_responded = !latest_by_reviewer.is_empty()
            && latest_by_reviewer
                .values()
                .all(|s| s.status != ReviewAssignmentStatus::Requested);
        let any_stale_sha = !head_sha_trim.is_empty()
            && latest_by_reviewer.iter().any(|(rev, s)| {
                let eff = marker.effective_sha_for(rev);
                !eff.is_empty()
                    && !eff.eq_ignore_ascii_case(head_sha_trim)
                    && !s.has_head_sha_evidence
                    && !s.commit_explicitly_matched
            });
        has_unrequested_new_commit = all_responded && any_stale_sha;

        assignments = latest_by_reviewer
            .into_iter()
            .map(|(reviewer_id, state)| {
                let requested_tier = marker.explicit_tier_for(&reviewer_id);
                let requested_at_ms = state
                    .requested_at_override_ms
                    .unwrap_or_else(|| marker.effective_ts_for(&reviewer_id).max(0));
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
        force_rerequest: false,
        has_unrequested_new_commit,
    };

    ReviewRequestWithAssignments {
        request,
        assignments,
    }
}

pub use crate::team::poller_authored_helpers::{
    has_already_reviewed_sha, has_already_reviewed_sha_since,
};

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
        let eff_sha = marker.effective_sha_for(my_github_id);
        let is_new_commit_after_enable = !eff_sha.is_empty()
            && !eff_sha.eq_ignore_ascii_case(&pr.head.sha)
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
        force_rerequest: marker.is_force_rerequest_for(my_github_id),
        has_unrequested_new_commit: false,
    })
}

#[cfg(test)]
#[path = "poller_classifier_tests.rs"]
mod tests;
