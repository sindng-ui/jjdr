use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::store::team_settings::ReviewModelTier;
use crate::team::types::normalize_github_id;

pub const JJDR_MARKER_PREFIX: &str = "<!-- jjdr:auto-review ";
pub const JJDR_MARKER_SUFFIX: &str = " -->";

/// Compact hidden HTML comment marker embedded at the bottom of a PR's body
/// whenever a review is requested through `jjdr`.
///
/// v2 stores per-reviewer timestamps (`reviewer_ts`) and per-reviewer model tiers
/// (`reviewer_tiers`) while remaining 100% backwards-compatible with v1/older v2 markers
/// so adding/cancelling teammate B never alters teammate A's timestamp or tier.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JjdrReviewMarker {
    #[serde(default = "default_marker_version")]
    pub v: u8,
    #[serde(default)]
    pub reviewers: Vec<String>,
    #[serde(default)]
    pub sha: String,
    #[serde(default)]
    pub ts: i64,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub reviewer_ts: BTreeMap<String, i64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub reviewer_tiers: BTreeMap<String, ReviewModelTier>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub reviewer_sha: BTreeMap<String, String>,
    /// Per-reviewer explicit force-rerequest timestamp (epoch ms) allowing a one-shot
    /// same-SHA re-review when the author deliberately overrides the duplicate guard.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub reviewer_force_ts: BTreeMap<String, i64>,
}

fn default_marker_version() -> u8 {
    1
}

impl JjdrReviewMarker {
    pub fn includes_reviewer(&self, github_id: &str) -> bool {
        let Some(target) = normalize_github_id(github_id) else {
            return false;
        };
        self.reviewers
            .iter()
            .filter_map(|r| normalize_github_id(r))
            .any(|r| r == target)
    }

    /// Return the effective request timestamp (epoch ms) for a specific reviewer.
    /// Prefers per-reviewer `reviewer_ts[id]` when present, falling back to legacy PR-level `ts`.
    pub fn effective_ts_for(&self, github_id: &str) -> i64 {
        if let Some(target) = normalize_github_id(github_id) {
            if let Some(&ts) = self.reviewer_ts.get(&target) {
                if ts > 0 {
                    return ts;
                }
            }
        }
        self.ts
    }

    /// Return the explicitly recorded model tier for a reviewer, if present.
    pub fn explicit_tier_for(&self, github_id: &str) -> Option<ReviewModelTier> {
        let target = normalize_github_id(github_id)?;
        self.reviewer_tiers.get(&target).copied()
    }

    /// Return the effective model tier for a reviewer (defaults to `Medium` for legacy markers).
    pub fn effective_tier_for(&self, github_id: &str) -> ReviewModelTier {
        self.explicit_tier_for(github_id)
            .unwrap_or(ReviewModelTier::Medium)
    }

    /// Return the effective requested commit SHA for a specific reviewer.
    /// Prefers per-reviewer `reviewer_sha[id]` when present, falling back to PR-level `sha`.
    pub fn effective_sha_for(&self, github_id: &str) -> &str {
        if let Some(target) = normalize_github_id(github_id) {
            if let Some(sha) = self.reviewer_sha.get(&target) {
                if !sha.trim().is_empty() {
                    return sha.as_str();
                }
            }
        }
        self.sha.as_str()
    }

    /// Return true when the latest request for `github_id` was explicitly marked as a
    /// manual force re-request on the same SHA.
    pub fn is_force_rerequest_for(&self, github_id: &str) -> bool {
        let Some(target) = normalize_github_id(github_id) else {
            return false;
        };
        let Some(&force_ts) = self.reviewer_force_ts.get(&target) else {
            return false;
        };
        if force_ts <= 0 {
            return false;
        }
        let eff_ts = self.effective_ts_for(&target);
        eff_ts <= 0 || force_ts >= eff_ts.saturating_sub(5_000)
    }
}

