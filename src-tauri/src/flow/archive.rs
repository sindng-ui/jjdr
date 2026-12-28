use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use chrono::{Local, TimeZone};

use super::registry::is_exportable_stage_doc;
use super::storage::{
    flow_dir, load_flow_state, sanitize_slug, with_worktree_lock, write_atomic,
};
use super::{
    normalize_legacy_stage_map, now_ms, FlowArchiveSummary, FLOW_ARCHIVE_DIR_NAME,
    FLOW_ARCHIVE_META_FILE, FLOW_STATE_FILE, MAX_FLOW_ARCHIVES_PER_PROJECT, MAX_FLOW_DOC_BYTES,
    MAX_TOTAL_FLOW_ARCHIVES,
};

static ARCHIVE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

pub fn flow_archive_root(local_dir: &Path) -> PathBuf {
    local_dir.join(FLOW_ARCHIVE_DIR_NAME)
}

/// Snapshots `<worktree>/.jjdr-flow/` into `%APPDATA%/jjdr/flow-archive/<project_id>/<date>_<slug>_<ts>/`
/// right before worktree teardown so plan/review documents are permanently preserved.
pub fn archive_flow_if_exists(
    local_dir: &Path,
    project_id: &str,
    project_name: &str,
    worktree_path: &Path,
    branch_override: Option<&str>,
    pr_url_override: Option<&str>,
) -> Result<Option<FlowArchiveSummary>, String> {
    let snapshot_res: Result<Option<FlowArchiveSummary>, String> =
        with_worktree_lock(worktree_path, || {
            let Some(mut state) = load_flow_state(worktree_path) else {
                return Ok(None);
            };

            let ts = now_ms();
            if let Some(url) = pr_url_override.filter(|u| !u.trim().is_empty()) {
                if state.pr_url.is_none() {
                    state.pr_url = Some(url.to_string());
                }
            }
            let branch = branch_override
                .map(str::trim)
                .filter(|b| !b.is_empty())
                .map(String::from)
                .unwrap_or_else(|| state.branch.clone());

            let date_prefix = Local
                .timestamp_millis_opt(ts as i64)
                .earliest()
                .map(|dt| dt.format("%Y-%m-%d").to_string())
                .unwrap_or_else(|| "archive".to_string());

            let safe_proj = sanitize_slug(project_id);
            let safe_branch = sanitize_slug(&branch);
            let short_ts = ts % 1_000_000;
            let uid_hex = uuid::Uuid::new_v4().simple().to_string();
            let archive_id = format!(
                "{}_{}_{:06}_{}",
                date_prefix,
                safe_branch,
                short_ts,
                &uid_hex[..6]
            );
            let target_dir = flow_archive_root(local_dir)
                .join(&safe_proj)
                .join(&archive_id);
            fs::create_dir_all(&target_dir)
                .map_err(|e| format!("Failed to create archive dir: {}", e))?;

            let src_dir = flow_dir(worktree_path);
            let mut doc_files = Vec::new();
            if let Ok(entries) = fs::read_dir(&src_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    let Ok(meta) = fs::symlink_metadata(&path) else {
                        continue;
                    };
                    if !meta.is_file() || meta.len() > MAX_FLOW_DOC_BYTES as u64 {
                        continue;
                    }
                    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                        continue;
                    };
                    let allowed_md = is_exportable_stage_doc(name);
                    if name == FLOW_STATE_FILE || allowed_md {
                        if let Ok(bytes) = fs::read(&path) {
                            if write_atomic(&target_dir.join(name), &bytes).is_ok() && allowed_md {
                                doc_files.push(name.to_string());
                            }
                        }
                    }
                }
            }
            doc_files.sort();

            let summary = FlowArchiveSummary {
                archive_id,
                project_id: project_id.to_string(),
                project_name: project_name.to_string(),
                branch,
                goal: state.goal.clone(),
                pr_number: state.pr_number,
                pr_url: state.pr_url.clone(),
                pipeline: state.pipeline.clone(),
                custom_stages: state.custom_stages.clone(),
                created_ms: state.created_ms,
                archived_ms: ts,
                archive_dir: target_dir.to_string_lossy().to_string(),
                doc_files,
                stages: state.stages.clone(),
            };

            let meta_bytes = serde_json::to_vec_pretty(&summary)
                .map_err(|e| format!("Failed to serialize archive meta: {}", e))?;
            if let Err(err) = write_atomic(&target_dir.join(FLOW_ARCHIVE_META_FILE), &meta_bytes) {
                let _ = fs::remove_dir_all(&target_dir);
                return Err(err);
            }

            Ok(Some(summary))
        });

    let summary = snapshot_res?;
    if summary.is_some() {
        let _ = prune_flow_archives(local_dir);
    }
    Ok(summary)
}

