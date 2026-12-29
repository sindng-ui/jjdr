use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tokio::sync::Mutex;

use super::inspect::{normalize_path, run_git, run_git_with_timeout};
use super::sparse_checkout::{
    apply_worktree_sparse_patterns, resolve_sparse_exclude_dirs_for_checkout, WorktreeSparseOptions,
};

/// Dedicated timeout for network `git fetch` of PR refs/commits (avoids false timeouts on
/// large monorepos, VPN/corporate GHE bursts, or Windows Defender packfile scanning).
pub const PR_FETCH_TIMEOUT: Duration = Duration::from_secs(90);
/// Dedicated timeout for `git worktree add --detach` on large corporate monorepos where
/// Windows Defender / DRM real-time file scanning slows multi-thousand-file checkouts.
pub const PR_WORKTREE_ADD_TIMEOUT: Duration = Duration::from_secs(180);

/// Build optimized `git worktree add --detach` argv for ephemeral auto-review checkouts:
/// - disables background GC/maintenance
/// - skips Git LFS smudge/process binary downloads (unneeded for code review)
/// - enables parallel multi-core checkout (`checkout.workers=0`)
/// - disables recursive submodule checkouts (`submodule.recurse=false`)
pub fn build_detached_worktree_add_args<'a>(
    target_dir: &'a str,
    checkout_ref: &'a str,
) -> [&'a str; 19] {
    [
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=0",
        "-c",
        "filter.lfs.smudge=",
        "-c",
        "filter.lfs.process=",
        "-c",
        "filter.lfs.required=false",
        "-c",
        "checkout.workers=0",
        "-c",
        "submodule.recurse=false",
        "worktree",
        "add",
        "--detach",
        target_dir,
        checkout_ref,
    ]
}

/// Build optimized `git -C <wt> checkout -f <ref>` argv matching our LFS-skip / parallel-checkout flags.
pub fn build_fast_checkout_args<'a>(checkout_ref: &'a str) -> [&'a str; 17] {
    [
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=0",
        "-c",
        "filter.lfs.smudge=",
        "-c",
        "filter.lfs.process=",
        "-c",
        "filter.lfs.required=false",
        "-c",
        "checkout.workers=0",
        "-c",
        "submodule.recurse=false",
        "checkout",
        "-f",
        checkout_ref,
    ]
}

/// Result of creating an ephemeral detached PR review worktree, including any directories
/// omitted via worktree-isolated `sparse-checkout`.
#[derive(Debug, Clone)]
pub struct DetachedPrWorktreeOutcome {
    pub worktree_path: String,
    pub sparse_excluded_dirs: Vec<String>,
}

/// Returns true only when a `git fetch ... pull/<N>/head` failure looks like a ref/spec error
/// where falling back to fetching `head_sha` directly makes sense.
/// Returns false for timeouts, network outages, auth errors, or local git lock errors so we
/// never waste another full timeout window retrying the same broken transport immediately.
pub fn should_try_sha_fallback(fetch_err: &str) -> bool {
    let low = fetch_err.to_ascii_lowercase();
    let is_transport_or_lock = low.contains("timed out")
        || low.contains("timeout")
        || low.contains("authentication failed")
        || low.contains("could not read username")
        || low.contains("could not read password")
        || low.contains("terminal prompts disabled")
        || low.contains("permission denied")
        || low.contains("could not resolve host")
        || low.contains("failed to connect")
        || low.contains("unable to access")
        || low.contains("connection reset")
        || low.contains("connection refused")
        || low.contains("network is unreachable")
        || low.contains("ssl ")
        || low.contains("tls ")
        || low.contains("index.lock")
        || low.contains("another git process");
    !is_transport_or_lock
}

/// Shared per-repository mutex serializing concurrent `git fetch` + `git worktree add` operations
/// across both user worktree creation and automated PR reviews so parallel tasks in the same repo
/// never race on `.git/FETCH_HEAD`, `.git/index.lock`, or `.git/worktrees/`.
/// Automatically prunes idle locks (`strong_count == 1`) to keep memory strictly bounded.
pub(crate) async fn repo_git_mutation_lock(repo_path: &Path) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    let map = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let key = normalize_path(&repo_path.to_string_lossy());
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

