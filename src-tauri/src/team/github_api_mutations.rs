use std::time::Instant;

use crate::team::github_api::GithubApiClient;
use crate::team::github_api_types::{
    api_base_url_for_host, open_pulls_endpoint_url, EtagFetch, GhRestPull, GhRestUser,
};
use crate::team::types::{normalize_github_id, split_normalized_repo, GithubTestResult};

impl GithubApiClient {
    /// Execute a GitHub/GHE write request with automatic 1-time HTTP 401 token refresh
    /// (`invalidate_token` + retry), server clock sync, and 403/429 rate-limit circuit breaker updates.
    async fn send_mutation_json_with_body(
        &self,
        host: &str,
        method: reqwest::Method,
        url: &str,
        payload: &serde_json::Value,
        action_label: &str,
    ) -> Result<String, String> {
        for attempt in 0..2 {
            let token = self.resolve_token(host).await?;
            let resp = self
                .http_client()
                .request(method.clone(), url)
                .header(reqwest::header::ACCEPT, "application/vnd.github+json")
                .header("X-GitHub-Api-Version", "2022-11-28")
                .bearer_auth(&token)
                .json(payload)
                .send()
                .await
                .map_err(|e| format!("Failed to {}: {}", action_label, e))?;

            let headers = resp.headers().clone();
            self.update_server_clock_from_headers(&headers);
            self.update_rate_limit_headers(&headers);
            let status = resp.status();

            if status == reqwest::StatusCode::UNAUTHORIZED && attempt == 0 {
                self.invalidate_token(host);
                continue;
            }
            if !status.is_success() {
                let code = status.as_u16();
                let text = resp.text().await.unwrap_or_default();
                if let Some(reason) = self.handle_rate_limit_response(code, &headers, &text, false) {
                    return Err(format!("{} ({})", reason, action_label));
                }
                return Err(format!(
                    "GitHub HTTP {} ({}): {}",
                    code,
                    action_label,
                    text.chars().take(200).collect::<String>()
                ));
            }
            let text = resp.text().await.unwrap_or_default();
            return Ok(text);
        }
        Err(format!(
            "GitHub auth failed for {} while {} (check `gh auth login`)",
            host, action_label
        ))
    }

    async fn send_mutation_json(
        &self,
        host: &str,
        method: reqwest::Method,
        url: &str,
        payload: &serde_json::Value,
        action_label: &str,
    ) -> Result<(), String> {
        self.send_mutation_json_with_body(host, method, url, payload, action_label)
            .await
            .map(|_| ())
    }

    /// Assign reviewers via `POST /pulls/{n}/requested_reviewers` and parse the returned PR JSON's
    /// `requested_reviewers` logins when present (`None` if the server returned an empty/minimal body).
    pub async fn request_pr_reviewers_with_verify(
        &self,
        norm_repo: &str,
        pr_number: u64,
        reviewers: &[String],
    ) -> Result<Option<Vec<String>>, String> {
        if reviewers.is_empty() {
            return Ok(None);
        }
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let url = format!(
            "{}/repos/{}/{}/pulls/{}/requested_reviewers",
            base, owner, repo, pr_number
        );
        let body = self
            .send_mutation_json_with_body(
                &host,
                reqwest::Method::POST,
                &url,
                &serde_json::json!({ "reviewers": reviewers }),
                "request PR reviewers",
            )
            .await?;
        if let Some(pulls_url) = open_pulls_endpoint_url(norm_repo) {
            self.clear_etag_for_url(&pulls_url);
        }
        Ok(parse_confirmed_requested_reviewers(&body))
    }

