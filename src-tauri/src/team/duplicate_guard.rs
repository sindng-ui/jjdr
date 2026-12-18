use std::collections::BTreeMap;

use crate::store::team_settings::ReviewModelTier;
use crate::team::comment_footer::{
    extract_reviewed_sha_from_comment, extract_reviewed_tier_from_comment, JJDR_REVIEW_META_MARKER,
};
use crate::team::github_api::{parse_rfc3339_ms, GhRestIssueComment, GhRestReview};
use crate::team::marker::JjdrReviewMarker;
use crate::team::types::normalize_github_id;

/// Clock skew tolerance (ms) when comparing legacy comment timestamps against marker `reviewer_ts`.
const LEGACY_COMMENT_CLOCK_SKEW_MS: i64 = 5_000;

/// Result of partitioning requested reviewers into those who should receive a review request
/// vs those who already completed a verified review on the exact current PR commit SHA.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DuplicateRequestPartition {
    pub allowed: Vec<String>,
    pub skipped_already_reviewed: Vec<String>,
}

/// Returns `true` when `reviewer_id` has ALREADY posted a jjdr-requested PR review or comment
/// for `live_head_sha` (case-insensitive):
/// 1. Explicit jjdr review marker: any PR Review or Issue Comment by `reviewer_id` containing
///    `<!-- jjdr:review-sha <sha> -->` == `live_head_sha`, or a PR Review with
///    `<!-- jjdr:review-meta -->` and `commit_id == live_head_sha`.
/// 2. Standard PR Review without jjdr footer: ONLY when `reviewer_id` is already in
///    `marker.reviewers`, `commit_id == live_head_sha`, and the review was submitted after
///    `marker.effective_ts_for(reviewer_id) - 5s` (so a pre-jjdr casual comment never blocks a
///    legitimate first-time jjdr review request!).
/// 3. Legacy PR Issue Comment (pre `review-sha` tag): ONLY when `reviewer_id` is in `marker`,
///    `marker.effective_sha_for(reviewer_id) == live_head_sha`, and comment was posted after
///    `marker.effective_ts_for(reviewer_id) - 5s`.
pub fn has_reviewer_completed_sha(
    reviewer_id: &str,
    live_head_sha: &str,
    reviews: &[GhRestReview],
    comments: &[GhRestIssueComment],
    marker: Option<&JjdrReviewMarker>,
) -> bool {
    has_reviewer_completed_sha_for_tier(reviewer_id, live_head_sha, None, reviews, comments, marker)
}

