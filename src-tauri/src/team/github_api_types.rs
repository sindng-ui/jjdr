use chrono::DateTime;
use serde::Deserialize;

use crate::team::identity::normalize_github_host;
use crate::team::types::split_normalized_repo;

#[derive(Debug, Clone)]
pub enum EtagFetch<T> {
    NotModified,
    Modified(T),
}

#[derive(Debug, Clone, Default)]
pub struct RateLimitInfo {
    pub remaining: Option<u32>,
    pub reset_ms: Option<i64>,
    pub graphql_remaining: Option<u32>,
    pub graphql_reset_ms: Option<i64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct GhRateLimitBucket {
    #[serde(default)]
    pub limit: u32,
    #[serde(default)]
    pub remaining: u32,
    #[serde(default)]
    pub reset: i64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct GhRateLimitResources {
    #[serde(default)]
    pub core: Option<GhRateLimitBucket>,
    #[serde(default)]
    pub graphql: Option<GhRateLimitBucket>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct GhRateLimitResponse {
    #[serde(default)]
    pub resources: GhRateLimitResources,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GhRestUser {
    #[serde(default)]
    pub login: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GhRestLabel {
    #[serde(default)]
    pub name: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct GhRestBranchRef {
    #[serde(default, rename = "ref")]
    pub ref_name: String,
    #[serde(default)]
    pub sha: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GhRestPull {
    #[serde(default)]
    pub number: u64,
    #[serde(default)]
    pub html_url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub user: Option<GhRestUser>,
    #[serde(default)]
    pub base: GhRestBranchRef,
    #[serde(default)]
    pub head: GhRestBranchRef,
    #[serde(default)]
    pub labels: Vec<GhRestLabel>,
    #[serde(default)]
    pub requested_reviewers: Vec<GhRestUser>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GhRestReview {
    #[serde(default)]
    pub id: u64,
    #[serde(default)]
    pub user: Option<GhRestUser>,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub commit_id: Option<String>,
    #[serde(default)]
    pub submitted_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GhRestIssueComment {
    #[serde(default)]
    pub id: u64,
    #[serde(default)]
    pub user: Option<GhRestUser>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GhUserSearchResponse {
    #[serde(default)]
    pub items: Vec<GhRestUser>,
}

pub(crate) fn canonical_host_key(host: &str) -> String {
    normalize_github_host(host).unwrap_or_else(|| host.trim().to_ascii_lowercase())
}

/// Build the REST API base URL for GitHub.com, corporate GHE hosts, or localhost test servers.
pub fn api_base_url_for_host(host: &str) -> String {
    let trimmed = canonical_host_key(host);
    if trimmed == "github.com" {
        "https://api.github.com".to_string()
    } else if trimmed.starts_with("127.0.0.1:") || trimmed.starts_with("localhost:") {
        format!("http://{}", trimmed)
    } else {
        format!("https://{}/api/v3", trimmed)
    }
}

/// Canonical URL for page-1 open pulls list endpoint (shared by poller & ETag invalidation).
pub fn open_pulls_endpoint_url(norm_repo: &str) -> Option<String> {
    let (host, owner, repo) = split_normalized_repo(norm_repo)?;
    let base = api_base_url_for_host(&host);
    Some(format!(
        "{}/repos/{}/{}/pulls?state=open&sort=updated&direction=desc&per_page=100",
        base, owner, repo
    ))
}

/// Canonical URL for page-1 PR reviews endpoint (used to synchronize ETag eviction with review caches).
pub fn pr_reviews_endpoint_url(norm_repo: &str, pr_number: u64) -> Option<String> {
    let (host, owner, repo) = split_normalized_repo(norm_repo)?;
    let base = api_base_url_for_host(&host);
    Some(format!(
        "{}/repos/{}/{}/pulls/{}/reviews?per_page=100",
        base, owner, repo, pr_number
    ))
}

/// Canonical URL for PR issue comments endpoint (used to synchronize ETag eviction with comment caches).
pub fn pr_issue_comments_endpoint_url(norm_repo: &str, pr_number: u64) -> Option<String> {
    let (host, owner, repo) = split_normalized_repo(norm_repo)?;
    let base = api_base_url_for_host(&host);
    Some(format!(
        "{}/repos/{}/{}/issues/{}/comments?per_page=100",
        base, owner, repo, pr_number
    ))
}

pub fn parse_rfc3339_ms(raw: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(raw.trim())
        .ok()
        .map(|dt| dt.timestamp_millis())
}

pub fn percent_encode_query_value(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else if b == b' ' {
            out.push('+');
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}
