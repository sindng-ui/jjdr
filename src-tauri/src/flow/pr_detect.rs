use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::team::github_api::GithubApiClient;
use crate::team::identity::extract_host_from_normalized_repo;
use crate::team::remotes::{
    extract_owner_from_normalized_repo, format_gh_repo_arg, list_project_remotes,
    resolve_author_candidate_repos,
};
use crate::team::types::{normalize_repo_url, MyAuthoredOpenPr};

const MAX_BRANCH_PR_CANDIDATE_REMOTES: usize = 2;
const GH_BRANCH_PR_VIEW_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FlowDetectedPr {
    pub pr_number: u32,
    pub pr_url: String,
    pub is_draft: bool,
}

#[derive(Debug, Deserialize)]
struct GhBranchPrViewRaw {
    #[serde(default)]
    number: u64,
    #[serde(default)]
    url: String,
    #[serde(default)]
    state: String,
    #[serde(default, rename = "isDraft")]
    is_draft: bool,
}

/// Rejects empty, detached, default, or flag-like branch strings before hitting GitHub/gh.
pub fn is_detectable_pr_branch(branch: &str) -> bool {
    let trimmed = branch.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return false;
    }
    !matches!(
        trimmed.to_ascii_lowercase().as_str(),
        "head" | "main" | "master" | "(detached)" | "detached"
    )
}

fn parse_gh_branch_pr_json(stdout: &[u8]) -> Option<FlowDetectedPr> {
    let raw: GhBranchPrViewRaw = serde_json::from_slice(stdout).ok()?;
    if !raw.state.trim().eq_ignore_ascii_case("open") {
        return None;
    }
    if raw.number == 0 || raw.number > u32::MAX as u64 {
        return None;
    }
    let url = raw.url.trim();
    if url.is_empty() {
        return None;
    }
    Some(FlowDetectedPr {
        pr_number: raw.number as u32,
        pr_url: url.to_string(),
        is_draft: raw.is_draft,
    })
}

pub(crate) fn find_cached_open_pr_for_branch(
    cached_open_prs: &[MyAuthoredOpenPr],
    candidate_repos: &[String],
    branch: &str,
) -> Option<FlowDetectedPr> {
    let target = branch.trim();
    if !is_detectable_pr_branch(target) || cached_open_prs.is_empty() {
        return None;
    }

    let match_item = |item: &MyAuthoredOpenPr| -> Option<FlowDetectedPr> {
        if item.head_branch.trim() != target {
            return None;
        }
        if item.pr_number == 0 || item.pr_number > u32::MAX as u64 {
            return None;
        }
        let url = item.pr_url.trim();
        if url.is_empty() {
            return None;
        }
        Some(FlowDetectedPr {
            pr_number: item.pr_number as u32,
            pr_url: url.to_string(),
            is_draft: false,
        })
    };

    if !candidate_repos.is_empty() {
        for cand in candidate_repos {
            let norm_cand = normalize_repo_url(cand).unwrap_or_else(|| cand.to_ascii_lowercase());
            if let Some(found) = cached_open_prs.iter().find_map(|item| {
                let norm_item = normalize_repo_url(&item.repo_url)
                    .unwrap_or_else(|| item.repo_url.to_ascii_lowercase());
                if norm_item == norm_cand {
                    match_item(item)
                } else {
                    None
                }
            }) {
                return Some(found);
            }
        }
        return None;
    }

    cached_open_prs.iter().find_map(match_item)
}

async fn fetch_open_pr_for_branch_via_gh(
    repo_path: &str,
    norm_repo: Option<&str>,
    branch: &str,
) -> Result<Option<FlowDetectedPr>, String> {
    let mut cmd = Command::new("gh");
    cmd.kill_on_drop(true);
    cmd.stdin(std::process::Stdio::null());
    cmd.env("GH_PROMPT_DISABLED", "1");
    let path = Path::new(repo_path);
    if path.exists() {
        cmd.current_dir(path);
    }
    cmd.args([
        "pr",
        "view",
        branch.trim(),
        "--json",
        "number,url,state,isDraft",
    ]);
    if let Some(repo) = norm_repo {
        if let Some(repo_arg) = format_gh_repo_arg(repo) {
            cmd.args(["--repo", &repo_arg]);
        }
        if let Some(host) = extract_host_from_normalized_repo(repo) {
            if !host.eq_ignore_ascii_case("github.com") {
                cmd.env("GH_HOST", host);
            }
        }
    }
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let output = tokio::time::timeout(GH_BRANCH_PR_VIEW_TIMEOUT, cmd.output())
        .await
        .map_err(|_| "gh pr view timed out (10s)".to_string())?
        .map_err(|e| format!("failed to run gh CLI: {}", e))?;

    if !output.status.success() {
        return Ok(None);
    }
    Ok(parse_gh_branch_pr_json(&output.stdout))
}

