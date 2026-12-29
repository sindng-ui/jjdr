use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use tokio::sync::Semaphore;
use tokio::task::JoinSet;

/// Bound concurrent `git` inspection processes across SSD/Dev Drive projects/worktrees so Windows
/// process creation & Defender scanning never cause CPU/UI spikes.
pub(crate) fn git_inspect_semaphore() -> Arc<Semaphore> {
    static SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| Arc::new(Semaphore::new(4))).clone()
}

/// Strictly serialize `git` inspection on spinning HDD volumes (`Semaphore(1)`) so periodic scans
/// never cause HDD seek head thrashing during heavy C++/C# builds.
pub(crate) fn hdd_git_inspect_semaphore() -> Arc<Semaphore> {
    static SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| Arc::new(Semaphore::new(1))).clone()
}

async fn semaphore_for_path(path: &Path, hdd_low_io_mode: bool) -> Arc<Semaphore> {
    if hdd_low_io_mode && super::storage_probe::is_path_on_hdd_async(path.to_path_buf()).await {
        hdd_git_inspect_semaphore()
    } else {
        git_inspect_semaphore()
    }
}

pub use super::inspect::{
    detect_current_branch, detect_default_branch, get_worktree_diff, inspect_git_repo,
    inspect_worktree_changes, list_local_branches, normalize_path, run_git,
    run_git_status_with_timeout, run_git_with_timeout, validate_git_repo, DiffDetail,
    RepoInspectInfo, WorktreeInfo,
};
pub use super::pr_worktree::{
    build_auto_review_worktree_dir, create_detached_pr_worktree, ensure_pr_base_ref_best_effort,
    is_auto_review_worktree_dir,
};
pub use super::worktree_recovery::{
    attach_worktree_branch, is_null_oid, resolve_worktree_rebase_branch_async,
};

/// Dedicated timeout for user `git worktree add` on large corporate monorepos so Windows
/// Defender scanning or HDD I/O never aborts checkout midway and leaves `locked initializing` ghosts.
pub const USER_WORKTREE_ADD_TIMEOUT: Duration = Duration::from_secs(180);
/// Dedicated timeout for auxiliary git steps during worktree creation (`show-ref`, `rev-parse`,
/// rollback `unlock`/`prune`) so slow HDD/Defender environments never hit the 20s polling limit.
pub const WORKTREE_AUX_GIT_TIMEOUT: Duration = Duration::from_secs(180);

/// Build `-c ...` prefix arguments for user `git worktree add`.
/// Uses `checkout.workers=1` on spinning HDDs to prevent seek-head thrashing, and `checkout.workers=0`
/// (auto parallel workers) on SSD / Dev Drive volumes.
pub fn build_user_worktree_add_prefix_args(cross_drive: bool, is_hdd: bool) -> Vec<&'static str> {
    let mut args = vec![
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=0",
        "-c",
        if is_hdd {
            "checkout.workers=1"
        } else {
            "checkout.workers=0"
        },
    ];
    if cross_drive {
        args.push("-c");
        args.push("worktree.useRelativePaths=false");
    }
    args
}