    pub async fn request_pr_reviewers(
        &self,
        norm_repo: &str,
        pr_number: u64,
        reviewers: &[String],
    ) -> Result<(), String> {
        self.request_pr_reviewers_with_verify(norm_repo, pr_number, reviewers)
            .await
            .map(|_| ())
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
        self.send_mutation_json(
            &host,
            reqwest::Method::DELETE,
            &url,
            &serde_json::json!({ "reviewers": reviewers }),
            "remove PR reviewers",
        )
        .await?;
        if let Some(pulls_url) = open_pulls_endpoint_url(norm_repo) {
            self.clear_etag_for_url(&pulls_url);
        }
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

    pub async fn fetch_pr_detail_with_etag(
        &self,
        norm_repo: &str,
        pr_number: u64,
    ) -> Result<EtagFetch<GhRestPull>, String> {
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let url = format!("{}/repos/{}/{}/pulls/{}", base, owner, repo, pr_number);
        self.get_json_with_etag::<GhRestPull>(&host, &url, true)
            .await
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
        self.send_mutation_json(
            &host,
            reqwest::Method::PATCH,
            &url,
            &serde_json::json!({ "body": body }),
            "update PR body marker",
        )
        .await?;
        if let Some(pulls_url) = open_pulls_endpoint_url(norm_repo) {
            self.clear_etag_for_url(&pulls_url);
        }
        Ok(())
    }

    pub async fn update_pr_review_body(
        &self,
        norm_repo: &str,
        pr_number: u64,
        review_id: u64,
        body: &str,
    ) -> Result<(), String> {
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let url = format!(
            "{}/repos/{}/{}/pulls/{}/reviews/{}",
            base, owner, repo, pr_number, review_id
        );
        self.send_mutation_json(
            &host,
            reqwest::Method::PUT,
            &url,
            &serde_json::json!({ "body": body }),
            &format!("update PR review {}", review_id),
        )
        .await
    }

    pub async fn update_issue_comment_body(
        &self,
        norm_repo: &str,
        comment_id: u64,
        body: &str,
    ) -> Result<(), String> {
        let (host, owner, repo) = split_normalized_repo(norm_repo)
            .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
        let base = api_base_url_for_host(&host);
        let url = format!(
            "{}/repos/{}/{}/issues/comments/{}",
            base, owner, repo, comment_id
        );
        self.send_mutation_json(
            &host,
            reqwest::Method::PATCH,
            &url,
            &serde_json::json!({ "body": body }),
            &format!("update issue comment {}", comment_id),
        )
        .await
    }

    /// Fetch authenticated GitHub / GHE user login via in-process `reqwest` `GET /user`
    /// (same token cache, TLS, and 30s timeout path as `test_connection`).
    pub async fn fetch_authenticated_user_login(&self, host: &str) -> Result<String, String> {
        let base = api_base_url_for_host(host);
        let url = format!("{}/user", base);
        match self.get_json_with_etag::<GhRestUser>(host, &url, false).await? {
            EtagFetch::Modified(user) => normalize_github_id(&user.login)
                .ok_or_else(|| format!("invalid login from {}/user: '{}'", host, user.login)),
            EtagFetch::NotModified => {
                Err(format!("unexpected 304 response from {}/user", host))
            }
        }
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
                    server_clock_skew_secs: None,
                    cli_checks: Vec::new(),
                    repoless_cache_origin_issues: 0,
                    authenticated_hosts: Vec::new(),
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
                    server_clock_skew_secs: None,
                    cli_checks: Vec::new(),
                    repoless_cache_origin_issues: 0,
                    authenticated_hosts: Vec::new(),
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
                server_clock_skew_secs: None,
                cli_checks: Vec::new(),
                repoless_cache_origin_issues: 0,
                authenticated_hosts: Vec::new(),
            },
        }
    }
}

/// Extract normalized `requested_reviewers[].login` from a `POST /requested_reviewers` PR JSON
/// response when the `requested_reviewers` array field is explicitly present (`None` for `{}`).
pub(crate) fn parse_confirmed_requested_reviewers(raw_body: &str) -> Option<Vec<String>> {
    let val: serde_json::Value = serde_json::from_str(raw_body.trim()).ok()?;
    let arr = val.get("requested_reviewers")?.as_array()?;
    let mut logins = Vec::with_capacity(arr.len());
    for item in arr {
        if let Some(raw_login) = item.get("login").and_then(|v| v.as_str()) {
            if let Some(norm) = normalize_github_id(raw_login) {
                if !logins.iter().any(|l| l == &norm) {
                    logins.push(norm);
                }
            }
        }
    }
    Some(logins)
}
