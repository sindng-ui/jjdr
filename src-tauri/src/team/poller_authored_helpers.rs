use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use crate::team::comment_footer::extract_reviewed_sha_from_comment;
use crate::team::github_api::{parse_rfc3339_ms, GhRestIssueComment, GhRestPull, GhRestReview};
use crate::team::marker::JjdrReviewMarker;
use crate::team::poller_classifier::REREVIEW_SAME_SHA_GRACE_MS;
use crate::team::types::{
    normalize_github_id, ReviewAssignmentStatus, ReviewRequestWithAssignments,
};

/// Tolerance (ms) absorbing `monitor.rs` review-body footer edits (~2-5s after submission)
/// and near-simultaneous sibling activity without hiding manual GitHub Web re-requests (+60s).
pub(crate) const FORMAL_VERDICT_FOOTER_EDIT_GRACE_MS: i64 = 15_000;

/// Cooldown (ms) between bounded self-heal `fetch_pr_detail` retries when GitHub read-replica
/// lag keeps a formal reviewer in `requested_reviewers` after the first refresh.
pub(crate) const FORMAL_DETAIL_RETRY_COOLDOWN_MS: i64 = 60_000;

/// Maximum bounded retry attempts per formal review timestamp before giving up.
pub(crate) const MAX_FORMAL_DETAIL_RETRIES: u8 = 3;

const CLOCK_SKEW_GRACE_MS: i64 = 5_000;
const MAX_PENDING_VERIFY_PRS: usize = 32;

/// Bounded per-PR self-heal fetch tracker for lagging formal verdicts (`APPROVED`/`CHANGES_REQUESTED`).
/// `attempts == u8::MAX` marks the timestamp as resolved (0 extra API calls for that verdict).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct FormalDetailFetchState {
    pub formal_ts: i64,
    pub last_attempt_ms: i64,
    pub attempts: u8,
}

/// Returns the latest `submitted_at` timestamp (epoch ms) strictly across formal GitHub verdicts
/// (`APPROVED` or `CHANGES_REQUESTED`), ignoring `COMMENTED`/`PENDING`/`DISMISSED` reviews.
#[allow(dead_code)]
pub(crate) fn latest_formal_review_ts(reviews: &[GhRestReview]) -> i64 {
    reviews
        .iter()
        .filter(|rev| {
            let st = rev.state.trim();
            st.eq_ignore_ascii_case("APPROVED") || st.eq_ignore_ascii_case("CHANGES_REQUESTED")
        })
        .filter_map(|rev| rev.submitted_at.as_deref().and_then(parse_rfc3339_ms))
        .max()
        .unwrap_or(0)
}

/// Decides whether a single `fetch_pr_detail` self-heal call should run for a formal review verdict.
/// Guarantees 0 extra API calls once resolved (`attempts == u8::MAX`) and bounded retry
/// (up to `MAX_FORMAL_DETAIL_RETRIES` with `FORMAL_DETAIL_RETRY_COOLDOWN_MS` spacing) if
/// GitHub read-replica lag persists on the first refresh.
#[allow(dead_code)]
pub(crate) fn should_fetch_formal_pr_detail(
    state: Option<FormalDetailFetchState>,
    target_ts: i64,
    now_ms: i64,
    pulls_fresh: bool,
    pr_updated_ms: i64,
    has_lagging_formal: bool,
) -> bool {
    if target_ts <= 0 {
        return false;
    }
    let trigger = (!pulls_fresh && target_ts > pr_updated_ms) || has_lagging_formal;
    if !trigger {
        return false;
    }
    match state {
        None => true,
        Some(prev) if prev.formal_ts < target_ts => true,
        Some(prev) if prev.formal_ts == target_ts => {
            if prev.attempts == u8::MAX {
                return false;
            }
            has_lagging_formal
                && prev.attempts < MAX_FORMAL_DETAIL_RETRIES
                && now_ms.saturating_sub(prev.last_attempt_ms) >= FORMAL_DETAIL_RETRY_COOLDOWN_MS
        }
        Some(_) => false,
    }
}

/// Computes the next bounded self-heal state after a successful `fetch_pr_detail` response.
#[allow(dead_code)]
pub(crate) fn next_formal_detail_fetch_state(
    prev: Option<FormalDetailFetchState>,
    target_ts: i64,
    now_ms: i64,
    still_lagging: bool,
) -> FormalDetailFetchState {
    if !still_lagging {
        return FormalDetailFetchState {
            formal_ts: target_ts,
            last_attempt_ms: now_ms,
            attempts: u8::MAX,
        };
    }
    let next_attempts = match prev {
        Some(p) if p.formal_ts == target_ts && p.attempts != u8::MAX => p.attempts.saturating_add(1),
        _ => 1,
    };
    FormalDetailFetchState {
        formal_ts: target_ts,
        last_attempt_ms: now_ms,
        attempts: next_attempts,
    }
}

