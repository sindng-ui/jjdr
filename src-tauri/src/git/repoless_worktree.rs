use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::Serialize;
use tokio::sync::Mutex;

use super::inspect::{build_git_command, normalize_path, run_git, run_git_with_timeout};
use super::pr_worktree::{
    build_detached_worktree_add_args, build_fast_checkout_args, should_try_sha_fallback,
    PR_FETCH_TIMEOUT, PR_WORKTREE_ADD_TIMEOUT,
};
use super::sparse_checkout::{
    apply_worktree_sparse_patterns, normalize_sparse_exclude_list, WorktreeSparseOptions,
};
use super::worktree::{remove_dir_in_background, remove_worktree};
use crate::team::types::split_normalized_repo;

pub const REVIEW_REPOS_DIR_NAME: &str = "review_repos";
pub const REVIEW_WORKTREES_DIR_NAME: &str = "review_worktrees";

#[derive(Debug, Clone)]
pub struct RepolessWorkspaceResult {
    pub worktree_path: String,
    pub bare_repo_path: String,
    pub is_git_checkout: bool,
    pub sparse_excluded_dirs: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct RepolessCacheStats {
    pub repo_count: usize,
    pub worktree_count: usize,
    pub total_bytes: u64,
}

pub fn review_repos_root(config_dir: &Path) -> PathBuf {
    config_dir.join(REVIEW_REPOS_DIR_NAME)
}

pub fn review_worktrees_root(config_dir: &Path) -> PathBuf {
    config_dir.join(REVIEW_WORKTREES_DIR_NAME)
}

fn sanitize_path_segment(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('.');
    if trimmed.is_empty() {
        "repo".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Deterministic managed bare-repo cache path under `%APPDATA%/jjdr/review_repos/<host>/<owner>/<repo>.git`.
pub fn managed_bare_repo_dir(config_dir: &Path, norm_repo_url: &str) -> PathBuf {
    if let Some((host, owner, repo)) = split_normalized_repo(norm_repo_url) {
        review_repos_root(config_dir)
            .join(sanitize_path_segment(&host))
            .join(sanitize_path_segment(&owner))
            .join(format!("{}.git", sanitize_path_segment(&repo)))
    } else {
        review_repos_root(config_dir).join(format!("{}.git", sanitize_path_segment(norm_repo_url)))
    }
}

/// Build an ephemeral workspace directory under `%APPDATA%/jjdr/review_worktrees/` whose folder name
/// strictly matches `is_auto_review_worktree_dir()` (`<owner>-<repo>-rev-pr<N>-<id>`).
pub fn build_repoless_worktree_dir(
    config_dir: &Path,
    norm_repo_url: &str,
    pr_number: u64,
    short_id: &str,
) -> PathBuf {
    let prefix = if let Some((_, owner, repo)) = split_normalized_repo(norm_repo_url) {
        format!(
            "{}-{}",
            sanitize_path_segment(&owner),
            sanitize_path_segment(&repo)
        )
    } else {
        sanitize_path_segment(norm_repo_url)
    };
    let clean_id: String = short_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect();
    let suffix = if clean_id.is_empty() {
        "tmp".to_string()
    } else {
        clean_id.to_ascii_lowercase()
    };
    review_worktrees_root(config_dir)
        .join(format!("{}-rev-pr{}-{}", prefix, pr_number, suffix))
}

fn resolve_non_colliding_repoless_dir(
    config_dir: &Path,
    norm_repo_url: &str,
    pr_number: u64,
    short_id: &str,
) -> PathBuf {
    let base = build_repoless_worktree_dir(config_dir, norm_repo_url, pr_number, short_id);
    if !base.exists() {
        return base;
    }
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() % 10_000)
        .unwrap_or(1);
    let prefix: String = short_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(4)
        .collect();
    build_repoless_worktree_dir(
        config_dir,
        norm_repo_url,
        pr_number,
        &format!("{}{:04}", prefix, nonce),
    )
}

pub fn build_https_clone_url(norm_repo_url: &str) -> Result<(String, String), String> {
    let (host, owner, repo) = split_normalized_repo(norm_repo_url)
        .ok_or_else(|| format!("Invalid repository URL: '{}'", norm_repo_url))?;
    if host.starts_with('-') || owner.starts_with('-') || repo.starts_with('-') {
        return Err(format!("Unsafe repository URL: '{}'", norm_repo_url));
    }
    Ok((host.clone(), format!("https://{}/{}/{}.git", host, owner, repo)))
}

async fn repoless_fetch_lock(norm_repo_url: &str) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    let map = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let key = norm_repo_url.trim().to_ascii_lowercase();
    let mut guard = map.lock().await;
    if guard.len() > 32 {
        guard.retain(|_, v| Arc::strong_count(v) > 1);
    }
    Arc::clone(
        guard
            .entry(key)
            .or_insert_with(|| Arc::new(Mutex::new(()))),
    )
}

async fn run_git_with_ephemeral_auth(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    host: &str,
    auth_token: Option<&str>,
) -> Result<String, String> {
    let mut cmd = build_git_command(cwd);
    cmd.kill_on_drop(true);
    cmd.args(args);
    if let Some(tok) = auth_token.map(str::trim).filter(|s| !s.is_empty()) {
        // Inject auth strictly via ephemeral process environment so tokens are NEVER written to disk.
        // Explicitly clear `credential.helper` so Windows GCM never sends a duplicate Authorization header.
        let basic = base64::engine::general_purpose::STANDARD
            .encode(format!("x-access-token:{}", tok));
        cmd.env("GIT_CONFIG_COUNT", "2");
        cmd.env("GIT_CONFIG_KEY_0", "credential.helper");
        cmd.env("GIT_CONFIG_VALUE_0", "");
        cmd.env("GIT_CONFIG_KEY_1", format!("http.https://{}/.extraHeader", host));
        cmd.env("GIT_CONFIG_VALUE_1", format!("Authorization: Basic {}", basic));
    }

    let label = super::process_tree::summarize_git_subcommand(args);
    let output = super::process_tree::run_command_with_tree_timeout(&mut cmd, timeout, &label).await?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(if detail.is_empty() {
            format!("git {} failed with status {}", args.join(" "), output.status)
        } else {
            detail
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

/// Create an ephemeral PR review workspace when no local root project is registered.
/// - `"gh_only"`: creates a lightweight directory (`.jjdr-review/`) with zero git clone.
/// - `"shallow_clone"` (default): fetches PR commit (`--depth=1`) into a managed bare cache under
///   `%APPDATA%/jjdr/review_repos` and checks out a detached worktree under `review_worktrees`.
/// Ensure the managed bare repository has an `origin` remote pointing at the token-free HTTPS URL
/// so `gh pr diff` / `gh pr view` / `gh pr review` inside detached worktrees always resolve the repo.
pub(crate) async fn ensure_bare_origin_remote(
    bare_dir: &Path,
    clone_url: &str,
) -> Result<(), String> {
    match run_git(bare_dir, &["remote", "get-url", "origin"]).await {
        Ok(existing) => {
            if existing.trim() != clone_url {
                run_git(bare_dir, &["remote", "set-url", "origin", clone_url]).await?;
            }
            Ok(())
        }
        Err(_) => {
            run_git(bare_dir, &["remote", "add", "origin", clone_url]).await?;
            Ok(())
        }
    }
}

/// Count managed bare repos under `%APPDATA%/jjdr/review_repos` whose git config lacks an `origin` remote.
/// Pure file read (no git process spawn) for fast pre-flight diagnostics.
pub fn count_repoless_repos_missing_origin(config_dir: &Path) -> usize {
    let repos_root = review_repos_root(config_dir);
    if !repos_root.exists() {
        return 0;
    }
    collect_managed_bare_repos(&repos_root)
        .into_iter()
        .filter(|bare| {
            std::fs::read_to_string(bare.join("config"))
                .map(|cfg| !cfg.contains("[remote \"origin\"]"))
                .unwrap_or(true)
        })
        .count()
}

pub async fn create_repoless_pr_workspace(
    config_dir: &Path,
    norm_repo_url: &str,
    pr_number: u64,
    head_sha: &str,
    short_id: &str,
    checkout_mode: &str,
    auth_token: Option<&str>,
) -> Result<RepolessWorkspaceResult, String> {
    create_repoless_pr_workspace_with_sparse(
        config_dir,
        norm_repo_url,
        pr_number,
        head_sha,
        short_id,
        checkout_mode,
        auth_token,
        &WorktreeSparseOptions::default(),
    )
    .await
}

pub async fn create_repoless_pr_workspace_with_sparse(
    config_dir: &Path,
    norm_repo_url: &str,
    pr_number: u64,
    head_sha: &str,
    short_id: &str,
    checkout_mode: &str,
    auth_token: Option<&str>,
    sparse_opts: &WorktreeSparseOptions,
) -> Result<RepolessWorkspaceResult, String> {
    let wt_root = review_worktrees_root(config_dir);
    tokio::fs::create_dir_all(&wt_root)
        .await
        .map_err(|e| format!("Failed to create review_worktrees dir: {}", e))?;

    let bare_dir = managed_bare_repo_dir(config_dir, norm_repo_url);
    let bare_str = bare_dir.to_string_lossy().to_string();

    if checkout_mode.trim().eq_ignore_ascii_case("gh_only") {
        let target_dir = resolve_non_colliding_repoless_dir(
            config_dir,
            norm_repo_url,
            pr_number,
            short_id,
        );
        tokio::fs::create_dir_all(target_dir.join(".jjdr-review"))
            .await
            .map_err(|e| format!("Failed to create gh_only review dir: {}", e))?;
        return Ok(RepolessWorkspaceResult {
            worktree_path: target_dir.to_string_lossy().to_string(),
            bare_repo_path: bare_str,
            is_git_checkout: false,
            sparse_excluded_dirs: Vec::new(),
        });
    }

    let (host, clone_url) = build_https_clone_url(norm_repo_url)?;
    let lock = repoless_fetch_lock(norm_repo_url).await;
    let _guard = lock.lock().await;

    if !bare_dir.join("HEAD").exists() {
        tokio::fs::create_dir_all(&bare_dir)
            .await
            .map_err(|e| format!("Failed to create managed bare repo dir: {}", e))?;
        run_git(&bare_dir, &["init", "--bare"]).await?;
    }
    ensure_bare_origin_remote(&bare_dir, &clone_url).await?;

    let target_dir = resolve_non_colliding_repoless_dir(
        config_dir,
        norm_repo_url,
        pr_number,
        short_id,
    );
    let target_str = target_dir.to_string_lossy().to_string();

    let sha = head_sha.trim();
    let sha_commit_spec = (!sha.is_empty()).then(|| format!("{}^{{commit}}", sha));
    let mut sha_present_locally = if let Some(ref spec) = sha_commit_spec {
        run_git(&bare_dir, &["cat-file", "-e", spec]).await.is_ok()
    } else {
        false
    };

    if !sha_present_locally {
        let pr_ref = format!("pull/{}/head", pr_number);
        let fetched = run_git_with_ephemeral_auth(
            &bare_dir,
            &[
                "-c",
                "gc.auto=0",
                "-c",
                "maintenance.auto=0",
                "-c",
                "fetch.recurseSubmodules=false",
                "fetch",
                "--depth=1",
                "--no-tags",
                &clone_url,
                &pr_ref,
            ],
            PR_FETCH_TIMEOUT,
            &host,
            auth_token,
        )
        .await;
        if let Err(err1) = fetched {
            if sha.is_empty() || !should_try_sha_fallback(&err1) {
                return Err(format!(
                    "Shallow fetch PR #{} from {} failed: {}",
                    pr_number, norm_repo_url, err1
                ));
            }
            run_git_with_ephemeral_auth(
                &bare_dir,
                &[
                    "-c",
                    "gc.auto=0",
                    "-c",
                    "maintenance.auto=0",
                    "-c",
                    "fetch.recurseSubmodules=false",
                    "fetch",
                    "--depth=1",
                    "--no-tags",
                    &clone_url,
                    sha,
                ],
                PR_FETCH_TIMEOUT,
                &host,
                auth_token,
            )
            .await
            .map_err(|e2| {
                format!(
                    "Shallow fetch PR #{} from {} failed: {}; sha fallback failed: {}",
                    pr_number, norm_repo_url, err1, e2
                )
            })?;
        }
        if let Some(ref spec) = sha_commit_spec {
            sha_present_locally = run_git(&bare_dir, &["cat-file", "-e", spec]).await.is_ok();
        }
    }

    let checkout_ref = if sha_present_locally { sha } else { "FETCH_HEAD" };
    let target_is_hdd = super::storage_probe::is_path_on_hdd_async(target_dir.clone()).await
        || super::storage_probe::is_path_on_hdd_async(bare_dir.clone()).await;
    let manual_excludes = normalize_sparse_exclude_list(&sparse_opts.manual_exclude_paths);
    let mut applied_excluded: Vec<String> = Vec::new();
    let checkout_res: Result<(), String> = if manual_excludes.is_empty() {
        let mut add_args = build_detached_worktree_add_args(&target_str, checkout_ref);
        if target_is_hdd {
            for arg in add_args.iter_mut() {
                if *arg == "checkout.workers=0" {
                    *arg = "checkout.workers=1";
                }
            }
        }
        run_git_with_ephemeral_auth(
            &bare_dir,
            &add_args,
            PR_WORKTREE_ADD_TIMEOUT,
            &host,
            None,
        )
        .await
        .map(|_| ())
    } else {
        let no_co = run_git_with_ephemeral_auth(
            &bare_dir,
            &[
                "-c",
                "gc.auto=0",
                "-c",
                "maintenance.auto=0",
                "worktree",
                "add",
                "--no-checkout",
                "--detach",
                &target_str,
                checkout_ref,
            ],
            PR_WORKTREE_ADD_TIMEOUT,
            &host,
            None,
        )
        .await;
        match no_co {
            Err(e) => Err(e),
            Ok(_) => {
                if apply_worktree_sparse_patterns(&target_dir, &manual_excludes)
                    .await
                    .is_ok()
                {
                    applied_excluded = manual_excludes;
                }
                let mut co_args = build_fast_checkout_args(checkout_ref);
                if target_is_hdd {
                    for arg in co_args.iter_mut() {
                        if *arg == "checkout.workers=0" {
                            *arg = "checkout.workers=1";
                        }
                    }
                }
                run_git_with_timeout(&target_dir, &co_args, PR_WORKTREE_ADD_TIMEOUT)
                    .await
                    .map(|_| ())
            }
        }
    };
    if let Err(err) = checkout_res {
        let _ = remove_worktree(&bare_str, &target_str, None, true, false).await;
        let _ = run_git(&bare_dir, &["worktree", "prune"]).await;
        if tokio::fs::try_exists(&target_dir).await.unwrap_or(false) {
            let _ = tokio::fs::remove_dir_all(&target_dir).await;
        }
        return Err(format!("git worktree add PR #{} failed: {}", pr_number, err));
    }

    Ok(RepolessWorkspaceResult {
        worktree_path: target_str,
        bare_repo_path: bare_str,
        is_git_checkout: true,
        sparse_excluded_dirs: applied_excluded,
    })
}

/// Remove a repo-less review workspace safely whether it is a git worktree attached to a managed
/// bare cache or a plain `gh_only` directory.
pub async fn remove_repoless_workspace(repo_path: &str, wt_path: &str) -> Result<(), String> {
    let wt = Path::new(wt_path);
    let bare = Path::new(repo_path);
    if wt.join(".git").exists() && bare.join("HEAD").exists() {
        remove_worktree(repo_path, wt_path, None, true, false).await
    } else if wt.exists() {
        let dir = wt.to_path_buf();
        tokio::spawn(async move {
            remove_dir_in_background(dir).await;
        });
        Ok(())
    } else {
        Ok(())
    }
}

fn dir_size_bytes(path: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![path.to_path_buf()];
    while let Some(cur) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&cur) else {
            continue;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if let Ok(meta) = entry.metadata() {
                if meta.is_dir() {
                    stack.push(p);
                } else {
                    total = total.saturating_add(meta.len());
                }
            }
        }
    }
    total
}

fn collect_managed_bare_repos(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(cur) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&cur) else {
            continue;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            if p.join("HEAD").exists() && p.extension().and_then(|e| e.to_str()) == Some("git") {
                out.push(p);
            } else {
                stack.push(p);
            }
        }
    }
    out
}