/// Extract the hidden `<!-- jjdr:auto-review {...} -->` marker from a PR body, if present.
pub fn parse_jjdr_review_marker(body: &str) -> Option<JjdrReviewMarker> {
    let start = body.rfind(JJDR_MARKER_PREFIX)?;
    let after_prefix = &body[start + JJDR_MARKER_PREFIX.len()..];
    let end = after_prefix.find(JJDR_MARKER_SUFFIX)?;
    let json_slice = after_prefix[..end].trim();
    let mut parsed: JjdrReviewMarker = serde_json::from_str(json_slice).ok()?;
    parsed.reviewers = dedup_normalized_reviewers(&parsed.reviewers);

    let mut norm_ts = BTreeMap::new();
    for (k, v) in parsed.reviewer_ts {
        if let Some(norm_k) = normalize_github_id(&k) {
            if v > 0 {
                norm_ts.insert(norm_k, v);
            }
        }
    }
    parsed.reviewer_ts = norm_ts;

    let mut norm_tiers = BTreeMap::new();
    for (k, tier) in parsed.reviewer_tiers {
        if let Some(norm_k) = normalize_github_id(&k) {
            norm_tiers.insert(norm_k, tier);
        }
    }
    parsed.reviewer_tiers = norm_tiers;

    let mut norm_shas = BTreeMap::new();
    for (k, sha) in parsed.reviewer_sha {
        if let Some(norm_k) = normalize_github_id(&k) {
            let clean_sha = sha.trim().to_ascii_lowercase();
            if !clean_sha.is_empty() {
                norm_shas.insert(norm_k, clean_sha);
            }
        }
    }
    parsed.reviewer_sha = norm_shas;

    let mut norm_force_ts = BTreeMap::new();
    for (k, v) in parsed.reviewer_force_ts {
        if let Some(norm_k) = normalize_github_id(&k) {
            if v > 0 {
                norm_force_ts.insert(norm_k, v);
            }
        }
    }
    parsed.reviewer_force_ts = norm_force_ts;
    Some(parsed)
}

/// Strip any existing `<!-- jjdr:auto-review ... -->` marker block from a PR body while
/// preserving all author-written markdown intact.
pub fn strip_jjdr_review_marker(body: &str) -> String {
    let mut out = body.to_string();
    while let Some(start) = out.rfind(JJDR_MARKER_PREFIX) {
        let after = &out[start + JJDR_MARKER_PREFIX.len()..];
        let Some(rel_end) = after.find(JJDR_MARKER_SUFFIX) else {
            break;
        };
        let end = start + JJDR_MARKER_PREFIX.len() + rel_end + JJDR_MARKER_SUFFIX.len();
        out.replace_range(start..end, "");
    }
    out.trim_end().to_string()
}

/// Upsert (insert or merge) a hidden `jjdr:auto-review` marker without modifying existing tiers.
pub fn upsert_jjdr_review_marker(
    body: &str,
    add_reviewers: &[String],
    sha: &str,
    ts: i64,
) -> String {
    upsert_jjdr_review_marker_with_tiers(body, add_reviewers, None, sha, ts)
}

/// Upsert (insert or merge) a hidden `jjdr:auto-review` marker at the end of `body`.
/// Preserves existing reviewers, their original timestamps, and their tiers while updating
/// `reviewer_ts` (and `reviewer_tiers` when provided) ONLY for `add_reviewers`.
pub fn upsert_jjdr_review_marker_with_tiers(
    body: &str,
    add_reviewers: &[String],
    add_tiers: Option<&BTreeMap<String, ReviewModelTier>>,
    sha: &str,
    ts: i64,
) -> String {
    upsert_jjdr_review_marker_full(body, add_reviewers, add_tiers, sha, ts, false, None)
}

