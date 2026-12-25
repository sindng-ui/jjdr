use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, UNIX_EPOCH};

use chrono::{Local, TimeZone};

use crate::flow::{
    normalize_legacy_stage_map, now_ms, FlowArchiveSummary, FlowStageId, FlowStageStatus,
    FlowState, ALLOWED_FLOW_DOC_FILES, FLOW_ARCHIVE_DIR_NAME, FLOW_ARCHIVE_META_FILE,
    FLOW_DIR_NAME, FLOW_PROMPT_FILE, FLOW_STATE_FILE, MAX_FLOW_ARCHIVES_PER_PROJECT,
    MAX_FLOW_DOC_BYTES, MAX_TOTAL_FLOW_ARCHIVES,
};
use crate::git::inspect::normalize_path;

static WORKTREE_LOCKS: OnceLock<[Mutex<()>; 32]> = OnceLock::new();
static EXCLUDE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static ARCHIVE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

/// Serializes read-modify-write mutations per worktree via a fixed 32-stripe mutex array
/// (bounded 0-leak memory, never held across `.await`).
pub fn with_worktree_lock<T>(worktree_path: &Path, f: impl FnOnce() -> T) -> T {
    let locks = WORKTREE_LOCKS.get_or_init(|| std::array::from_fn(|_| Mutex::new(())));
    let norm = normalize_path(&worktree_path.to_string_lossy());
    let mut hasher = DefaultHasher::new();
    norm.hash(&mut hasher);
    let idx = (hasher.finish() as usize) % locks.len();
    let _guard = locks[idx].lock().unwrap_or_else(|e| e.into_inner());
    f()
}

/// Resolves the common `.git` directory for either a main repository or a linked git worktree
/// purely via filesystem reads (zero git subprocess calls).
pub fn resolve_common_git_dir(repo_path: &Path, worktree_path: &Path) -> Option<PathBuf> {
    let wt_dot_git = worktree_path.join(".git");
    if wt_dot_git.is_file() {
        if let Ok(raw) = fs::read_to_string(&wt_dot_git) {
            if let Some(rest) = raw.trim().strip_prefix("gitdir:") {
                let gitdir_raw = PathBuf::from(rest.trim());
                let gitdir = if gitdir_raw.is_absolute() {
                    gitdir_raw
                } else {
                    worktree_path.join(gitdir_raw)
                };
                let commondir_file = gitdir.join("commondir");
                if commondir_file.is_file() {
                    if let Ok(common_raw) = fs::read_to_string(&commondir_file) {
                        let c_path = PathBuf::from(common_raw.trim());
                        let resolved = if c_path.is_absolute() {
                            c_path
                        } else {
                            gitdir.join(c_path)
                        };
                        if resolved.is_dir() {
                            return Some(resolved);
                        }
                    }
                }
                if gitdir.is_dir() {
                    return Some(gitdir);
                }
            }
        }
    } else if wt_dot_git.is_dir() {
        return Some(wt_dot_git);
    }

    let repo_dot_git = repo_path.join(".git");
    if repo_dot_git.is_dir() {
        return Some(repo_dot_git);
    }
    None
}

/// Idempotently registers `.jjdr-flow/` in `<common-git-dir>/info/exclude`
/// so `.jjdr-flow/` never pollutes `git status` and never edits `.gitignore`.
pub fn ensure_git_info_exclude(repo_path: &Path, worktree_path: &Path) -> Result<bool, String> {
    let Some(common_git_dir) = resolve_common_git_dir(repo_path, worktree_path) else {
        return Ok(false);
    };
    let _guard = EXCLUDE_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let info_dir = common_git_dir.join("info");
    fs::create_dir_all(&info_dir)
        .map_err(|e| format!("Failed to create git info directory: {}", e))?;

    let exclude_path = info_dir.join("exclude");
    let mut existing_bytes = match fs::read(&exclude_path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(format!("Failed to read git exclude: {}", e)),
    };
    let existing_lossy = String::from_utf8_lossy(&existing_bytes);
    let already_excluded = existing_lossy.lines().any(|line| {
        let trimmed = line.trim();
        trimmed == ".jjdr-flow/" || trimmed == ".jjdr-flow" || trimmed == "/.jjdr-flow/"
    });
    if already_excluded {
        return Ok(false);
    }

    if !existing_bytes.is_empty() && !existing_bytes.ends_with(b"\n") {
        existing_bytes.push(b'\n');
    }
    existing_bytes.extend_from_slice(b"# jjdr local flow workspace (never tracked)\n.jjdr-flow/\n");
    write_atomic(&exclude_path, &existing_bytes)?;
    Ok(true)
}

pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent directory: {}", e))?;
    }
    let tmp_name = format!(
        ".{}.tmp.{}",
        path.file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("jjdr"),
        uuid::Uuid::new_v4().simple()
    );
    let tmp_path = path.with_file_name(tmp_name);
    if let Err(e) = fs::write(&tmp_path, bytes) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to write temp file: {}", e));
    }
    let mut last_err = match fs::rename(&tmp_path, path) {
        Ok(()) => return Ok(()),
        Err(e) => e,
    };
    for delay_ms in [5u64, 10, 20, 40] {
        thread::sleep(Duration::from_millis(delay_ms));
        match fs::rename(&tmp_path, path) {
            Ok(()) => return Ok(()),
            Err(e) => last_err = e,
        }
    }
    // Never call fs::remove_file(path) before rename on Windows NTFS (avoids delete-pending data loss).
    let fallback = fs::write(path, bytes);
    let _ = fs::remove_file(&tmp_path);
    fallback.map_err(|fb_err| {
        format!(
            "Failed to replace {}: {} (fallback: {})",
            path.display(),
            last_err,
            fb_err
        )
    })
}

pub fn flow_dir(worktree_path: &Path) -> PathBuf {
    worktree_path.join(FLOW_DIR_NAME)
}

pub fn flow_state_path(worktree_path: &Path) -> PathBuf {
    flow_dir(worktree_path).join(FLOW_STATE_FILE)
}

pub fn is_allowed_flow_doc_file(filename: &str) -> bool {
    ALLOWED_FLOW_DOC_FILES.contains(&filename)
}

pub fn load_flow_state(worktree_path: &Path) -> Option<FlowState> {
    let path = flow_state_path(worktree_path);
    let meta = fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > MAX_FLOW_DOC_BYTES as u64 {
        return None;
    }
    let raw = fs::read_to_string(&path).ok()?;
    let mut state: FlowState = serde_json::from_str(&raw).ok()?;
    state.ensure_all_stages();
    Some(state)
}

pub fn save_flow_state(worktree_path: &Path, state: &FlowState) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(state)
        .map_err(|e| format!("Failed to serialize flow state: {}", e))?;
    write_atomic(&flow_state_path(worktree_path), &bytes)
}

pub fn init_flow(
    repo_path: &Path,
    worktree_path: &Path,
    project_id: &str,
    branch: &str,
    goal: &str,
) -> Result<FlowState, String> {
    if !worktree_path.is_dir() {
        return Err(format!(
            "Worktree directory does not exist: {}",
            worktree_path.display()
        ));
    }
    ensure_git_info_exclude(repo_path, worktree_path)?;
    fs::create_dir_all(flow_dir(worktree_path))
        .map_err(|e| format!("Failed to create .jjdr-flow directory: {}", e))?;

    let ts = now_ms();
    if let Some(mut existing) = load_flow_state(worktree_path) {
        let trimmed = goal.trim();
        if !trimmed.is_empty() {
            existing.goal = trimmed.to_string();
            if let Some(plan_rec) = existing.stages.get_mut(&FlowStageId::Plan) {
                if plan_rec.status == FlowStageStatus::Pending {
                    plan_rec.status = FlowStageStatus::Active;
                    plan_rec.started_ms = Some(ts);
                }
            }
            existing.updated_ms = ts;
            save_flow_state(worktree_path, &existing)?;
        }
        return Ok(existing);
    }

    let state = FlowState::new(
        project_id.to_string(),
        branch.to_string(),
        goal.to_string(),
        ts,
    );
    save_flow_state(worktree_path, &state)?;
    Ok(state)
}

pub fn scan_flows_in_worktrees(worktree_paths: &[String]) -> HashMap<String, FlowState> {
    let mut out = HashMap::new();
    for raw in worktree_paths {
        let p = Path::new(raw);
        if let Some(state) = load_flow_state(p) {
            out.insert(normalize_path(raw), state);
        }
    }
    out
}

