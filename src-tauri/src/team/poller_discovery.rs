use std::sync::Mutex;

use chrono::Utc;
use serde::Deserialize;
use tracing::warn;

use crate::team::github_api::GithubApiClient;
use crate::team::github_api_types::{
    api_base_url_for_host, percent_encode_query_value, EtagFetch,
};
use crate::team::identity::normalize_github_host;
use crate::team::remotes::extract_repo_url_from_pr_url;
use crate::team::types::normalize_repo_url;

pub const MAX_WATCHED_REPO_URLS: usize = 32;
pub const MAX_DISCOVERED_REPOS: usize = 32;
pub const DISCOVERY_COOLDOWN_EMPTY_MS: i64 = 180_000;
pub const DISCOVERY_COOLDOWN_WITH_REPOS_MS: i64 = 600_000;
pub const DISCOVERY_COOLDOWN_BG_MS: i64 = 1_200_000;

/// Compute adaptive discovery cooldown so `/search/issues` (30 req/min limit) is never hammered.
pub fn discovery_cooldown_ms(in_bg: bool, has_explicit_repos: bool) -> i64 {
    if in_bg {
        DISCOVERY_COOLDOWN_BG_MS
    } else if has_explicit_repos {
        DISCOVERY_COOLDOWN_WITH_REPOS_MS
    } else {
        DISCOVERY_COOLDOWN_EMPTY_MS
    }
}

#[derive(Debug, Default)]
pub struct DiscoveryState {
    pub last_run_ms: i64,
    pub cached_repos: Vec<String>,
}

impl DiscoveryState {
    pub fn reset_cooldown(&mut self) {
        self.last_run_ms = 0;
    }

    pub fn clear(&mut self) {
        self.last_run_ms = 0;
        self.cached_repos.clear();
    }
}

#[derive(Debug, Deserialize)]
struct GhIssueSearchItem {
    #[serde(default)]
    repository_url: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GhIssueSearchResponse {
    #[serde(default)]
    items: Vec<GhIssueSearchItem>,
}

/// Normalize explicit watched repo entries (`owner/repo` shorthand or full GitHub/GHE URLs)
/// using `preferred_host` when no host is present. Deduplicated and capped at `MAX_WATCHED_REPO_URLS`.
pub fn normalize_watched_repo_entries(entries: &[String], preferred_host: &str) -> Vec<String> {
    let host = normalize_github_host(preferred_host).unwrap_or_else(|| "github.com".to_string());
    let mut out = Vec::new();
    for raw in entries {
        let trimmed = raw.trim().trim_end_matches('/');
        if trimmed.is_empty() {
            continue;
        }
        let candidate = if trimmed.contains("://") || trimmed.starts_with("git@") {
            normalize_repo_url(trimmed)
        } else {
            let parts: Vec<&str> = trimmed.split('/').filter(|p| !p.is_empty()).collect();
            if parts.len() == 2 {
                normalize_repo_url(&format!("{}/{}/{}", host, parts[0], parts[1]))
            } else {
                normalize_repo_url(trimmed)
            }
        };
        if let Some(norm) = candidate {
            if !out.iter().any(|existing: &String| existing.eq_ignore_ascii_case(&norm)) {
                out.push(norm);
                if out.len() >= MAX_WATCHED_REPO_URLS {
                    break;
                }
            }
        }
    }
    out
}

/// Parse a normalized `host/owner/repo` URL from a GitHub `/search/issues` item.
/// Handles `https://api.github.com/repos/owner/repo`, GHE `https://host/api/v3/repos/owner/repo`,
/// and falls back to `html_url` (`https://host/owner/repo/pull/N`).
pub fn extract_repo_url_from_search_item(
    repository_url: Option<&str>,
    html_url: Option<&str>,
) -> Option<String> {
    if let Some(raw_repo) = repository_url.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(rest) = raw_repo.strip_prefix("https://api.github.com/repos/") {
            if let Some(norm) = normalize_repo_url(&format!("github.com/{}", rest)) {
                return Some(norm);
            }
        } else if let Some(rest) = raw_repo.strip_prefix("http://api.github.com/repos/") {
            if let Some(norm) = normalize_repo_url(&format!("github.com/{}", rest)) {
                return Some(norm);
            }
        } else if let Some(idx) = raw_repo.find("/api/v3/repos/") {
            let host_part = raw_repo[..idx]
                .trim_start_matches("https://")
                .trim_start_matches("http://")
                .trim_end_matches('/');
            let repo_part = &raw_repo[idx + "/api/v3/repos/".len()..];
            if !host_part.is_empty() && !repo_part.is_empty() {
                if let Some(norm) = normalize_repo_url(&format!("{}/{}", host_part, repo_part)) {
                    return Some(norm);
                }
            }
        }
    }
    html_url.and_then(extract_repo_url_from_pr_url)
}

