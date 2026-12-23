use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use tokio::io::AsyncWriteExt;

use super::inspect::{build_git_command, run_git_with_timeout};

/// Minimum tracked file count inside a single 1st- or 2nd-level directory before auto-excluding
/// it when untouched by the PR diff (targets massive `git subtree` / vendored SDK mounts).
pub const AUTO_SPARSE_DIR_FILE_THRESHOLD: usize = 2_500;
pub const MAX_SPARSE_EXCLUDE_PATHS: usize = 32;
const TREE_INSPECT_TIMEOUT: Duration = Duration::from_secs(20);
const SPARSE_CONFIG_TIMEOUT: Duration = Duration::from_secs(20);

/// Options controlling sparse-checkout exclusions for an ephemeral auto-review worktree.
#[derive(Debug, Clone, Default)]
pub struct WorktreeSparseOptions {
    /// Automatically exclude huge directories (`>= AUTO_SPARSE_DIR_FILE_THRESHOLD` files)
    /// that have zero changed files in the PR diff.
    pub auto_skip_large_unchanged: bool,
    /// User-specified subtree/directory paths to always omit from review worktrees.
    pub manual_exclude_paths: Vec<String>,
    /// Optional PR base branch name used to compute `git diff --name-only <base>...<head>`
    /// for auto-skipping untouched large directories.
    pub base_branch: Option<String>,
}

/// Sanitize a user-supplied relative repository directory path for `sparse-checkout --no-cone`.
/// Rejects path traversal (`..`), flag-like leading `-`, control characters, and wildcards.
pub fn normalize_sparse_exclude_path(raw: &str) -> Option<String> {
    let mut s = raw.trim().replace('\\', "/");
    while let Some(rest) = s.strip_prefix("./") {
        s = rest.to_string();
    }
    let s = s.trim_matches('/').trim();
    if s.is_empty() || s.len() > 200 || s.starts_with('-') {
        return None;
    }
    if s.bytes()
        .any(|b| b < 0x20 || matches!(b, b'*' | b'?' | b'[' | b']' | b'!' | b':' | b'"' | b'\''))
    {
        return None;
    }
    let segments: Vec<&str> = s.split('/').filter(|seg| !seg.is_empty()).collect();
    if segments.is_empty() || segments.iter().any(|seg| *seg == "." || *seg == "..") {
        return None;
    }
    Some(segments.join("/"))
}

/// Normalize, deduplicate (case-insensitive), and cap manual exclude directory entries.
pub fn normalize_sparse_exclude_list(entries: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in entries {
        if out.len() >= MAX_SPARSE_EXCLUDE_PATHS {
            break;
        }
        if let Some(norm) = normalize_sparse_exclude_path(raw) {
            if seen.insert(norm.to_ascii_lowercase()) {
                out.push(norm);
            }
        }
    }
    out
}

/// Collapse redundant child paths when a parent directory is already excluded
/// (e.g. `["vendor", "vendor/sdk"]` -> `["vendor"]`).
pub fn collapse_nested_exclude_dirs(mut dirs: Vec<String>) -> Vec<String> {
    dirs.sort_by(|a, b| a.len().cmp(&b.len()).then_with(|| a.cmp(b)));
    let mut out: Vec<String> = Vec::new();
    for dir in dirs {
        let lower = dir.to_ascii_lowercase();
        let covered = out.iter().any(|parent| {
            let p_low = parent.to_ascii_lowercase();
            lower == p_low || (lower.starts_with(&p_low) && lower.as_bytes().get(p_low.len()) == Some(&b'/'))
        });
        if !covered {
            out.push(dir);
        }
    }
    out
}