/// Parse `git worktree list --porcelain` output into raw worktree entries,
/// skipping `prunable` ghost entries and optionally skipping transient `locked initializing`
/// entries whose `HEAD` is still the null OID (`0000...`).
pub fn parse_worktree_porcelain_with_options(
    output: &str,
    include_initializing: bool,
) -> Vec<(String, String, String, bool, bool)> {
    let mut entries = Vec::new();
    let mut cur_path = String::new();
    let mut cur_head = String::new();
    let mut cur_branch = String::new();
    let mut cur_bare = false;
    let mut cur_detached = false;
    let mut cur_prunable = false;
    let mut cur_locked_reason: Option<String> = None;

    let should_keep = |prunable: bool, locked_reason: Option<&str>, head: &str| -> bool {
        if prunable {
            return false;
        }
        if !include_initializing
            && locked_reason == Some("initializing")
            && is_null_oid(head)
        {
            return false;
        }
        true
    };

    for raw_line in output.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            if !cur_path.is_empty() {
                if should_keep(cur_prunable, cur_locked_reason.as_deref(), &cur_head) {
                    entries.push((
                        std::mem::take(&mut cur_path),
                        std::mem::take(&mut cur_head),
                        std::mem::take(&mut cur_branch),
                        cur_bare,
                        cur_detached,
                    ));
                } else {
                    cur_path.clear();
                    cur_head.clear();
                    cur_branch.clear();
                }
                cur_bare = false;
                cur_detached = false;
                cur_prunable = false;
                cur_locked_reason = None;
            }
            continue;
        }
        if let Some(p) = line.strip_prefix("worktree ") {
            cur_path = p.trim().to_string();
        } else if let Some(h) = line.strip_prefix("HEAD ") {
            cur_head = h.trim().to_string();
        } else if let Some(b) = line.strip_prefix("branch ") {
            let b = b.trim();
            cur_branch = b.strip_prefix("refs/heads/").unwrap_or(b).to_string();
        } else if line == "bare" {
            cur_bare = true;
        } else if line == "detached" {
            cur_detached = true;
        } else if line == "prunable" || line.starts_with("prunable ") {
            cur_prunable = true;
        } else if line == "locked" {
            cur_locked_reason = Some(String::new());
        } else if let Some(reason) = line.strip_prefix("locked ") {
            cur_locked_reason = Some(reason.trim().to_string());
        }
    }
    if !cur_path.is_empty() && should_keep(cur_prunable, cur_locked_reason.as_deref(), &cur_head) {
        entries.push((cur_path, cur_head, cur_branch, cur_bare, cur_detached));
    }
    entries
}

/// Parse `git worktree list --porcelain` output for UI listing,
/// skipping `prunable` ghost entries and transient `locked initializing` null-OID entries.
pub fn parse_worktree_porcelain(output: &str) -> Vec<(String, String, String, bool, bool)> {
    parse_worktree_porcelain_with_options(output, false)
}

/// Lightweight listing of `(path, is_main)` via a single `git worktree list --porcelain` call
/// without spawning per-worktree `git status` or `git diff` subprocesses.
/// Includes `locked initializing` entries so orphan recovery can unlock and prune crashed checkouts.
pub async fn list_worktree_paths_only(repo_path: &str) -> Result<Vec<(String, bool)>, String> {
    let root = PathBuf::from(repo_path);
    let porcelain = run_git(&root, &["worktree", "list", "--porcelain"]).await?;
    let parsed = parse_worktree_porcelain_with_options(&porcelain, true);
    let main_norm = normalize_path(repo_path);
    Ok(parsed
        .into_iter()
        .enumerate()
        .map(|(idx, (wt_path, _, _, _, _))| {
            let is_main = idx == 0 || normalize_path(&wt_path) == main_norm;
            (wt_path, is_main)
        })
        .collect())
}

/// Inspect all worktrees of a repository with optional HDD serialization, diff stats, and merge overlap radar.
pub async fn list_worktrees_with_status(
    repo_path: &str,
    default_branch_override: Option<&str>,
) -> Result<Vec<WorktreeInfo>, String> {
    list_worktrees_with_status_opts(repo_path, default_branch_override, true).await
}