/// Merge newly fetched discovery repositories with previously cached ones.
/// Replaces `prev_cached` cleanly when all expected queries returned fresh 200 payloads so
/// closed/merged repos are pruned instead of accumulating up to `MAX_DISCOVERED_REPOS` forever.
pub(crate) fn merge_discovered_repos(
    fresh_repos: Vec<String>,
    prev_cached: Vec<String>,
    modified_count: usize,
    expected_queries: usize,
) -> Vec<String> {
    if expected_queries > 0 && modified_count == expected_queries {
        fresh_repos
    } else if modified_count > 0 {
        if prev_cached.is_empty() {
            fresh_repos
        } else {
            let mut merged = fresh_repos;
            for old in prev_cached {
                if merged.len() >= MAX_DISCOVERED_REPOS {
                    break;
                }
                if !merged.iter().any(|r| r.eq_ignore_ascii_case(&old)) {
                    merged.push(old);
                }
            }
            merged
        }
    } else {
        prev_cached
    }
}

/// Discover repositories containing open PRs matching the enabled directions (`include_incoming`
/// for `review-requested:@me`, `include_authored` for `author:@me`), enabling Zero-Project
/// auto-review without any local root clone or manual repo list while cutting Search API usage
/// by 50% in single-direction roles (`receiving_only` or `outgoing_only`).
/// Short-circuits on Search/API rate-limit circuit breaker and always records `last_run_ms`
/// (even on failure) so transient errors never hammer `/search/issues` every poll tick.
#[allow(clippy::too_many_arguments)]
pub async fn discover_active_pr_repos(
    api: &GithubApiClient,
    host: &str,
    github_id: &str,
    in_bg: bool,
    has_explicit_repos: bool,
    include_incoming: bool,
    include_authored: bool,
    state: &Mutex<DiscoveryState>,
) -> Vec<String> {
    let clean_id = github_id.trim();
    if clean_id.is_empty() || (!include_incoming && !include_authored) {
        return Vec::new();
    }
    let now_ms = Utc::now().timestamp_millis();
    let cooldown = discovery_cooldown_ms(in_bg, has_explicit_repos);
    let prev_cached = {
        if let Ok(guard) = state.lock() {
            if guard.last_run_ms > 0 && now_ms.saturating_sub(guard.last_run_ms) < cooldown {
                return guard.cached_repos.clone();
            }
            guard.cached_repos.clone()
        } else {
            Vec::new()
        }
    };

    if api.is_search_rate_limited_now().is_some() || api.is_rate_limited_now().is_some() {
        return prev_cached;
    }

    let base = api_base_url_for_host(host);
    let mut results: Vec<(&'static str, Result<EtagFetch<GhIssueSearchResponse>, String>)> =
        Vec::with_capacity(2);
    let expected_queries = usize::from(include_incoming) + usize::from(include_authored);

    if include_incoming && include_authored {
        let q_review = percent_encode_query_value(&format!(
            "is:pr is:open review-requested:{}",
            clean_id
        ));
        let q_author = percent_encode_query_value(&format!("is:pr is:open author:{}", clean_id));
        let url_review = format!("{}/search/issues?q={}&per_page=30", base, q_review);
        let url_author = format!("{}/search/issues?q={}&per_page=30", base, q_author);
        let (res_review, res_author) = tokio::join!(
            api.get_json_with_etag::<GhIssueSearchResponse>(host, &url_review, true),
            api.get_json_with_etag::<GhIssueSearchResponse>(host, &url_author, true),
        );
        results.push(("review-requested", res_review));
        results.push(("author", res_author));
    } else if include_incoming {
        let q_review = percent_encode_query_value(&format!(
            "is:pr is:open review-requested:{}",
            clean_id
        ));
        let url_review = format!("{}/search/issues?q={}&per_page=30", base, q_review);
        let res_review = api
            .get_json_with_etag::<GhIssueSearchResponse>(host, &url_review, true)
            .await;
        results.push(("review-requested", res_review));
    } else if include_authored {
        let q_author = percent_encode_query_value(&format!("is:pr is:open author:{}", clean_id));
        let url_author = format!("{}/search/issues?q={}&per_page=30", base, q_author);
        let res_author = api
            .get_json_with_etag::<GhIssueSearchResponse>(host, &url_author, true)
            .await;
        results.push(("author", res_author));
    }

    let mut modified_count = 0usize;
    let mut fresh_repos: Vec<String> = Vec::new();

    for (label, res) in results {
        match res {
            Ok(EtagFetch::Modified(payload)) => {
                modified_count += 1;
                for item in payload.items {
                    if let Some(norm) = extract_repo_url_from_search_item(
                        item.repository_url.as_deref(),
                        item.html_url.as_deref(),
                    ) {
                        if !fresh_repos
                            .iter()
                            .any(|existing| existing.eq_ignore_ascii_case(&norm))
                        {
                            fresh_repos.push(norm);
                            if fresh_repos.len() >= MAX_DISCOVERED_REPOS {
                                break;
                            }
                        }
                    }
                }
            }
            Ok(EtagFetch::NotModified) => {}
            Err(err) => {
                warn!(
                    "Zero-project PR repo discovery ({}, host={}) failed: {}",
                    label, host, err
                );
            }
        }
    }

    let next_repos =
        merge_discovered_repos(fresh_repos, prev_cached, modified_count, expected_queries);

    // Always advance `last_run_ms` (even on error) to prevent 60s error-loop hammering on /search/issues.
    if let Ok(mut guard) = state.lock() {
        guard.last_run_ms = now_ms;
        guard.cached_repos = next_repos.clone();
    }

    next_repos
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_shorthand_and_full_watched_repo_urls() {
        let entries = vec![
            "org/repo-a".to_string(),
            "https://github.com/org/repo-a.git".to_string(),
            "github.sec.samsung.net/team/app/".to_string(),
            "team/service".to_string(),
            "   ".to_string(),
        ];
        let out = normalize_watched_repo_entries(&entries, "github.sec.samsung.net");
        assert_eq!(
            out,
            vec![
                "github.sec.samsung.net/org/repo-a".to_string(),
                "github.com/org/repo-a".to_string(),
                "github.sec.samsung.net/team/app".to_string(),
                "github.sec.samsung.net/team/service".to_string(),
            ]
        );
    }

    #[test]
    fn caps_watched_repo_entries_at_limit() {
        let entries: Vec<String> = (0..50).map(|i| format!("org/repo-{}", i)).collect();
        let out = normalize_watched_repo_entries(&entries, "github.com");
        assert_eq!(out.len(), MAX_WATCHED_REPO_URLS);
    }

    #[test]
    fn extracts_repo_url_from_github_and_ghe_search_items() {
        assert_eq!(
            extract_repo_url_from_search_item(
                Some("https://api.github.com/repos/octocat/hello-world"),
                None,
            ),
            Some("github.com/octocat/hello-world".to_string())
        );
        assert_eq!(
            extract_repo_url_from_search_item(
                Some("https://github.sec.samsung.net/api/v3/repos/mobile/jjdr"),
                None,
            ),
            Some("github.sec.samsung.net/mobile/jjdr".to_string())
        );
        assert_eq!(
            extract_repo_url_from_search_item(
                None,
                Some("https://github.sec.samsung.net/mobile/jjdr/pull/42"),
            ),
            Some("github.sec.samsung.net/mobile/jjdr".to_string())
        );
    }

    #[test]
    fn merges_discovered_repos_cleanly_for_single_and_dual_query_roles() {
        let prev = vec![
            "github.com/org/stale-repo".to_string(),
            "github.com/org/active-repo".to_string(),
        ];
        // Single-direction role (e.g. receiving_only): 1/1 modified replaces stale repos
        let single_pruned = merge_discovered_repos(
            vec!["github.com/org/active-repo".to_string()],
            prev.clone(),
            1,
            1,
        );
        assert_eq!(single_pruned, vec!["github.com/org/active-repo".to_string()]);

        // Dual-direction role (both): 1/2 modified (other 304) union-merges without dropping cached
        let dual_partial = merge_discovered_repos(
            vec!["github.com/org/new-repo".to_string()],
            prev.clone(),
            1,
            2,
        );
        assert_eq!(
            dual_partial,
            vec![
                "github.com/org/new-repo".to_string(),
                "github.com/org/stale-repo".to_string(),
                "github.com/org/active-repo".to_string(),
            ]
        );

        // Dual-direction role (both): 2/2 modified replaces cleanly
        let dual_full = merge_discovered_repos(
            vec!["github.com/org/new-repo".to_string()],
            prev.clone(),
            2,
            2,
        );
        assert_eq!(dual_full, vec!["github.com/org/new-repo".to_string()]);

        // 0 modified (all 304/error): preserves cached repos
        let unchanged = merge_discovered_repos(Vec::new(), prev.clone(), 0, 1);
        assert_eq!(unchanged, prev);
    }
}