/// Pure detector identifying massive 1st-level (`vendor`) or 2nd-level (`packages/big-subtree`)
/// directories (`>= threshold` tracked files) that have ZERO files touched in `changed_paths`.
/// Never excludes a parent directory if a sibling subdirectory inside it was touched by the PR.
pub fn detect_large_unchanged_dirs<'a>(
    tree_paths: impl IntoIterator<Item = &'a str>,
    changed_paths: &[String],
    threshold: usize,
) -> Vec<String> {
    if threshold == 0 {
        return Vec::new();
    }

    let mut touched_lvl1: HashSet<String> = HashSet::new();
    let mut touched_lvl2: HashSet<String> = HashSet::new();
    for raw in changed_paths {
        let clean = raw.trim().replace('\\', "/");
        let clean = clean.trim_start_matches('/');
        let mut parts = clean.split('/').filter(|s| !s.is_empty());
        if let Some(p1) = parts.next() {
            let l1 = p1.to_ascii_lowercase();
            if let Some(p2) = parts.next() {
                // Only mark p1/p2 as touched directories when there is at least a file inside p1
                touched_lvl1.insert(l1.clone());
                if parts.next().is_some() {
                    touched_lvl2.insert(format!("{}/{}", l1, p2.to_ascii_lowercase()));
                }
            }
        }
    }

    let mut count_lvl1: HashMap<String, (String, usize)> = HashMap::new();
    let mut count_lvl2: HashMap<String, (String, usize)> = HashMap::new();
    let mut l1_buf = String::with_capacity(64);
    let mut l2_buf = String::with_capacity(128);
    let mut total_files: usize = 0;

    for raw in tree_paths {
        let clean = raw.trim().trim_start_matches('/');
        if clean.is_empty() {
            continue;
        }
        total_files += 1;
        let mut parts = clean.split('/').filter(|s| !s.is_empty());
        let Some(p1) = parts.next() else { continue };
        let Some(p2) = parts.next() else { continue };
        // `p1` is a directory containing `p2` (probe reusable lowercase buffer before allocating)
        l1_buf.clear();
        l1_buf.push_str(p1);
        l1_buf.make_ascii_lowercase();
        if let Some(entry) = count_lvl1.get_mut(&l1_buf) {
            entry.1 += 1;
        } else {
            count_lvl1.insert(l1_buf.clone(), (p1.to_string(), 1));
        }

        // If there's a 3rd segment, `p1/p2` is a 2nd-level directory
        if parts.next().is_some() {
            l2_buf.clear();
            l2_buf.push_str(&l1_buf);
            l2_buf.push('/');
            let p2_start = l2_buf.len();
            l2_buf.push_str(p2);
            l2_buf[p2_start..].make_ascii_lowercase();
            if let Some(entry) = count_lvl2.get_mut(&l2_buf) {
                entry.1 += 1;
            } else {
                count_lvl2.insert(l2_buf.clone(), (format!("{}/{}", p1, p2), 1));
            }
        }
    }

    if total_files < threshold {
        return Vec::new();
    }

    let mut excluded: Vec<String> = Vec::new();
    let mut excluded_lvl1: HashSet<String> = HashSet::new();

    for (key, (orig, cnt)) in &count_lvl1 {
        if *cnt >= threshold && !touched_lvl1.contains(key) {
            excluded.push(orig.clone());
            excluded_lvl1.insert(key.clone());
        }
    }
    for (key, (orig, cnt)) in &count_lvl2 {
        if *cnt >= threshold && !touched_lvl2.contains(key) {
            let parent = key.split('/').next().unwrap_or("");
            if !excluded_lvl1.contains(parent) {
                excluded.push(orig.clone());
            }
        }
    }

    collapse_nested_exclude_dirs(excluded)
}

/// Build git `sparse-checkout --no-cone` pattern payload that includes the entire repo (`/*`)
/// except the listed excluded directories (`!/<dir>/`).
pub fn build_sparse_checkout_patterns(excluded_dirs: &[String]) -> String {
    let mut lines = Vec::with_capacity(excluded_dirs.len() + 1);
    lines.push("/*".to_string());
    let mut seen = BTreeSet::new();
    for dir in excluded_dirs {
        if let Some(norm) = normalize_sparse_exclude_path(dir) {
            if seen.insert(norm.to_ascii_lowercase()) {
                lines.push(format!("!/{}/", norm));
            }
        }
    }
    let mut out = lines.join("\n");
    out.push('\n');
    out
}