pub fn list_archives(local_dir: &Path, project_id_filter: Option<&str>) -> Vec<FlowArchiveSummary> {
    let root = flow_archive_root(local_dir);
    if !root.is_dir() {
        return Vec::new();
    }
    let filter_pid = project_id_filter.filter(|f| !f.is_empty());
    let proj_dirs: Vec<PathBuf> = if let Some(pid) = filter_pid {
        let pdir = root.join(sanitize_slug(pid));
        if pdir.is_dir() {
            vec![pdir]
        } else {
            return Vec::new();
        }
    } else {
        let Ok(entries) = fs::read_dir(&root) else {
            return Vec::new();
        };
        entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect()
    };

    let mut all = Vec::new();
    for pdir in proj_dirs {
        let Ok(item_dirs) = fs::read_dir(&pdir) else {
            continue;
        };
        for item_entry in item_dirs.flatten() {
            let meta_path = item_entry.path().join(FLOW_ARCHIVE_META_FILE);
            if !meta_path.is_file() {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&meta_path) {
                if let Ok(mut meta) = serde_json::from_str::<FlowArchiveSummary>(&raw) {
                    normalize_legacy_stage_map(&mut meta.stages, None, meta.pr_number);
                    meta.archive_dir = item_entry.path().to_string_lossy().to_string();
                    if let Some(pid) = filter_pid {
                        if meta.project_id != pid {
                            continue;
                        }
                    }
                    all.push(meta);
                }
            }
        }
    }
    all.sort_by(|a, b| {
        b.archived_ms
            .cmp(&a.archived_ms)
            .then_with(|| b.archive_id.cmp(&a.archive_id))
    });
    all
}

pub fn prune_flow_archives(local_dir: &Path) -> Result<usize, String> {
    let _guard = ARCHIVE_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let all = list_archives(local_dir, None);
    let mut removed = 0usize;
    let mut kept_total = 0usize;
    let mut per_proj_counts: HashMap<String, usize> = HashMap::new();

    // `all` is sorted newest-first; drop oldest beyond per-project or global cap.
    for item in all {
        let count = per_proj_counts.entry(item.project_id.clone()).or_insert(0);
        if *count >= MAX_FLOW_ARCHIVES_PER_PROJECT || kept_total >= MAX_TOTAL_FLOW_ARCHIVES {
            if fs::remove_dir_all(&item.archive_dir).is_ok() {
                removed += 1;
            }
        } else {
            *count += 1;
            kept_total += 1;
        }
    }
    Ok(removed)
}

pub fn read_archive_doc(
    local_dir: &Path,
    archive_dir: &str,
    filename: &str,
) -> Result<String, String> {
    if !is_exportable_stage_doc(filename) {
        return Err(format!("Disallowed archive document: {}", filename));
    }
    let root = fs::canonicalize(flow_archive_root(local_dir))
        .map_err(|e| format!("Flow archive root unavailable: {}", e))?;
    let target = fs::canonicalize(Path::new(archive_dir).join(filename))
        .map_err(|e| format!("Archive document not found: {}", e))?;
    if !target.starts_with(&root) {
        return Err("Archive document path escapes archive root".to_string());
    }
    let meta =
        fs::metadata(&target).map_err(|e| format!("Failed to stat archive doc: {}", e))?;
    if !meta.is_file() {
        return Err("Archive document is not a regular file".to_string());
    }
    if meta.len() > MAX_FLOW_DOC_BYTES as u64 {
        return Err("Archive document exceeds size cap".to_string());
    }
    fs::read_to_string(&target).map_err(|e| format!("Failed to read archive doc: {}", e))
}