pub async fn list_worktrees_with_status_opts(
    repo_path: &str,
    default_branch_override: Option<&str>,
    hdd_low_io_mode: bool,
) -> Result<Vec<WorktreeInfo>, String> {
    let root = PathBuf::from(repo_path);
    // Gate project-level git subprocesses behind HDD Semaphore(1) or SSD Semaphore(4).
    let (porcelain, default_branch, merged_set) = {
        let sem = semaphore_for_path(&root, hdd_low_io_mode).await;
        let _permit = sem.acquire_owned().await.ok();
        let porcelain = run_git(&root, &["worktree", "list", "--porcelain"]).await?;
        let default_branch = match default_branch_override {
            Some(b) if !b.trim().is_empty() => b.to_string(),
            _ => detect_default_branch(&root).await,
        };
        let merged_set = fetch_merged_branches(&root, &default_branch).await;
        (porcelain, default_branch, merged_set)
    };
    let parsed = parse_worktree_porcelain(&porcelain);
    let main_norm = normalize_path(repo_path);

    let mut join_set = JoinSet::new();
    for (idx, (wt_path, head, mut branch, is_bare, is_detached)) in parsed.into_iter().enumerate() {
        let is_main = idx == 0 || normalize_path(&wt_path) == main_norm;
        let is_merged = !is_main
            && !is_detached
            && !branch.is_empty()
            && branch != default_branch
            && merged_set.contains(&branch);
        let default_b = default_branch.clone();
        let sem = semaphore_for_path(Path::new(&wt_path), hdd_low_io_mode).await;
        join_set.spawn(async move {
            let is_auto_rev = is_auto_review_worktree_dir(&wt_path);
            let rebase_branch = if is_detached && !is_bare && !is_auto_rev {
                resolve_worktree_rebase_branch_async(PathBuf::from(&wt_path)).await
            } else {
                None
            };
            if let Some(ref rb) = rebase_branch {
                branch = rb.clone();
            }
            let _permit = sem.acquire_owned().await.ok();
            let (dirty_count, added_lines, deleted_lines, changed_files) =
                if is_bare || is_auto_rev {
                    (0, 0, 0, Vec::new())
                } else {
                    inspect_worktree_changes(Path::new(&wt_path), &default_b, is_main).await
                };
            (
                idx,
                WorktreeInfo {
                    path: wt_path,
                    head,
                    branch,
                    is_main,
                    is_bare,
                    is_detached,
                    is_merged,
                    dirty_count,
                    added_lines,
                    deleted_lines,
                    changed_files,
                    overlap_files: Vec::new(),
                    rebase_branch,
                },
            )
        });
    }

    let mut indexed = Vec::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok(item) = res {
            indexed.push(item);
        }
    }
    indexed.sort_by_key(|(idx, _)| *idx);
    let mut worktrees: Vec<WorktreeInfo> = indexed.into_iter().map(|(_, w)| w).collect();

    compute_merge_overlaps(&mut worktrees);
    Ok(worktrees)
}

async fn fetch_merged_branches(root: &Path, default_branch: &str) -> HashSet<String> {
    let mut set = HashSet::new();
    if let Ok(out) = run_git(root, &["branch", "--merged", default_branch]).await {
        for line in out.lines() {
            let cleaned = line.trim().trim_start_matches(['*', '+']).trim();
            if !cleaned.is_empty() {
                set.insert(cleaned.to_string());
            }
        }
    }
    set
}

/// Merge Overlap Radar: detect relative file paths modified across 2+ distinct worktrees of the same repo.
pub fn compute_merge_overlaps(worktrees: &mut [WorktreeInfo]) {
    let mut file_counts: HashMap<String, usize> = HashMap::new();
    for wt in worktrees.iter() {
        for f in &wt.changed_files {
            *file_counts.entry(f.clone()).or_insert(0) += 1;
        }
    }
    for wt in worktrees.iter_mut() {
        wt.overlap_files = wt
            .changed_files
            .iter()
            .filter(|f| file_counts.get(*f).copied().unwrap_or(0) >= 2)
            .cloned()
            .collect();
    }
}

pub async fn create_worktree(
    repo_path: &str,
    branch_name: &str,
    base_branch: Option<&str>,
    custom_dir: Option<&str>,
) -> Result<String, String> {
    create_worktree_with_root(repo_path, branch_name, base_branch, custom_dir, None).await
}

pub async fn create_worktree_with_root(
    repo_path: &str,
    branch_name: &str,
    base_branch: Option<&str>,
    custom_dir: Option<&str>,
    worktree_root_override: Option<&Path>,
) -> Result<String, String> {
    create_worktree_with_options(
        repo_path,
        branch_name,
        base_branch,
        custom_dir,
        worktree_root_override,
        true,
    )
    .await
}

