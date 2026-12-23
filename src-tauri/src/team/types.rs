use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::store::team_settings::ReviewModelTier;

/// Normalize a GitHub / GHE user identifier: strip leading '@', trim whitespace, lowercase.
pub fn normalize_github_id(raw: &str) -> Option<String> {
    let cleaned = raw.trim().trim_start_matches('@').trim().to_ascii_lowercase();
    if cleaned.is_empty() || cleaned.len() > 64 {
        return None;
    }
    if cleaned
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        Some(cleaned)
    } else {
        None
    }
}

/// Normalize any HTTPS, HTTP, SSH, or SCP-style Git remote URL into a canonical lowercase
/// `host/owner/repo` string so users with different clone protocols or forks match reliably.
pub fn normalize_repo_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let without_query = trimmed.split(&['?', '#'][..]).next().unwrap_or(trimmed).trim();

    let mut body = if let Some(rest) = strip_scheme(without_query) {
        rest.to_string()
    } else if let Some((left, right)) = without_query.split_once(':') {
        // SCP-style git@github.corp.com:org/repo.git (exclude Windows drive paths like C:\foo)
        if left.len() <= 1 || right.starts_with('\\') {
            return None;
        }
        format!("{}/{}", left, right)
    } else {
        without_query.to_string()
    };

    if let Some(slash_idx) = body.find('/') {
        let authority = &body[..slash_idx];
        let path = &body[slash_idx..];
        let host_part = authority.rsplit('@').next().unwrap_or(authority);
        let host_clean = strip_default_port(host_part);
        body = format!("{}{}", host_clean, path);
    } else {
        return None;
    }

    let normalized = body.replace('\\', "/");
    let parts: Vec<&str> = normalized.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() < 3 {
        return None;
    }

    let host = parts[0].to_ascii_lowercase();
    if host.is_empty() || (!host.contains('.') && host != "localhost" && !host.contains(':')) {
        return None;
    }

    let mut path_segments: Vec<String> = parts[1..]
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();

    if let Some(last) = path_segments.last_mut() {
        if let Some(stripped) = last.strip_suffix(".git") {
            *last = stripped.to_string();
        }
    }
    path_segments.retain(|s| !s.is_empty());
    if path_segments.len() < 2 {
        return None;
    }

    Some(format!("{}/{}", host, path_segments.join("/")))
}

/// Deduplicate and normalize a list of repository URLs into sorted canonical form.
pub fn normalize_repo_list<I, S>(repos: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let set: BTreeSet<String> = repos
        .into_iter()
        .filter_map(|r| normalize_repo_url(r.as_ref()))
        .collect();
    set.into_iter().collect()
}

/// Split canonical `host/owner/repo` into `(host, owner, repo)`.
pub fn split_normalized_repo(norm_repo: &str) -> Option<(String, String, String)> {
    let mut parts = norm_repo.trim().split('/').filter(|s| !s.is_empty());
    let host = parts.next()?.to_ascii_lowercase();
    let owner = parts.next()?.to_string();
    let repo = parts.next()?.to_string();
    if parts.next().is_some() {
        return None;
    }
    Some((host, owner, repo))
}

/// Deterministic request key for a PR commit: `gh:<repo_url>#<pr_number>@<short_sha>`.
pub fn make_github_request_id(repo_url: &str, pr_number: u64, head_sha: &str) -> String {
    let short_sha: String = head_sha
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect::<String>()
        .to_ascii_lowercase();
    format!("gh:{}#{}@{}", repo_url.to_ascii_lowercase(), pr_number, short_sha)
}

fn strip_scheme(raw: &str) -> Option<&str> {
    let idx = raw.find("://")?;
    let scheme = &raw[..idx];
    if scheme
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
    {
        Some(&raw[idx + 3..])
    } else {
        None
    }
}

fn strip_default_port(host: &str) -> &str {
    for suffix in [":443", ":80", ":22"] {
        if let Some(stripped) = host.strip_suffix(suffix) {
            return stripped;
        }
    }
    host
}

fn default_review_round() -> u32 {
    1
}

/// Lightweight summary of an open PR authored by the current GitHub user,
/// used to display `#PR` prefixes on matching local Radar/Queue worktree cards.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MyAuthoredOpenPr {
    pub repo_url: String,
    pub project_ids: Vec<String>,
    pub pr_number: u64,
    pub pr_url: String,
    pub pr_title: String,
    pub head_branch: String,
    pub author_id: String,
    pub updated_ms: i64,
}

/// Immutable PR metadata attached to a GitHub review request (incoming or outgoing).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReviewRequestPayload {
    pub request_id: String,
    pub repo_url: String,
    pub pr_number: u64,
    pub pr_url: String,
    pub pr_title: String,
    pub base_branch: String,
    pub head_branch: String,
    pub head_sha: String,
    pub author_id: String,
    pub created_ms: i64,
    #[serde(default)]
    pub updated_ms: i64,
    #[serde(default)]
    pub is_draft: bool,
    #[serde(default)]
    pub labels: Vec<String>,
    /// True when my GitHub ID has already reviewed this PR at least once before (2nd+ review).
    #[serde(default)]
    pub is_rereview: bool,
    /// 1-based review round for my GitHub ID on this PR (1 = first review, 2+ = re-review).
    #[serde(default = "default_review_round")]
    pub review_round: u32,
    /// Most recent commit SHA previously reviewed by my GitHub ID on this PR (if known).
    #[serde(default)]
    pub previous_reviewed_sha: Option<String>,
    /// Per-reviewer explicit `jjdr` request timestamp (epoch ms) from the PR body marker.
    /// Used to distinguish explicit same-SHA re-requests from already-completed/dismissed runs.
    #[serde(default)]
    pub requested_at_ms: i64,
    /// Reviewer-specific AI model tier requested by the PR author (`high` / `medium` / `low`).
    #[serde(default)]
    pub requested_tier: ReviewModelTier,
    /// True when the PR author explicitly issued a manual force re-request for this reviewer.
    #[serde(default)]
    pub force_rerequest: bool,
    /// True on Outgoing PRs when all tracked reviewers have responded on an older commit SHA
    /// and a newer commit has been pushed without a re-request yet.
    #[serde(default)]
    pub has_unrequested_new_commit: bool,
}