/// Best-effort `git worktree prune` across all managed bare repos under `%APPDATA%/jjdr/review_repos`
/// to prevent stale `.git/worktrees/*` admin entries after orphan cleanup.
pub async fn prune_managed_bare_repos(config_dir: &Path) {
    let repos_root = review_repos_root(config_dir);
    if !repos_root.exists() {
        return;
    }
    let repos = collect_managed_bare_repos(&repos_root);
    for bare in repos {
        let _ = run_git(&bare, &["worktree", "prune"]).await;
    }
}

pub fn get_repoless_cache_stats(config_dir: &Path) -> RepolessCacheStats {
    let repos_root = review_repos_root(config_dir);
    let wts_root = review_worktrees_root(config_dir);
    let repos = if repos_root.exists() {
        collect_managed_bare_repos(&repos_root)
    } else {
        Vec::new()
    };
    let worktree_count = std::fs::read_dir(&wts_root)
        .map(|rd| rd.flatten().filter(|e| e.path().is_dir()).count())
        .unwrap_or(0);
    let total_bytes = (if repos_root.exists() {
        dir_size_bytes(&repos_root)
    } else {
        0
    })
    .saturating_add(if wts_root.exists() {
        dir_size_bytes(&wts_root)
    } else {
        0
    });
    RepolessCacheStats {
        repo_count: repos.len(),
        worktree_count,
        total_bytes,
    }
}

