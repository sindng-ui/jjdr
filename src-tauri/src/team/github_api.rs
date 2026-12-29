use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::RwLock;
use std::time::Duration;

use chrono::Utc;
use serde::de::DeserializeOwned;
use tokio::process::Command;
use tokio::sync::Semaphore;

pub use crate::team::github_api_types::{
    api_base_url_for_host, open_pulls_endpoint_url, parse_rfc3339_ms, percent_encode_query_value,
    pr_issue_comments_endpoint_url, pr_reviews_endpoint_url, EtagFetch, GhRateLimitResponse,
    GhRestBranchRef, GhRestIssueComment, GhRestLabel, GhRestPull, GhRestReview, GhRestUser,
    GhUserSearchResponse, RateLimitInfo,
};
use crate::team::github_api_types::canonical_host_key;
use crate::team::rate_limit::{parse_rate_limit_block, should_update_primary_rate_limit};
use crate::team::types::split_normalized_repo;

const MAX_ETAG_CACHE_ENTRIES: usize = 512;
const MAX_REVIEW_PAGES: u8 = 10;
const MAX_CONCURRENT_API_REQUESTS: usize = 3;
const FREE_RATE_LIMIT_PROBE_COOLDOWN_MS: i64 = 5 * 60 * 1_000;

/// In-process HTTP client for GitHub / GHE REST APIs with ETag (`If-None-Match` -> `304`) caching
/// and zero subprocess overhead per poll tick.
pub struct GithubApiClient {
    http: reqwest::Client,
    api_semaphore: Semaphore,
    tokens: RwLock<HashMap<String, String>>,
    etags: RwLock<HashMap<String, String>>,
    rate_limit: RwLock<RateLimitInfo>,
    rate_limit_blocked_until_ms: AtomicI64,
    graphql_blocked_until_ms: AtomicI64,
    search_blocked_until_ms: AtomicI64,
    server_clock_offset_ms: AtomicI64,
    last_rate_limit_probe_ms: AtomicI64,
    etag_hits: AtomicU64,
    total_requests: AtomicU64,
}