/// On-demand 3-tier open PR detector for Flow Stage 4 (`pr`):
/// - Tier 0 (0ms, 0-API): Team poller in-memory `my_authored_open_prs` cache
/// - Tier 1 (~200-500ms): Single GitHub REST `GET /repos/{owner}/{repo}/pulls?state=open&head={head_owner}:{branch}`
/// - Tier 2 (fallback): Non-interactive `gh pr view <branch> --json number,url,state,isDraft` ONLY when REST fails
pub async fn detect_open_pr_for_branch(
    api: &GithubApiClient,
    cached_open_prs: &[MyAuthoredOpenPr],
    repo_path: &str,
    branch: &str,
    my_github_id: Option<&str>,
) -> Result<Option<FlowDetectedPr>, String> {
    let trimmed_branch = branch.trim();
    if !is_detectable_pr_branch(trimmed_branch) {
        return Ok(None);
    }

    let path = Path::new(repo_path);
    let candidate_repos = if path.exists() {
        resolve_author_candidate_repos(path, None, my_github_id).await
    } else {
        Vec::new()
    };

    // Tier 0: 0-API memory cache check
    if let Some(cached) =
        find_cached_open_pr_for_branch(cached_open_prs, &candidate_repos, trimmed_branch)
    {
        return Ok(Some(cached));
    }

    if candidate_repos.is_empty() {
        return fetch_open_pr_for_branch_via_gh(repo_path, None, trimmed_branch).await;
    }

    let origin_owner: Option<String> = if path.exists() {
        list_project_remotes(path)
            .await
            .into_iter()
            .find(|r| r.name == "origin")
            .and_then(|r| extract_owner_from_normalized_repo(&r.normalized_url).map(str::to_string))
    } else {
        None
    };

    // Tier 1: Lightweight GitHub REST lookup (respects Semaphore(3), tokens, GHE, circuit breaker)
    let mut any_rest_succeeded = false;
    for cand in candidate_repos.iter().take(MAX_BRANCH_PR_CANDIDATE_REMOTES) {
        let Some(cand_owner) = extract_owner_from_normalized_repo(cand) else {
            continue;
        };
        let primary_head_owner = origin_owner.as_deref().unwrap_or(cand_owner);
        match api
            .fetch_open_pull_for_branch(cand, primary_head_owner, trimmed_branch)
            .await
        {
            Ok(Some(pr)) => {
                any_rest_succeeded = true;
                if pr.number > 0
                    && pr.number <= u32::MAX as u64
                    && !pr.html_url.trim().is_empty()
                {
                    return Ok(Some(FlowDetectedPr {
                        pr_number: pr.number as u32,
                        pr_url: pr.html_url.trim().to_string(),
                        is_draft: pr.draft,
                    }));
                }
            }
            Ok(None) => {
                any_rest_succeeded = true;
                if !primary_head_owner.eq_ignore_ascii_case(cand_owner) {
                    if let Ok(Some(pr)) = api
                        .fetch_open_pull_for_branch(cand, cand_owner, trimmed_branch)
                        .await
                    {
                        if pr.number > 0
                            && pr.number <= u32::MAX as u64
                            && !pr.html_url.trim().is_empty()
                        {
                            return Ok(Some(FlowDetectedPr {
                                pr_number: pr.number as u32,
                                pr_url: pr.html_url.trim().to_string(),
                                is_draft: pr.draft,
                            }));
                        }
                    }
                }
            }
            Err(_) => {}
        }
    }

    if any_rest_succeeded {
        return Ok(None);
    }

    // Tier 2: Non-interactive `gh pr view` fallback ONLY when REST token/network failed
    for cand in candidate_repos.iter().take(MAX_BRANCH_PR_CANDIDATE_REMOTES) {
        if let Ok(Some(found)) =
            fetch_open_pr_for_branch_via_gh(repo_path, Some(cand), trimmed_branch).await
        {
            return Ok(Some(found));
        }
    }

    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_cached(repo: &str, pr_number: u64, branch: &str) -> MyAuthoredOpenPr {
        MyAuthoredOpenPr {
            repo_url: repo.to_string(),
            project_ids: vec!["p1".to_string()],
            pr_number,
            pr_url: format!("https://{}/pull/{}", repo, pr_number),
            pr_title: "feat: test".to_string(),
            head_branch: branch.to_string(),
            author_id: "me".to_string(),
            updated_ms: 1000,
        }
    }

    #[test]
    fn rejects_default_detached_and_flag_branches() {
        assert!(!is_detectable_pr_branch(""));
        assert!(!is_detectable_pr_branch("main"));
        assert!(!is_detectable_pr_branch("master"));
        assert!(!is_detectable_pr_branch("HEAD"));
        assert!(!is_detectable_pr_branch("(detached)"));
        assert!(!is_detectable_pr_branch("--all"));
        assert!(is_detectable_pr_branch("feat/pr-detect"));
    }

    #[test]
    fn tier0_cache_matches_exact_branch_and_repo() {
        let cached = vec![
            mk_cached("github.com/org/other", 10, "feat/login"),
            mk_cached("github.com/org/app", 42, "feat/login"),
        ];
        let hit = find_cached_open_pr_for_branch(
            &cached,
            &["github.com/org/app".to_string()],
            "feat/login",
        );
        assert_eq!(
            hit,
            Some(FlowDetectedPr {
                pr_number: 42,
                pr_url: "https://github.com/org/app/pull/42".to_string(),
                is_draft: false,
            })
        );
        assert_eq!(
            find_cached_open_pr_for_branch(
                &cached,
                &["github.com/org/app".to_string()],
                "feat/missing",
            ),
            None
        );
    }

    #[test]
    fn parses_open_gh_pr_view_json_and_ignores_closed_or_merged() {
        let open_json = br#"{"number":123,"url":"https://github.com/org/repo/pull/123","state":"OPEN","isDraft":false}"#;
        assert_eq!(
            parse_gh_branch_pr_json(open_json),
            Some(FlowDetectedPr {
                pr_number: 123,
                pr_url: "https://github.com/org/repo/pull/123".to_string(),
                is_draft: false,
            })
        );

        let closed_json = br#"{"number":123,"url":"https://github.com/org/repo/pull/123","state":"MERGED","isDraft":false}"#;
        assert_eq!(parse_gh_branch_pr_json(closed_json), None);
    }
}