/// Returns true when an individual outgoing PR's metadata (`head.sha`, `updated_at`, or
/// `requested_reviewers` membership) has changed since the last snapshot.
#[allow(dead_code)]
pub(crate) fn is_outgoing_pr_snapshot_changed(
    pr: &GhRestPull,
    prev: Option<&ReviewRequestWithAssignments>,
) -> bool {
    is_outgoing_pr_snapshot_changed_with_marker(pr, None, prev)
}

/// Marker-aware snapshot change detector that ignores non-`jjdr` manual reviewers and reviewers
/// who remain in GitHub `requested_reviewers` after posting a sticky `COMMENTED` review/comment,
/// while still immediately detecting removals (submissions) and newly added/re-requested slots.
pub(crate) fn is_outgoing_pr_snapshot_changed_with_marker(
    pr: &GhRestPull,
    marker: Option<&JjdrReviewMarker>,
    prev: Option<&ReviewRequestWithAssignments>,
) -> bool {
    let Some(prev_entry) = prev else {
        return true;
    };
    if !prev_entry
        .request
        .head_sha
        .eq_ignore_ascii_case(pr.head.sha.trim())
    {
        return true;
    }
    let pr_updated_ms = parse_rfc3339_ms(&pr.updated_at).unwrap_or(0);
    if pr_updated_ms > prev_entry.request.updated_ms {
        return true;
    }

    let author_norm = pr
        .user
        .as_ref()
        .and_then(|u| normalize_github_id(&u.login))
        .unwrap_or_default();
    let live_requested: HashSet<String> = pr
        .requested_reviewers
        .iter()
        .filter_map(|u| normalize_github_id(&u.login))
        .filter(|id| id != &author_norm)
        .filter(|id| marker.is_none_or(|m| m.includes_reviewer(id)))
        .collect();

    let mut prev_requested: HashSet<String> = HashSet::new();
    let mut prev_sticky_or_requested: HashSet<String> = HashSet::new();
    for a in &prev_entry.assignments {
        let Some(id) = normalize_github_id(&a.reviewer_id) else {
            continue;
        };
        if a.status == ReviewAssignmentStatus::Requested {
            prev_requested.insert(id.clone());
            prev_sticky_or_requested.insert(id);
        } else if a.status == ReviewAssignmentStatus::Commented {
            prev_sticky_or_requested.insert(id);
        }
    }

    // Any previously requested reviewer disappeared -> submission or cancellation
    if prev_requested.iter().any(|id| !live_requested.contains(id)) {
        return true;
    }
    // Any live requested reviewer wasn't already `Requested` or sticky `Commented`
    live_requested
        .iter()
        .any(|id| !prev_sticky_or_requested.contains(id))
}

/// Returns true if any `jjdr`-marked reviewer submitted a formal GitHub verdict (`APPROVED` or
/// `CHANGES_REQUESTED`) on the current commit at/after `marker_ts - 5s` and within the 15s
/// footer-edit tolerance of `pr.updated_at`, yet still appears in `pr.requested_reviewers`.
/// Strictly excludes `COMMENTED` reviews (`R-INV-05`).
pub(crate) fn has_formal_review_still_in_requested(
    pr: &GhRestPull,
    marker: &JjdrReviewMarker,
    reviews: &[GhRestReview],
) -> bool {
    let author_id = pr
        .user
        .as_ref()
        .and_then(|u| normalize_github_id(&u.login))
        .unwrap_or_default();
    let pr_updated_ms = parse_rfc3339_ms(&pr.updated_at).unwrap_or(0);
    let head_sha = pr.head.sha.trim();

    for req_user in &pr.requested_reviewers {
        let Some(login) = normalize_github_id(&req_user.login) else {
            continue;
        };
        if login == author_id || !marker.includes_reviewer(&login) {
            continue;
        }
        let marker_ts = marker.effective_ts_for(&login);
        let latest_non_pending = reviews
            .iter()
            .enumerate()
            .filter_map(|(idx, rev)| {
                let same_user = rev
                    .user
                    .as_ref()
                    .and_then(|u| normalize_github_id(&u.login))
                    .as_deref()
                    == Some(login.as_str());
                if !same_user || rev.state.trim().eq_ignore_ascii_case("PENDING") {
                    return None;
                }
                let sub_ts = rev.submitted_at.as_deref().and_then(parse_rfc3339_ms)?;
                Some((sub_ts, idx, rev))
            })
            .max_by_key(|(sub_ts, idx, _)| (*sub_ts, *idx));
        let Some((sub_ts, _, latest_rev)) = latest_non_pending else {
            continue;
        };
        let st = latest_rev.state.trim();
        let is_formal = st.eq_ignore_ascii_case("APPROVED")
            || st.eq_ignore_ascii_case("CHANGES_REQUESTED");
        if !is_formal {
            continue;
        }
        let commit_ok = latest_rev
            .commit_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|c| c.eq_ignore_ascii_case(head_sha))
            .unwrap_or(true);
        let after_marker = marker_ts == 0 || sub_ts >= marker_ts.saturating_sub(CLOCK_SKEW_GRACE_MS);
        if commit_ok
            && after_marker
            && sub_ts.saturating_add(FORMAL_VERDICT_FOOTER_EDIT_GRACE_MS) >= pr_updated_ms
        {
            return true;
        }
    }
    false
}

