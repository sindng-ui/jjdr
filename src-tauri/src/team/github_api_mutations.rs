use std::time::Instant;

use crate::team::github_api::GithubApiClient;
use crate::team::github_api_types::{
    api_base_url_for_host, open_pulls_endpoint_url, EtagFetch, GhRestPull, GhRestUser,
};
use crate::team::types::{normalize_github_id, split_normalized_repo, GithubTestResult};

impl GithubApiClient {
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
            .http_client()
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
            return Err(format!(
                "GitHub HTTP {}: {}",
                code,
                text.chars().take(200).collect::<String>()
            ));
        }
        if let Some(pulls_url) = open_pulls_endpoint_url(norm_repo) {
            self.clear_etag_for_url(&pulls_url);
        }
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
            .http_client()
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
            return Err(format!(
                "GitHub HTTP {}: {}",
                code,
                text.chars().take(200).collect::<String>()
            ));
        }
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
        let token = self.resolve_token(&host).await?;
        let resp = self
            .http_client()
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
        let token = self.resolve_token(&host).await?;
        let resp = self
            .http_client()
            .put(&url)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .bearer_auth(&token)
            .json(&serde_json::json!({ "body": body }))
            .send()
            .await
            .map_err(|e| format!("Failed to update PR review body: {}", e))?;

        self.update_rate_limit_headers(resp.headers());
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!(
                "GitHub HTTP {} updating PR review {}: {}",
                code,
                review_id,
                text.chars().take(180).collect::<String>()
            ));
        }
        Ok(())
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
        let token = self.resolve_token(&host).await?;
        let resp = self
            .http_client()
            .patch(&url)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .bearer_auth(&token)
            .json(&serde_json::json!({ "body": body }))
            .send()
            .await
            .map_err(|e| format!("Failed to update PR issue comment body: {}", e))?;

        self.update_rate_limit_headers(resp.headers());
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!(
                "GitHub HTTP {} updating issue comment {}: {}",
                code,
                comment_id,
                text.chars().take(180).collect::<String>()
            ));
        }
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