/// Delete idle managed bare repo caches under `%APPDATA%/jjdr/review_repos` while preserving any
/// repo currently referenced by an active/preserved auto-review job.
pub fn clear_repoless_repo_cache(
    config_dir: &Path,
    active_repo_paths: &HashSet<String>,
) -> Result<usize, String> {
    let repos_root = review_repos_root(config_dir);
    if !repos_root.exists() {
        return Ok(0);
    }
    let mut removed = 0usize;
    for bare in collect_managed_bare_repos(&repos_root) {
        let norm = normalize_path(&bare.to_string_lossy());
        if active_repo_paths.contains(&norm) {
            continue;
        }
        if std::fs::remove_dir_all(&bare).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::pr_worktree::is_auto_review_worktree_dir;

    #[test]
    fn builds_repoless_worktree_matching_auto_review_pattern() {
        let cfg = Path::new("C:/Users/dev/AppData/Roaming/jjdr");
        let dir = build_repoless_worktree_dir(cfg, "github.com/Acme/MyApp", 88, "AB12cd");
        assert!(is_auto_review_worktree_dir(&dir.to_string_lossy()));
        assert!(dir.starts_with(review_worktrees_root(cfg)));
    }

    #[test]
    fn builds_sanitized_managed_bare_repo_path_and_https_url() {
        let cfg = Path::new("C:/Users/dev/AppData/Roaming/jjdr");
        let bare = managed_bare_repo_dir(cfg, "github.sec.samsung.net/Team/Repo");
        assert_eq!(
            bare,
            cfg.join("review_repos")
                .join("github.sec.samsung.net")
                .join("team")
                .join("repo.git")
        );
        let (host, url) = build_https_clone_url("github.sec.samsung.net/Team/Repo").unwrap();
        assert_eq!(host, "github.sec.samsung.net");
        assert_eq!(url, "https://github.sec.samsung.net/Team/Repo.git");
    }

    #[tokio::test]
    async fn gh_only_workspace_creates_and_clears_idle_cache_preserving_active() {
        let root = std::env::temp_dir().join(format!(
            "jjdr_repoless_test_{}",
            uuid::Uuid::new_v4()
        ));
        let ws = create_repoless_pr_workspace(
            &root,
            "github.com/org/app",
            12,
            "abc123",
            "req1",
            "gh_only",
            None,
        )
        .await
        .unwrap();
        assert!(!ws.is_git_checkout);
        assert!(Path::new(&ws.worktree_path).join(".jjdr-review").exists());

        // Create two mock bare caches: one active, one idle
        let active_bare = managed_bare_repo_dir(&root, "github.com/org/active");
        let idle_bare = managed_bare_repo_dir(&root, "github.com/org/idle");
        std::fs::create_dir_all(&active_bare).unwrap();
        std::fs::write(active_bare.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        std::fs::create_dir_all(&idle_bare).unwrap();
        std::fs::write(idle_bare.join("HEAD"), "ref: refs/heads/main\n").unwrap();

        let stats = get_repoless_cache_stats(&root);
        assert_eq!(stats.repo_count, 2);
        assert_eq!(stats.worktree_count, 1);

        let mut active_set = HashSet::new();
        active_set.insert(normalize_path(&active_bare.to_string_lossy()));
        let removed = clear_repoless_repo_cache(&root, &active_set).unwrap();
        assert_eq!(removed, 1);
        assert!(active_bare.exists());
        assert!(!idle_bare.exists());

        let _ = std::fs::remove_dir_all(&root);
    }
}
