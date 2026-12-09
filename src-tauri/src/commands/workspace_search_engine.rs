use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};

use regex::Regex;
use serde::Serialize;

use crate::commands::files::looks_binary;
use crate::commands::workspace_search::{parse_git_grep_line, truncate_preview_line, WorkspaceTextMatch};
use crate::git::inspect::run_git_with_semaphore;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const MAX_MATCHES_PER_FILE: usize = 40;
const PARALLEL_WORKERS: usize = 4;
pub(crate) const MAX_SEARCH_LINE_BYTES: usize = 64 * 1024;
const MAX_DIFF_GUTTER_CACHE: usize = 16;

static HAS_RIPGREP: tokio::sync::OnceCell<bool> = tokio::sync::OnceCell::const_new();
static DIFF_GUTTER_GEN: AtomicU64 = AtomicU64::new(0);
static DIFF_GUTTER_CACHE: OnceLock<Mutex<Vec<(String, u64, FileDiffGutterResult)>>> =
    OnceLock::new();

fn diff_gutter_cache() -> &'static Mutex<Vec<(String, u64, FileDiffGutterResult)>> {
    DIFF_GUTTER_CACHE.get_or_init(|| Mutex::new(Vec::with_capacity(MAX_DIFF_GUTTER_CACHE)))
}

#[derive(Debug, Clone, Serialize)]
pub struct ContextLineItem {
    pub line: u32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ContextLinesResult {
    pub abs_path: String,
    pub start_line: u32,
    pub end_line: u32,
    pub lines: Vec<ContextLineItem>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileDiffGutterResult {
    pub added: Vec<(u32, u32)>,
    pub modified: Vec<(u32, u32)>,
    pub is_untracked: bool,
}

pub async fn has_ripgrep_async() -> bool {
    *HAS_RIPGREP
        .get_or_init(|| async {
            let mut cmd = tokio::process::Command::new("rg");
            cmd.arg("--version")
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .kill_on_drop(true);
            #[cfg(windows)]
            {
                cmd.creation_flags(CREATE_NO_WINDOW);
            }
            tokio::time::timeout(Duration::from_secs(2), cmd.status())
                .await
                .ok()
                .and_then(|r| r.ok())
                .is_some_and(|s| s.success())
        })
        .await
}

/// Read a single line from an async BufReader capped at `max_bytes` (draining any excess until `\n`).
pub(crate) async fn read_line_capped_async<R: tokio::io::AsyncBufRead + Unpin>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    max_bytes: usize,
) -> std::io::Result<usize> {
    use tokio::io::AsyncBufReadExt;
    buf.clear();
    let mut total = 0usize;
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            return Ok(total);
        }
        if let Some(nl) = available.iter().position(|&b| b == b'\n') {
            let take_len = nl + 1;
            let room = max_bytes.saturating_sub(buf.len());
            if room > 0 {
                buf.extend_from_slice(&available[..take_len.min(room)]);
            }
            reader.consume(take_len);
            total += take_len;
            return Ok(total);
        }
        let len = available.len();
        let room = max_bytes.saturating_sub(buf.len());
        if room > 0 {
            buf.extend_from_slice(&available[..len.min(room)]);
        }
        reader.consume(len);
        total += len;
    }
}

pub fn parse_glob_list(raw: Option<&str>) -> Vec<String> {
    raw.unwrap_or("")
        .split([',', ';'])
        .map(|s| s.trim().replace('\\', "/"))
        .filter(|s| !s.is_empty())
        .take(24)
        .collect()
}

pub fn glob_to_regex(glob: &str) -> Option<Regex> {
    let trimmed = glob.trim().trim_start_matches('!');
    if trimmed.is_empty() {
        return None;
    }
    let has_slash = trimmed.contains('/');
    let mut pat = String::with_capacity(trimmed.len() * 2 + 12);
    pat.push_str("(?i)");
    if has_slash {
        pat.push('^');
    } else {
        pat.push_str("(^|/)");
    }
    let chars: Vec<char> = trimmed.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '*' => {
                if chars.get(i + 1) == Some(&'*') {
                    if chars.get(i + 2) == Some(&'/') {
                        pat.push_str("(?:.*/)?");
                        i += 3;
                        continue;
                    }
                    pat.push_str(".*");
                    i += 2;
                    continue;
                }
                pat.push_str("[^/]*");
            }
            '?' => pat.push_str("[^/]"),
            '.' | '+' | '(' | ')' | '|' | '^' | '$' | '{' | '}' | '[' | ']' | '\\' => {
                pat.push('\\');
                pat.push(chars[i]);
            }
            c => pat.push(c),
        }
        i += 1;
    }
    pat.push('$');
    Regex::new(&pat).ok()
}

