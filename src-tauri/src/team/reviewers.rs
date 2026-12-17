use std::collections::{HashMap, HashSet};
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, Instant};

use crate::team::github_api::{GhRestUser, GithubApiClient};
use crate::team::types::{normalize_github_id, split_normalized_repo, GithubReviewerCandidate};

const REVIEWER_CACHE_TTL: Duration = Duration::from_secs(300); // 5 minutes
const MAX_REVIEWER_CACHE_REPOS: usize = 64;

fn repo_reviewers_cache() -> &'static RwLock<HashMap<String, (Instant, Vec<GithubReviewerCandidate>)>> {
    static CACHE: OnceLock<RwLock<HashMap<String, (Instant, Vec<GithubReviewerCandidate>)>>> =
        OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

/// Convert raw GitHub REST users into deduplicated, sorted `GithubReviewerCandidate` entries
/// excluding `my_github_id` and optional `pr_author_id` (self-review and PR-author review are disallowed by GitHub).
pub fn build_reviewer_candidates(
    users: Vec<GhRestUser>,
    source: &str,
    my_github_id: Option<&str>,
    already_requested: &[String],
) -> Vec<GithubReviewerCandidate> {
    build_reviewer_candidates_excluding(users, source, my_github_id, None, already_requested)
}

pub fn build_reviewer_candidates_excluding(
    users: Vec<GhRestUser>,
    source: &str,
    my_github_id: Option<&str>,
    pr_author_id: Option<&str>,
    already_requested: &[String],
) -> Vec<GithubReviewerCandidate> {
    let me = my_github_id.and_then(normalize_github_id);
    let pr_author = pr_author_id.and_then(normalize_github_id);
    let requested_set: HashSet<String> = already_requested
        .iter()
        .filter_map(|r| normalize_github_id(r))
        .collect();

    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for u in users {
        let Some(login) = normalize_github_id(&u.login) else {
            continue;
        };
        if me.as_deref() == Some(login.as_str()) || pr_author.as_deref() == Some(login.as_str()) {
            continue;
        }
        // Skip bots (e.g. dependabot[bot]) since GitHub blocks assigning bots as human reviewers
        if u.login.ends_with("[bot]") {
            continue;
        }
        if !seen.insert(login.clone()) {
            continue;
        }
        let already_req = requested_set.contains(&login);
        out.push(GithubReviewerCandidate {
            login,
            name: u.name.filter(|s| !s.trim().is_empty()),
            avatar_url: u.avatar_url.filter(|s| !s.trim().is_empty()),
            source: source.to_string(),
            already_requested: already_req,
        });
    }
    out.sort_by(|a, b| a.login.cmp(&b.login));
    out
}

/// Fetch assignable reviewers for a repository (`collaborators` -> 403 fallback `assignees`),
/// cached per repository for 5 minutes to avoid redundant API hits.
pub async fn list_assignable_repo_reviewers(
    api: &GithubApiClient,
    norm_repo: &str,
    my_github_id: Option<&str>,
    pr_author_id: Option<&str>,
    already_requested: &[String],
    force_refresh: bool,
) -> Result<Vec<GithubReviewerCandidate>, String> {
    let cache_key = norm_repo.to_ascii_lowercase();
    if !force_refresh {
        if let Ok(guard) = repo_reviewers_cache().read() {
            if let Some((ts, cached)) = guard.get(&cache_key) {
                if ts.elapsed() < REVIEWER_CACHE_TTL {
                    return Ok(annotate_and_filter_cached(
                        cached,
                        my_github_id,
                        pr_author_id,
                        already_requested,
                    ));
                }
            }
        }
    }

    let (users, source) = api.fetch_collaborators_or_assignees(norm_repo).await?;
    let base_candidates = build_reviewer_candidates(users, source, None, &[]);

    if let Ok(mut guard) = repo_reviewers_cache().write() {
        if guard.len() >= MAX_REVIEWER_CACHE_REPOS && !guard.contains_key(&cache_key) {
            guard.clear();
        }
        guard.insert(cache_key, (Instant::now(), base_candidates.clone()));
    }

    Ok(annotate_and_filter_cached(
        &base_candidates,
        my_github_id,
        pr_author_id,
        already_requested,
    ))
}

