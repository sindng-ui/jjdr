use serde::{Deserialize, Serialize};

use crate::team::types::normalize_github_id;

pub const JJDR_MARKER_PREFIX: &str = "<!-- jjdr:auto-review ";
pub const JJDR_MARKER_SUFFIX: &str = " -->";

/// Compact hidden HTML comment marker embedded at the bottom of a PR's body
/// whenever a review is requested through `jjdr`.
/// Invisible in GitHub's rendered PR UI, causes zero comment/email noise,
/// requires zero extra polling API calls (`GET /pulls` already includes `body`),
/// and works for all PR authors including forked-repo contributors.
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
}

/// Extract the hidden `<!-- jjdr:auto-review {...} -->` marker from a PR body, if present.
pub fn parse_jjdr_review_marker(body: &str) -> Option<JjdrReviewMarker> {
    let start = body.rfind(JJDR_MARKER_PREFIX)?;
    let after_prefix = &body[start + JJDR_MARKER_PREFIX.len()..];
    let end = after_prefix.find(JJDR_MARKER_SUFFIX)?;
    let json_slice = after_prefix[..end].trim();
    let mut parsed: JjdrReviewMarker = serde_json::from_str(json_slice).ok()?;
    parsed.reviewers = dedup_normalized_reviewers(&parsed.reviewers);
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
/// Preserves existing reviewers already requested via `jjdr` on this PR while adding `add_reviewers`,
/// and updates `sha` and `ts` to the latest request.
pub fn upsert_jjdr_review_marker(
    body: &str,
    add_reviewers: &[String],
    sha: &str,
    ts: i64,
) -> String {
    let existing = parse_jjdr_review_marker(body);
    let mut merged: Vec<String> = existing
        .map(|m| m.reviewers)
        .unwrap_or_default();
    merged.extend(add_reviewers.iter().cloned());
    let reviewers = dedup_normalized_reviewers(&merged);

    let marker = JjdrReviewMarker {
        v: 1,
        reviewers,
        sha: sha.trim().to_ascii_lowercase(),
        ts,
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
/// If no reviewers remain, strips the marker completely.
pub fn remove_reviewer_from_jjdr_marker(body: &str, reviewer_id: &str, ts: i64) -> String {
    let Some(mut marker) = parse_jjdr_review_marker(body) else {
        return body.to_string();
    };
    let Some(target) = normalize_github_id(reviewer_id) else {
        return body.to_string();
    };
    marker
        .reviewers
        .retain(|r| normalize_github_id(r).as_deref() != Some(target.as_str()));

    let clean_body = strip_jjdr_review_marker(body);
    if marker.reviewers.is_empty() {
        return clean_body;
    }

    marker.ts = ts;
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
        assert_eq!(m1.reviewers, vec!["minsu", "younghee"]);
        assert_eq!(m1.sha, "sha_v1");
        assert_eq!(m1.ts, 1_000);
        assert!(m1.includes_reviewer("MinSu"));
        assert!(!m1.includes_reviewer("stranger"));

        // 2. Adding a 3rd reviewer merges cleanly without duplicating marker blocks
        let body2 = upsert_jjdr_review_marker(&body1, &["chulsoo".into()], "SHA_V2", 2_000);
        assert_eq!(body2.matches(JJDR_MARKER_PREFIX).count(), 1);
        let m2 = parse_jjdr_review_marker(&body2).expect("marker parsed");
        assert_eq!(m2.reviewers, vec!["minsu", "younghee", "chulsoo"]);
        assert_eq!(m2.sha, "sha_v2");
        assert_eq!(m2.ts, 2_000);

        // 3. Removing one reviewer preserves the rest
        let body3 = remove_reviewer_from_jjdr_marker(&body2, "younghee", 3_000);
        let m3 = parse_jjdr_review_marker(&body3).expect("marker still present");
        assert_eq!(m3.reviewers, vec!["minsu", "chulsoo"]);

        // 4. Removing remaining reviewers strips marker cleanly back to original body
        let body4 = remove_reviewer_from_jjdr_marker(&body3, "minsu", 4_000);
        let body5 = remove_reviewer_from_jjdr_marker(&body4, "chulsoo", 5_000);
        assert_eq!(body5, original);
        assert!(parse_jjdr_review_marker(&body5).is_none());
    }

    #[test]
    fn handles_empty_pr_body_cleanly() {
        let b = upsert_jjdr_review_marker("", &["bob".into()], "abc", 10);
        let m = parse_jjdr_review_marker(&b).unwrap();
        assert_eq!(m.reviewers, vec!["bob"]);
        assert_eq!(remove_reviewer_from_jjdr_marker(&b, "bob", 20), "");
    }
}