/// Returns true if any non-author reviewer in `marker.reviewers` is absent from `requested_reviewers`
/// AND has no current-round (`ts >= marker_ts - 5s`) non-PENDING review or issue comment,
/// indicating a possible `/pulls` or `/reviews` ETag 304 / read-replica desync worth a single
/// cooldown-guarded bypass.
pub(crate) fn has_unconfirmed_marker_reviewer(
    pr: &GhRestPull,
    marker: &JjdrReviewMarker,
    reviews: &[GhRestReview],
    issue_comments: &[GhRestIssueComment],
) -> bool {
    let author_id = pr
        .user
        .as_ref()
        .and_then(|u| normalize_github_id(&u.login))
        .unwrap_or_default();

    for raw_rev in &marker.reviewers {
        let Some(login) = normalize_github_id(raw_rev) else {
            continue;
        };
        if login == author_id {
            continue;
        }
        let in_requested = pr
            .requested_reviewers
            .iter()
            .any(|u| normalize_github_id(&u.login).as_deref() == Some(login.as_str()));
        if in_requested {
            continue;
        }
        let marker_ts = marker.effective_ts_for(&login);
        let min_round_ts = marker_ts.saturating_sub(CLOCK_SKEW_GRACE_MS);

        let in_reviews = reviews.iter().any(|rev| {
            let same_user = rev
                .user
                .as_ref()
                .and_then(|u| normalize_github_id(&u.login))
                .as_deref()
                == Some(login.as_str());
            if !same_user || rev.state.trim().eq_ignore_ascii_case("PENDING") {
                return false;
            }
            if marker_ts <= 0 {
                return true;
            }
            rev.submitted_at
                .as_deref()
                .and_then(parse_rfc3339_ms)
                .is_some_and(|ts| ts >= min_round_ts)
        });
        if in_reviews {
            continue;
        }
        let in_comments = issue_comments.iter().any(|cmt| {
            let same_user = cmt
                .user
                .as_ref()
                .and_then(|u| normalize_github_id(&u.login))
                .as_deref()
                == Some(login.as_str());
            if !same_user {
                return false;
            }
            if marker_ts <= 0 {
                return true;
            }
            let raw_ts = if !cmt.created_at.trim().is_empty() {
                cmt.created_at.as_str()
            } else {
                cmt.updated_at.as_str()
            };
            parse_rfc3339_ms(raw_ts).is_some_and(|ts| ts >= min_round_ts)
        });
        if !in_comments {
            return true;
        }
    }
    false
}

/// Returns true when an Outgoing PR still has an awaiting (`Requested`) reviewer and should
/// continue ETag-conditional `/issues/{n}/comments` polling even while the main window is in
/// the background (HTTP 304 costs 0 GitHub rate-limit quota).
pub(crate) fn should_fetch_issue_comments_in_bg(
    pr: &GhRestPull,
    marker: Option<&JjdrReviewMarker>,
    prev_entry: Option<&ReviewRequestWithAssignments>,
) -> bool {
    if let Some(prev) = prev_entry {
        if prev
            .assignments
            .iter()
            .any(|a| a.status == ReviewAssignmentStatus::Requested)
        {
            return true;
        }
    } else {
        return true;
    }
    if let Some(m) = marker {
        let has_requested_marker_reviewer = pr.requested_reviewers.iter().any(|u| {
            normalize_github_id(&u.login)
                .map(|id| m.includes_reviewer(&id))
                .unwrap_or(false)
        });
        if has_requested_marker_reviewer {
            return true;
        }
    }
    false
}