/// Compute the final set of excluded directories by merging explicit manual excludes with
/// auto-detected massive untouched directories from the local git object database (zero disk checkout).
pub async fn resolve_sparse_exclude_dirs_for_checkout(
    repo_root: &Path,
    checkout_ref: &str,
    remote_target: Option<&str>,
    opts: &WorktreeSparseOptions,
) -> Vec<String> {
    let mut combined = normalize_sparse_exclude_list(&opts.manual_exclude_paths);

    if opts.auto_skip_large_unchanged {
        if let Some(changed) =
            collect_pr_changed_files_from_git(repo_root, checkout_ref, remote_target, opts.base_branch.as_deref()).await
        {
            if let Ok(tree_out) = run_git_with_timeout(
                repo_root,
                &["ls-tree", "-r", "--name-only", checkout_ref],
                TREE_INSPECT_TIMEOUT,
            )
            .await
            {
                let auto_dirs = tokio::task::spawn_blocking(move || {
                    detect_large_unchanged_dirs(
                        tree_out.lines(),
                        &changed,
                        AUTO_SPARSE_DIR_FILE_THRESHOLD,
                    )
                })
                .await
                .unwrap_or_default();
                for d in auto_dirs {
                    if !combined.iter().any(|e| e.eq_ignore_ascii_case(&d)) {
                        combined.push(d);
                    }
                }
            }
        }
    }

    let mut collapsed = collapse_nested_exclude_dirs(combined);
    collapsed.truncate(MAX_SPARSE_EXCLUDE_PATHS);
    collapsed
}

async fn collect_pr_changed_files_from_git(
    repo_root: &Path,
    checkout_ref: &str,
    remote_target: Option<&str>,
    base_branch: Option<&str>,
) -> Option<Vec<String>> {
    let base = base_branch.map(str::trim).filter(|s| !s.is_empty() && !s.starts_with('-'))?;
    let remote = remote_target.map(str::trim).filter(|s| !s.is_empty() && !s.starts_with('-')).unwrap_or("origin");

    let candidates = [
        format!("refs/remotes/{}/{}", remote, base),
        format!("refs/heads/{}", base),
    ];
    let mut resolved_base: Option<String> = None;
    for cand in &candidates {
        if run_git_with_timeout(repo_root, &["rev-parse", "--verify", "--quiet", cand], Duration::from_secs(5))
            .await
            .is_ok()
        {
            resolved_base = Some(cand.clone());
            break;
        }
    }
    let base_ref = resolved_base?;
    let range = format!("{}...{}", base_ref, checkout_ref);
    let diff_out = run_git_with_timeout(
        repo_root,
        &["diff", "--name-only", &range],
        TREE_INSPECT_TIMEOUT,
    )
    .await
    .ok()?;
    Some(
        diff_out
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(|s| s.to_string())
            .collect(),
    )
}

/// Apply worktree-isolated `sparse-checkout --no-cone` patterns to a freshly created `--no-checkout`
/// ephemeral review worktree. Never modifies the main (ROOT) worktree's checked-out files.
pub async fn apply_worktree_sparse_patterns(
    worktree_dir: &Path,
    excluded_dirs: &[String],
) -> Result<(), String> {
    if excluded_dirs.is_empty() {
        return Ok(());
    }
    let patterns = build_sparse_checkout_patterns(excluded_dirs);

    // Initialize sparse-checkout in `--no-cone` mode scoped to this worktree (`extensions.worktreeConfig`).
    run_git_with_timeout(
        worktree_dir,
        &["sparse-checkout", "init", "--no-cone"],
        SPARSE_CONFIG_TIMEOUT,
    )
    .await?;

    // Pipe patterns via stdin to avoid Windows argv escaping/length limits.
    let mut cmd = build_git_command(worktree_dir);
    cmd.args(["sparse-checkout", "set", "--no-cone", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn git sparse-checkout: {}", e))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(patterns.as_bytes())
            .await
            .map_err(|e| format!("Failed to write sparse-checkout patterns: {}", e))?;
        let _ = stdin.shutdown().await;
    }

    let output = tokio::time::timeout(SPARSE_CONFIG_TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| "git sparse-checkout set timed out (20s)".to_string())?
        .map_err(|e| format!("git sparse-checkout failed: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "git sparse-checkout set returned non-zero status".to_string()
        } else {
            stderr
        });
    }
    Ok(())
}