/// Full marker upsert supporting explicit `force_rerequest` tagging and optional local
/// `fallback_marker` seeding so re-requesting one reviewer on a PR whose body marker was
/// stripped never drops the other tracked reviewers.
pub fn upsert_jjdr_review_marker_full(
    body: &str,
    add_reviewers: &[String],
    add_tiers: Option<&BTreeMap<String, ReviewModelTier>>,
    sha: &str,
    ts: i64,
    force_rerequest: bool,
    fallback_marker: Option<&JjdrReviewMarker>,
) -> String {
    let existing = parse_jjdr_review_marker(body).or_else(|| fallback_marker.cloned());
    let mut merged: Vec<String> = Vec::new();
    let mut reviewer_ts: BTreeMap<String, i64> = BTreeMap::new();
    let mut reviewer_tiers: BTreeMap<String, ReviewModelTier> = BTreeMap::new();
    let mut reviewer_sha: BTreeMap<String, String> = BTreeMap::new();
    let mut reviewer_force_ts: BTreeMap<String, i64> = BTreeMap::new();

    if let Some(prev) = existing {
        for r in &prev.reviewers {
            merged.push(r.clone());
            let prev_ts = prev.reviewer_ts.get(r).copied().unwrap_or(prev.ts);
            if prev_ts > 0 {
                reviewer_ts.insert(r.clone(), prev_ts);
            }
            if let Some(&prev_tier) = prev.reviewer_tiers.get(r) {
                reviewer_tiers.insert(r.clone(), prev_tier);
            }
            let prev_sha = prev
                .reviewer_sha
                .get(r)
                .map(|s| s.as_str())
                .unwrap_or(prev.sha.as_str())
                .trim()
                .to_ascii_lowercase();
            if !prev_sha.is_empty() {
                reviewer_sha.insert(r.clone(), prev_sha);
            }
            if let Some(&prev_force_ts) = prev.reviewer_force_ts.get(r) {
                if prev_force_ts > 0 {
                    reviewer_force_ts.insert(r.clone(), prev_force_ts);
                }
            }
        }
    }

    let mut normalized_tier_overrides: BTreeMap<String, ReviewModelTier> = BTreeMap::new();
    if let Some(map) = add_tiers {
        for (k, &tier) in map {
            if let Some(norm_k) = normalize_github_id(k) {
                normalized_tier_overrides.insert(norm_k, tier);
            }
        }
    }

    let clean_sha = sha.trim().to_ascii_lowercase();
    let normalized_add = dedup_normalized_reviewers(add_reviewers);
    for r in &normalized_add {
        merged.push(r.clone());
        if ts > 0 {
            reviewer_ts.insert(r.clone(), ts);
        }
        if let Some(&tier) = normalized_tier_overrides.get(r) {
            reviewer_tiers.insert(r.clone(), tier);
        }
        if !clean_sha.is_empty() {
            reviewer_sha.insert(r.clone(), clean_sha.clone());
        }
        if force_rerequest && ts > 0 {
            reviewer_force_ts.insert(r.clone(), ts);
        } else {
            reviewer_force_ts.remove(r);
        }
    }
    let reviewers = dedup_normalized_reviewers(&merged);
    reviewer_ts.retain(|k, _| reviewers.iter().any(|r| r == k));
    reviewer_tiers.retain(|k, _| reviewers.iter().any(|r| r == k));
    reviewer_sha.retain(|k, _| reviewers.iter().any(|r| r == k));
    reviewer_force_ts.retain(|k, _| reviewers.iter().any(|r| r == k));

    let marker = JjdrReviewMarker {
        v: 2,
        reviewers,
        sha: clean_sha,
        ts,
        reviewer_ts,
        reviewer_tiers,
        reviewer_sha,
        reviewer_force_ts,
    };
    let clean_body = strip_jjdr_review_marker(body);
    let json = serde_json::to_string(&marker).unwrap_or_else(|_| "{}".to_string());
    let tag = format!("{}{}{}", JJDR_MARKER_PREFIX, json, JJDR_MARKER_SUFFIX);

    if clean_body.is_empty() {
        tag
    } else {
        format!("{}\n\n{}", clean_body, tag)
    }
}

/// Remove a specific reviewer from the hidden `jjdr:auto-review` marker in `body`.
/// Preserves remaining reviewers' timestamps and tiers intact (never bumps `marker.ts` on cancellation).
/// If no reviewers remain, strips the marker completely.
pub fn remove_reviewer_from_jjdr_marker(body: &str, reviewer_id: &str, _ts: i64) -> String {
    let Some(mut marker) = parse_jjdr_review_marker(body) else {
        return body.to_string();
    };
    let Some(target) = normalize_github_id(reviewer_id) else {
        return body.to_string();
    };

    // Backfill legacy v1 timestamps and SHAs for remaining reviewers before removing target
    if marker.ts > 0 {
        for r in &marker.reviewers {
            marker.reviewer_ts.entry(r.clone()).or_insert(marker.ts);
        }
    }
    if !marker.sha.trim().is_empty() {
        let fallback_sha = marker.sha.trim().to_ascii_lowercase();
        for r in &marker.reviewers {
            marker
                .reviewer_sha
                .entry(r.clone())
                .or_insert_with(|| fallback_sha.clone());
        }
    }

    marker
        .reviewers
        .retain(|r| normalize_github_id(r).as_deref() != Some(target.as_str()));
    marker.reviewer_ts.remove(&target);
    marker.reviewer_tiers.remove(&target);
    marker.reviewer_sha.remove(&target);
    marker.reviewer_force_ts.remove(&target);

    let clean_body = strip_jjdr_review_marker(body);
    if marker.reviewers.is_empty() {
        return clean_body;
    }

    marker.v = 2;
    let json = serde_json::to_string(&marker).unwrap_or_else(|_| "{}".to_string());
    let tag = format!("{}{}{}", JJDR_MARKER_PREFIX, json, JJDR_MARKER_SUFFIX);
    if clean_body.is_empty() {
        tag
    } else {
        format!("{}\n\n{}", clean_body, tag)
    }
}