pub fn file_mtime_ms(path: &Path) -> Option<u64> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    modified
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

fn file_has_non_whitespace_content(path: &Path) -> Result<bool, String> {
    let mut file =
        fs::File::open(path).map_err(|e| format!("Failed to open flow doc: {}", e))?;
    let mut buf = [0u8; 4096];
    let mut total_read = 0usize;
    let mut first_chunk = true;
    while total_read < MAX_FLOW_DOC_BYTES {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Failed to read flow doc: {}", e))?;
        if n == 0 {
            break;
        }
        let mut slice = &buf[..n];
        if first_chunk {
            first_chunk = false;
            if slice.starts_with(&[0xEF, 0xBB, 0xBF]) {
                slice = &slice[3..];
            } else if slice.starts_with(&[0xFF, 0xFE]) || slice.starts_with(&[0xFE, 0xFF]) {
                slice = &slice[2..];
            }
        }
        if slice
            .iter()
            .any(|&b| !matches!(b, b' ' | b'\t' | b'\r' | b'\n' | 0x00))
        {
            return Ok(true);
        }
        total_read += n;
    }
    Ok(false)
}

pub fn check_flow_doc_file(
    worktree_path: &Path,
    filename: &str,
) -> Result<(bool, bool, Option<u64>, Option<String>), String> {
    if !is_allowed_flow_doc_file(filename) {
        return Ok((false, false, None, None));
    }
    let doc_path = flow_dir(worktree_path).join(filename);
    let meta = match fs::metadata(&doc_path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok((false, false, None, None));
        }
        Err(e) => return Err(format!("Failed to stat flow doc: {}", e)),
    };
    if !meta.is_file() {
        return Ok((false, false, None, None));
    }
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);
    let non_empty = if meta.len() == 0 {
        false
    } else {
        file_has_non_whitespace_content(&doc_path)?
    };
    let abs = doc_path.to_string_lossy().to_string();
    Ok((true, non_empty, mtime, Some(abs)))
}

pub fn check_stage_doc(
    worktree_path: &Path,
    stage: FlowStageId,
) -> Result<(bool, bool, Option<u64>, Option<String>), String> {
    let Some(filename) = stage.doc_filename() else {
        return Ok((false, false, None, None));
    };
    check_flow_doc_file(worktree_path, filename)
}

pub fn save_flow_doc(
    worktree_path: &Path,
    filename: &str,
    content: &str,
) -> Result<(String, u64), String> {
    if !is_allowed_flow_doc_file(filename) {
        return Err(format!("Disallowed flow doc filename: {}", filename));
    }
    if content.len() > MAX_FLOW_DOC_BYTES {
        return Err(format!(
            "Flow document exceeds {} byte limit",
            MAX_FLOW_DOC_BYTES
        ));
    }
    let doc_path = flow_dir(worktree_path).join(filename);
    write_atomic(&doc_path, content.as_bytes())?;
    let mtime = file_mtime_ms(&doc_path).unwrap_or_else(now_ms);
    Ok((doc_path.to_string_lossy().to_string(), mtime))
}

fn read_bounded_utf8_tail(path: &Path, max_bytes: usize) -> Result<String, String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|e| format!("Failed to stat existing PR log: {}", e))?;
    if !meta.is_file() {
        return Err("PR log path is not a regular file".to_string());
    }
    if meta.len() <= max_bytes as u64 {
        return fs::read_to_string(path)
            .map_err(|e| format!("Failed to read existing PR log: {}", e));
    }
    let mut file =
        fs::File::open(path).map_err(|e| format!("Failed to open existing PR log: {}", e))?;
    file.seek(SeekFrom::End(-(max_bytes as i64)))
        .map_err(|e| format!("Failed to seek existing PR log: {}", e))?;
    let mut buf = Vec::with_capacity(max_bytes);
    file.take(max_bytes as u64)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed to read tail of PR log: {}", e))?;
    // Advance past any partial leading UTF-8 continuation bytes
    let mut start = 0usize;
    while start < buf.len() && (buf[start] & 0b1100_0000) == 0b1000_0000 {
        start += 1;
    }
    let mut text = String::from_utf8_lossy(&buf[start..]).into_owned();
    if let Some(nl) = text.find('\n') {
        let next = nl + 1;
        if next < text.len() && !text[next..].trim().is_empty() {
            text = text[next..].to_string();
        }
    }
    Ok(text)
}