pub async fn create_worktree_with_options(
    repo_path: &str,
    branch_name: &str,
    base_branch: Option<&str>,
    custom_dir: Option<&str>,
    worktree_root_override: Option<&Path>,
    hdd_low_io_mode: bool,
) -> Result<String, String> {
    let root = PathBuf::from(repo_path);
    let sanitized_branch = branch_name.trim();
    if sanitized_branch.is_empty() {
        return Err("Branch name cannot be empty".into());
    }

    // Serialize per-repository git mutations with automated PR reviews so concurrent checkouts
    // never race on `.git/index.lock` or `.git/worktrees/`. Note: `remove_worktree` does NOT
    // acquire this lock so error-path rollback cannot deadlock.
    let repo_lock = super::pr_worktree::repo_git_mutation_lock(&root).await;
    let _repo_guard = repo_lock.lock().await;

    let target_dir = if let Some(dir) = custom_dir.filter(|s| !s.trim().is_empty()) {
        PathBuf::from(dir)
    } else {
        super::worktree_paths::build_managed_worktree_dir(
            &root,
            sanitized_branch,
            worktree_root_override,
        )
    };

    if worktree_root_override.is_some() {
        if let Some(parent) = target_dir.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| format!("Failed to create Worktree root directory: {}", e))?;
        }
    }

    let target_str = target_dir.to_string_lossy().to_string();
    let existed_before = tokio::fs::try_exists(&target_dir).await.unwrap_or(false);
    let cross_drive = super::storage_probe::is_cross_drive(&root, &target_dir);
    let is_hdd = hdd_low_io_mode
        && (super::storage_probe::is_path_on_hdd_async(target_dir.clone()).await
            || super::storage_probe::is_path_on_hdd_async(root.clone()).await);

    let branch_ref = format!("refs/heads/{}", sanitized_branch);
    let exists = run_git_status_with_timeout(
        &root,
        &["show-ref", "--verify", "--quiet", &branch_ref],
        WORKTREE_AUX_GIT_TIMEOUT,
    )
    .await?;

    let mut args: Vec<&str> = build_user_worktree_add_prefix_args(cross_drive, is_hdd);

    let base_owned;
    let add_res = if exists {
        args.extend(["worktree", "add", &target_str, sanitized_branch]);
        run_git_with_timeout(&root, &args, USER_WORKTREE_ADD_TIMEOUT).await
    } else {
        base_owned = match base_branch.filter(|b| !b.trim().is_empty()) {
            Some(b) => b.to_string(),
            None => run_git_with_timeout(
                &root,
                &["rev-parse", "--abbrev-ref", "HEAD"],
                WORKTREE_AUX_GIT_TIMEOUT,
            )
            .await
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "HEAD".to_string()),
        };
        args.extend(["worktree", "add", "-b", sanitized_branch, &target_str, &base_owned]);
        run_git_with_timeout(&root, &args, USER_WORKTREE_ADD_TIMEOUT).await
    };

    if let Err(err) = add_res {
        if !existed_before {
            let _ = run_git_with_timeout(
                &root,
                &["worktree", "unlock", &target_str],
                WORKTREE_AUX_GIT_TIMEOUT,
            )
            .await;
            let _ = remove_worktree(&root.to_string_lossy(), &target_str, None, true, false).await;
            let _ = run_git_with_timeout(
                &root,
                &["worktree", "prune"],
                WORKTREE_AUX_GIT_TIMEOUT,
            )
            .await;
        }
        return Err(err);
    }

    Ok(target_str)
}

