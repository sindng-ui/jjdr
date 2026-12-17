use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant};

use crate::team::types::{normalize_github_id, normalize_repo_list, normalize_repo_url};
use serde::Deserialize;
use tokio::process::Command;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use crate::git::inspect::{build_git_command, normalize_path};
use crate::store::projects::ProjectConfig;
use crate::team::identity::extract_host_from_normalized_repo;

const MAX_FORK_CACHE_ENTRIES: usize = 256;
const MAX_REMOTE_CACHE_ENTRIES: usize = 64;
const REMOTE_CACHE_TTL: Duration = Duration::from_secs(5 * 60);
const REMOTE_SCAN_CONCURRENCY: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectRemotes {
    pub repo_path: PathBuf,
    pub remotes: Vec<GitRemoteEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitRemoteEntry {
    pub name: String,
    pub raw_url: String,
    pub normalized_url: String,
}

#[derive(Debug, Deserialize)]
struct GhRepoParentView {
    #[serde(default)]
    parent: Option<GhParentRepoObj>,
}

#[derive(Debug, Deserialize)]
struct GhParentRepoObj {
    #[serde(default)]
    url: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    owner: Option<GhParentOwnerObj>,
}

#[derive(Debug, Deserialize)]
struct GhParentOwnerObj {
    #[serde(default)]
    login: String,
}

fn fork_parent_cache() -> &'static RwLock<HashMap<String, Option<String>>> {
    static CACHE: OnceLock<RwLock<HashMap<String, Option<String>>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

fn project_remotes_cache() -> &'static RwLock<HashMap<String, (Instant, Vec<GitRemoteEntry>)>> {
    static CACHE: OnceLock<RwLock<HashMap<String, (Instant, Vec<GitRemoteEntry>)>>> =
        OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

/// Invalidate cached `git remote -v` entries for a single repo (or all repos when `None`).
pub fn invalidate_project_remotes_cache(repo_path: Option<&str>) {
    let Ok(mut guard) = project_remotes_cache().write() else {
        return;
    };
    if let Some(path) = repo_path {
        let key = normalize_path(path);
        guard.remove(&key);
    } else {
        guard.clear();
    }
}

/// Parse `git remote -v` output into deduplicated remotes (preferring `(fetch)` URLs),
/// ordered deterministically with `origin` -> `upstream` -> alphabetical.
pub fn parse_git_remote_v(stdout: &str) -> Vec<GitRemoteEntry> {
    let mut by_name: HashMap<String, (GitRemoteEntry, bool)> = HashMap::new();

    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(name) = parts.next() else {
            continue;
        };
        let Some(raw_url) = parts.next() else {
            continue;
        };
        let kind = parts.next().unwrap_or("");
        let is_fetch = !kind.eq_ignore_ascii_case("(push)");

        let Some(normalized_url) = normalize_repo_url(raw_url) else {
            continue;
        };

        let entry = GitRemoteEntry {
            name: name.to_string(),
            raw_url: raw_url.to_string(),
            normalized_url,
        };

        match by_name.get(name) {
            Some((_, existing_is_fetch)) if *existing_is_fetch || !is_fetch => {}
            _ => {
                by_name.insert(name.to_string(), (entry, is_fetch));
            }
        }
    }

    let mut list: Vec<GitRemoteEntry> = by_name.into_values().map(|(e, _)| e).collect();
    list.sort_by(|a, b| {
        remote_sort_rank(&a.name)
            .cmp(&remote_sort_rank(&b.name))
            .then_with(|| a.name.cmp(&b.name))
    });
    list
}

fn remote_sort_rank(name: &str) -> u8 {
    if name.eq_ignore_ascii_case("origin") {
        0
    } else if name.eq_ignore_ascii_case("upstream") {
        1
    } else {
        2
    }
}

/// Extract canonical `host/owner/repo` from a GitHub / GHE PR URL such as
/// `https://github.corp.com/org/project/pull/412` or `.../pull/412/files`.
pub fn extract_repo_url_from_pr_url(pr_url: &str) -> Option<String> {
    let trimmed = pr_url.trim();
    if trimmed.is_empty() {
        return None;
    }
    let without_query = trimmed.split(&['?', '#'][..]).next().unwrap_or(trimmed);
    let lower = without_query.to_ascii_lowercase();
    let idx = lower
        .find("/pull/")
        .or_else(|| lower.find("/pulls/"))?;
    normalize_repo_url(&without_query[..idx])
}