/// Parse `git sparse-checkout list` (`--no-cone`) output to recover excluded directory names (`!/<dir>/`).
pub fn parse_sparse_exclude_list_output(output: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in output.lines() {
        let line = raw.trim();
        let Some(rest) = line.strip_prefix('!') else {
            continue;
        };
        if let Some(norm) = normalize_sparse_exclude_path(rest) {
            if seen.insert(norm.to_ascii_lowercase()) {
                out.push(norm);
                if out.len() >= MAX_SPARSE_EXCLUDE_PATHS {
                    break;
                }
            }
        }
    }
    out
}

/// Best-effort read of sparse-checkout excluded directories already applied to a reused worktree.
pub async fn read_applied_sparse_excludes(worktree_dir: &Path) -> Vec<String> {
    match run_git_with_timeout(
        worktree_dir,
        &["sparse-checkout", "list"],
        Duration::from_secs(5),
    )
    .await
    {
        Ok(out) => parse_sparse_exclude_list_output(&out),
        Err(_) => Vec::new(),
    }
}

/// Build an AI prompt notice informing the reviewer which directories were intentionally omitted
/// from the local worktree via sparse-checkout so the AI does not treat them as missing/deleted.
pub fn build_sparse_checkout_prompt_notice(excluded_dirs: &[String]) -> Option<String> {
    if excluded_dirs.is_empty() {
        return None;
    }
    Some(format!(
        "Note: Large/excluded directories were omitted from this review worktree via sparse-checkout for fast checkout: {}. Do NOT treat those omitted folders as deleted; if you ever need to inspect a file inside them, use `git show HEAD:<path>`.",
        excluded_dirs.join(", ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_rejects_unsafe_sparse_exclude_paths() {
        assert_eq!(
            normalize_sparse_exclude_path("  ./subtrees\\big-sdk/ "),
            Some("subtrees/big-sdk".to_string())
        );
        assert_eq!(normalize_sparse_exclude_path("../outside"), None);
        assert_eq!(normalize_sparse_exclude_path("-flag"), None);
        assert_eq!(normalize_sparse_exclude_path("vendor/*"), None);
        assert_eq!(normalize_sparse_exclude_path("   "), None);

        let list = normalize_sparse_exclude_list(&[
            "Subtrees/Big-SDK/".into(),
            "subtrees/big-sdk".into(),
            "../bad".into(),
            "vendor/assets".into(),
        ]);
        assert_eq!(
            list,
            vec!["Subtrees/Big-SDK".to_string(), "vendor/assets".to_string()]
        );
    }

    #[test]
    fn detects_large_untouched_level1_and_level2_subtrees_without_dropping_touched_siblings() {
        let mut tree: Vec<String> = Vec::new();
        // Level-1 untouched subtree: 10 files
        for i in 0..10 {
            tree.push(format!("big-subtree/file_{}.cpp", i));
        }
        // Level-2 touched app (2 files) + Level-2 untouched vendor subtree (10 files) under `packages/`
        tree.push("packages/my-app/index.ts".into());
        tree.push("packages/my-app/utils.ts".into());
        for i in 0..10 {
            tree.push(format!("packages/huge-sdk/mod_{}.c", i));
        }
        tree.push("README.md".into());

        let changed = vec!["packages/my-app/index.ts".to_string()];
        let refs: Vec<&str> = tree.iter().map(String::as_str).collect();
        let excluded = detect_large_unchanged_dirs(refs, &changed, 8);

        assert!(excluded.contains(&"big-subtree".to_string()));
        assert!(excluded.contains(&"packages/huge-sdk".to_string()));
        assert!(!excluded.contains(&"packages".to_string()));
        assert!(!excluded.contains(&"packages/my-app".to_string()));
    }

    #[test]
    fn collapses_nested_excludes_and_builds_no_cone_patterns() {
        let collapsed = collapse_nested_exclude_dirs(vec![
            "vendor/sdk/sub".into(),
            "vendor".into(),
            "subtrees/tv".into(),
        ]);
        assert_eq!(collapsed, vec!["vendor".to_string(), "subtrees/tv".to_string()]);

        let pat = build_sparse_checkout_patterns(&collapsed);
        assert_eq!(pat, "/*\n!/vendor/\n!/subtrees/tv/\n");
        assert_eq!(
            parse_sparse_exclude_list_output(&pat),
            vec!["vendor".to_string(), "subtrees/tv".to_string()]
        );
    }
}