/// Returns `true` when `reviewer_id` has ALREADY posted a jjdr-requested PR review or comment
/// for `live_head_sha` (and matching `requested_tier`, when determinable) after the reviewer's
/// latest request timestamp:
/// - If a prior comment/review carries `<!-- jjdr:review-tier <tier> -->` that differs from the
///   requested tier, it NEVER blocks a tier upgrade/change even when the PR body marker was stripped.
/// - If `marker` already records a newer `reviewer_ts` for `reviewer_id` (e.g. a tier upgrade or
///   explicit re-request whose prior run failed without posting), any older review/comment predating
///   `marker_req_ts - 5s` NEVER blocks re-requesting the failed attempt.
pub fn has_reviewer_completed_sha_for_tier(
    reviewer_id: &str,
    live_head_sha: &str,
    requested_tier: Option<ReviewModelTier>,
    reviews: &[GhRestReview],
    comments: &[GhRestIssueComment],
    marker: Option<&JjdrReviewMarker>,
) -> bool {
    let Some(target) = normalize_github_id(reviewer_id) else {
        return false;
    };
    let clean_sha = live_head_sha.trim();
    if clean_sha.is_empty() {
        return false;
    }

    let marker_for_reviewer = marker.filter(|m| m.includes_reviewer(&target));
    let marker_req_ts = marker_for_reviewer
        .map(|m| m.effective_ts_for(&target))
        .unwrap_or(0);
    let effective_target_tier =
        requested_tier.or_else(|| marker_for_reviewer.map(|m| m.effective_tier_for(&target)));

    let tier_matches = |body: &str| -> bool {
        match (extract_reviewed_tier_from_comment(body), effective_target_tier) {
            (Some(done_tier), Some(req_tier)) => done_tier == req_tier,
            // When PR body marker was stripped and the prior review lacks a tier tag,
            // treat it as legacy Medium so explicit High/Low tier changes are never blocked.
            (None, Some(req_tier))
                if marker_for_reviewer.is_none() && req_tier != ReviewModelTier::Medium =>
            {
                false
            }
            _ => true,
        }
    };
    let after_current_marker_req = |activity_ts: i64| -> bool {
        if marker_for_reviewer.is_none() || marker_req_ts <= 0 {
            return true;
        }
        activity_ts > 0
            && activity_ts.saturating_add(LEGACY_COMMENT_CLOCK_SKEW_MS) >= marker_req_ts
    };

    // 1 & 2. PR Reviews API
    for rev in reviews {
        let login = rev
            .user
            .as_ref()
            .and_then(|u| normalize_github_id(&u.login));
        if login.as_deref() != Some(target.as_str()) {
            continue;
        }
        let state = rev.state.trim().to_ascii_uppercase();
        if state == "PENDING" || state == "DISMISSED" || state.is_empty() {
            continue;
        }
        let body = rev.body.as_deref().unwrap_or("");
        if !tier_matches(body) {
            continue;
        }
        let sub_ts = rev
            .submitted_at
            .as_deref()
            .and_then(parse_rfc3339_ms)
            .unwrap_or(0);
        if !after_current_marker_req(sub_ts) {
            continue;
        }
        if let Some(tag_sha) = extract_reviewed_sha_from_comment(body) {
            if tag_sha.eq_ignore_ascii_case(clean_sha) {
                return true;
            }
        }
        let sha_matches = rev
            .commit_id
            .as_deref()
            .map(|c| c.trim().eq_ignore_ascii_case(clean_sha))
            .unwrap_or(false);
        if !sha_matches {
            continue;
        }
        if body.contains(JJDR_REVIEW_META_MARKER) {
            return true;
        }
        // Standard non-jjdr PR review only blocks if jjdr already requested this reviewer
        // and they submitted the review AFTER that request.
        if marker_for_reviewer.is_some() {
            return true;
        }
    }

    // 1 (Issue Comments). Explicit `<!-- jjdr:review-sha <sha> -->` footer tag
    for cmt in comments {
        let login = cmt
            .user
            .as_ref()
            .and_then(|u| normalize_github_id(&u.login));
        if login.as_deref() != Some(target.as_str()) {
            continue;
        }
        let body = cmt.body.as_deref().unwrap_or("");
        if !tier_matches(body) {
            continue;
        }
        let ts = parse_rfc3339_ms(&cmt.created_at)
            .or_else(|| parse_rfc3339_ms(&cmt.updated_at))
            .unwrap_or(0);
        if !after_current_marker_req(ts) {
            continue;
        }
        if let Some(tag_sha) = extract_reviewed_sha_from_comment(body) {
            if tag_sha.eq_ignore_ascii_case(clean_sha) {
                return true;
            }
        }
    }

    // 3. Legacy PR Issue Comments (before `review-sha` tag): only match when the marker proves
    //    this reviewer was already requested on `live_head_sha` and commented afterwards.
    if let Some(m) = marker_for_reviewer {
        let marker_sha = m.effective_sha_for(&target).trim();
        if !marker_sha.is_empty() && marker_sha.eq_ignore_ascii_case(clean_sha) && marker_req_ts > 0 {
            for cmt in comments {
                let login = cmt
                    .user
                    .as_ref()
                    .and_then(|u| normalize_github_id(&u.login));
                if login.as_deref() != Some(target.as_str()) {
                    continue;
                }
                let body = cmt.body.as_deref().unwrap_or("");
                if !is_substantive_legacy_review_comment(body) || !tier_matches(body) {
                    continue;
                }
                let ts = parse_rfc3339_ms(&cmt.created_at)
                    .or_else(|| parse_rfc3339_ms(&cmt.updated_at))
                    .unwrap_or(0);
                if after_current_marker_req(ts) {
                    return true;
                }
            }
        }
    }

    false
}

fn is_substantive_legacy_review_comment(body: &str) -> bool {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.contains("<!-- jjdr:review-") {
        return true;
    }
    let char_len = trimmed.chars().count();
    if char_len >= 120 {
        return true;
    }
    if trimmed.contains("\n## ")
        || trimmed.starts_with("## ")
        || trimmed.contains("\n### ")
        || trimmed.starts_with("### ")
        || trimmed.contains("```")
    {
        return true;
    }
    if char_len >= 30 {
        let low = trimmed.to_ascii_lowercase();
        if low.contains("review")
            || low.contains("lgtm")
            || low.contains("approve")
            || trimmed.contains("리뷰")
            || trimmed.contains("승인")
            || trimmed.contains("수정 요청")
        {
            return true;
        }
    }
    false
}