/// Extract the owner/org segment from a normalized `host/owner/repo` string.
pub fn extract_owner_from_normalized_repo(norm_repo: &str) -> Option<&str> {
    let mut parts = norm_repo.split('/');
    let _host = parts.next()?;
    let owner = parts.next()?.trim();
    if owner.is_empty() {
        None
    } else {
        Some(owner)
    }
}

/// Format a normalized `host/owner/repo` for `gh --repo [HOST/]OWNER/REPO`.
pub fn format_gh_repo_arg(norm_repo: &str) -> Option<String> {
    let trimmed = norm_repo.trim();
    if trimmed.split('/').count() >= 3 && !trimmed.starts_with('-') {
        Some(trimmed.to_string())
    } else {
        None
    }
}

/// Decide whether a repo is a single-remote personal fork candidate that needs a one-shot
/// cached `gh repo view --json parent` lookup.
/// Returns `None` (zero `gh` overhead) for:
/// - repos that already configure an `upstream` remote,
/// - repos that already have 2+ distinct remote repositories,
/// - standard org/team repos where `origin`'s owner != `my_github_id`.
pub fn should_probe_fork_parent<'a>(
    remotes: &'a [GitRemoteEntry],
    my_github_id: Option<&str>,
) -> Option<&'a GitRemoteEntry> {
    let me = my_github_id.and_then(normalize_github_id)?;
    if remotes.is_empty() {
        return None;
    }
    if remotes
        .iter()
        .any(|r| r.name.eq_ignore_ascii_case("upstream"))
    {
        return None;
    }
    let distinct_urls: HashSet<&str> = remotes.iter().map(|r| r.normalized_url.as_str()).collect();
    if distinct_urls.len() >= 2 {
        return None;
    }
    let primary = remotes
        .iter()
        .find(|r| r.name.eq_ignore_ascii_case("origin"))
        .unwrap_or(&remotes[0]);
    let owner = extract_owner_from_normalized_repo(&primary.normalized_url)?;
    if owner.eq_ignore_ascii_case(&me) {
        Some(primary)
    } else {
        None
    }
}

/// Build a git fetch URL for an upstream parent repo matching the transport style (SSH vs HTTPS)
/// already working for `origin` on the user's machine.
pub fn build_fetch_target_for_parent_repo(parent_norm: &str, origin_raw_url: &str) -> String {
    let raw = origin_raw_url.trim();
    let raw_lower = raw.to_ascii_lowercase();
    let is_ssh = raw_lower.starts_with("ssh://")
        || (!raw_lower.contains("://") && raw.contains('@') && raw.contains(':'));

    if is_ssh {
        if let Some((host, path)) = parent_norm.split_once('/') {
            if host.contains(':') {
                return format!("ssh://git@{}/{}.git", host, path);
            }
            return format!("git@{}:{}.git", host, path);
        }
    }

    if raw_lower.starts_with("http://") {
        format!("http://{}.git", parent_norm)
    } else {
        format!("https://{}.git", parent_norm)
    }
}

/// Parse `gh repo view --json parent` JSON output into a normalized parent repo URL.
pub fn parse_gh_parent_repo(stdout: &[u8], fallback_host: &str) -> Option<String> {
    let parsed: GhRepoParentView = serde_json::from_slice(stdout).ok()?;
    let parent = parsed.parent?;
    if !parent.url.trim().is_empty() {
        if let Some(norm) = normalize_repo_url(&parent.url) {
            return Some(norm);
        }
    }
    let owner = parent.owner.map(|o| o.login).unwrap_or_default();
    let name = parent.name.trim();
    let host = fallback_host.trim();
    if !host.is_empty() && !owner.trim().is_empty() && !name.is_empty() {
        normalize_repo_url(&format!("{}/{}/{}", host, owner.trim(), name))
    } else {
        None
    }
}