/// Check raw `git worktree list --porcelain` output for `worktree_path`, INCLUDING `prunable`
/// entries so `remove_worktree` always detects lingering `.git/worktrees/<name>` registrations.
pub fn porcelain_contains_registered_path(output: &str, worktree_path: &str) -> bool {
    let target = normalize_path(worktree_path);
    output
        .lines()
        .filter_map(|line| line.trim().strip_prefix("worktree "))
        .any(|p| normalize_path(p.trim()) == target)
}

async fn is_worktree_registered(root: &Path, worktree_path: &str) -> bool {
    match run_git(root, &["worktree", "list", "--porcelain"]).await {
        Ok(out) => porcelain_contains_registered_path(&out, worktree_path),
        Err(_) => false,
    }
}

/// Build a sibling temporary trash path on the same filesystem so `rename` is O(1) even for 100k+ files.
pub fn build_trash_dir_path(worktree_path: &Path, nonce: u128) -> PathBuf {
    let parent = worktree_path
        .parent()
        .unwrap_or_else(|| Path::new("."));
    let name = worktree_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("worktree");
    parent.join(format!(".{}.jjdr-trash-{}", name, nonce))
}

fn normalize_windows_rd_path(dir: &Path) -> String {
    dir.to_string_lossy().replace('/', "\\")
}

/// Serialize physical background directory wipes (1 at a time) so 50+ ephemeral worktree
/// deletions never hammer Windows NTFS & Defender concurrently.
fn bg_dir_remove_semaphore() -> Arc<Semaphore> {
    static SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| Arc::new(Semaphore::new(1))).clone()
}