fn annotate_and_filter_cached(
    base: &[GithubReviewerCandidate],
    my_github_id: Option<&str>,
    pr_author_id: Option<&str>,
    already_requested: &[String],
) -> Vec<GithubReviewerCandidate> {
    let me = my_github_id.and_then(normalize_github_id);
    let pr_author = pr_author_id.and_then(normalize_github_id);
    let requested_set: HashSet<String> = already_requested
        .iter()
        .filter_map(|r| normalize_github_id(r))
        .collect();

    base.iter()
        .filter(|c| {
            me.as_deref() != Some(c.login.as_str())
                && pr_author.as_deref() != Some(c.login.as_str())
        })
        .map(|c| {
            let mut item = c.clone();
            item.already_requested = requested_set.contains(&item.login);
            item
        })
        .collect()
}

/// Live GitHub user search (`GET /search/users`) for selecting verified reviewers
/// beyond the top-100 repo collaborators list. Never permits arbitrary free-text handles.
pub async fn search_github_reviewers_for_repo(
    api: &GithubApiClient,
    norm_repo: &str,
    query: &str,
    my_github_id: Option<&str>,
    pr_author_id: Option<&str>,
    already_requested: &[String],
) -> Result<Vec<GithubReviewerCandidate>, String> {
    let trimmed = query.trim().trim_start_matches('@');
    if trimmed.len() < 2 {
        return Ok(Vec::new());
    }
    let (host, _owner, _repo) = split_normalized_repo(norm_repo)
        .ok_or_else(|| format!("Invalid normalized repo: {}", norm_repo))?;
    let users = api.search_users(&host, trimmed).await?;
    Ok(build_reviewer_candidates_excluding(
        users,
        "search",
        my_github_id,
        pr_author_id,
        already_requested,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn builds_candidates_excluding_self_and_bots_and_marking_requested() {
        let users = vec![
            GhRestUser {
                login: "Alice".into(),
                name: Some("Alice Kim".into()),
                avatar_url: None,
            },
            GhRestUser {
                login: "bob".into(),
                name: None,
                avatar_url: None,
            },
            GhRestUser {
                login: "dependabot[bot]".into(),
                name: None,
                avatar_url: None,
            },
            GhRestUser {
                login: "charlie".into(),
                name: Some("Charlie".into()),
                avatar_url: None,
            },
        ];
        let out = build_reviewer_candidates(
            users,
            "collaborator",
            Some("alice"),
            &["Charlie".into()],
        );
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].login, "bob");
        assert!(!out[0].already_requested);
        assert_eq!(out[1].login, "charlie");
        assert!(out[1].already_requested);
    }

    #[tokio::test]
    async fn falls_back_from_403_collaborators_to_assignees() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let host = format!("127.0.0.1:{}", addr.port());

        let server = tokio::spawn(async move {
            // 1. /collaborators -> 403 Forbidden
            let (mut s1, _) = listener.accept().await.unwrap();
            let mut b1 = [0u8; 2048];
            let _ = s1.read(&mut b1).await;
            s1.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 9\r\nConnection: close\r\n\r\nforbidden")
                .await
                .unwrap();

            // 2. /assignees -> 200 OK
            let (mut s2, _) = listener.accept().await.unwrap();
            let mut b2 = [0u8; 2048];
            let _ = s2.read(&mut b2).await;
            let body = r#"[{"login":"minsu"},{"login":"younghee"}]"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            s2.write_all(resp.as_bytes()).await.unwrap();
        });

        let api = GithubApiClient::new();
        api.seed_test_token(&host, "tok");
        let norm_repo = format!("{}/org/fallback-repo", host);

        let list =
            list_assignable_repo_reviewers(&api, &norm_repo, Some("alice"), None, &[], true)
                .await
                .unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].login, "minsu");
        assert_eq!(list[0].source, "assignee");
        assert_eq!(list[1].login, "younghee");

        server.await.unwrap();
    }
}