fn dedup_normalized_reviewers(raw: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for item in raw {
        let Some(norm) = normalize_github_id(item) else {
            continue;
        };
        if !out.iter().any(|existing| existing == &norm) {
            out.push(norm);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upserts_merges_and_removes_hidden_marker_with_per_reviewer_tiers() {
        let original = "## Summary\n- Fix login bug\n- Add unit tests";

        let mut tiers1 = BTreeMap::new();
        tiers1.insert("@MinSu".into(), ReviewModelTier::High);
        tiers1.insert("younghee".into(), ReviewModelTier::Low);

        let body1 = upsert_jjdr_review_marker_with_tiers(
            original,
            &["@MinSu".into(), "younghee".into()],
            Some(&tiers1),
            "SHA_V1",
            1_000,
        );
        assert!(body1.starts_with(original));
        let m1 = parse_jjdr_review_marker(&body1).expect("marker parsed");
        assert_eq!(m1.v, 2);
        assert_eq!(m1.reviewers, vec!["minsu", "younghee"]);
        assert_eq!(m1.effective_tier_for("MinSu"), ReviewModelTier::High);
        assert_eq!(m1.effective_tier_for("younghee"), ReviewModelTier::Low);

        // Adding a 3rd reviewer preserves minsu & younghee's original timestamps & tiers
        let mut tiers2 = BTreeMap::new();
        tiers2.insert("chulsoo".into(), ReviewModelTier::Medium);
        let body2 = upsert_jjdr_review_marker_with_tiers(
            &body1,
            &["chulsoo".into()],
            Some(&tiers2),
            "SHA_V2",
            2_000,
        );
        let m2 = parse_jjdr_review_marker(&body2).expect("marker parsed");
        assert_eq!(m2.effective_ts_for("minsu"), 1_000);
        assert_eq!(m2.effective_sha_for("minsu"), "sha_v1");
        assert_eq!(m2.effective_sha_for("chulsoo"), "sha_v2");
        assert_eq!(m2.effective_tier_for("minsu"), ReviewModelTier::High);
        assert_eq!(m2.effective_tier_for("younghee"), ReviewModelTier::Low);
        assert_eq!(m2.effective_tier_for("chulsoo"), ReviewModelTier::Medium);

        // Re-requesting younghee with NO tier override preserves her existing Low tier
        let body2b = upsert_jjdr_review_marker(&body2, &["younghee".into()], "SHA_V2", 2_500);
        let m2b = parse_jjdr_review_marker(&body2b).expect("marker parsed");
        assert_eq!(m2b.effective_ts_for("younghee"), 2_500);
        assert_eq!(m2b.effective_tier_for("younghee"), ReviewModelTier::Low);

        // Re-requesting younghee with an explicit tier change updates ONLY younghee's tier
        let mut tiers2c = BTreeMap::new();
        tiers2c.insert("younghee".into(), ReviewModelTier::High);
        let body2c = upsert_jjdr_review_marker_with_tiers(
            &body2b,
            &["younghee".into()],
            Some(&tiers2c),
            "SHA_V2",
            3_000,
        );
        let m2c = parse_jjdr_review_marker(&body2c).expect("marker parsed");
        assert_eq!(m2c.effective_tier_for("younghee"), ReviewModelTier::High);
        assert_eq!(m2c.effective_tier_for("minsu"), ReviewModelTier::High);
        assert_eq!(m2c.effective_tier_for("chulsoo"), ReviewModelTier::Medium);

        // Removing one reviewer cleans up their tier too
        let body3 = remove_reviewer_from_jjdr_marker(&body2c, "younghee", 9_999);
        let m3 = parse_jjdr_review_marker(&body3).expect("marker still present");
        assert!(!m3.reviewer_tiers.contains_key("younghee"));
        assert_eq!(m3.effective_tier_for("minsu"), ReviewModelTier::High);
        assert_eq!(m3.effective_tier_for("chulsoo"), ReviewModelTier::Medium);

        // Removing remaining reviewers strips marker cleanly back to original body
        let body4 = remove_reviewer_from_jjdr_marker(&body3, "minsu", 4_000);
        let body5 = remove_reviewer_from_jjdr_marker(&body4, "chulsoo", 5_000);
        assert_eq!(body5, original);
        assert!(parse_jjdr_review_marker(&body5).is_none());
    }

    #[test]
    fn legacy_v1_and_v2_markers_without_tiers_default_to_medium() {
        let v1_body =
            "Body\n\n<!-- jjdr:auto-review {\"v\":1,\"reviewers\":[\"alice\"],\"sha\":\"abc\",\"ts\":1000} -->";
        let m1 = parse_jjdr_review_marker(v1_body).expect("v1 parsed");
        assert_eq!(m1.explicit_tier_for("alice"), None);
        assert_eq!(m1.effective_tier_for("alice"), ReviewModelTier::Medium);
    }

    #[test]
    fn handles_empty_pr_body_cleanly() {
        let b = upsert_jjdr_review_marker("", &["bob".into()], "abc", 10);
        let m = parse_jjdr_review_marker(&b).unwrap();
        assert_eq!(m.reviewers, vec!["bob"]);
        assert_eq!(m.effective_ts_for("bob"), 10);
        assert_eq!(m.effective_tier_for("bob"), ReviewModelTier::Medium);
        assert_eq!(remove_reviewer_from_jjdr_marker(&b, "bob", 20), "");
    }
}
