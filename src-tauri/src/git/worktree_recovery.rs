use std::path::{Path, PathBuf};
use std::time::Duration;

use super::inspect::{normalize_path, run_git_with_semaphore};
use super::pr_worktree::is_auto_review_worktree_dir;
use super::worktree::parse_worktree_porcelain_with_options;

/// Dedicated timeout for branch recovery `git checkout` on large corporate monorepos.
pub const WORKTREE_RECOVERY_CHECKOUT_TIMEOUT: Duration = Duration::from_secs(180);

/// Returns true for an all-zero Git object ID (40-char SHA-1 or 64-char SHA-256)
/// written transiently while `git worktree add` initializes a new worktree.
pub fn is_null_oid(head: &str) -> bool {
    let trimmed = head.trim();
    !trimmed.is_empty() && trimmed.bytes().all(|b| b == b'0')
}

/// Resolve the actual `.git` metadata directory for either a main repository worktree
/// (`.git` directory) or a linked worktree (`.git` file containing `gitdir: <path>`).
pub fn resolve_worktree_git_dir(wt_path: &Path) -> Option<PathBuf> {
    let dot_git = wt_path.join(".git");
    if dot_git.is_dir() {
        return Some(dot_git);
    }
    if !dot_git.is_file() {
        return None;
    }
    let content = std::fs::read_to_string(&dot_git).ok()?;
    for line in content.lines() {
        if let Some(raw) = line.trim().strip_prefix("gitdir:") {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return None;
            }
            let parsed = PathBuf::from(trimmed);
            return Some(if parsed.is_absolute() {
                parsed
            } else {
                wt_path.join(parsed)
            });
        }
    }
    None
}