pub fn compile_glob_filters(
    include_raw: Option<&str>,
    exclude_raw: Option<&str>,
) -> (Vec<Regex>, Vec<Regex>) {
    let inc = parse_glob_list(include_raw)
        .into_iter()
        .filter_map(|g| glob_to_regex(&g))
        .collect();
    let exc = parse_glob_list(exclude_raw)
        .into_iter()
        .filter_map(|g| glob_to_regex(&g))
        .collect();
    (inc, exc)
}

pub fn path_passes_globs(rel_path: &str, includes: &[Regex], excludes: &[Regex]) -> bool {
    if !includes.is_empty() && !includes.iter().any(|r| r.is_match(rel_path)) {
        return false;
    }
    if excludes.iter().any(|r| r.is_match(rel_path)) {
        return false;
    }
    true
}

/// Fast single-line comment / string literal filter for `code_only` search mode (0-alloc).
pub fn is_line_match_code_only(line: &str, col_chars: usize, rel_path: &str) -> bool {
    let trimmed = line.trim_start();
    if trimmed.is_empty() {
        return false;
    }
    let ext = rel_path.rsplit('.').next().unwrap_or("");
    let is_hash_comment_lang = ext.eq_ignore_ascii_case("py")
        || ext.eq_ignore_ascii_case("pyi")
        || ext.eq_ignore_ascii_case("sh")
        || ext.eq_ignore_ascii_case("yaml")
        || ext.eq_ignore_ascii_case("yml")
        || ext.eq_ignore_ascii_case("toml");
    if is_hash_comment_lang {
        if trimmed.starts_with('#') {
            return false;
        }
    } else if trimmed.starts_with("//") || trimmed.starts_with("/*") || trimmed.starts_with('*') {
        return false;
    }

    // Walk prefix up to `col_chars` without allocating a `Vec<char>`
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;
    let mut iter = line.chars().take(col_chars).peekable();
    while let Some(c) = iter.next() {
        if escaped {
            escaped = false;
            continue;
        }
        if c == '\\' && (in_single || in_double) {
            escaped = true;
            continue;
        }
        if !in_single && !in_double {
            if is_hash_comment_lang && c == '#' {
                return false;
            }
            if !is_hash_comment_lang && c == '/' && matches!(iter.peek(), Some('/' | '*')) {
                return false;
            }
            if c == '"' {
                in_double = true;
            } else if c == '\'' {
                in_single = true;
            }
        } else if in_double && c == '"' {
            in_double = false;
        } else if in_single && c == '\'' {
            in_single = false;
        }
    }
    !in_single && !in_double
}

/// Collect modified & untracked files in a worktree via shared `Semaphore(4)` (single `git status` call).
pub async fn collect_git_diff_files_async(root: &str) -> Vec<String> {
    let Ok(stdout) = run_git_with_semaphore(
        Path::new(root),
        &["-c", "core.quotepath=false", "status", "--porcelain", "-uall"],
        Duration::from_secs(5),
    )
    .await
    else {
        return Vec::new();
    };
    let mut set = std::collections::BTreeSet::new();
    for line in stdout.lines() {
        let line = line.trim_end_matches('\r');
        if line.len() < 4 {
            continue;
        }
        let status = &line[..2];
        if status.contains('D') {
            continue;
        }
        let raw = line[3..].trim().trim_matches('"');
        let path_part = raw.rsplit(" -> ").next().unwrap_or(raw).replace('\\', "/");
        if !path_part.is_empty() {
            set.insert(path_part);
        }
    }
    set.into_iter().collect()
}

