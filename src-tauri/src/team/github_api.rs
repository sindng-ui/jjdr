use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::RwLock;
use std::time::{Duration, Instant};

use chrono::DateTime;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use tokio::process::Command;

use crate::team::identity::normalize_github_host;
use crate::team::types::{normalize_github_id, split_normalized_repo, GithubTestResult};

const MAX_ETAG_CACHE_ENTRIES: usize = 512;

#[derive(Debug, Clone)]
pub enum EtagFetch<T> {
    NotModified,
    Modified(T),
}

#[derive(Debug, Clone, Default)]
pub struct RateLimitInfo {
    pub remaining: Option<u32>,
    pub reset_ms: Option<i64>,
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
    pub user: Option<GhRestUser>,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub commit_id: Option<String>,
    #[serde(default)]
    pub submitted_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GhRestIssueComment {
    #[serde(default)]
    pub user: Option<GhRestUser>,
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

fn canonical_host_key(host: &str) -> String {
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

/// In-process HTTP client for GitHub / GHE REST APIs with ETag (`If-None-Match` -> `304`) caching
/// and zero subprocess overhead per poll tick.
pub struct GithubApiClient {
    http: reqwest::Client,
    tokens: RwLock<HashMap<String, String>>,
    etags: RwLock<HashMap<String, String>>,
    rate_limit: RwLock<RateLimitInfo>,
    etag_hits: AtomicU64,
    total_requests: AtomicU64,
}

impl GithubApiClient {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(12))
            .pool_max_idle_per_host(6)
            .user_agent(concat!("jjdr/", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            http,
            tokens: RwLock::new(HashMap::new()),
            etags: RwLock::new(HashMap::new()),
            rate_limit: RwLock::new(RateLimitInfo::default()),
            etag_hits: AtomicU64::new(0),
            total_requests: AtomicU64::new(0),
        }
    }

    pub fn etag_hit_count(&self) -> u64 {
        self.etag_hits.load(Ordering::Relaxed)
    }

    pub fn total_request_count(&self) -> u64 {
        self.total_requests.load(Ordering::Relaxed)
    }

    pub fn rate_limit_info(&self) -> RateLimitInfo {
        self.rate_limit
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    /// Clear cached ETags (e.g. when user changes config or forces a full refresh).
    pub fn clear_etag_cache(&self) {
        if let Ok(mut g) = self.etags.write() {
            g.clear();
        }
    }

    pub fn clear_etag_for_url(&self, url: &str) {
        if let Ok(mut g) = self.etags.write() {
            g.remove(url);
        }
    }

    #[cfg(test)]
    pub fn seed_test_token(&self, host: &str, token: &str) {
        if let Ok(mut g) = self.tokens.write() {
            g.insert(host.to_ascii_lowercase(), token.to_string());
        }
    }

    pub async fn resolve_token(&self, host: &str) -> Result<String, String> {
        let key = canonical_host_key(host);
        if let Ok(guard) = self.tokens.read() {
            if let Some(tok) = guard.get(&key) {
                return Ok(tok.clone());
            }
        }
        let fetched = fetch_gh_auth_token(&key).await?;
        if let Ok(mut guard) = self.tokens.write() {
            guard.insert(key, fetched.clone());
        }
        Ok(fetched)
    }

    fn invalidate_token(&self, host: &str) {
        let key = canonical_host_key(host);
        if let Ok(mut guard) = self.tokens.write() {
            guard.remove(&key);
        }
    }

    fn update_rate_limit_headers(&self, headers: &reqwest::header::HeaderMap) {
        let remaining = headers
            .get("x-ratelimit-remaining")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u32>().ok());
        let reset_ms = headers
            .get("x-ratelimit-reset")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<i64>().ok())
            .map(|secs| secs * 1000);

        if remaining.is_some() || reset_ms.is_some() {
            if let Ok(mut guard) = self.rate_limit.write() {
                if remaining.is_some() {
                    guard.remaining = remaining;
                }
                if reset_ms.is_some() {
                    guard.reset_ms = reset_ms;
                }
            }
        }
    }

    /// Perform a conditional GET request using `If-None-Match` when an ETag is cached.
    /// Returns `Ok(EtagFetch::NotModified)` on HTTP 304 without consuming GitHub rate limit.
    pub async fn get_json_with_etag<T: DeserializeOwned>(
        &self,
        host: &str,
        url: &str,
        use_etag: bool,
    ) -> Result<EtagFetch<T>, String> {
        for attempt in 0..2 {
            let token = self.resolve_token(host).await?;
            let cached_etag = if use_etag {
                self.etags.read().ok().and_then(|g| g.get(url).cloned())
            } else {
                None
            };

            let mut req = self
                .http
                .get(url)
                .header(reqwest::header::ACCEPT, "application/vnd.github+json")
                .header("X-GitHub-Api-Version", "2022-11-28")
                .bearer_auth(&token);

            if let Some(ref etag) = cached_etag {
                req = req.header(reqwest::header::IF_NONE_MATCH, etag);
            }

            self.total_requests.fetch_add(1, Ordering::Relaxed);
            let resp = req
                .send()
                .await
                .map_err(|e| format!("GitHub API request failed ({}): {}", host, e))?;

            self.update_rate_limit_headers(resp.headers());
            let status = resp.status();

            if status == reqwest::StatusCode::NOT_MODIFIED {
                self.etag_hits.fetch_add(1, Ordering::Relaxed);
                return Ok(EtagFetch::NotModified);
            }

            if status == reqwest::StatusCode::UNAUTHORIZED && attempt == 0 {
                self.invalidate_token(host);
                continue;
            }

            if !status.is_success() {
                let code = status.as_u16();
                let body = resp.text().await.unwrap_or_default();
                let snippet: String = body.chars().take(180).collect();
                return Err(format!("GitHub HTTP {} ({}): {}", code, url, snippet));
            }

            if let Some(new_etag) = resp
                .headers()
                .get(reqwest::header::ETAG)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
            {
                if let Ok(mut guard) = self.etags.write() {
                    if guard.len() >= MAX_ETAG_CACHE_ENTRIES && !guard.contains_key(url) {
                        guard.clear();
                    }
                    guard.insert(url.to_string(), new_etag);
                }
            }

            let parsed = resp
                .json::<T>()
                .await
                .map_err(|e| format!("Invalid GitHub JSON from {}: {}", url, e))?;
            return Ok(EtagFetch::Modified(parsed));
        }
        Err(format!("GitHub auth failed for {} (check `gh auth login`)", host))
    }

    pub async fn fetch_open_pulls_with_etag(
        &self,
        norm_repo: &str,
        use_etag: bool,
    ) -> Result<EtagFetch<Vec<GhRestPull>>, String> {
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let url = format!(
            "{}/repos/{}/{}/pulls?state=open&sort=updated&direction=desc&per_page=30",
            base, owner, repo
        );
        self.get_json_with_etag(&host, &url, use_etag).await
    }

    pub async fn fetch_pr_reviews_with_etag(
        &self,
        norm_repo: &str,
        pr_number: u64,
        use_etag: bool,
    ) -> Result<EtagFetch<Vec<GhRestReview>>, String> {
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let url = format!(
            "{}/repos/{}/{}/pulls/{}/reviews?per_page=100",
            base, owner, repo, pr_number
        );
        self.get_json_with_etag(&host, &url, use_etag).await
    }

    /// One-shot fetch of recent PR issue comments (`gh pr comment` path) used ONLY at job
    /// completion verification time (never inside periodic polling loops).
    pub async fn fetch_pr_issue_comments(
        &self,
        norm_repo: &str,
        pr_number: u64,
    ) -> Result<Vec<GhRestIssueComment>, String> {
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let url = format!(
            "{}/repos/{}/{}/issues/{}/comments?per_page=30&sort=updated&direction=desc",
            base, owner, repo, pr_number
        );
        match self
            .get_json_with_etag::<Vec<GhRestIssueComment>>(&host, &url, false)
            .await?
        {
            EtagFetch::Modified(list) => Ok(list),
            EtagFetch::NotModified => Ok(Vec::new()),
        }
    }

    pub async fn fetch_collaborators_or_assignees(
        &self,
        norm_repo: &str,
    ) -> Result<(Vec<GhRestUser>, &'static str), String> {
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let collab_url = format!(
            "{}/repos/{}/{}/collaborators?affiliation=all&per_page=100",
            base, owner, repo
        );
        match self.get_json_with_etag::<Vec<GhRestUser>>(&host, &collab_url, false).await {
            Ok(EtagFetch::Modified(users)) => return Ok((users, "collaborator")),
            Ok(EtagFetch::NotModified) => {}
            Err(err) => {
                // Non-admin / read-only users commonly get 403 on `/collaborators`; fall back to `/assignees`.
                if !err.contains("HTTP 403") && !err.contains("HTTP 404") {
                    // Still attempt `/assignees` as graceful fallback for corporate GHE permission policies
                    tracing::debug!("collaborators lookup fallback for {}: {}", norm_repo, err);
                }
            }
        }

        let assignees_url = format!(
            "{}/repos/{}/{}/assignees?per_page=100",
            base, owner, repo
        );
        match self
            .get_json_with_etag::<Vec<GhRestUser>>(&host, &assignees_url, false)
            .await?
        {
            EtagFetch::Modified(users) => Ok((users, "assignee")),
            EtagFetch::NotModified => Ok((Vec::new(), "assignee")),
        }
    }

    pub async fn search_users(
        &self,
        host: &str,
        query: &str,
    ) -> Result<Vec<GhRestUser>, String> {
        let q = query.trim().trim_start_matches('@');
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let base = api_base_url_for_host(host);
        let full_q = format!("{} type:user", q);
        let url = format!(
            "{}/search/users?q={}&per_page=20",
            base,
            percent_encode_query_value(&full_q)
        );
        match self
            .get_json_with_etag::<GhUserSearchResponse>(host, &url, false)
            .await?
        {
            EtagFetch::Modified(resp) => Ok(resp.items),
            EtagFetch::NotModified => Ok(Vec::new()),
        }
    }

    pub async fn request_pr_reviewers(
        &self,
        norm_repo: &str,
        pr_number: u64,
        reviewers: &[String],
    ) -> Result<(), String> {
        if reviewers.is_empty() {
            return Ok(());
        }
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let url = format!(
            "{}/repos/{}/{}/pulls/{}/requested_reviewers",
            base, owner, repo, pr_number
        );
        let token = self.resolve_token(&host).await?;
        let resp = self
            .http
            .post(&url)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .bearer_auth(&token)
            .json(&serde_json::json!({ "reviewers": reviewers }))
            .send()
            .await
            .map_err(|e| format!("Failed to request PR reviewers: {}", e))?;

        self.update_rate_limit_headers(resp.headers());
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("GitHub HTTP {}: {}", code, text.chars().take(200).collect::<String>()));
        }
        // Invalidate pulls ETag so next sync reflects the newly requested reviewers immediately
        let pulls_url = format!(
            "{}/repos/{}/{}/pulls?state=open&sort=updated&direction=desc&per_page=30",
            base, owner, repo
        );
        self.clear_etag_for_url(&pulls_url);
        Ok(())
    }

    pub async fn remove_pr_reviewers(
        &self,
        norm_repo: &str,
        pr_number: u64,
        reviewers: &[String],
    ) -> Result<(), String> {
        if reviewers.is_empty() {
            return Ok(());
        }
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let url = format!(
            "{}/repos/{}/{}/pulls/{}/requested_reviewers",
            base, owner, repo, pr_number
        );
        let token = self.resolve_token(&host).await?;
        let resp = self
            .http
            .delete(&url)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .bearer_auth(&token)
            .json(&serde_json::json!({ "reviewers": reviewers }))
            .send()
            .await
            .map_err(|e| format!("Failed to remove PR reviewers: {}", e))?;

        self.update_rate_limit_headers(resp.headers());
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("GitHub HTTP {}: {}", code, text.chars().take(200).collect::<String>()));
        }
        let pulls_url = format!(
            "{}/repos/{}/{}/pulls?state=open&sort=updated&direction=desc&per_page=30",
            base, owner, repo
        );
        self.clear_etag_for_url(&pulls_url);
        Ok(())
    }

    pub async fn fetch_pr_detail(
        &self,
        norm_repo: &str,
        pr_number: u64,
    ) -> Result<GhRestPull, String> {
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let url = format!("{}/repos/{}/{}/pulls/{}", base, owner, repo, pr_number);
        match self.get_json_with_etag::<GhRestPull>(&host, &url, false).await? {
            EtagFetch::Modified(pr) => Ok(pr),
            EtagFetch::NotModified => Err(format!("Unexpected 304 for PR #{}", pr_number)),
        }
    }

    pub async fn fetch_pr_body(&self, norm_repo: &str, pr_number: u64) -> Result<String, String> {
        let pr = self.fetch_pr_detail(norm_repo, pr_number).await?;
        Ok(pr.body.unwrap_or_default())
    }

    pub async fn update_pr_body(
        &self,
        norm_repo: &str,
        pr_number: u64,
        body: &str,
    ) -> Result<(), String> {
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let url = format!("{}/repos/{}/{}/pulls/{}", base, owner, repo, pr_number);
        let token = self.resolve_token(&host).await?;
        let resp = self
            .http
            .patch(&url)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .bearer_auth(&token)
            .json(&serde_json::json!({ "body": body }))
            .send()
            .await
            .map_err(|e| format!("Failed to update PR body marker: {}", e))?;

        self.update_rate_limit_headers(resp.headers());
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!(
                "GitHub HTTP {} updating PR body: {}",
                code,
                text.chars().take(180).collect::<String>()
            ));
        }
        let pulls_url = format!(
            "{}/repos/{}/{}/pulls?state=open&sort=updated&direction=desc&per_page=30",
            base, owner, repo
        );
        self.clear_etag_for_url(&pulls_url);
        Ok(())
    }

    /// 1-click connection diagnostic from Settings modal: checks token + `/user` + rate limit.
    pub async fn test_connection(
        &self,
        host: &str,
        watched_repos_count: usize,
    ) -> GithubTestResult {
        let start = Instant::now();
        let base = api_base_url_for_host(host);
        let url = format!("{}/user", base);

        match self.get_json_with_etag::<GhRestUser>(host, &url, false).await {
            Ok(EtagFetch::Modified(user)) => {
                let rl = self.rate_limit_info();
                GithubTestResult {
                    ok: true,
                    latency_ms: start.elapsed().as_millis() as u64,
                    github_id: normalize_github_id(&user.login),
                    api_host: Some(host.to_string()),
                    watched_repos_count,
                    rate_limit_remaining: rl.remaining,
                    error: None,
                }
            }
            Ok(EtagFetch::NotModified) => {
                let rl = self.rate_limit_info();
                GithubTestResult {
                    ok: true,
                    latency_ms: start.elapsed().as_millis() as u64,
                    github_id: None,
                    api_host: Some(host.to_string()),
                    watched_repos_count,
                    rate_limit_remaining: rl.remaining,
                    error: None,
                }
            }
            Err(err) => GithubTestResult {
                ok: false,
                latency_ms: start.elapsed().as_millis() as u64,
                github_id: None,
                api_host: Some(host.to_string()),
                watched_repos_count,
                rate_limit_remaining: self.rate_limit_info().remaining,
                error: Some(err),
            },
        }
    }
}