#[cfg(windows)]
async fn remove_dir_force_windows(dir: &Path) {
    // Fallback to native Windows `rd /s /q` which handles long paths / read-only attributes reliably.
    // Normalize `/` -> `\` because `cmd.exe`'s built-in `rd` interprets `/` as an option switch.
    let win_path = normalize_windows_rd_path(dir);
    let mut cmd = tokio::process::Command::new("cmd");
    cmd.args(["/C", "rd", "/s", "/q"])
        .arg(&win_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .creation_flags(0x08000000); // CREATE_NO_WINDOW
    let _ = tokio::time::timeout(Duration::from_secs(60), cmd.status()).await;
}

/// Remove a detached trash directory quietly in the background (serialized, with retry on transient Windows locks).
pub(crate) async fn remove_dir_in_background(dir: PathBuf) {
    let sem = bg_dir_remove_semaphore();
    let _permit = sem.acquire_owned().await.ok();
    let retry_delays_ms = [400u64, 1000, 2000, 4000, 8000];
    for delay_ms in retry_delays_ms {
        if !tokio::fs::try_exists(&dir).await.unwrap_or(false) {
            return;
        }
        if tokio::fs::remove_dir_all(&dir).await.is_ok()
            || !tokio::fs::try_exists(&dir).await.unwrap_or(false)
        {
            return;
        }
        #[cfg(windows)]
        {
            remove_dir_force_windows(&dir).await;
            if !tokio::fs::try_exists(&dir).await.unwrap_or(false) {
                return;
            }
        }
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
    }
    if tokio::fs::try_exists(&dir).await.unwrap_or(false) {
        tracing::warn!(
            "Background trash dir removal still lingering after retries: {}",
            dir.display()
        );
    }
}

/// Remove a worktree resiliently and rapidly on Windows:
/// 1) Fast path: O(1) rename the directory to a sibling trash path -> `git worktree prune` + branch delete
///    finishes in <0.5s, then physically deletes the renamed folder in a detached background task.
/// 2) Fallback path: if an active OS handle blocks rename, retry `git worktree remove` with backoff.
pub async fn remove_worktree(
    repo_path: &str,
    worktree_path: &str,
    branch_name: Option<&str>,
    force: bool,
    delete_branch: bool,
) -> Result<(), String> {
    let root = PathBuf::from(repo_path);
    let wt = PathBuf::from(worktree_path);

    if !force && wt.exists() {
        if let Ok(status) = run_git(&wt, &["status", "--porcelain"]).await {
            if !status.trim().is_empty() {
                return Err(
                    "Worktree has uncommitted changes. Commit/stash them or enable Force Remove."
                        .into(),
                );
            }
        }
    }

    // Fast path: O(1) same-volume rename -> immediate git prune -> async physical folder wipe
    if wt.exists() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let trash_dir = build_trash_dir_path(&wt, nonce);

        // Give Windows handles a tiny retry window (2 quick attempts) for O(1) rename.
        // If 1st rename fails, stop any `core.fsmonitor` daemon holding a handle on the directory.
        let mut renamed = tokio::fs::rename(&wt, &trash_dir).await.is_ok();
        if !renamed {
            let _ = run_git_with_timeout(
                &wt,
                &["fsmonitor--daemon", "stop"],
                Duration::from_secs(3),
            )
            .await;
            tokio::time::sleep(Duration::from_millis(300)).await;
            renamed = tokio::fs::rename(&wt, &trash_dir).await.is_ok();
        }

        if renamed {
            if run_git(&root, &["worktree", "prune"]).await.is_err() {
                tokio::time::sleep(Duration::from_millis(200)).await;
                let _ = run_git(&root, &["worktree", "prune"]).await;
            }
            if force && is_worktree_registered(&root, worktree_path).await {
                // Unlock stuck `locked initializing` or user-locked worktrees before pruning
                let _ = run_git(&root, &["worktree", "unlock", worktree_path]).await;
                let _ = run_git(&root, &["worktree", "prune"]).await;
            }
            // Physically wipe the detached trash folder completely in the background
            tokio::spawn(remove_dir_in_background(trash_dir));
            if !is_worktree_registered(&root, worktree_path).await {
                if delete_branch {
                    if let Some(b) = branch_name.filter(|s| !s.trim().is_empty()) {
                        let flag = if force { "-D" } else { "-d" };
                        let _ = run_git(&root, &["branch", flag, b]).await;
                    }
                }
                return Ok(());
            }
        }
    }

    let retry_delays_ms = [300u64, 600, 1000, 1500, 2000];
    let mut last_err: Option<String> = None;

    for (attempt, delay_ms) in retry_delays_ms.iter().enumerate() {
        let use_force = force || attempt >= 2;
        if use_force {
            let _ = run_git(&root, &["worktree", "unlock", worktree_path]).await;
        }
        let mut args = vec!["worktree", "remove"];
        if use_force {
            // Double `--force` removes locked worktrees even if unlock races or fails
            args.push("--force");
            args.push("--force");
        }
        args.push(worktree_path);

        match run_git(&root, &args).await {
            Ok(_) => {
                last_err = None;
                break;
            }
            Err(err) => {
                // Check if the worktree actually disappeared despite a transient Windows lock error.
                let _ = run_git(&root, &["worktree", "prune"]).await;
                let still_exists = wt.exists();
                let still_reg = is_worktree_registered(&root, worktree_path).await;

                if !still_exists && !still_reg {
                    last_err = None;
                    break;
                }

                // If Git metadata is already gone or force is enabled, try removing lingering dir directly.
                if still_exists && (!still_reg || force) {
                    let _ = tokio::fs::remove_dir_all(&wt).await;
                    #[cfg(windows)]
                    if wt.exists() {
                        remove_dir_force_windows(&wt).await;
                    }
                    let _ = run_git(&root, &["worktree", "prune"]).await;
                    if !wt.exists() && !is_worktree_registered(&root, worktree_path).await {
                        last_err = None;
                        break;
                    }
                }

                last_err = Some(err);
                tokio::time::sleep(Duration::from_millis(*delay_ms)).await;
            }
        }
    }

    if let Some(err) = last_err {
        // Final state verification: if directory & git registration are gone, treat as success.
        let _ = run_git(&root, &["worktree", "prune"]).await;
        if wt.exists() || is_worktree_registered(&root, worktree_path).await {
            return Err(err);
        }
    }

    let _ = run_git(&root, &["worktree", "prune"]).await;

    if delete_branch {
        if let Some(b) = branch_name.filter(|s| !s.trim().is_empty()) {
            let flag = if force { "-D" } else { "-d" };
            let _ = run_git(&root, &["branch", flag, b]).await;
        }
    }
    Ok(())
}