#[allow(clippy::too_many_arguments)]
pub async fn run_ripgrep_search(
    root: &str,
    query: &str,
    use_regex: bool,
    case_sensitive: bool,
    whole_word: bool,
    include_globs: &[String],
    exclude_globs: &[String],
    code_only: bool,
    max_matches: usize,
    gen_counter: &'static AtomicU64,
    my_gen: u64,
    mut cancel_rx: tokio::sync::watch::Receiver<u64>,
) -> Option<(Vec<WorkspaceTextMatch>, bool)> {
    use std::process::Stdio;
    use tokio::io::BufReader as AsyncBufReader;

    if gen_counter.load(Ordering::SeqCst) != my_gen {
        return Some((Vec::new(), false));
    }
    if !has_ripgrep_async().await {
        return None;
    }
    if gen_counter.load(Ordering::SeqCst) != my_gen {
        return Some((Vec::new(), false));
    }

    let mut cmd = tokio::process::Command::new("rg");
    cmd.current_dir(root);
    cmd.args([
        "--vimgrep",
        "--no-heading",
        "--color",
        "never",
        "--threads",
        "4",
        "--max-count",
        &MAX_MATCHES_PER_FILE.to_string(),
        "--max-filesize",
        "512K",
    ]);
    if !use_regex {
        cmd.arg("-F");
    }
    if case_sensitive {
        cmd.arg("-s");
    } else {
        cmd.arg("-i");
    }
    if whole_word {
        cmd.arg("-w");
    }
    for g in include_globs {
        cmd.arg("--glob").arg(g);
    }
    for g in exclude_globs {
        let neg = if g.starts_with('!') {
            g.clone()
        } else {
            format!("!{}", g)
        };
        cmd.arg("--glob").arg(neg);
    }
    cmd.arg("--").arg(query).arg(".");
    cmd.stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().ok()?;
    let stdout = child.stdout.take()?;
    let mut reader = AsyncBufReader::new(stdout);
    let mut matches = Vec::with_capacity(max_matches.min(128));
    let mut truncated = false;
    let mut cancelled = false;
    let deadline = tokio::time::sleep(Duration::from_secs(6));
    tokio::pin!(deadline);
    let mut buf = Vec::with_capacity(512);

    loop {
        if gen_counter.load(Ordering::SeqCst) != my_gen {
            cancelled = true;
            let _ = child.kill().await;
            break;
        }
        buf.clear();
        tokio::select! {
            biased;
            _ = cancel_rx.changed() => {
                if gen_counter.load(Ordering::SeqCst) != my_gen {
                    cancelled = true;
                    let _ = child.kill().await;
                    break;
                }
            }
            _ = &mut deadline => {
                truncated = true;
                let _ = child.kill().await;
                break;
            }
            read_res = read_line_capped_async(&mut reader, &mut buf, MAX_SEARCH_LINE_BYTES) => {
                match read_res {
                    Ok(0) => break,
                    Ok(_) => {
                        let line_str = String::from_utf8_lossy(&buf);
                        let Some((mut rel_path, line_no, col, content)) = parse_git_grep_line(&line_str) else {
                            continue;
                        };
                        if let Some(stripped) = rel_path.strip_prefix("./") {
                            rel_path = stripped.to_string();
                        }
                        if code_only && !is_line_match_code_only(content, col as usize, &rel_path) {
                            continue;
                        }
                        matches.push(WorkspaceTextMatch {
                            relative_path: rel_path,
                            line: line_no,
                            col,
                            line_text: truncate_preview_line(content),
                        });
                        if matches.len() >= max_matches {
                            truncated = true;
                            let _ = child.kill().await;
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        }
    }

    let status = child.wait().await.ok();
    if cancelled {
        return Some((Vec::new(), false));
    }
    if let Some(st) = status {
        if !truncated && !matches!(st.code(), Some(0) | Some(1)) {
            return None;
        }
    }
    Some((matches, truncated))
}

/// Bounded 4-thread parallel Rust fallback scanner (replaces single-threaded fallback).
#[allow(clippy::too_many_arguments)]
pub fn run_parallel_rust_search(
    root: &str,
    files: Vec<String>,
    re: &Regex,
    includes: &[Regex],
    excludes: &[Regex],
    code_only: bool,
    max_matches: usize,
    gen_counter: &'static AtomicU64,
    my_gen: u64,
) -> (Vec<WorkspaceTextMatch>, bool) {
    let filtered: Vec<String> = files
        .into_iter()
        .filter(|rel| path_passes_globs(rel, includes, excludes))
        .collect();
    if filtered.is_empty() {
        return (Vec::new(), false);
    }

    let root_path = Path::new(root);
    let started = Instant::now();
    let timeout = Duration::from_secs(6);
    let found_count = AtomicUsize::new(0);
    let truncated_flag = std::sync::atomic::AtomicBool::new(false);
    let results_mutex: Mutex<Vec<WorkspaceTextMatch>> =
        Mutex::new(Vec::with_capacity(max_matches.min(128)));

    let worker_count = PARALLEL_WORKERS.min(filtered.len());
    let chunk_size = filtered.len().div_ceil(worker_count);

    std::thread::scope(|s| {
        for chunk in filtered.chunks(chunk_size) {
            let found_ref = &found_count;
            let trunc_ref = &truncated_flag;
            let res_ref = &results_mutex;
            s.spawn(move || {
                let mut local = Vec::new();
                for rel in chunk {
                    if gen_counter.load(Ordering::SeqCst) != my_gen {
                        return;
                    }
                    if started.elapsed() > timeout || found_ref.load(Ordering::Relaxed) >= max_matches {
                        trunc_ref.store(true, Ordering::Relaxed);
                        break;
                    }
                    let full = root_path.join(rel);
                    let Ok(meta) = std::fs::metadata(&full) else {
                        continue;
                    };
                    if !meta.is_file() || meta.len() > 512 * 1024 {
                        continue;
                    }
                    let Ok(bytes) = std::fs::read(&full) else {
                        continue;
                    };
                    if looks_binary(&bytes) {
                        continue;
                    }
                    let text = String::from_utf8_lossy(&bytes);
                    let mut per_file = 0usize;
                    for (idx, line) in text.lines().enumerate() {
                        if idx & 255 == 0
                            && (gen_counter.load(Ordering::Relaxed) != my_gen
                                || found_ref.load(Ordering::Relaxed) >= max_matches)
                        {
                            break;
                        }
                        if let Some(m) = re.find(line) {
                            let col = line[..m.start()].chars().count().min(u16::MAX as usize) as u16;
                            if code_only && !is_line_match_code_only(line, col as usize, rel) {
                                continue;
                            }
                            let prev = found_ref.fetch_add(1, Ordering::Relaxed);
                            if prev >= max_matches {
                                trunc_ref.store(true, Ordering::Relaxed);
                                break;
                            }
                            local.push(WorkspaceTextMatch {
                                relative_path: rel.clone(),
                                line: (idx + 1) as u32,
                                col,
                                line_text: truncate_preview_line(line),
                            });
                            per_file += 1;
                            if per_file >= MAX_MATCHES_PER_FILE {
                                break;
                            }
                        }
                    }
                }
                if !local.is_empty() {
                    if let Ok(mut guard) = res_ref.lock() {
                        guard.extend(local);
                    }
                }
            });
        }
    });

    if gen_counter.load(Ordering::SeqCst) != my_gen {
        return (Vec::new(), false);
    }

    let mut out = results_mutex.into_inner().unwrap_or_default();
    out.sort_by(|a, b| {
        a.relative_path
            .cmp(&b.relative_path)
            .then_with(|| a.line.cmp(&b.line))
    });
    if out.len() > max_matches {
        out.truncate(max_matches);
        truncated_flag.store(true, Ordering::Relaxed);
    }
    (out, truncated_flag.load(Ordering::Relaxed))
}

/// Read only `center_line +/- radius` lines from disk for split preview without loading whole file.
pub fn read_file_context_lines_blocking(
    abs_path: &str,
    center_line: u32,
    radius: u32,
) -> Result<ContextLinesResult, String> {
    let rad = radius.clamp(1, 20);
    let start_line = center_line.saturating_sub(rad).max(1);
    let end_line = center_line.saturating_add(rad);
    let meta = std::fs::metadata(abs_path)
        .map_err(|e| format!("Failed to read file metadata: {}", e))?;
    if meta.len() > 4 * 1024 * 1024 {
        return Ok(ContextLinesResult {
            abs_path: abs_path.to_string(),
            start_line,
            end_line: start_line,
            lines: Vec::new(),
        });
    }
    let file = File::open(abs_path).map_err(|e| format!("Failed to open file: {}", e))?;
    let mut reader = BufReader::new(file);
    let mut lines = Vec::with_capacity((rad as usize * 2) + 2);
    let mut raw_buf = Vec::with_capacity(256);
    let mut ln: u32 = 0;
    loop {
        raw_buf.clear();
        let n = reader.read_until(b'\n', &mut raw_buf).unwrap_or(0);
        if n == 0 {
            break;
        }
        ln += 1;
        if ln > end_line {
            break;
        }
        if ln >= start_line {
            let text = String::from_utf8_lossy(&raw_buf);
            lines.push(ContextLineItem {
                line: ln,
                text: truncate_preview_line(&text),
            });
        }
    }
    let actual_end = lines.last().map(|l| l.line).unwrap_or(start_line);
    Ok(ContextLinesResult {
        abs_path: abs_path.to_string(),
        start_line,
        end_line: actual_end,
        lines,
    })
}

/// Compute lightweight Git Diff gutter line ranges for a single file via shared `Semaphore(4)`
/// with monotonic generation cancellation and a 16-entry `(abs_path, mtime)` LRU cache.
pub async fn compute_file_diff_gutter_async(root_path: &str, rel_path: &str) -> FileDiffGutterResult {
    let my_gen = DIFF_GUTTER_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let norm_rel = rel_path.replace('\\', "/");
    let full = Path::new(root_path).join(&norm_rel);
    let abs_key = full.to_string_lossy().to_string();
    let mtime_secs = tokio::fs::metadata(&full)
        .await
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);

    if let Ok(mut guard) = diff_gutter_cache().lock() {
        if let Some(pos) = guard
            .iter()
            .position(|(k, mt, _)| k == &abs_key && *mt == mtime_secs)
        {
            let entry = guard.remove(pos);
            let res = entry.2.clone();
            guard.push(entry);
            return res;
        }
    }

    if DIFF_GUTTER_GEN.load(Ordering::SeqCst) != my_gen {
        return FileDiffGutterResult {
            added: Vec::new(),
            modified: Vec::new(),
            is_untracked: false,
        };
    }

    let root = Path::new(root_path);
    let status_out = run_git_with_semaphore(
        root,
        &["status", "--porcelain", "--", &norm_rel],
        Duration::from_secs(4),
    )
    .await
    .unwrap_or_default();
    if status_out.lines().any(|l| l.starts_with("??")) {
        let res = FileDiffGutterResult {
            added: Vec::new(),
            modified: Vec::new(),
            is_untracked: true,
        };
        if let Ok(mut guard) = diff_gutter_cache().lock() {
            guard.retain(|(k, _, _)| k != &abs_key);
            if guard.len() >= MAX_DIFF_GUTTER_CACHE {
                guard.remove(0);
            }
            guard.push((abs_key, mtime_secs, res.clone()));
        }
        return res;
    }

    if DIFF_GUTTER_GEN.load(Ordering::SeqCst) != my_gen {
        return FileDiffGutterResult {
            added: Vec::new(),
            modified: Vec::new(),
            is_untracked: false,
        };
    }

    let diff_out = run_git_with_semaphore(
        root,
        &["diff", "-U0", "HEAD", "--", &norm_rel],
        Duration::from_secs(4),
    )
    .await
    .unwrap_or_default();
    let mut added = Vec::new();
    let mut modified = Vec::new();
    for line in diff_out.lines() {
        let line = line.trim_end_matches('\r');
        if !line.starts_with("@@ ") {
            continue;
        }
        let Some(plus_idx) = line.find('+') else {
            continue;
        };
        let minus_part = &line[3..plus_idx].trim();
        let rest = &line[plus_idx + 1..];
        let new_part = rest.split_whitespace().next().unwrap_or("");

        let old_count: u32 = minus_part
            .trim_start_matches('-')
            .split(',')
            .nth(1)
            .and_then(|s| s.parse().ok())
            .unwrap_or(1);
        let mut new_parts = new_part.split(',');
        let Some(new_start) = new_parts.next().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        let new_count: u32 = new_parts
            .next()
            .and_then(|s| s.parse().ok())
            .unwrap_or(1);
        if new_count == 0 || new_start == 0 {
            continue;
        }
        let new_end = new_start + new_count - 1;
        if old_count == 0 {
            added.push((new_start, new_end));
        } else {
            modified.push((new_start, new_end));
        }
    }
    let res = FileDiffGutterResult {
        added,
        modified,
        is_untracked: false,
    };
    if let Ok(mut guard) = diff_gutter_cache().lock() {
        guard.retain(|(k, _, _)| k != &abs_key);
        if guard.len() >= MAX_DIFF_GUTTER_CACHE {
            guard.remove(0);
        }
        guard.push((abs_key, mtime_secs, res.clone()));
    }
    res
}