async fn fetch_gh_auth_token(host: &str) -> Result<String, String> {
    let mut cmd = Command::new("gh");
    cmd.kill_on_drop(true);
    cmd.args(["auth", "token", "--hostname", host]);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let output = tokio::time::timeout(Duration::from_secs(6), cmd.output())
        .await
        .map_err(|_| format!("`gh auth token --hostname {}` timed out (6s)", host))?
        .map_err(|e| format!("failed to run gh CLI: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!(
                "No GitHub auth token found for '{}' (run `gh auth login --hostname {}`)",
                host, host
            )
        } else {
            stderr
        });
    }

    let token = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if token.is_empty() {
        Err(format!("Empty GitHub auth token for '{}'", host))
    } else {
        Ok(token)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn resolves_github_dot_com_and_enterprise_api_bases() {
        assert_eq!(api_base_url_for_host("github.com"), "https://api.github.com");
        assert_eq!(
            api_base_url_for_host("github.corp.company.com"),
            "https://github.corp.company.com/api/v3"
        );
    }

    #[tokio::test]
    async fn conditional_etag_returns_200_then_304_and_tracks_rate_limit() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let host = format!("127.0.0.1:{}", addr.port());

        let server = tokio::spawn(async move {
            // Request 1: expect no If-None-Match -> return 200 OK + ETag + RateLimit
            let (mut s1, _) = listener.accept().await.unwrap();
            let mut buf1 = [0u8; 4096];
            let n1 = s1.read(&mut buf1).await.unwrap();
            let req1 = String::from_utf8_lossy(&buf1[..n1]);
            assert!(req1.contains("authorization: Bearer test-token") || req1.contains("Authorization: Bearer test-token"));
            let body = r#"[{"number":7,"html_url":"https://example.com/o/r/pull/7","title":"Test PR","state":"open","draft":false,"created_at":"2026-12-01T10:00:00Z","updated_at":"2026-12-01T10:05:00Z","user":{"login":"alice"},"base":{"ref":"main","sha":"111"},"head":{"ref":"feat/x","sha":"abc123"},"labels":[],"requested_reviewers":[{"login":"bob"}]}]"#;
            let resp1 = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nETag: W/\"etag-v1\"\r\nX-RateLimit-Remaining: 4999\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            s1.write_all(resp1.as_bytes()).await.unwrap();

            // Request 2: expect If-None-Match: W/"etag-v1" -> return 304 Not Modified
            let (mut s2, _) = listener.accept().await.unwrap();
            let mut buf2 = [0u8; 4096];
            let n2 = s2.read(&mut buf2).await.unwrap();
            let req2 = String::from_utf8_lossy(&buf2[..n2]).to_ascii_lowercase();
            assert!(req2.contains("if-none-match: w/\"etag-v1\""));
            let resp2 = "HTTP/1.1 304 Not Modified\r\nETag: W/\"etag-v1\"\r\nX-RateLimit-Remaining: 4999\r\nConnection: close\r\n\r\n";
            s2.write_all(resp2.as_bytes()).await.unwrap();
        });

        let api = GithubApiClient::new();
        api.seed_test_token(&host, "test-token");
        let norm_repo = format!("{}/org/repo", host);

        let first = api.fetch_open_pulls_with_etag(&norm_repo, true).await.unwrap();
        match first {
            EtagFetch::Modified(pulls) => {
                assert_eq!(pulls.len(), 1);
                assert_eq!(pulls[0].number, 7);
                assert_eq!(pulls[0].head.sha, "abc123");
            }
            EtagFetch::NotModified => panic!("expected 200 Modified on first request"),
        }
        assert_eq!(api.rate_limit_info().remaining, Some(4999));
        assert_eq!(api.etag_hit_count(), 0);

        let second = api.fetch_open_pulls_with_etag(&norm_repo, true).await.unwrap();
        assert!(matches!(second, EtagFetch::NotModified));
        assert_eq!(api.etag_hit_count(), 1);
        assert_eq!(api.total_request_count(), 2);

        server.await.unwrap();
    }
}