impl GithubApiClient {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .tcp_keepalive(Duration::from_secs(30))
            .pool_idle_timeout(Duration::from_secs(45))
            .pool_max_idle_per_host(6)
            .user_agent(concat!("jjdr/", env!("JJDR_APP_VERSION")))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            http,
            api_semaphore: Semaphore::new(MAX_CONCURRENT_API_REQUESTS),
            tokens: RwLock::new(HashMap::new()),
            etags: RwLock::new(HashMap::new()),
            rate_limit: RwLock::new(RateLimitInfo::default()),
            rate_limit_blocked_until_ms: AtomicI64::new(0),
            graphql_blocked_until_ms: AtomicI64::new(0),
            search_blocked_until_ms: AtomicI64::new(0),
            server_clock_offset_ms: AtomicI64::new(0),
            last_rate_limit_probe_ms: AtomicI64::new(0),
            etag_hits: AtomicU64::new(0),
            total_requests: AtomicU64::new(0),
        }
    }

    /// Estimated `server_now_ms - local_now_ms` derived from recent GitHub HTTP `Date` headers.
    pub fn server_clock_offset_ms(&self) -> i64 {
        self.server_clock_offset_ms.load(Ordering::Relaxed)
    }

    /// Estimated current GitHub server time (epoch ms), compensating for local Windows clock skew.
    pub fn estimated_server_now_ms(&self) -> i64 {
        Utc::now()
            .timestamp_millis()
            .saturating_add(self.server_clock_offset_ms())
    }

    pub(crate) fn update_server_clock_from_headers(&self, headers: &reqwest::header::HeaderMap) {
        let Some(raw_date) = headers
            .get(reqwest::header::DATE)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return;
        };
        if let Ok(dt) = chrono::DateTime::parse_from_rfc2822(raw_date) {
            let server_ms = dt.timestamp_millis();
            let local_ms = Utc::now().timestamp_millis();
            let offset = server_ms.saturating_sub(local_ms);
            // Ignore absurdly corrupted dates (> 24h drift) to keep timestamps sane.
            if offset.abs() <= 24 * 60 * 60 * 1_000 {
                self.server_clock_offset_ms.store(offset, Ordering::Relaxed);
            }
        }
    }

    pub(crate) fn handle_rate_limit_response(
        &self,
        code: u16,
        headers: &reqwest::header::HeaderMap,
        body: &str,
        is_search: bool,
    ) -> Option<String> {
        let retry_after = headers
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.trim().parse::<u64>().ok());
        let remaining = headers
            .get("x-ratelimit-remaining")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.trim().parse::<u32>().ok());
        let reset_secs = headers
            .get("x-ratelimit-reset")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.trim().parse::<i64>().ok());
        if let Some(decision) = parse_rate_limit_block(
            code,
            retry_after,
            remaining,
            reset_secs,
            body,
            self.estimated_server_now_ms(),
            is_search,
        ) {
            self.record_rate_limit_block(decision.blocked_until_ms, decision.is_search);
            Some(decision.reason)
        } else {
            None
        }
    }

    /// Returns the active primary API circuit-breaker deadline (server epoch ms) if blocked right now.
    pub fn is_rate_limited_now(&self) -> Option<i64> {
        let until = self.rate_limit_blocked_until_ms.load(Ordering::Relaxed);
        if until > self.estimated_server_now_ms() {
            Some(until)
        } else {
            None
        }
    }

    /// Returns the active `/search/*` circuit-breaker deadline (server epoch ms) if blocked right now.
    pub fn is_search_rate_limited_now(&self) -> Option<i64> {
        let until = self.search_blocked_until_ms.load(Ordering::Relaxed);
        if until > self.estimated_server_now_ms() {
            Some(until)
        } else {
            None
        }
    }

    pub fn blocked_until_ms(&self) -> i64 {
        self.rate_limit_blocked_until_ms.load(Ordering::Relaxed)
    }

    /// Returns the active GraphQL quota exhaustion deadline (server epoch ms), separate from
    /// REST `core` so GraphQL exhaustion never blocks REST polling or completion verification.
    pub fn is_graphql_rate_limited_now(&self) -> Option<i64> {
        let until = self.graphql_blocked_until_ms.load(Ordering::Relaxed);
        if until > self.estimated_server_now_ms() {
            Some(until)
        } else {
            None
        }
    }

    pub fn graphql_blocked_until_ms(&self) -> i64 {
        self.graphql_blocked_until_ms.load(Ordering::Relaxed)
    }

    pub fn core_remaining(&self) -> Option<u32> {
        self.rate_limit_info().remaining
    }

    fn record_graphql_rate_limit_block(&self, blocked_until_ms: i64) {
        let _ = self
            .graphql_blocked_until_ms
            .fetch_max(blocked_until_ms, Ordering::Relaxed);
    }

    fn record_rate_limit_block(&self, blocked_until_ms: i64, is_search: bool) {
        let target = if is_search {
            &self.search_blocked_until_ms
        } else {
            &self.rate_limit_blocked_until_ms
        };
        let _ = target.fetch_max(blocked_until_ms, Ordering::Relaxed);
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

    /// Returns the stricter (minimum) remaining quota across REST (`core`) and `graphql`,
    /// because `gh` CLI commands primarily consume GraphQL while jjdr's poller uses REST.
    pub fn effective_remaining(&self) -> Option<u32> {
        let info = self.rate_limit_info();
        match (info.remaining, info.graphql_remaining) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        }
    }

    /// Returns the reset timestamp corresponding to the tighter quota bucket (`core` vs `graphql`).
    pub fn effective_reset_ms(&self) -> Option<i64> {
        let info = self.rate_limit_info();
        match (info.remaining, info.graphql_remaining) {
            (Some(a), Some(b)) if b < a => info.graphql_reset_ms.or(info.reset_ms),
            (None, Some(_)) => info.graphql_reset_ms.or(info.reset_ms),
            _ => info.reset_ms.or(info.graphql_reset_ms),
        }
    }

    /// Probes GitHub's zero-quota `GET /rate_limit` endpoint (at most once per 5 minutes)
    /// to monitor both REST (`core`) and `graphql` remaining budgets without spending quota.
    pub async fn probe_rate_limit_free(&self, host: &str) {
        let now_ms = Utc::now().timestamp_millis();
        let prev = self.last_rate_limit_probe_ms.load(Ordering::Relaxed);
        if prev > 0 && now_ms.saturating_sub(prev) < FREE_RATE_LIMIT_PROBE_COOLDOWN_MS {
            return;
        }
        if self
            .last_rate_limit_probe_ms
            .compare_exchange(prev, now_ms, Ordering::SeqCst, Ordering::Relaxed)
            .is_err()
        {
            return;
        }
        let Ok(token) = self.resolve_token(host).await else {
            return;
        };
        let url = format!("{}/rate_limit", api_base_url_for_host(host));
        let Ok(resp) = self
            .http
            .get(&url)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .bearer_auth(&token)
            .send()
            .await
        else {
            return;
        };
        if !resp.status().is_success() {
            return;
        }
        self.update_server_clock_from_headers(resp.headers());
        let Ok(parsed) = resp.json::<GhRateLimitResponse>().await else {
            return;
        };
        let (core_zero_reset_ms, graphql_zero_reset_ms) = if let Ok(mut guard) =
            self.rate_limit.write()
        {
            apply_rate_limit_probe_snapshot(&mut guard, &parsed)
        } else {
            (None, None)
        };
        let server_now = self.estimated_server_now_ms();
        if let Some(reset_ms) = core_zero_reset_ms {
            if reset_ms > server_now {
                let capped = reset_ms
                    .saturating_add(2_000)
                    .min(server_now.saturating_add(crate::team::rate_limit::MAX_RATE_LIMIT_BLOCK_MS));
                self.record_rate_limit_block(capped, false);
            }
        }
        if let Some(reset_ms) = graphql_zero_reset_ms {
            if reset_ms > server_now {
                let capped = reset_ms
                    .saturating_add(2_000)
                    .min(server_now.saturating_add(crate::team::rate_limit::MAX_RATE_LIMIT_BLOCK_MS));
                self.record_graphql_rate_limit_block(capped);
            }
        }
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

    /// Clear all cached ETags whose URL targets the given normalized `host/owner/repo`.
    pub fn clear_etags_for_repo(&self, norm_repo: &str) {
        let Some((_, owner, repo)) = split_normalized_repo(norm_repo) else {
            return;
        };
        let needle = format!("/repos/{}/{}/", owner.to_ascii_lowercase(), repo.to_ascii_lowercase());
        if let Ok(mut g) = self.etags.write() {
            g.retain(|url, _| !url.to_ascii_lowercase().contains(&needle));
        }
    }

    /// Clear cached ETags only for a specific PR (pulls list + that PR's detail/reviews/comments),
    /// preserving ETags for all other PRs in the same repository.
    pub fn clear_etags_for_pr(&self, norm_repo: &str, pr_number: u64) {
        let Some((_, owner, repo)) = split_normalized_repo(norm_repo) else {
            return;
        };
        let repo_prefix = format!("/repos/{}/{}/", owner.to_ascii_lowercase(), repo.to_ascii_lowercase());
        let pulls_list = format!("{}pulls?", repo_prefix);
        let pr_pull = format!("{}pulls/{}", repo_prefix, pr_number);
        let pr_issue = format!("{}issues/{}/", repo_prefix, pr_number);
        if let Ok(mut g) = self.etags.write() {
            g.retain(|url, _| {
                let low = url.to_ascii_lowercase();
                let matches_pull_exact = match low.find(&pr_pull) {
                    Some(idx) => {
                        let rest = &low[idx + pr_pull.len()..];
                        rest.is_empty() || rest.starts_with('/') || rest.starts_with('?')
                    }
                    None => false,
                };
                !(low.contains(&pulls_list) || matches_pull_exact || low.contains(&pr_issue))
            });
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

    pub(crate) fn invalidate_token(&self, host: &str) {
        let key = canonical_host_key(host);
        if let Ok(mut guard) = self.tokens.write() {
            guard.remove(&key);
        }
    }

    pub(crate) fn http_client(&self) -> &reqwest::Client {
        &self.http
    }

    pub(crate) fn update_rate_limit_headers(&self, headers: &reqwest::header::HeaderMap) {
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
    /// Short-circuits immediately while the rate-limit circuit breaker is open.
    pub async fn get_json_with_etag<T: DeserializeOwned>(
        &self,
        host: &str,
        url: &str,
        use_etag: bool,
    ) -> Result<EtagFetch<T>, String> {
        let is_search = url.contains("/search/");
        let now_ms = self.estimated_server_now_ms();
        let active_block = if is_search {
            self.is_search_rate_limited_now()
                .or_else(|| self.is_rate_limited_now())
        } else {
            self.is_rate_limited_now()
        };
        if let Some(until_ms) = active_block {
            let wait_secs = ((until_ms - now_ms).max(1_000) + 999) / 1_000;
            return Err(format!(
                "GitHub rate limit circuit breaker open ({}s remaining)",
                wait_secs
            ));
        }

        let _permit = self
            .api_semaphore
            .acquire()
            .await
            .map_err(|_| "GitHub API semaphore closed".to_string())?;

        #[cfg(not(test))]
        if let Some(rem) = self.core_remaining() {
            if rem < 300 {
                tokio::time::sleep(Duration::from_millis(800)).await;
            } else if rem < 1000 {
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }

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

            let headers = resp.headers().clone();
            self.update_server_clock_from_headers(&headers);
            let resource_hdr = headers
                .get("x-ratelimit-resource")
                .and_then(|v| v.to_str().ok());
            if should_update_primary_rate_limit(is_search, resource_hdr) {
                self.update_rate_limit_headers(&headers);
            }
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
                if let Some(reason) = self.handle_rate_limit_response(code, &headers, &body, is_search) {
                    return Err(format!("{}: {}", reason, url));
                }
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
                        let drop_count = guard.len() / 2;
                        let keys: Vec<String> = guard.keys().take(drop_count).cloned().collect();
                        for k in keys {
                            guard.remove(&k);
                        }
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

    /// Lightweight 1-shot lookup of an open PR matching `head={head_owner}:{branch}` (no ETag cache
    /// so freshly created PRs are detected immediately).
    pub async fn fetch_open_pull_for_branch(
        &self,
        norm_repo: &str,
        head_owner: &str,
        branch: &str,
    ) -> Result<Option<GhRestPull>, String> {
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let head_param = format!("{}:{}", head_owner.trim(), branch.trim());
        let url = format!(
            "{}/repos/{}/{}/pulls?state=open&head={}&per_page=5",
            api_base_url_for_host(&host),
            owner,
            repo,
            percent_encode_query_value(&head_param)
        );
        match self
            .get_json_with_etag::<Vec<GhRestPull>>(&host, &url, false)
            .await?
        {
            EtagFetch::Modified(list) => {
                let target = branch.trim();
                Ok(list
                    .iter()
                    .find(|p| p.head.ref_name == target)
                    .cloned()
                    .or_else(|| list.into_iter().next()))
            }
            EtagFetch::NotModified => Ok(None),
        }
    }

    pub async fn fetch_open_pulls_with_etag(
        &self,
        norm_repo: &str,
        use_etag: bool,
    ) -> Result<EtagFetch<Vec<GhRestPull>>, String> {
        let (host, _, _) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let url = open_pulls_endpoint_url(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        self.get_json_with_etag(&host, &url, use_etag).await
    }

    /// Fetch PR reviews with ETag caching on page 1. Only when page 1 returns a full 100 items
    /// (large long-lived PRs) fetches up to 2 extra pages (300 reviews total) with zero overhead
    /// for normal PRs.
    pub async fn fetch_pr_reviews_with_etag(
        &self,
        norm_repo: &str,
        pr_number: u64,
        use_etag: bool,
    ) -> Result<EtagFetch<Vec<GhRestReview>>, String> {
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let page1_url = format!(
            "{}/repos/{}/{}/pulls/{}/reviews?per_page=100",
            base, owner, repo, pr_number
        );
        let mut all = match self
            .get_json_with_etag::<Vec<GhRestReview>>(&host, &page1_url, use_etag)
            .await?
        {
            EtagFetch::NotModified => return Ok(EtagFetch::NotModified),
            EtagFetch::Modified(list) => list,
        };

        if all.len() == 100 {
            for page in 2..=MAX_REVIEW_PAGES {
                let page_url = format!(
                    "{}/repos/{}/{}/pulls/{}/reviews?per_page=100&page={}",
                    base, owner, repo, pr_number, page
                );
                match self
                    .get_json_with_etag::<Vec<GhRestReview>>(&host, &page_url, false)
                    .await
                {
                    Ok(EtagFetch::Modified(mut extra)) => {
                        let count = extra.len();
                        all.append(&mut extra);
                        if count < 100 {
                            break;
                        }
                    }
                    _ => break,
                }
            }
        }

        Ok(EtagFetch::Modified(all))
    }

    /// Fetch PR issue comments (`gh pr comment` path) with optional ETag caching on page 1.
    /// Paginates up to 3 pages (300 comments) only when page 1 returns a full 100 items
    /// (zero overhead for normal PRs).
    pub async fn fetch_pr_issue_comments_with_etag(
        &self,
        norm_repo: &str,
        pr_number: u64,
        use_etag: bool,
    ) -> Result<EtagFetch<Vec<GhRestIssueComment>>, String> {
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let page1_url = format!(
            "{}/repos/{}/{}/issues/{}/comments?per_page=100",
            base, owner, repo, pr_number
        );
        let mut all = match self
            .get_json_with_etag::<Vec<GhRestIssueComment>>(&host, &page1_url, use_etag)
            .await?
        {
            EtagFetch::NotModified => return Ok(EtagFetch::NotModified),
            EtagFetch::Modified(list) => list,
        };

        if all.len() == 100 {
            for page in 2..=3u8 {
                let page_url = format!(
                    "{}/repos/{}/{}/issues/{}/comments?per_page=100&page={}",
                    base, owner, repo, pr_number, page
                );
                match self
                    .get_json_with_etag::<Vec<GhRestIssueComment>>(&host, &page_url, false)
                    .await
                {
                    Ok(EtagFetch::Modified(mut extra)) => {
                        let count = extra.len();
                        all.append(&mut extra);
                        if count < 100 {
                            break;
                        }
                    }
                    _ => break,
                }
            }
        }

        Ok(EtagFetch::Modified(all))
    }

    /// One-shot fetch of recent PR issue comments (`gh pr comment` path) used at job
    /// completion verification time.
    pub async fn fetch_pr_issue_comments(
        &self,
        norm_repo: &str,
        pr_number: u64,
    ) -> Result<Vec<GhRestIssueComment>, String> {
        match self
            .fetch_pr_issue_comments_with_etag(norm_repo, pr_number, false)
            .await?
        {
            EtagFetch::Modified(list) => Ok(list),
            EtagFetch::NotModified => Ok(Vec::new()),
        }
    }

    /// One-shot fetch of PR issue comments created/updated at or after `since_rfc3339`.
    /// Uses GitHub's `since` query filter so even PRs with 300+ older comments detect
    /// freshly posted review comments in a single API call.
    pub async fn fetch_pr_issue_comments_since(
        &self,
        norm_repo: &str,
        pr_number: u64,
        since_rfc3339: &str,
    ) -> Result<Vec<GhRestIssueComment>, String> {
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let encoded_since = percent_encode_query_value(since_rfc3339);
        let page1_url = format!(
            "{}/repos/{}/{}/issues/{}/comments?since={}&per_page=100",
            base, owner, repo, pr_number, encoded_since
        );
        let mut all = match self
            .get_json_with_etag::<Vec<GhRestIssueComment>>(&host, &page1_url, false)
            .await?
        {
            EtagFetch::Modified(list) => list,
            EtagFetch::NotModified => Vec::new(),
        };

        if all.len() == 100 {
            for page in 2..=3u8 {
                let page_url = format!(
                    "{}/repos/{}/{}/issues/{}/comments?since={}&per_page=100&page={}",
                    base, owner, repo, pr_number, encoded_since, page
                );
                match self
                    .get_json_with_etag::<Vec<GhRestIssueComment>>(&host, &page_url, false)
                    .await
                {
                    Ok(EtagFetch::Modified(mut extra)) => {
                        let count = extra.len();
                        all.append(&mut extra);
                        if count < 100 {
                            break;
                        }
                    }
                    _ => break,
                }
            }
        }

        Ok(all)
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
                if !err.contains("HTTP 403") && !err.contains("HTTP 404") {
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
}

/// Pure helper applying a `GET /rate_limit` payload into `RateLimitInfo`, ignoring disabled
/// buckets (`limit == 0`, e.g. corporate GHE with GraphQL disabled) and returning independent
/// `(core_zero_reset_ms, graphql_zero_reset_ms)` exhaustion timestamps.
pub(crate) fn apply_rate_limit_probe_snapshot(
    info: &mut RateLimitInfo,
    parsed: &GhRateLimitResponse,
) -> (Option<i64>, Option<i64>) {
    let mut core_zero_reset_ms = None;
    let mut graphql_zero_reset_ms = None;

    if let Some(core) = parsed.resources.core.as_ref().filter(|b| b.limit > 0) {
        info.remaining = Some(core.remaining);
        if core.reset > 0 {
            let r_ms = core.reset.saturating_mul(1_000);
            info.reset_ms = Some(r_ms);
            if core.remaining == 0 {
                core_zero_reset_ms = Some(r_ms);
            }
        }
    }
    if let Some(gql) = parsed.resources.graphql.as_ref().filter(|b| b.limit > 0) {
        info.graphql_remaining = Some(gql.remaining);
        if gql.reset > 0 {
            let r_ms = gql.reset.saturating_mul(1_000);
            info.graphql_reset_ms = Some(r_ms);
            if gql.remaining == 0 {
                graphql_zero_reset_ms = Some(r_ms);
            }
        }
    }

    (core_zero_reset_ms, graphql_zero_reset_ms)
}

async fn fetch_gh_auth_token(host: &str) -> Result<String, String> {
    let mut cmd = Command::new("gh");
    cmd.kill_on_drop(true);
    cmd.env("GH_PROMPT_DISABLED", "1");
    cmd.stdin(std::process::Stdio::null());
    cmd.args(["auth", "token", "--hostname", host]);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let output = tokio::time::timeout(Duration::from_secs(12), cmd.output())
        .await
        .map_err(|_| format!("`gh auth token --hostname {}` timed out (12s)", host))?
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
#[path = "github_api_tests.rs"]
mod tests;
