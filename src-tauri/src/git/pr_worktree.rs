use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use tokio::sync::Mutex;

use super::inspect::{normalize_path, run_git};

/// Per-repository mutex serializing concurrent `git fetch` + `git worktree add` operations
/// so parallel PR reviews in the same repo never race on `.git/FETCH_HEAD` or `.git/index.lock`.
/// Automatically prunes idle locks (`strong_count == 1`) to keep memory strictly bounded.
async fn repo_fetch_lock(repo_path: &Path) -> Arc<Mutex<()>> {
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
    let base = build_auto_review_worktree_dir(repo_path, pr_number, short_id);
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
    build_auto_review_worktree_dir(repo_path, pr_number, &format!("{}{:04}", prefix, nonce))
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

    let target_dir = resolve_non_colliding_worktree_dir(&root, pr_number, short_id);
    let target_str = target_dir.to_string_lossy().to_string();

    let pr_ref = format!("pull/{}/head", pr_number);
    let fetched = run_git(&root, &["fetch", "--no-tags", remote_target, &pr_ref]).await;
    let sha = head_sha.trim();
    if fetched.is_err() {
        if sha.is_empty() {
            return Err(fetched.unwrap_err());
        }
        run_git(&root, &["fetch", "--no-tags", remote_target, sha])
            .await
            .map_err(|e2| {
                format!(
                    "git fetch PR #{} from {} failed: {}; fallback sha failed: {}",
                    pr_number,
                    remote_target,
                    fetched.unwrap_err(),
                    e2
                )
            })?;
    }

    // Prefer explicit `head_sha` when available in local git object DB to avoid FETCH_HEAD drift
    let checkout_ref = if !sha.is_empty()
        && run_git(&root, &["cat-file", "-e", &format!("{}^{{commit}}", sha)])
            .await
            .is_ok()
    {
        sha
    } else {
        "FETCH_HEAD"
    };

    run_git(
        &root,
        &["worktree", "add", "--detach", &target_str, checkout_ref],
    )
    .await?;

    Ok(target_str)
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