/// Single `git remote -v` call per repo with 5-minute TTL cache (0 `git.exe` spawns on
/// steady-state 60s poll ticks, avoiding Windows Defender CPU spikes across multi-project setups).
pub async fn list_project_remotes(repo_path: &Path) -> Vec<GitRemoteEntry> {
    if !repo_path.exists() {
        return Vec::new();
    }
    let cache_key = normalize_path(&repo_path.to_string_lossy());
    let mut stale_fallback: Option<Vec<GitRemoteEntry>> = None;
    if let Ok(guard) = project_remotes_cache().read() {
        if let Some((cached_at, entries)) = guard.get(&cache_key) {
            if cached_at.elapsed() < REMOTE_CACHE_TTL {
                return entries.clone();
            }
            stale_fallback = Some(entries.clone());
        }
    }

    let mut cmd = build_git_command(repo_path);
    cmd.args(["remote", "-v"]).kill_on_drop(true);
    let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(10), cmd.output()).await else {
        return stale_fallback.unwrap_or_default();
    };
    if !output.status.success() {
        return stale_fallback.unwrap_or_default();
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let parsed = parse_git_remote_v(&stdout);

    if let Ok(mut guard) = project_remotes_cache().write() {
        if guard.len() >= MAX_REMOTE_CACHE_ENTRIES && !guard.contains_key(&cache_key) {
            guard.retain(|_, (ts, _)| ts.elapsed() < REMOTE_CACHE_TTL);
            if guard.len() >= MAX_REMOTE_CACHE_ENTRIES {
                guard.clear();
            }
        }
        guard.insert(cache_key, (Instant::now(), parsed.clone()));
    }
    parsed
}

/// Cached one-shot fork parent lookup via `gh repo view <origin> --json parent`.
/// Only called for single-remote personal forks (never on org repos or repos with `upstream`).
pub async fn resolve_fork_parent_cached(repo_path: &Path, origin_norm: &str) -> Option<String> {
    if let Ok(guard) = fork_parent_cache().read() {
        if let Some(cached) = guard.get(origin_norm) {
            return cached.clone();
        }
    }

    let host = extract_host_from_normalized_repo(origin_norm)?;
    let repo_arg = format_gh_repo_arg(origin_norm)?;

    let mut cmd = Command::new("gh");
    cmd.kill_on_drop(true);
    cmd.stdin(std::process::Stdio::null());
    cmd.env("GH_PROMPT_DISABLED", "1");
    cmd.current_dir(repo_path);
    cmd.args(["repo", "view", &repo_arg, "--json", "parent"]);
    if !host.eq_ignore_ascii_case("github.com") {
        cmd.env("GH_HOST", &host);
    }
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let output = tokio::time::timeout(std::time::Duration::from_secs(4), cmd.output())
        .await
        .ok()?
        .ok()?;

    if !output.status.success() {
        return None;
    }

    let parent = parse_gh_parent_repo(&output.stdout, &host);
    if let Ok(mut guard) = fork_parent_cache().write() {
        if guard.len() >= MAX_FORK_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(origin_norm.to_string(), parent.clone());
    }
    parent
}

/// Scan `git remote -v` across all projects once with bounded concurrency (`Semaphore(4)`)
/// so multi-project setups stay fast without spawning CPU spikes.
pub async fn scan_project_remotes(projects: &[ProjectConfig]) -> Vec<ProjectRemotes> {
    if projects.is_empty() {
        return Vec::new();
    }
    let sem = Arc::new(Semaphore::new(REMOTE_SCAN_CONCURRENCY));
    let mut set = JoinSet::new();

    for (idx, proj) in projects.iter().enumerate() {
        let permit_sem = Arc::clone(&sem);
        let path = PathBuf::from(&proj.repo_path);
        set.spawn(async move {
            let _permit = permit_sem.acquire_owned().await.ok();
            let remotes = list_project_remotes(&path).await;
            (idx, ProjectRemotes { repo_path: path, remotes })
        });
    }

    let mut ordered: Vec<(usize, ProjectRemotes)> = Vec::with_capacity(projects.len());
    while let Some(res) = set.join_next().await {
        if let Ok(item) = res {
            ordered.push(item);
        }
    }
    ordered.sort_by_key(|(idx, _)| *idx);
    ordered.into_iter().map(|(_, pr)| pr).collect()
}

/// Extract normalized local remote URLs from an already-scanned snapshot (0 extra processes).
pub fn urls_from_scanned_remotes(scanned: &[ProjectRemotes]) -> Vec<String> {
    let mut raw_urls = Vec::with_capacity(scanned.len() * 2);
    for entry in scanned {
        for remote in &entry.remotes {
            raw_urls.push(remote.normalized_url.clone());
        }
    }
    normalize_repo_list(raw_urls)
}