/// Partition `reviewers` into `allowed` vs `skipped_already_reviewed` against `live_head_sha`.
///
/// Legitimate re-requests are NEVER blocked:
/// - New commit pushed (`live_head_sha` changed from prior review's SHA) -> allowed.
/// - Model tier explicitly changed (e.g. `Medium -> High`) -> allowed.
/// - Prior attempt failed or left no GitHub comment/review -> allowed.
/// - Newly added reviewer who has not reviewed `live_head_sha` -> allowed.
pub fn partition_reviewers_for_request(
    reviewers: &[String],
    live_head_sha: &str,
    existing_marker: Option<&JjdrReviewMarker>,
    requested_tiers: Option<&BTreeMap<String, ReviewModelTier>>,
    reviews: &[GhRestReview],
    comments: &[GhRestIssueComment],
) -> DuplicateRequestPartition {
    let mut allowed = Vec::new();
    let mut skipped_already_reviewed = Vec::new();

    for raw in reviewers {
        let Some(norm) = normalize_github_id(raw) else {
            continue;
        };
        let prior_tier = existing_marker
            .filter(|m| m.includes_reviewer(&norm))
            .map(|m| m.effective_tier_for(&norm));
        let requested_tier = requested_tiers.and_then(|map| {
            map.iter()
                .find(|(k, _)| normalize_github_id(k).as_deref() == Some(norm.as_str()))
                .map(|(_, &tier)| tier)
        });
        let tier_changed = match (prior_tier, requested_tier) {
            (Some(prev), Some(next)) => prev != next,
            _ => false,
        };

        if !tier_changed
            && has_reviewer_completed_sha_for_tier(
                &norm,
                live_head_sha,
                requested_tier,
                reviews,
                comments,
                existing_marker,
            )
        {
            skipped_already_reviewed.push(norm);
        } else {
            allowed.push(norm);
        }
    }

    DuplicateRequestPartition {
        allowed,
        skipped_already_reviewed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::github_api::GhRestUser;
    use crate::team::marker::{parse_jjdr_review_marker, upsert_jjdr_review_marker_with_tiers};

    fn mk_review(login: &str, state: &str, commit_id: Option<&str>) -> GhRestReview {
        GhRestReview {
            id: 1,
            user: Some(GhRestUser {
                login: login.to_string(),
                name: None,
                avatar_url: None,
            }),
            state: state.to_string(),
            commit_id: commit_id.map(str::to_string),
            submitted_at: Some("2026-12-18T01:00:00Z".to_string()),
            body: Some("LGTM".to_string()),
        }
    }

    fn mk_comment(login: &str, body: &str, created_at: &str) -> GhRestIssueComment {
        GhRestIssueComment {
            id: 10,
            user: Some(GhRestUser {
                login: login.to_string(),
                name: None,
                avatar_url: None,
            }),
            body: Some(body.to_string()),
            created_at: created_at.to_string(),
            updated_at: created_at.to_string(),
        }
    }

    #[test]
    fn blocks_same_sha_duplicate_for_gh_review_and_jjdr_comment() {
        let body = upsert_jjdr_review_marker_with_tiers(
            "PR body",
            &["bob".into()],
            None,
            "sha_v1",
            1_766_016_000_000,
        );
        let marker = parse_jjdr_review_marker(&body).unwrap();
        let reviews = vec![mk_review("bob", "COMMENTED", Some("sha_v1"))];
        let comments = vec![mk_comment(
            "carol",
            "Looks solid!\n<!-- jjdr:review-meta -->\n<!-- jjdr:review-sha sha_v1 -->",
            "2026-12-18T01:05:00Z",
        )];

        let res = partition_reviewers_for_request(
            &["bob".into(), "carol".into(), "dave".into()],
            "sha_v1",
            Some(&marker),
            None,
            &reviews,
            &comments,
        );
        assert_eq!(res.allowed, vec!["dave"]);
        assert_eq!(res.skipped_already_reviewed, vec!["bob", "carol"]);
    }

    #[test]
    fn allows_first_time_jjdr_request_even_if_reviewer_left_manual_pre_jjdr_gh_review() {
        // Reviewer left a manual GitHub review BEFORE jjdr ever requested them (no marker & no jjdr footer)
        let manual_review = vec![mk_review("bob", "COMMENTED", Some("sha_v1"))];
        let res = partition_reviewers_for_request(
            &["bob".into()],
            "sha_v1",
            None,
            None,
            &manual_review,
            &[],
        );
        assert_eq!(res.allowed, vec!["bob"]);
        assert!(res.skipped_already_reviewed.is_empty());
    }

    #[test]
    fn allows_new_commit_push_and_model_tier_upgrade() {
        let mut tiers = BTreeMap::new();
        tiers.insert("bob".into(), ReviewModelTier::Medium);
        let body = upsert_jjdr_review_marker_with_tiers(
            "PR body",
            &["bob".into()],
            Some(&tiers),
            "sha_v1",
            1_766_016_000_000,
        );
        let marker = parse_jjdr_review_marker(&body).unwrap();
        let reviews = vec![mk_review("bob", "COMMENTED", Some("sha_v1"))];

        // 1. New commit pushed (`sha_v2`) -> allowed immediately
        let new_commit = partition_reviewers_for_request(
            &["bob".into()],
            "sha_v2",
            Some(&marker),
            None,
            &reviews,
            &[],
        );
        assert_eq!(new_commit.allowed, vec!["bob"]);
        assert!(new_commit.skipped_already_reviewed.is_empty());

        // 2. Same commit (`sha_v1`) with explicit tier upgrade (`Medium -> High`) -> allowed!
        let mut upgraded = BTreeMap::new();
        upgraded.insert("bob".into(), ReviewModelTier::High);
        let tier_upgrade = partition_reviewers_for_request(
            &["bob".into()],
            "sha_v1",
            Some(&marker),
            Some(&upgraded),
            &reviews,
            &[],
        );
        assert_eq!(tier_upgrade.allowed, vec!["bob"]);
        assert!(tier_upgrade.skipped_already_reviewed.is_empty());

        // 3. Same commit (`sha_v1`) with same tier (`Medium`) -> blocked!
        let same_tier = partition_reviewers_for_request(
            &["bob".into()],
            "sha_v1",
            Some(&marker),
            Some(&tiers),
            &reviews,
            &[],
        );
        assert!(same_tier.allowed.is_empty());
        assert_eq!(same_tier.skipped_already_reviewed, vec!["bob"]);
    }

    #[test]
    fn handles_legacy_issue_comment_and_ignores_dismissed_or_missing() {
        let body = upsert_jjdr_review_marker_with_tiers(
            "PR body",
            &["bob".into(), "erin".into()],
            None,
            "sha_v1",
            1_766_016_000_000, // 2025-12-18T00:00:00Z
        );
        let marker = parse_jjdr_review_marker(&body).unwrap();
        let reviews = vec![mk_review("erin", "DISMISSED", Some("sha_v1"))];
        let comments = vec![mk_comment(
            "bob",
            "Legacy review comment without review-sha tag",
            "2026-12-18T01:00:00Z",
        )];

        let res = partition_reviewers_for_request(
            &["bob".into(), "erin".into()],
            "sha_v1",
            Some(&marker),
            None,
            &reviews,
            &comments,
        );
        // bob commented after marker_ts on sha_v1 -> skipped; erin's review was DISMISSED -> allowed
        assert_eq!(res.allowed, vec!["erin"]);
        assert_eq!(res.skipped_already_reviewed, vec!["bob"]);
    }

    #[test]
    fn allows_retry_after_failed_tier_upgrade_and_checks_comment_review_tier_tag() {
        // 1. Medium completed at T1, upgraded to High at T2 > T1, High run failed (no comment after T2).
        //    Re-requesting High at T3 MUST be allowed (older Medium review must NOT block).
        let t1_review = mk_review("bob", "COMMENTED", Some("sha_v1")); // 2026-12-18T01:00:00Z
        let t2_ms = parse_rfc3339_ms("2026-12-18T02:00:00Z").unwrap();
        let mut high_tiers = BTreeMap::new();
        high_tiers.insert("bob".into(), ReviewModelTier::High);
        let body_after_upgrade = upsert_jjdr_review_marker_with_tiers(
            "PR body",
            &["bob".into()],
            Some(&high_tiers),
            "sha_v1",
            t2_ms,
        );
        let marker_high = parse_jjdr_review_marker(&body_after_upgrade).unwrap();

        let retry_high = partition_reviewers_for_request(
            &["bob".into()],
            "sha_v1",
            Some(&marker_high),
            Some(&high_tiers),
            &[t1_review],
            &[],
        );
        assert_eq!(retry_high.allowed, vec!["bob"]);
        assert!(retry_high.skipped_already_reviewed.is_empty());

        // 2. Even if the PR body marker was manually stripped, `<!-- jjdr:review-tier medium -->`
        //    inside the review comment blocks duplicate Medium requests while allowing High upgrade.
        let tagged_comment = mk_comment(
            "carol",
            "Review done\n<!-- jjdr:review-meta -->\n<!-- jjdr:review-sha sha_v1 -->\n<!-- jjdr:review-tier medium -->",
            "2026-12-18T01:05:00Z",
        );
        let mut req_med = BTreeMap::new();
        req_med.insert("carol".into(), ReviewModelTier::Medium);
        let med_blocked = partition_reviewers_for_request(
            &["carol".into()],
            "sha_v1",
            None,
            Some(&req_med),
            &[],
            std::slice::from_ref(&tagged_comment),
        );
        assert!(med_blocked.allowed.is_empty());
        assert_eq!(med_blocked.skipped_already_reviewed, vec!["carol"]);

        let mut req_high = BTreeMap::new();
        req_high.insert("carol".into(), ReviewModelTier::High);
        let high_allowed = partition_reviewers_for_request(
            &["carol".into()],
            "sha_v1",
            None,
            Some(&req_high),
            &[],
            &[tagged_comment],
        );
        assert_eq!(high_allowed.allowed, vec!["carol"]);
        assert!(high_allowed.skipped_already_reviewed.is_empty());
    }
}