pub fn append_pr_log(worktree_path: &Path, entry_markdown: &str) -> Result<u64, String> {
    let doc_path = flow_dir(worktree_path).join("04-pr-log.md");
    let mut existing = match fs::symlink_metadata(&doc_path) {
        Ok(_) => read_bounded_utf8_tail(&doc_path, MAX_FLOW_DOC_BYTES)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            "# PR Review & Fix Log\n\n".to_string()
        }
        Err(e) => return Err(format!("Failed to stat existing PR log: {}", e)),
    };
    let timestamp = Local::now().format("%Y-%m-%d %H:%M:%S");
    if !existing.ends_with('\n') {
        existing.push('\n');
    }
    existing.push_str(&format!(
        "## [{}]\n{}\n\n",
        timestamp,
        entry_markdown.trim()
    ));
    if existing.len() > MAX_FLOW_DOC_BYTES {
        let mut keep_from = existing.len() - MAX_FLOW_DOC_BYTES;
        while keep_from < existing.len() && !existing.is_char_boundary(keep_from) {
            keep_from += 1;
        }
        if let Some(nl) = existing[keep_from..].find('\n') {
            let next = keep_from + nl + 1;
            if next < existing.len() && !existing[next..].trim().is_empty() {
                keep_from = next;
            }
        }
        existing = existing[keep_from..].to_string();
    }
    write_atomic(&doc_path, existing.as_bytes())?;
    Ok(file_mtime_ms(&doc_path).unwrap_or_else(now_ms))
}

pub(crate) fn sanitize_slug(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(48));
    let mut last_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
        if out.len() >= 48 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "item".to_string()
    } else {
        trimmed
    }
}