/// Detect the original branch name when a worktree is temporarily detached due to an
/// in-progress `git rebase` (`rebase-merge/head-name` or `rebase-apply/head-name`).
/// Pure filesystem read (zero git subprocesses).
pub fn resolve_worktree_rebase_branch(wt_path: &Path) -> Option<String> {
    let git_dir = resolve_worktree_git_dir(wt_path)?;
    for rel in ["rebase-merge/head-name", "rebase-apply/head-name"] {
        let candidate = git_dir.join(rel);
        if let Ok(raw) = std::fs::read_to_string(&candidate) {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("detached HEAD") {
                continue;
            }
            let clean = trimmed.strip_prefix("refs/heads/").unwrap_or(trimmed).trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

/// Async off-thread wrapper for `resolve_worktree_rebase_branch`.
pub async fn resolve_worktree_rebase_branch_async(wt_path: PathBuf) -> Option<String> {
    tokio::task::spawn_blocking(move || resolve_worktree_rebase_branch(&wt_path))
        .await
        .ok()
        .flatten()
}

/// Canonicalize an existing path (resolving Windows 8.3 short names such as `RUNNER~1`
/// and NTFS junctions/symlinks), strip any Windows `\\?\` verbatim prefix, and normalize.
async fn canonical_normalize_path(path: &str) -> String {
    if let Ok(canon) = tokio::fs::canonicalize(path).await {
        let s = canon.to_string_lossy();
        let stripped = s.strip_prefix(r"\\?\").unwrap_or(&s);
        return normalize_path(stripped);
    }
    normalize_path(path)
}

/// Safely attach a detached user worktree to either a newly created branch at `HEAD`
/// (`create_new = true`, preserving 100% of uncommitted files and detached commits)
/// or an existing local branch (`create_new = false`).
pub async fn attach_worktree_branch(
    repo_path: &str,
    worktree_path: &str,
    branch_name: &str,
    create_new: bool,
) -> Result<String, String> {
    let trimmed = branch_name.trim();
    if trimmed.is_empty() {
        return Err("Branch name cannot be empty.".into());
    }
    if trimmed.starts_with('-') {
        return Err(format!("Invalid Git branch name: '{}'", trimmed));
    }
    if is_auto_review_worktree_dir(worktree_path) {
        return Err("Cannot attach a branch to an ephemeral auto-review worktree.".into());
    }

    let root = PathBuf::from(repo_path);
    let wt = PathBuf::from(worktree_path);
    if !tokio::fs::try_exists(&wt).await.unwrap_or(false) {
        return Err(format!("Worktree path does not exist: {}", worktree_path));
    }

    let porcelain = run_git_with_semaphore(
        &root,
        &["worktree", "list", "--porcelain"],
        Duration::from_secs(15),
    )
    .await?;
    let target_norm = canonical_normalize_path(worktree_path).await;
    let mut matched_entry = None;
    for entry in parse_worktree_porcelain_with_options(&porcelain, true) {
        if normalize_path(&entry.0) == target_norm
            || canonical_normalize_path(&entry.0).await == target_norm
        {
            matched_entry = Some(entry);
            break;
        }
    }
    let (_, head, cur_branch, is_bare, is_detached) = matched_entry.ok_or_else(|| {
        "Target path is not a registered worktree of this project.".to_string()
    })?;

    if is_bare {
        return Err("Cannot attach a branch to a bare repository.".into());
    }
    if is_null_oid(&head) {
        return Err(
            "Worktree is still initializing — please wait for checkout to finish.".into(),
        );
    }
    if !is_detached {
        return Err(format!(
            "Worktree is already attached to branch '{}' — no recovery needed.",
            cur_branch
        ));
    }

    if let Some(rebasing) = resolve_worktree_rebase_branch_async(wt.clone()).await {
        return Err(format!(
            "Git rebase is currently in progress for '{}' — finish it with `git rebase --continue` or `git rebase --abort` first.",
            rebasing
        ));
    }

    run_git_with_semaphore(
        &root,
        &["check-ref-format", "--branch", trimmed],
        Duration::from_secs(10),
    )
    .await
    .map_err(|_| format!("Invalid Git branch name: '{}'", trimmed))?;

    let branch_ref = format!("refs/heads/{}", trimmed);
    let exists = run_git_with_semaphore(
        &root,
        &["show-ref", "--verify", "--quiet", &branch_ref],
        Duration::from_secs(10),
    )
    .await
    .is_ok();

    if create_new {
        if exists {
            return Err(format!(
                "Branch '{}' already exists. Choose a different name or switch to the existing branch.",
                trimmed
            ));
        }
        run_git_with_semaphore(&wt, &["checkout", "-b", trimmed], WORKTREE_RECOVERY_CHECKOUT_TIMEOUT)
            .await?;
    } else {
        if !exists {
            return Err(format!("Local branch '{}' does not exist.", trimmed));
        }
        run_git_with_semaphore(&wt, &["checkout", trimmed], WORKTREE_RECOVERY_CHECKOUT_TIMEOUT)
            .await?;
    }

    Ok(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::inspect::run_git;
    use crate::git::worktree::{
        list_worktree_paths_only, list_worktrees_with_status, remove_worktree,
    };

    async fn init_temp_git_repo(prefix: &str) -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("{}_{}", prefix, uuid::Uuid::new_v4()));
        let repo = base.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let base = std::fs::canonicalize(&base)
            .map(|p| {
                let s = p.to_string_lossy();
                PathBuf::from(s.strip_prefix(r"\\?\").unwrap_or(&s))
            })
            .unwrap_or(base);
        let repo = base.join("repo");
        run_git(&repo, &["init", "-b", "main"]).await.unwrap();
        run_git(&repo, &["config", "user.email", "test@jjdr.local"])
            .await
            .unwrap();
        run_git(&repo, &["config", "user.name", "JJDR Test"])
            .await
            .unwrap();
        std::fs::write(repo.join("README.md"), "initial\n").unwrap();
        run_git(&repo, &["add", "."]).await.unwrap();
        run_git(&repo, &["commit", "-m", "init"]).await.unwrap();
        (base, repo)
    }

    #[test]
    fn detects_null_oids_for_sha1_and_sha256() {
        assert!(is_null_oid("0000000000000000000000000000000000000000"));
        assert!(is_null_oid(&"0".repeat(64)));
        assert!(!is_null_oid(""));
        assert!(!is_null_oid("1111111111111111111111111111111111111111"));
        assert!(!is_null_oid("000000000000000000000000000000000000000a"));
    }

    #[test]
    fn resolves_rebase_branch_for_main_and_linked_worktrees() {
        let base = std::env::temp_dir().join(format!("jjdr_rebase_meta_{}", uuid::Uuid::new_v4()));
        let main_wt = base.join("main");
        std::fs::create_dir_all(main_wt.join(".git").join("rebase-merge")).unwrap();
        std::fs::write(
            main_wt.join(".git").join("rebase-merge").join("head-name"),
            "refs/heads/feat/rebase-main\n",
        )
        .unwrap();
        assert_eq!(
            resolve_worktree_rebase_branch(&main_wt).as_deref(),
            Some("feat/rebase-main")
        );

        let linked_meta = base.join("main/.git/worktrees/wt1");
        let linked_wt = base.join("wt1");
        std::fs::create_dir_all(linked_meta.join("rebase-apply")).unwrap();
        std::fs::create_dir_all(&linked_wt).unwrap();
        std::fs::write(
            linked_wt.join(".git"),
            format!("gitdir: {}\n", linked_meta.display()),
        )
        .unwrap();
        std::fs::write(
            linked_meta.join("rebase-apply").join("head-name"),
            "refs/heads/fix/apply-flow\n",
        )
        .unwrap();
        assert_eq!(
            resolve_worktree_rebase_branch(&linked_wt).as_deref(),
            Some("fix/apply-flow")
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn real_git_attach_branch_preserves_detached_commits_and_dirty_files() {
        let (base, repo) = init_temp_git_repo("jjdr_attach_new").await;
        let wt = base.join("repo-wt-det");
        let repo_str = repo.to_string_lossy().to_string();
        let wt_str = wt.to_string_lossy().to_string();

        run_git(&repo, &["worktree", "add", "--detach", &wt_str, "HEAD"])
            .await
            .unwrap();

        // Create both a commit AND an uncommitted file while detached
        std::fs::write(wt.join("committed.txt"), "detached work\n").unwrap();
        run_git(&wt, &["add", "committed.txt"]).await.unwrap();
        run_git(&wt, &["commit", "-m", "work while detached"])
            .await
            .unwrap();
        let detached_sha = run_git(&wt, &["rev-parse", "HEAD"]).await.unwrap();
        std::fs::write(wt.join("dirty.txt"), "unsaved edit\n").unwrap();

        let attached = attach_worktree_branch(&repo_str, &wt_str, "feat/recovered", true)
            .await
            .expect("attach new branch must succeed");
        assert_eq!(attached, "feat/recovered");

        let cur_branch = run_git(&wt, &["rev-parse", "--abbrev-ref", "HEAD"])
            .await
            .unwrap();
        assert_eq!(cur_branch.trim(), "feat/recovered");
        let cur_sha = run_git(&wt, &["rev-parse", "HEAD"]).await.unwrap();
        assert_eq!(cur_sha.trim(), detached_sha.trim());
        assert_eq!(
            std::fs::read_to_string(wt.join("dirty.txt")).unwrap(),
            "unsaved edit\n"
        );

        // Already-attached worktree must refuse recovery so stale clicks never switch branches
        let already_err = attach_worktree_branch(&repo_str, &wt_str, "feat/other", true)
            .await
            .unwrap_err();
        assert!(already_err.contains("already attached"));

        // Re-detach to verify duplicate create_new, existing switch, and missing branch checks
        run_git(&repo, &["branch", "feat/existing"]).await.unwrap();
        run_git(&wt, &["checkout", "--detach", "HEAD"])
            .await
            .unwrap();
        assert!(attach_worktree_branch(&repo_str, &wt_str, "feat/recovered", true)
            .await
            .is_err());
        assert!(attach_worktree_branch(&repo_str, &wt_str, "feat/nope", false)
            .await
            .is_err());

        // Switching to existing local branch works
        let switched = attach_worktree_branch(&repo_str, &wt_str, "feat/existing", false)
            .await
            .expect("switch to existing branch must succeed");
        assert_eq!(switched, "feat/existing");

        // Invalid ref & auto-review paths fail
        assert!(attach_worktree_branch(&repo_str, &wt_str, "-bad", true)
            .await
            .is_err());
        assert!(attach_worktree_branch(
            &repo_str,
            &base.join("repo-rev-pr42-abc123").to_string_lossy(),
            "feat/x",
            true
        )
        .await
        .is_err());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn real_git_refuses_attach_during_rebase_and_surfaces_rebase_branch() {
        let (base, repo) = init_temp_git_repo("jjdr_rebase_guard").await;
        let wt = base.join("repo-wt-reb");
        let repo_str = repo.to_string_lossy().to_string();
        let wt_str = wt.to_string_lossy().to_string();

        run_git(&repo, &["worktree", "add", "--detach", &wt_str, "HEAD"])
            .await
            .unwrap();
        let git_dir = resolve_worktree_git_dir(&wt).expect("linked gitdir");
        std::fs::create_dir_all(git_dir.join("rebase-merge")).unwrap();
        std::fs::write(
            git_dir.join("rebase-merge").join("head-name"),
            "refs/heads/feat/in-rebase\n",
        )
        .unwrap();

        let listed = list_worktrees_with_status(&repo_str, Some("main"))
            .await
            .unwrap();
        let entry = listed
            .iter()
            .find(|w| normalize_path(&w.path) == normalize_path(&wt_str))
            .expect("worktree listed");
        assert!(entry.is_detached);
        assert_eq!(entry.branch, "feat/in-rebase");
        assert_eq!(entry.rebase_branch.as_deref(), Some("feat/in-rebase"));
        assert!(!entry.is_merged);

        let err = attach_worktree_branch(&repo_str, &wt_str, "feat/new", true)
            .await
            .unwrap_err();
        assert!(err.contains("rebase"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn real_git_remove_worktree_unlocks_and_removes_locked_initializing_worktree() {
        let (base, repo) = init_temp_git_repo("jjdr_unlock_rm").await;
        let wt = base.join("repo-wt-locked");
        let repo_str = repo.to_string_lossy().to_string();
        let wt_str = wt.to_string_lossy().to_string();

        run_git(&repo, &["worktree", "add", "--detach", &wt_str, "HEAD"])
            .await
            .unwrap();
        let git_dir = resolve_worktree_git_dir(&wt).expect("linked gitdir");
        std::fs::write(git_dir.join("locked"), "initializing\n").unwrap();

        remove_worktree(&repo_str, &wt_str, None, true, false)
            .await
            .expect("force remove must unlock and delete locked worktree");
        assert!(!wt.exists());
        let remaining = list_worktree_paths_only(&repo_str).await.unwrap();
        assert!(!remaining
            .iter()
            .any(|(p, _)| normalize_path(p) == normalize_path(&wt_str)));

        let _ = std::fs::remove_dir_all(&base);
    }
}