async fn repo_fetch_lock(repo_path: &Path) -> Arc<Mutex<()>> {
    repo_git_mutation_lock(repo_path).await
}

/// Build a collision-free sibling directory path for an ephemeral auto-review worktree:
/// `<parent>/<repo_name>-rev-pr<pr_number>-<short_id>`
pub fn build_auto_review_worktree_dir(
    repo_path: &Path,
    pr_number: u64,
    short_id: &str,
) -> PathBuf {
    let repo_name = repo_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("repo");
    let parent = repo_path.parent().unwrap_or(repo_path);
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
    parent.join(format!("{}-rev-pr{}-{}", repo_name, pr_number, suffix))
}

/// Returns true only for folders following our ephemeral auto-review naming pattern,
/// guaranteeing orphan cleanup can NEVER touch regular developer or ROOT worktrees.
pub fn is_auto_review_worktree_dir(worktree_path: &str) -> bool {
    let name = Path::new(worktree_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");
    if let Some((_, rest)) = name.rsplit_once("-rev-pr") {
        if let Some((num_part, id_part)) = rest.split_once('-') {
            return !num_part.is_empty()
                && num_part.bytes().all(|b| b.is_ascii_digit())
                && !id_part.is_empty()
                && id_part.bytes().all(|b| b.is_ascii_alphanumeric());
        }
    }
    false
}

/// Pick a guaranteed unused worktree directory path, appending a compact alphanumeric nonce
/// only if a lingering directory still exists (e.g. due to transient Windows handle locks).
pub fn resolve_non_colliding_worktree_dir(
    repo_path: &Path,
    pr_number: u64,
    short_id: &str,
) -> PathBuf {
    resolve_non_colliding_worktree_dir_with_root(repo_path, pr_number, short_id, None)
}

pub fn resolve_non_colliding_worktree_dir_with_root(
    repo_path: &Path,
    pr_number: u64,
    short_id: &str,
    root_override: Option<&Path>,
) -> PathBuf {
    let base = super::worktree_paths::build_managed_auto_review_worktree_dir(
        repo_path,
        pr_number,
        short_id,
        root_override,
    );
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
    super::worktree_paths::build_managed_auto_review_worktree_dir(
        repo_path,
        pr_number,
        &format!("{}{:04}", prefix, nonce),
        root_override,
    )
}

/// Create a lightweight detached-HEAD worktree for an automated PR review (`skip_bootstrap`).
///
/// Concurrency & accuracy guarantees:
/// - Serialized per repository via `repo_fetch_lock` so parallel PR reviews never collide on
///   `.git/FETCH_HEAD` or `.git/index.lock`.
/// - Checks out the explicit `head_sha` commit when present in fetched objects (avoiding
///   `FETCH_HEAD` races and post-force-push SHA drift), falling back to `FETCH_HEAD` only if
///   the remote rewrote history between API poll and `git fetch`.
pub async fn create_detached_pr_worktree(
    repo_path: &str,
    pr_number: u64,
    head_sha: &str,
    short_id: &str,
    fetch_remote: Option<&str>,
) -> Result<String, String> {
    create_detached_pr_worktree_with_sparse(
        repo_path,
        pr_number,
        head_sha,
        short_id,
        fetch_remote,
        &WorktreeSparseOptions::default(),
    )
    .await
    .map(|o| o.worktree_path)
}

/// Create a detached-HEAD PR review worktree with optional worktree-isolated `sparse-checkout`
/// that omits configured subtree paths and/or auto-detected massive untouched directories.
pub async fn create_detached_pr_worktree_with_sparse(
    repo_path: &str,
    pr_number: u64,
    head_sha: &str,
    short_id: &str,
    fetch_remote: Option<&str>,
    sparse_opts: &WorktreeSparseOptions,
) -> Result<DetachedPrWorktreeOutcome, String> {
    create_detached_pr_worktree_with_sparse_and_root(
        repo_path,
        pr_number,
        head_sha,
        short_id,
        fetch_remote,
        sparse_opts,
        None,
    )
    .await
}

/// Resolve the configured worktree root for `project_id` and create an ephemeral detached PR review worktree.
#[allow(clippy::too_many_arguments)]
pub async fn create_detached_pr_worktree_for_project(
    store: &crate::store::projects::PersistenceStore,
    project_id: &str,
    repo_path: &str,
    pr_number: u64,
    head_sha: &str,
    short_id: &str,
    fetch_remote: Option<&str>,
    sparse_opts: &WorktreeSparseOptions,
) -> Result<DetachedPrWorktreeOutcome, String> {
    let settings = store.get_settings().await;
    let projects = store.list_projects().await;
    let proj = projects.iter().find(|p| p.id == project_id);
    let effective_root =
        super::worktree_paths::resolve_effective_auto_review_root(proj, &settings);
    create_detached_pr_worktree_with_sparse_and_root(
        repo_path,
        pr_number,
        head_sha,
        short_id,
        fetch_remote,
        sparse_opts,
        effective_root.as_deref(),
    )
    .await
}

/// Create a detached-HEAD PR review worktree with optional worktree-isolated `sparse-checkout`
/// and optional custom worktree root directory (e.g. SSD / Dev Drive).
pub async fn create_detached_pr_worktree_with_sparse_and_root(
    repo_path: &str,
    pr_number: u64,
    head_sha: &str,
    short_id: &str,
    fetch_remote: Option<&str>,
    sparse_opts: &WorktreeSparseOptions,
    worktree_root_override: Option<&Path>,
) -> Result<DetachedPrWorktreeOutcome, String> {
    let root = PathBuf::from(repo_path);
    let remote_target = fetch_remote
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("origin");
    if remote_target.starts_with('-') {
        return Err(format!("Invalid git fetch remote: '{}'", remote_target));
    }

    let lock = repo_fetch_lock(&root).await;
    let _fetch_guard = lock.lock().await;

    let target_dir = resolve_non_colliding_worktree_dir_with_root(
        &root,
        pr_number,
        short_id,
        worktree_root_override,
    );
    if worktree_root_override.is_some() {
        if let Some(parent) = target_dir.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| format!("Failed to create review worktree root dir: {}", e))?;
        }
    }
    let target_str = target_dir.to_string_lossy().to_string();
    let cross_drive = super::storage_probe::is_cross_drive(&root, &target_dir);
    let target_is_hdd = super::storage_probe::is_path_on_hdd_async(target_dir.clone()).await
        || super::storage_probe::is_path_on_hdd_async(root.clone()).await;

    let sha = head_sha.trim();
    let sha_commit_spec = (!sha.is_empty()).then(|| format!("{}^{{commit}}", sha));

    // Fast path: if the exact target commit SHA is already present in local git objects
    // (e.g. retry, re-review on same SHA, or recently fetched), skip the network fetch completely.
    let mut sha_present_locally = if let Some(ref spec) = sha_commit_spec {
        run_git(&root, &["cat-file", "-e", spec]).await.is_ok()
    } else {
        false
    };

    if !sha_present_locally {
        let pr_ref = format!("pull/{}/head", pr_number);
        let fetched = run_git_with_timeout(
            &root,
            &[
                "-c",
                "gc.auto=0",
                "-c",
                "maintenance.auto=0",
                "-c",
                "fetch.recurseSubmodules=false",
                "fetch",
                "--no-tags",
                remote_target,
                &pr_ref,
            ],
            PR_FETCH_TIMEOUT,
        )
        .await;
        if let Err(err1) = fetched {
            if sha.is_empty() || !should_try_sha_fallback(&err1) {
                return Err(format!(
                    "git fetch PR #{} from {} failed: {}",
                    pr_number, remote_target, err1
                ));
            }
            run_git_with_timeout(
                &root,
                &[
                    "-c",
                    "gc.auto=0",
                    "-c",
                    "maintenance.auto=0",
                    "-c",
                    "fetch.recurseSubmodules=false",
                    "fetch",
                    "--no-tags",
                    remote_target,
                    sha,
                ],
                PR_FETCH_TIMEOUT,
            )
            .await
            .map_err(|e2| {
                format!(
                    "git fetch PR #{} from {} failed: {}; fallback sha failed: {}",
                    pr_number, remote_target, err1, e2
                )
            })?;
        }
        if let Some(ref spec) = sha_commit_spec {
            sha_present_locally = run_git(&root, &["cat-file", "-e", spec]).await.is_ok();
        }
    }

    // Prefer explicit `head_sha` when available in local git object DB to avoid FETCH_HEAD drift
    let checkout_ref = if sha_present_locally { sha } else { "FETCH_HEAD" };

    let excluded_dirs = resolve_sparse_exclude_dirs_for_checkout(
        &root,
        checkout_ref,
        Some(remote_target),
        sparse_opts,
    )
    .await;

    let mut applied_excluded: Vec<String> = Vec::new();
    let checkout_res: Result<(), String> = if excluded_dirs.is_empty() {
        let mut base_args = build_detached_worktree_add_args(&target_str, checkout_ref);
        if target_is_hdd {
            for arg in base_args.iter_mut() {
                if *arg == "checkout.workers=0" {
                    *arg = "checkout.workers=1";
                }
            }
        }
        let mut add_args: Vec<&str> = Vec::with_capacity(base_args.len() + 2);
        if cross_drive {
            add_args.push("-c");
            add_args.push("worktree.useRelativePaths=false");
        }
        add_args.extend(base_args);
        run_git_with_timeout(&root, &add_args, PR_WORKTREE_ADD_TIMEOUT)
            .await
            .map(|_| ())
    } else {
        // Fast `--no-checkout` worktree creation -> worktree-isolated sparse-checkout -> fast checkout
        let mut no_co_args: Vec<&str> = vec!["-c", "gc.auto=0", "-c", "maintenance.auto=0"];
        if cross_drive {
            no_co_args.push("-c");
            no_co_args.push("worktree.useRelativePaths=false");
        }
        no_co_args.extend(["worktree", "add", "--no-checkout", "--detach", &target_str, checkout_ref]);
        let no_co_res = run_git_with_timeout(&root, &no_co_args, PR_WORKTREE_ADD_TIMEOUT).await;
        match no_co_res {
            Err(e) => Err(e),
            Ok(_) => {
                if apply_worktree_sparse_patterns(&target_dir, &excluded_dirs)
                    .await
                    .is_ok()
                {
                    applied_excluded = excluded_dirs;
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
        // Best-effort rollback of any half-created directory / `.git/worktrees` entry so
        // aborted or timed-out checkouts never linger as `(detached)` orphan worktrees.
        let _ = super::worktree::remove_worktree(
            &root.to_string_lossy(),
            &target_str,
            None,
            true,
            false,
        )
        .await;
        let _ = run_git(&root, &["worktree", "prune"]).await;
        if tokio::fs::try_exists(&target_dir).await.unwrap_or(false) {
            let _ = tokio::fs::remove_dir_all(&target_dir).await;
        }
        return Err(format!("git worktree add PR #{} failed: {}", pr_number, err));
    }

    Ok(DetachedPrWorktreeOutcome {
        worktree_path: target_str,
        sparse_excluded_dirs: applied_excluded,
    })
}

/// Best-effort fetch of a PR's base branch ref when `base_sha` is not already present locally.
/// Uses the same per-repo fetch lock and a short timeout so local `git diff <base>...HEAD`
/// can verify the exact PR base without ever blocking or failing an auto-review launch.
pub async fn ensure_pr_base_ref_best_effort(
    repo_path: &str,
    fetch_remote: Option<&str>,
    base_branch: &str,
    base_sha: Option<&str>,
) {
    let root = PathBuf::from(repo_path);
    let sha = base_sha.map(str::trim).filter(|s| !s.is_empty() && !s.starts_with('-'));
    if let Some(s) = sha {
        let spec = format!("{}^{{commit}}", s);
        if run_git(&root, &["cat-file", "-e", &spec]).await.is_ok() {
            return;
        }
    }
    let base = base_branch.trim();
    if base.is_empty() || base.starts_with('-') {
        return;
    }
    let remote_target = fetch_remote
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("origin");
    if remote_target.starts_with('-') {
        return;
    }

    let lock = repo_fetch_lock(&root).await;
    let _fetch_guard = lock.lock().await;

    if let Some(s) = sha {
        let spec = format!("{}^{{commit}}", s);
        if run_git(&root, &["cat-file", "-e", &spec]).await.is_ok() {
            return;
        }
    }

    let refspec = format!("refs/heads/{}:refs/remotes/{}/{}", base, remote_target, base);
    let _ = run_git_with_timeout(
        &root,
        &[
            "-c",
            "gc.auto=0",
            "-c",
            "maintenance.auto=0",
            "-c",
            "fetch.recurseSubmodules=false",
            "fetch",
            "--no-tags",
            remote_target,
            &refspec,
        ],
        Duration::from_secs(15),
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_sha_fallback_on_timeout_network_auth_or_lock_errors() {
        assert!(!should_try_sha_fallback("git command timed out (90s)"));
        assert!(!should_try_sha_fallback("fatal: Authentication failed for 'https://github.corp.com/org/repo.git'"));
        assert!(!should_try_sha_fallback("fatal: could not read Username for 'https://github.corp.com': terminal prompts disabled"));
        assert!(!should_try_sha_fallback("fatal: unable to access 'https://...': Could not resolve host: github.corp.com"));
        assert!(!should_try_sha_fallback("fatal: Unable to create '.git/index.lock': File exists."));
        assert!(should_try_sha_fallback("fatal: couldn't find remote ref pull/343/head"));
        assert!(should_try_sha_fallback("error: no such remote ref pull/99/head"));
    }

    #[test]
    fn builds_and_recognizes_ephemeral_auto_review_dirs_safely() {
        let repo = Path::new("K:/work/jjdr");
        let dir = build_auto_review_worktree_dir(repo, 412, "AB-12/cd9999");
        let dir_str = dir.to_string_lossy().to_string();
        assert_eq!(
            dir.file_name().and_then(|s| s.to_str()),
            Some("jjdr-rev-pr412-ab12cd99")
        );
        assert!(is_auto_review_worktree_dir(&dir_str));
        assert!(!is_auto_review_worktree_dir("K:/work/jjdr"));
        assert!(!is_auto_review_worktree_dir("K:/work/jjdr-wt-feat-pr412"));
        assert!(!is_auto_review_worktree_dir("K:/work/jjdr-rev-prabc-1234"));
    }

    #[test]
    fn avoids_collision_when_existing_worktree_dir_lingers() {
        let root = std::env::temp_dir().join(format!(
            "jjdr_prwt_collide_{}",
            uuid::Uuid::new_v4()
        ));
        let repo = root.join("jjdr");
        std::fs::create_dir_all(&repo).unwrap();
        let first = build_auto_review_worktree_dir(&repo, 99, "abc123");
        std::fs::create_dir_all(&first).unwrap();

        let resolved = resolve_non_colliding_worktree_dir(&repo, 99, "abc123");
        assert_ne!(resolved, first);
        assert!(is_auto_review_worktree_dir(&resolved.to_string_lossy()));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn builds_fast_lfs_skip_parallel_worktree_add_args() {
        let args = build_detached_worktree_add_args("K:/wt/pr614", "deadbeef");
        assert!(args.contains(&"filter.lfs.smudge="));
        assert!(args.contains(&"filter.lfs.process="));
        assert!(args.contains(&"filter.lfs.required=false"));
        assert!(args.contains(&"checkout.workers=0"));
        assert!(args.contains(&"submodule.recurse=false"));
        assert_eq!(&args[args.len() - 5..], &["worktree", "add", "--detach", "K:/wt/pr614", "deadbeef"]);
        assert_eq!(PR_WORKTREE_ADD_TIMEOUT, Duration::from_secs(180));
    }

    #[tokio::test]
    async fn real_git_detached_worktree_add_succeeds_with_optimized_flags() {
        let root = std::env::temp_dir().join(format!(
            "jjdr_prwt_real_{}",
            uuid::Uuid::new_v4()
        ));
        let repo = root.join("app");
        std::fs::create_dir_all(&repo).unwrap();
        run_git(&repo, &["init"]).await.unwrap();
        run_git(&repo, &["config", "user.email", "test@example.com"]).await.unwrap();
        run_git(&repo, &["config", "user.name", "Tester"]).await.unwrap();
        std::fs::write(repo.join("hello.txt"), "world\n").unwrap();
        run_git(&repo, &["add", "."]).await.unwrap();
        run_git(&repo, &["commit", "-m", "init"]).await.unwrap();
        let sha = run_git(&repo, &["rev-parse", "HEAD"]).await.unwrap();
        let sha = sha.trim().to_string();

        let wt = create_detached_pr_worktree(&repo.to_string_lossy(), 614, &sha, "abcdef12", None)
            .await
            .expect("optimized detached worktree add must succeed");
        assert!(Path::new(&wt).join("hello.txt").exists());

        let _ = super::super::worktree::remove_worktree(&repo.to_string_lossy(), &wt, None, true, false).await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn real_git_sparse_checkout_omits_subtree_without_touching_root_worktree() {
        let root = std::env::temp_dir().join(format!(
            "jjdr_prwt_sparse_{}",
            uuid::Uuid::new_v4()
        ));
        let repo = root.join("tvapp");
        std::fs::create_dir_all(repo.join("src")).unwrap();
        std::fs::create_dir_all(repo.join("subtrees").join("big-sdk")).unwrap();
        run_git(&repo, &["init"]).await.unwrap();
        run_git(&repo, &["config", "user.email", "test@example.com"]).await.unwrap();
        run_git(&repo, &["config", "user.name", "Tester"]).await.unwrap();
        std::fs::write(repo.join("src").join("app.ts"), "export const ok = 1;\n").unwrap();
        std::fs::write(repo.join("subtrees").join("big-sdk").join("huge.c"), "int x = 1;\n").unwrap();
        run_git(&repo, &["add", "."]).await.unwrap();
        run_git(&repo, &["commit", "-m", "init with subtree"]).await.unwrap();
        let sha = run_git(&repo, &["rev-parse", "HEAD"]).await.unwrap();
        let sha = sha.trim().to_string();

        let opts = WorktreeSparseOptions {
            auto_skip_large_unchanged: false,
            manual_exclude_paths: vec!["subtrees/big-sdk".to_string()],
            base_branch: None,
        };
        let outcome = create_detached_pr_worktree_with_sparse(
            &repo.to_string_lossy(),
            614,
            &sha,
            "sparse01",
            None,
            &opts,
        )
        .await
        .expect("sparse detached worktree add must succeed");

        let wt = Path::new(&outcome.worktree_path);
        assert_eq!(outcome.sparse_excluded_dirs, vec!["subtrees/big-sdk".to_string()]);
        // Review worktree has app code, omits subtree
        assert!(wt.join("src").join("app.ts").exists());
        assert!(!wt.join("subtrees").join("big-sdk").join("huge.c").exists());
        // Main (ROOT) developer worktree MUST remain 100% intact and clean
        assert!(repo.join("src").join("app.ts").exists());
        assert!(repo.join("subtrees").join("big-sdk").join("huge.c").exists());
        let root_status = run_git(&repo, &["status", "--porcelain"]).await.unwrap();
        assert!(root_status.trim().is_empty(), "root status dirty: {}", root_status);

        let _ = super::super::worktree::remove_worktree(
            &repo.to_string_lossy(),
            &outcome.worktree_path,
            None,
            true,
            false,
        )
        .await;
        let _ = std::fs::remove_dir_all(&root);
    }
}
