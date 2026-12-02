use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::team::types::normalize_github_id;

pub const JJDR_MARKER_PREFIX: &str = "<!-- jjdr:auto-review ";
pub const JJDR_MARKER_SUFFIX: &str = " -->";

/// Compact hidden HTML comment marker embedded at the bottom of a PR's body
/// whenever a review is requested through `jjdr`.
///
/// v2 adds per-reviewer timestamps (`reviewer_ts`) while remaining 100% backwards-compatible
/// with v1 markers so adding/cancelling teammate B never alters teammate A's request timestamp.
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
}

/// Extract the hidden `<!-- jjdr:auto-review {...} -->` marker from a PR body, if present.
pub fn parse_jjdr_review_marker(body: &str) -> Option<JjdrReviewMarker> {
    let start = body.rfind(JJDR_MARKER_PREFIX)?;
    let after_prefix = &body[start + JJDR_MARKER_PREFIX.len()..];
    let end = after_prefix.find(JJDR_MARKER_SUFFIX)?;
    let json_slice = after_prefix[..end].trim();
    let mut parsed: JjdrReviewMarker = serde_json::from_str(json_slice).ok()?;
    parsed.reviewers = dedup_normalized_reviewers(&parsed.reviewers);
    let mut norm_map = BTreeMap::new();
    for (k, v) in parsed.reviewer_ts {
        if let Some(norm_k) = normalize_github_id(&k) {
            if v > 0 {
                norm_map.insert(norm_k, v);
            }
        }
    }
    parsed.reviewer_ts = norm_map;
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

/// Upsert (insert or merge) a hidden `jjdr:auto-review` marker at the end of `body`.
/// Preserves existing reviewers and their original per-reviewer timestamps while updating
/// `reviewer_ts` ONLY for `add_reviewers`, preventing side effects on unrelated teammates.
pub fn upsert_jjdr_review_marker(
    body: &str,
    add_reviewers: &[String],
    sha: &str,
    ts: i64,
) -> String {
    let existing = parse_jjdr_review_marker(body);
    let mut merged: Vec<String> = Vec::new();
    let mut reviewer_ts: BTreeMap<String, i64> = BTreeMap::new();

    if let Some(prev) = existing {
        for r in &prev.reviewers {
            merged.push(r.clone());
            let prev_ts = prev.reviewer_ts.get(r).copied().unwrap_or(prev.ts);
            if prev_ts > 0 {
                reviewer_ts.insert(r.clone(), prev_ts);
            }
        }
    }

    let normalized_add = dedup_normalized_reviewers(add_reviewers);
    for r in &normalized_add {
        merged.push(r.clone());
        if ts > 0 {
            reviewer_ts.insert(r.clone(), ts);
        }
    }
    let reviewers = dedup_normalized_reviewers(&merged);
    reviewer_ts.retain(|k, _| reviewers.iter().any(|r| r == k));

    let marker = JjdrReviewMarker {
        v: 2,
        reviewers,
        sha: sha.trim().to_ascii_lowercase(),
        ts,
        reviewer_ts,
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
/// Preserves remaining reviewers' timestamps intact (never bumps `marker.ts` on cancellation).
/// If no reviewers remain, strips the marker completely.
pub fn remove_reviewer_from_jjdr_marker(body: &str, reviewer_id: &str, _ts: i64) -> String {
    let Some(mut marker) = parse_jjdr_review_marker(body) else {
        return body.to_string();
    };
    let Some(target) = normalize_github_id(reviewer_id) else {
        return body.to_string();
    };

    // Backfill legacy v1 timestamps for remaining reviewers before removing target
    if marker.ts > 0 {
        for r in &marker.reviewers {
            marker.reviewer_ts.entry(r.clone()).or_insert(marker.ts);
        }
    }

    marker
        .reviewers
        .retain(|r| normalize_github_id(r).as_deref() != Some(target.as_str()));
    marker.reviewer_ts.remove(&target);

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
    fn upserts_merges_and_removes_hidden_marker_without_corrupting_pr_body() {
        let original = "## Summary\n- Fix login bug\n- Add unit tests";

        // 1. First jjdr request after PR was already created manually
        let body1 = upsert_jjdr_review_marker(
            original,
            &["@MinSu".into(), "younghee".into()],
            "SHA_V1",
            1_000,
        );
        assert!(body1.starts_with(original));
        let m1 = parse_jjdr_review_marker(&body1).expect("marker parsed");
        assert_eq!(m1.v, 2);
        assert_eq!(m1.reviewers, vec!["minsu", "younghee"]);
        assert_eq!(m1.sha, "sha_v1");
        assert_eq!(m1.ts, 1_000);
        assert_eq!(m1.effective_ts_for("MinSu"), 1_000);
        assert_eq!(m1.effective_ts_for("younghee"), 1_000);
        assert!(m1.includes_reviewer("MinSu"));
        assert!(!m1.includes_reviewer("stranger"));

        // 2. Adding a 3rd reviewer preserves minsu & younghee's original timestamps (1_000)
        let body2 = upsert_jjdr_review_marker(&body1, &["chulsoo".into()], "SHA_V2", 2_000);
        assert_eq!(body2.matches(JJDR_MARKER_PREFIX).count(), 1);
        let m2 = parse_jjdr_review_marker(&body2).expect("marker parsed");
        assert_eq!(m2.reviewers, vec!["minsu", "younghee", "chulsoo"]);
        assert_eq!(m2.sha, "sha_v2");
        assert_eq!(m2.ts, 2_000);
        assert_eq!(m2.effective_ts_for("minsu"), 1_000);
        assert_eq!(m2.effective_ts_for("younghee"), 1_000);
        assert_eq!(m2.effective_ts_for("chulsoo"), 2_000);

        // 3. Re-requesting younghee explicitly updates ONLY younghee's timestamp
        let body2b = upsert_jjdr_review_marker(&body2, &["younghee".into()], "SHA_V2", 2_500);
        let m2b = parse_jjdr_review_marker(&body2b).expect("marker parsed");
        assert_eq!(m2b.effective_ts_for("minsu"), 1_000);
        assert_eq!(m2b.effective_ts_for("younghee"), 2_500);
        assert_eq!(m2b.effective_ts_for("chulsoo"), 2_000);

        // 4. Removing one reviewer preserves remaining reviewers' timestamps without bumping ts
        let body3 = remove_reviewer_from_jjdr_marker(&body2b, "younghee", 9_999);
        let m3 = parse_jjdr_review_marker(&body3).expect("marker still present");
        assert_eq!(m3.reviewers, vec!["minsu", "chulsoo"]);
        assert_eq!(m3.ts, 2_500);
        assert_eq!(m3.effective_ts_for("minsu"), 1_000);
        assert_eq!(m3.effective_ts_for("chulsoo"), 2_000);
        assert!(!m3.reviewer_ts.contains_key("younghee"));

        // 5. Removing remaining reviewers strips marker cleanly back to original body
        let body4 = remove_reviewer_from_jjdr_marker(&body3, "minsu", 4_000);
        let body5 = remove_reviewer_from_jjdr_marker(&body4, "chulsoo", 5_000);
        assert_eq!(body5, original);
        assert!(parse_jjdr_review_marker(&body5).is_none());
    }

    #[test]
    fn parses_legacy_v1_marker_and_backfills_on_update() {
        let v1_body = "Body\n\n<!-- jjdr:auto-review {\"v\":1,\"reviewers\":[\"alice\"],\"sha\":\"abc\",\"ts\":1000} -->";
        let m1 = parse_jjdr_review_marker(v1_body).expect("v1 parsed");
        assert_eq!(m1.v, 1);
        assert_eq!(m1.effective_ts_for("alice"), 1000);

        // Adding bob backfills alice=1000 and sets bob=5000
        let v2_body = upsert_jjdr_review_marker(v1_body, &["bob".into()], "abc", 5000);
        let m2 = parse_jjdr_review_marker(&v2_body).expect("v2 parsed");
        assert_eq!(m2.v, 2);
        assert_eq!(m2.effective_ts_for("alice"), 1000);
        assert_eq!(m2.effective_ts_for("bob"), 5000);
    }

    #[test]
    fn handles_empty_pr_body_cleanly() {
        let b = upsert_jjdr_review_marker("", &["bob".into()], "abc", 10);
        let m = parse_jjdr_review_marker(&b).unwrap();
        assert_eq!(m.reviewers, vec!["bob"]);
        assert_eq!(m.effective_ts_for("bob"), 10);
        assert_eq!(remove_reviewer_from_jjdr_marker(&b, "bob", 20), "");
    }
}
