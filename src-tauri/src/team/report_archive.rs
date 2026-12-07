use std::collections::HashSet;
use std::path::{Path, PathBuf};

pub const REPORT_ARCHIVE_DIR_NAME: &str = "review_reports";
/// Hard cap for a single archived markdown review report (2 MiB).
pub const MAX_ARCHIVED_REPORT_BYTES: u64 = 2 * 1024 * 1024;
/// Minimum size to consider a review report non-empty / substantive.
pub const MIN_SUBSTANTIVE_REPORT_BYTES: u64 = 20;

pub fn archive_dir(config_dir: &Path) -> PathBuf {
    config_dir.join(REPORT_ARCHIVE_DIR_NAME)
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Deterministic, collision-resistant filename inside `%APPDATA%/jjdr/review_reports/`.
pub fn build_archived_report_path(config_dir: &Path, request_id: &str, pr_number: u64) -> PathBuf {
    let hash = fnv1a_64(request_id.as_bytes());
    archive_dir(config_dir).join(format!("pr-{}-{:016x}.md", pr_number, hash))
}

/// Safety guard: returns true only when `target` resides directly inside `<config_dir>/review_reports`.
pub fn is_archived_report_path(config_dir: &Path, target: &Path) -> bool {
    let dir = archive_dir(config_dir);
    let Some(parent) = target.parent() else {
        return false;
    };
    let same_dir = if let (Ok(a), Ok(b)) = (std::fs::canonicalize(parent), std::fs::canonicalize(&dir))
    {
        a == b
    } else {
        normalize_cmp(parent) == normalize_cmp(&dir)
    };
    same_dir
        && target
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("md"))
            .unwrap_or(false)
}

fn normalize_cmp(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    let trimmed = s.trim_end_matches('/');
    #[cfg(windows)]
    {
        trimmed.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

/// Returns true if a report file exists on disk and contains substantive text (> 20 bytes).
pub fn report_file_is_substantive(path: Option<&str>) -> bool {
    let Some(raw) = path.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    std::fs::metadata(raw)
        .map(|m| m.is_file() && m.len() >= MIN_SUBSTANTIVE_REPORT_BYTES)
        .unwrap_or(false)
}

/// Async non-blocking variant of `report_file_is_substantive` for Tokio polling loops.
pub async fn report_file_is_substantive_async(path: Option<&str>) -> bool {
    let Some(raw) = path.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    tokio::fs::metadata(raw)
        .await
        .map(|m| m.is_file() && m.len() >= MIN_SUBSTANTIVE_REPORT_BYTES)
        .unwrap_or(false)
}

/// Copy a finished review markdown report out of an ephemeral PR worktree into
/// `%APPDATA%/jjdr/review_reports/` before the worktree is deleted.
/// Returns the archived absolute path string on success, or `None` if source is missing/empty/too large.
pub fn archive_review_report_sync(
    config_dir: &Path,
    request_id: &str,
    pr_number: u64,
    source_path: &str,
) -> Option<String> {
    let src = Path::new(source_path.trim());
    if source_path.trim().is_empty() {
        return None;
    }

    // Already archived -> reuse as-is if file still exists
    if is_archived_report_path(config_dir, src) {
        return src
            .is_file()
            .then(|| src.to_string_lossy().to_string());
    }

    let meta = std::fs::metadata(src).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_ARCHIVED_REPORT_BYTES {
        return None;
    }

    let dest_dir = archive_dir(config_dir);
    std::fs::create_dir_all(&dest_dir).ok()?;
    let dest = build_archived_report_path(config_dir, request_id, pr_number);
    std::fs::copy(src, &dest).ok()?;
    Some(dest.to_string_lossy().to_string())
}

/// Safely remove an archived report file (never deletes files outside `review_reports/`).
pub fn remove_archived_report_sync(config_dir: &Path, report_path: Option<&str>) {
    let Some(raw) = report_path.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let path = Path::new(raw);
    if is_archived_report_path(config_dir, path) {
        let _ = std::fs::remove_file(path);
    }
}

/// Remove any orphaned `.md` files inside `review_reports/` not referenced by active/acked jobs.
pub fn prune_orphan_archived_reports(config_dir: &Path, referenced_paths: &[String]) -> usize {
    let dir = archive_dir(config_dir);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return 0;
    };
    let keep: HashSet<String> = referenced_paths
        .iter()
        .map(|p| normalize_cmp(Path::new(p)))
        .collect();

    let mut removed = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let is_md = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("md"))
            .unwrap_or(false);
        if !is_md {
            continue;
        }
        if !keep.contains(&normalize_cmp(&path)) && std::fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn archives_reuses_removes_and_prunes_review_reports_safely() {
        let root = std::env::temp_dir().join(format!("jjdr_archive_test_{}", Uuid::new_v4()));
        let config_dir = root.join("config");
        let wt_dir = root.join("wt");
        std::fs::create_dir_all(&wt_dir).unwrap();

        let src = wt_dir.join("pr-42.md");
        std::fs::write(&src, "# PR #42 Review\nLooks good with 1 minor suggestion.").unwrap();
        assert!(report_file_is_substantive(src.to_str()));

        // 1. Archive copies file into config_dir/review_reports/
        let archived = archive_review_report_sync(
            &config_dir,
            "gh:github.corp.com/org/app#42@abc123",
            42,
            src.to_str().unwrap(),
        )
        .expect("archived path");
        assert!(Path::new(&archived).is_file());
        assert!(is_archived_report_path(&config_dir, Path::new(&archived)));

        // Deleting original worktree does not affect archived copy
        std::fs::remove_dir_all(&wt_dir).unwrap();
        assert!(Path::new(&archived).is_file());

        // 2. Re-archiving an already archived path is idempotent
        let again = archive_review_report_sync(
            &config_dir,
            "gh:github.corp.com/org/app#42@abc123",
            42,
            &archived,
        );
        assert_eq!(again.as_deref(), Some(archived.as_str()));

        // 3. Orphan pruner deletes unreferenced .md files while keeping active ones
        let orphan = archive_dir(&config_dir).join("pr-99-deadbeef.md");
        std::fs::write(&orphan, "old orphan").unwrap();
        let pruned = prune_orphan_archived_reports(&config_dir, std::slice::from_ref(&archived));
        assert_eq!(pruned, 1);
        assert!(!orphan.exists());
        assert!(Path::new(&archived).is_file());

        // 4. Safety guard refuses to delete external files
        let external = root.join("important.md");
        std::fs::write(&external, "do not delete").unwrap();
        remove_archived_report_sync(&config_dir, external.to_str());
        assert!(external.exists());

        // 5. Removing archived path deletes it cleanly
        remove_archived_report_sync(&config_dir, Some(&archived));
        assert!(!Path::new(&archived).exists());

        let _ = std::fs::remove_dir_all(&root);
    }
}