/// Standardized local reject reasons for Layer-2 filtering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RejectReason {
    RepoNotRegistered,
    PrClosed,
    PrMerged,
    PrDraft,
    ExcludedLabel,
    ExcludedBranch,
    ProjectDisabled,
    AuthorNotAllowed,
    QueueFull,
    GhAuthError,
    QuotaExhausted,
    UserDeclined,
    AlreadyReviewed,
    OutsideLookback,
    Custom,
}

/// GitHub-authoritative review status for an authored PR reviewer slot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewAssignmentStatus {
    Requested,
    Approved,
    ChangesRequested,
    Commented,
    Dismissed,
}

/// Per-reviewer GitHub status attached to an authored open PR.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReviewAssignmentView {
    pub request_id: String,
    pub reviewer_id: String,
    pub status: ReviewAssignmentStatus,
    #[serde(default)]
    pub detail: Option<String>,
    pub updated_ms: i64,
    /// Explicit `jjdr` request timestamp (epoch ms) for this reviewer from the hidden PR marker.
    #[serde(default)]
    pub requested_at_ms: i64,
    /// Explicitly assigned model tier for this reviewer from the hidden PR marker.
    #[serde(default)]
    pub requested_tier: Option<ReviewModelTier>,
}

/// Combined authored PR and its GitHub reviewer statuses.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReviewRequestWithAssignments {
    pub request: ReviewRequestPayload,
    pub assignments: Vec<ReviewAssignmentView>,
}

/// Verified GitHub user eligible to be picked as a PR reviewer (never free-text).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GithubReviewerCandidate {
    pub login: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
    /// `"collaborator" | "assignee" | "search"`
    pub source: String,
    #[serde(default)]
    pub already_requested: bool,
}

/// Live GitHub ETag polling status snapshot exposed to frontend Settings & Reviews bar.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamStatusSnapshot {
    pub enabled: bool,
    /// `"disabled" | "active" | "paused" | "error"`
    pub state: String,
    pub github_id: Option<String>,
    pub watched_repos: Vec<String>,
    pub poll_interval_secs: u32,
    pub last_poll_ms: Option<i64>,
    pub etag_hit_count: u64,
    pub total_poll_requests: u64,
    pub rate_limit_remaining: Option<u32>,
    pub rate_limit_reset_ms: Option<i64>,
    pub last_error: Option<String>,
}

/// Pre-flight check result for an AI CLI binary configured in 3-Tier auto-review routing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CliPreflightCheck {
    /// `"high" | "medium" | "low"`
    pub tier: String,
    pub agent: String,
    pub available: bool,
    #[serde(default)]
    pub detail: Option<String>,
}

/// Result returned by `[Test Connection]` in Team Orchestration settings.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GithubTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub github_id: Option<String>,
    pub api_host: Option<String>,
    pub watched_repos_count: usize,
    pub rate_limit_remaining: Option<u32>,
    pub error: Option<String>,
    /// GitHub server clock minus local PC clock in whole seconds (positive = local PC is slower).
    #[serde(default)]
    pub server_clock_skew_secs: Option<i64>,
    /// Availability of the configured High/Medium/Low auto-review AI CLI binaries on PATH.
    #[serde(default)]
    pub cli_checks: Vec<CliPreflightCheck>,
    /// Count of managed Zero-Project bare repo caches missing an `origin` remote.
    #[serde(default)]
    pub repoless_cache_origin_issues: usize,
    /// Authenticated GitHub / GHE hostnames discovered from local `gh` config (`hosts.yml`).
    #[serde(default)]
    pub authenticated_hosts: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_enterprise_https_and_ssh_variants_identically() {
        let expected = Some("github.corp.company.com/team-alpha/jjdr".to_string());
        assert_eq!(
            normalize_repo_url("https://github.corp.company.com/Team-Alpha/jjdr.git"),
            expected
        );
        assert_eq!(
            normalize_repo_url("git@github.corp.company.com:Team-Alpha/jjdr.git"),
            expected
        );
        assert_eq!(
            normalize_repo_url("ssh://git@github.corp.company.com:22/team-alpha/jjdr.git"),
            expected
        );
        assert_eq!(
            normalize_repo_url("https://token@github.corp.company.com:443/team-alpha/jjdr.git?foo=1"),
            expected
        );
    }

    #[test]
    fn normalizes_github_ids_and_splits_repo() {
        assert_eq!(normalize_github_id(" @MinSu-Dev "), Some("minsu-dev".to_string()));
        assert_eq!(normalize_github_id("bad user;drop"), None);
        assert_eq!(
            split_normalized_repo("github.corp.com/team/jjdr"),
            Some(("github.corp.com".into(), "team".into(), "jjdr".into()))
        );
        assert_eq!(split_normalized_repo("github.corp.com/only-owner"), None);
    }

    #[test]
    fn builds_deterministic_github_request_id() {
        assert_eq!(
            make_github_request_id("GitHub.com/Org/Repo", 42, "ABCDEF1234567890"),
            "gh:github.com/org/repo#42@abcdef123456"
        );
    }
}