/// Enrich an already-scanned snapshot with cached upstream parent repo URLs for single-remote
/// personal forks owned by `my_github_id` (0 extra `git` spawns).
pub async fn urls_from_scanned_remotes_with_forks(
    scanned: &[ProjectRemotes],
    my_github_id: Option<&str>,
) -> Vec<String> {
    let mut raw_urls = Vec::with_capacity(scanned.len() * 2);
    for entry in scanned {
        for remote in &entry.remotes {
            raw_urls.push(remote.normalized_url.clone());
        }
        if let Some(origin) = should_probe_fork_parent(&entry.remotes, my_github_id) {
            if let Some(parent_norm) =
                resolve_fork_parent_cached(&entry.repo_path, &origin.normalized_url).await
            {
                raw_urls.push(parent_norm);
            }
        }
    }
    normalize_repo_list(raw_urls)
}

/// Collect all normalized remote URLs across configured projects, optionally enriching
/// single-remote personal forks with their cached upstream parent repository URL.
pub async fn collect_all_project_repo_urls(
    projects: &[ProjectConfig],
    my_github_id: Option<&str>,
) -> Vec<String> {
    let scanned = scan_project_remotes(projects).await;
    urls_from_scanned_remotes_with_forks(&scanned, my_github_id).await
}

/// Match an incoming review request's `normalized_repo_url` to a configured local project
/// and return `(ProjectConfig, fetch_target)` where `fetch_target` is either the matching
/// git remote name (`"origin"`, `"upstream"`, etc.) or a transport-matched parent repo URL
/// for single-remote personal forks.
pub async fn match_project_for_repo(
    projects: &[ProjectConfig],
    target_repo_url: &str,
    my_github_id: Option<&str>,
) -> Option<(ProjectConfig, String)> {
    let mut fork_candidates: Vec<(ProjectConfig, GitRemoteEntry)> = Vec::new();

    for proj in projects {
        let path = Path::new(&proj.repo_path);
        let remotes = list_project_remotes(path).await;
        if let Some(matched) = remotes
            .iter()
            .find(|r| r.normalized_url == target_repo_url)
        {
            return Some((proj.clone(), matched.name.clone()));
        }
        if let Some(origin) = should_probe_fork_parent(&remotes, my_github_id) {
            fork_candidates.push((proj.clone(), origin.clone()));
        }
    }

    for (proj, origin) in fork_candidates {
        let path = Path::new(&proj.repo_path);
        if let Some(parent_norm) = resolve_fork_parent_cached(path, &origin.normalized_url).await {
            if parent_norm == target_repo_url {
                let fetch_url =
                    build_fetch_target_for_parent_repo(&parent_norm, &origin.raw_url);
                return Some((proj, fetch_url));
            }
        }
    }

    None
}

/// Build ordered candidate repository URLs for author-side PR lookup in a project folder.
/// Priority:
/// 1. Repository extracted from `pr_url_hint` (if provided)
/// 2. `upstream` remote (standard fork -> upstream PR target)
/// 3. Cached fork parent repository (when personal fork has no `upstream` remote)
/// 4. `origin` and any other configured remotes
pub async fn resolve_author_candidate_repos(
    repo_path: &Path,
    pr_url_hint: Option<&str>,
    my_github_id: Option<&str>,
) -> Vec<String> {
    let mut candidates: Vec<String> = Vec::new();
    let mut push_unique = |url: String| {
        if !candidates.iter().any(|c| c == &url) {
            candidates.push(url);
        }
    };

    if let Some(hint) = pr_url_hint {
        if let Some(from_hint) = extract_repo_url_from_pr_url(hint) {
            push_unique(from_hint);
        }
    }

    let remotes = list_project_remotes(repo_path).await;
    if let Some(up) = remotes
        .iter()
        .find(|r| r.name.eq_ignore_ascii_case("upstream"))
    {
        push_unique(up.normalized_url.clone());
    }

    if let Some(origin) = should_probe_fork_parent(&remotes, my_github_id) {
        if let Some(parent_norm) =
            resolve_fork_parent_cached(repo_path, &origin.normalized_url).await
        {
            push_unique(parent_norm);
        }
    }

    for remote in remotes {
        push_unique(remote.normalized_url);
    }

    candidates
}

#[cfg(test)]
#[path = "remotes_tests.rs"]
mod tests;