pub fn export_flow_doc_to_project(
    worktree_path: &Path,
    filename: &str,
    branch_slug: &str,
) -> Result<String, String> {
    if !is_allowed_flow_doc_file(filename) || filename == FLOW_PROMPT_FILE {
        return Err(format!("Cannot export flow file: {}", filename));
    }
    let src = flow_dir(worktree_path).join(filename);
    let meta = fs::symlink_metadata(&src)
        .map_err(|_| format!("Flow document '{}' does not exist yet", filename))?;
    if !meta.is_file() {
        return Err(format!("Flow document '{}' does not exist yet", filename));
    }
    if meta.len() > MAX_FLOW_DOC_BYTES as u64 {
        return Err(format!(
            "Flow document exceeds {} byte limit",
            MAX_FLOW_DOC_BYTES
        ));
    }
    let docs_dir = worktree_path.join("docs");
    fs::create_dir_all(&docs_dir)
        .map_err(|e| format!("Failed to create docs directory: {}", e))?;
    let safe_slug = sanitize_slug(branch_slug);
    let dest = docs_dir.join(format!("flow_{}_{}", safe_slug, filename));
    let bytes = fs::read(&src).map_err(|e| format!("Failed to read source flow doc: {}", e))?;
    write_atomic(&dest, &bytes)?;
    Ok(dest.to_string_lossy().to_string())
}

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
            let archive_id =
                format!("{}_{}_{:06}_{}", date_prefix, safe_branch, short_ts, &uid_hex[..6]);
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
                    let allowed_md = is_allowed_flow_doc_file(name)
                        && !name.eq_ignore_ascii_case(FLOW_PROMPT_FILE);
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
    if !is_allowed_flow_doc_file(filename) || filename.eq_ignore_ascii_case(FLOW_PROMPT_FILE) {
        return Err(format!("Disallowed archive document: {}", filename));
    }
    let root = fs::canonicalize(flow_archive_root(local_dir))
        .map_err(|e| format!("Flow archive root unavailable: {}", e))?;
    let target = fs::canonicalize(Path::new(archive_dir).join(filename))
        .map_err(|e| format!("Archive document not found: {}", e))?;
    if !target.starts_with(&root) {
        return Err("Archive document path escapes archive root".to_string());
    }
    let meta = fs::metadata(&target).map_err(|e| format!("Failed to stat archive doc: {}", e))?;
    if !meta.is_file() {
        return Err("Archive document is not a regular file".to_string());
    }
    if meta.len() > MAX_FLOW_DOC_BYTES as u64 {
        return Err("Archive document exceeds size cap".to_string());
    }
    fs::read_to_string(&target).map_err(|e| format!("Failed to read archive doc: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "jjdr-flow-test-{}-{}",
                tag,
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn run_git_test(cwd: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .args(args)
            .current_dir(cwd)
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .expect("spawn git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).to_string()
    }

    #[test]
    fn git_info_exclude_keeps_main_and_linked_worktree_status_clean() {
        let tmp = TempDirGuard::new("git-clean");
        let repo = tmp.0.join("repo");
        let wt = tmp.0.join("wt-feat");
        fs::create_dir_all(&repo).unwrap();

        run_git_test(&repo, &["init"]);
        run_git_test(&repo, &["config", "user.email", "test@example.com"]);
        run_git_test(&repo, &["config", "user.name", "Tester"]);
        fs::write(repo.join("README.md"), "hello\n").unwrap();
        run_git_test(&repo, &["add", "README.md"]);
        run_git_test(&repo, &["commit", "-m", "init"]);
        run_git_test(
            &repo,
            &["worktree", "add", "-b", "feat/flow-test", wt.to_str().unwrap()],
        );

        let state = init_flow(&repo, &wt, "p1", "feat/flow-test", "Build flow").unwrap();
        assert_eq!(state.branch, "feat/flow-test");
        save_flow_doc(&wt, "01-plan.md", "# Plan\n- Step 1\n").unwrap();

        // Linked worktree git status must be 100% clean
        let status_wt = run_git_test(&wt, &["status", "--porcelain"]);
        assert!(
            status_wt.trim().is_empty(),
            "linked worktree should stay clean, got: {}",
            status_wt
        );

        // .gitignore must NOT be created/modified
        assert!(!wt.join(".gitignore").exists());
        assert!(!repo.join(".gitignore").exists());

        // Second call is idempotent (no duplicate exclude entries)
        let added_again = ensure_git_info_exclude(&repo, &wt).unwrap();
        assert!(!added_again);
    }

    #[test]
    fn archive_and_export_and_doc_checks_work_end_to_end() {
        let tmp = TempDirGuard::new("archive");
        let wt = tmp.0.join("wt");
        let local_dir = tmp.0.join("appdata");
        fs::create_dir_all(&wt).unwrap();
        fs::create_dir_all(&local_dir).unwrap();

        init_flow(&wt, &wt, "proj-1", "feat/oauth-refresh", "Refresh tokens").unwrap();
        let (exists0, non_empty0, _, _) = check_stage_doc(&wt, FlowStageId::Plan).unwrap();
        assert!(!exists0 && !non_empty0);

        save_flow_doc(&wt, "01-plan.md", "# Plan\nImplement refresh\n").unwrap();
        save_flow_doc(&wt, FLOW_PROMPT_FILE, "internal prompt").unwrap();
        let (exists1, non_empty1, mtime1, abs1) = check_stage_doc(&wt, FlowStageId::Plan).unwrap();
        assert!(exists1 && non_empty1 && mtime1.is_some() && abs1.is_some());

        let exported = export_flow_doc_to_project(&wt, "01-plan.md", "feat/oauth-refresh").unwrap();
        assert!(Path::new(&exported).is_file());

        let archived = archive_flow_if_exists(
            &local_dir,
            "proj-1",
            "MyApp",
            &wt,
            Some("feat/oauth-refresh"),
            Some("https://github.com/o/r/pull/9"),
        )
        .unwrap()
        .expect("archive summary");
        assert_eq!(archived.doc_files, vec!["01-plan.md".to_string()]);
        assert_eq!(
            archived.pr_url.as_deref(),
            Some("https://github.com/o/r/pull/9")
        );

        let list = list_archives(&local_dir, Some("proj-1"));
        assert_eq!(list.len(), 1);
        let content = read_archive_doc(&local_dir, &list[0].archive_dir, "01-plan.md").unwrap();
        assert!(content.contains("Implement refresh"));

        // prompt-latest.md must be rejected by read_archive_doc
        assert!(read_archive_doc(&local_dir, &list[0].archive_dir, FLOW_PROMPT_FILE).is_err());
    }
}