/// Safely rename a non-main worktree's checked-out Git branch using `git branch -m`.
pub async fn rename_worktree_branch(
    repo_path: &str,
    old_branch: &str,
    new_branch: &str,
) -> Result<(), String> {
    let old_b = old_branch.trim();
    let new_b = new_branch.trim();
    if old_b.is_empty() || new_b.is_empty() {
        return Err("Branch name cannot be empty".into());
    }
    if old_b == new_b {
        return Ok(());
    }

    let root = PathBuf::from(repo_path);
    run_git(&root, &["check-ref-format", "--branch", new_b])
        .await
        .map_err(|_| format!("Invalid Git branch name: {}", new_b))?;

    run_git(&root, &["branch", "-m", old_b, new_b]).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_porcelain_worktrees() {
        let sample = "\
worktree K:/repo/app
HEAD 1111111111111111111111111111111111111111
branch refs/heads/main

worktree K:/repo/app-wt-auth
HEAD 2222222222222222222222222222222222222222
branch refs/heads/feat/auth

worktree K:/repo/app-wt-det
HEAD 3333333333333333333333333333333333333333
detached

worktree K:/repo/app-rev-pr99-ghost
HEAD 4444444444444444444444444444444444444444
detached
prunable gitdir file points to non-existent location
";
        let parsed = parse_worktree_porcelain(sample);
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].2, "main");
        assert_eq!(parsed[1].2, "feat/auth");
        assert!(parsed[2].4);
        // `prunable` ghost is omitted from UI listing yet still detected as registered for cleanup
        assert!(porcelain_contains_registered_path(
            sample,
            "K:/repo/app-rev-pr99-ghost"
        ));
        assert!(!porcelain_contains_registered_path(
            sample,
            "K:/repo/nonexistent"
        ));
    }

    #[test]
    fn filters_locked_initializing_null_oid_entries_for_ui_but_keeps_for_recovery() {
        let sample = "\
worktree K:/repo/app
HEAD 1111111111111111111111111111111111111111
branch refs/heads/main

worktree K:/repo/app-wt-creating
HEAD 0000000000000000000000000000000000000000
detached
locked initializing

worktree K:/repo/app-wt-user-locked
HEAD 2222222222222222222222222222222222222222
branch refs/heads/feat/locked
locked user hold
";
        let ui_parsed = parse_worktree_porcelain(sample);
        assert_eq!(ui_parsed.len(), 2);
        assert_eq!(ui_parsed[0].0, "K:/repo/app");
        assert_eq!(ui_parsed[1].0, "K:/repo/app-wt-user-locked");

        let recovery_parsed = parse_worktree_porcelain_with_options(sample, true);
        assert_eq!(recovery_parsed.len(), 3);
        assert_eq!(recovery_parsed[1].0, "K:/repo/app-wt-creating");
        assert!(recovery_parsed[1].4);
    }

    #[test]
    fn detects_merge_overlap_across_worktrees() {
        let mut wts = vec![
            WorktreeInfo {
                path: "a".into(),
                head: "".into(),
                branch: "feat/a".into(),
                is_main: false,
                is_bare: false,
                is_detached: false,
                is_merged: false,
                dirty_count: 2,
                added_lines: 10,
                deleted_lines: 2,
                changed_files: vec!["src/App.tsx".into(), "src/a.ts".into()],
                overlap_files: vec![],
                rebase_branch: None,
            },
            WorktreeInfo {
                path: "b".into(),
                head: "".into(),
                branch: "feat/b".into(),
                is_main: false,
                is_bare: false,
                is_detached: false,
                is_merged: false,
                dirty_count: 2,
                added_lines: 5,
                deleted_lines: 1,
                changed_files: vec!["src/App.tsx".into(), "src/b.ts".into()],
                overlap_files: vec![],
                rebase_branch: None,
            },
        ];
        compute_merge_overlaps(&mut wts);
        assert_eq!(wts[0].overlap_files, vec!["src/App.tsx"]);
        assert_eq!(wts[1].overlap_files, vec!["src/App.tsx"]);
    }

    #[test]
    fn builds_sibling_trash_dir_on_same_parent() {
        let wt = Path::new("K:/repo/app-wt-auth");
        let trash = build_trash_dir_path(wt, 12345);
        assert_eq!(trash, PathBuf::from("K:/repo/.app-wt-auth.jjdr-trash-12345"));
    }

    #[test]
    fn normalizes_windows_rd_path_slashes_to_backslashes() {
        assert_eq!(
            normalize_windows_rd_path(Path::new("K:/repo/app-rev-pr42-abc")),
            "K:\\repo\\app-rev-pr42-abc"
        );
        assert_eq!(
            normalize_windows_rd_path(Path::new("K:/repo\\.app-rev-pr42.jjdr-trash-1")),
            "K:\\repo\\.app-rev-pr42.jjdr-trash-1"
        );
    }

    #[test]
    fn builds_user_worktree_add_prefix_args_for_ssd_hdd_and_cross_drive() {
        let ssd = build_user_worktree_add_prefix_args(false, false);
        assert!(ssd.contains(&"checkout.workers=0"));
        assert!(!ssd.contains(&"worktree.useRelativePaths=false"));

        let hdd = build_user_worktree_add_prefix_args(true, true);
        assert!(hdd.contains(&"checkout.workers=1"));
        assert!(hdd.contains(&"worktree.useRelativePaths=false"));
        assert_eq!(USER_WORKTREE_ADD_TIMEOUT, Duration::from_secs(180));
        assert_eq!(WORKTREE_AUX_GIT_TIMEOUT, Duration::from_secs(180));
    }

    #[tokio::test]
    async fn real_git_create_list_remove_worktree_in_custom_root_roundtrip() {
        let base = std::env::temp_dir().join(format!("jjdr_wt_root_rt_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&base).unwrap();
        let base = std::fs::canonicalize(&base)
            .map(|p| {
                let s = p.to_string_lossy();
                PathBuf::from(s.strip_prefix(r"\\?\").unwrap_or(&s))
            })
            .unwrap_or(base);
        let repo = base.join("main_repo");
        let custom_root = base.join("dev_drive_wt");
        std::fs::create_dir_all(&repo).unwrap();

        run_git(&repo, &["init", "-b", "main"]).await.unwrap();
        run_git(&repo, &["config", "user.email", "t@jjdr.local"]).await.unwrap();
        run_git(&repo, &["config", "user.name", "Tester"]).await.unwrap();
        std::fs::write(repo.join("main.cpp"), "int main() { return 0; }\n").unwrap();
        run_git(&repo, &["add", "."]).await.unwrap();
        run_git(&repo, &["commit", "-m", "init"]).await.unwrap();

        let created = create_worktree_with_root(
            &repo.to_string_lossy(),
            "feat/dev-drive",
            Some("main"),
            None,
            Some(&custom_root),
        )
        .await
        .expect("worktree creation in custom root should succeed");
        let created_path = PathBuf::from(&created);
        assert!(created_path.starts_with(&custom_root));
        assert!(created_path.join("main.cpp").exists());

        let listed = list_worktrees_with_status_opts(&repo.to_string_lossy(), Some("main"), true)
            .await
            .unwrap();
        assert!(
            listed
                .iter()
                .any(|w| normalize_path(&w.path) == normalize_path(&created)),
            "expected created worktree {:?} in {:?}",
            created,
            listed
        );

        remove_worktree(&repo.to_string_lossy(), &created, Some("feat/dev-drive"), true, true)
            .await
            .unwrap();
        assert!(!created_path.exists());
        let _ = std::fs::remove_dir_all(&base);
    }
}