/// Apply any optimistic author mutations (`Some(upsert)` or `None(cancel-all)`) whose generation
/// strictly post-dates `cycle_start_gen` so an in-flight `run_poll_cycle` can never clobber a
/// review request/re-request/cancellation submitted concurrently by the user.
pub(crate) fn merge_concurrent_optimistic_authored(
    next_authored: &mut Vec<ReviewRequestWithAssignments>,
    optimistic: &HashMap<(String, u64), (u64, Option<ReviewRequestWithAssignments>)>,
    cycle_start_gen: u64,
) {
    for ((repo_lower, pr_number), (mut_gen, opt_entry)) in optimistic {
        if *mut_gen <= cycle_start_gen {
            continue;
        }
        next_authored.retain(|existing| {
            !(existing.request.repo_url.eq_ignore_ascii_case(repo_lower)
                && existing.request.pr_number == *pr_number)
        });
        if let Some(entry) = opt_entry {
            next_authored.push(entry.clone());
        }
    }
}

/// Effective latest activity timestamp (epoch ms) for an Outgoing PR entry, incorporating
/// reviewer verdict/comment timestamps even when `/pulls` returned 304 Not Modified.
#[allow(dead_code)]
pub(crate) fn effective_authored_activity_ms(entry: &ReviewRequestWithAssignments) -> i64 {
    let max_assignment_ts = entry
        .assignments
        .iter()
        .map(|a| a.updated_ms)
        .max()
        .unwrap_or(0);
    entry.request.updated_ms.max(max_assignment_ts)
}

/// Returns true if `my_github_id` already posted an issue comment (`gh pr comment` path) tagged
/// with `<!-- jjdr:review-sha <head_sha> -->` at or after `requested_at_ms - 2s`.
/// Prevents duplicate Incoming auto-reviews on another PC or after 100-job history eviction.
#[allow(dead_code)]
pub(crate) fn has_already_commented_sha_since(
    comments: &[GhRestIssueComment],
    my_github_id: &str,
    head_sha: &str,
    requested_at_ms: i64,
) -> bool {
    let Some(my_norm) = normalize_github_id(my_github_id) else {
        return false;
    };
    let head_trim = head_sha.trim();
    if head_trim.is_empty() {
        return false;
    }
    let mut latest_ts: Option<i64> = None;
    let mut found = false;
    for cmt in comments {
        let same_user = cmt
            .user
            .as_ref()
            .and_then(|u| normalize_github_id(&u.login))
            .as_deref()
            == Some(my_norm.as_str());
        if !same_user {
            continue;
        }
        let matches_sha = cmt
            .body
            .as_deref()
            .and_then(extract_reviewed_sha_from_comment)
            .is_some_and(|sha| sha.eq_ignore_ascii_case(head_trim));
        if !matches_sha {
            continue;
        }
        found = true;
        let raw_ts = if !cmt.created_at.trim().is_empty() {
            cmt.created_at.as_str()
        } else {
            cmt.updated_at.as_str()
        };
        if let Some(ts) = parse_rfc3339_ms(raw_ts) {
            latest_ts = Some(latest_ts.map_or(ts, |prev| prev.max(ts)));
        }
    }
    if !found {
        return false;
    }
    if requested_at_ms > 0 {
        if let Some(cmt_ms) = latest_ts {
            if requested_at_ms > cmt_ms.saturating_add(REREVIEW_SAME_SHA_GRACE_MS) {
                return false;
            }
        }
    }
    true
}

/// Queue a `(norm_repo, pr_number)` pair for coalesced delayed ETag clearing (deduped, capped at 32).
#[allow(dead_code)]
pub(crate) fn enqueue_pending_verify_pr(
    queue: &Mutex<Vec<(String, u64)>>,
    norm_repo: String,
    pr_number: u64,
) {
    if let Ok(mut g) = queue.lock() {
        if g.iter()
            .any(|(r, n)| *n == pr_number && r.eq_ignore_ascii_case(&norm_repo))
        {
            return;
        }
        if g.len() >= MAX_PENDING_VERIFY_PRS {
            g.remove(0);
        }
        g.push((norm_repo, pr_number));
    }
}

/// Drain all queued PRs whose ETags should be cleared when the coalesced verify poll fires.
#[allow(dead_code)]
pub(crate) fn drain_pending_verify_prs(
    queue: &Mutex<Vec<(String, u64)>>,
) -> Vec<(String, u64)> {
    queue
        .lock()
        .map(|mut g| std::mem::take(&mut *g))
        .unwrap_or_default()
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
