use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::Serialize;
use tauri::State;
use tokio::io::AsyncReadExt;

use crate::store::file_index::FileSearchResult;
use crate::AppState;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const MAX_READ_BYTES: u64 = 2 * 1024 * 1024; // 2 MB cap for instant viewer load

#[derive(Debug, Clone, Serialize)]
pub struct TextFileContent {
    pub path: String,
    pub content: String,
    pub size_bytes: u64,
    pub truncated: bool,
    pub is_binary: bool,
}

/// Quietly warm the shared project base + optional worktree delta index in background.
/// Only invoked for projects the user has actually focused.
#[tauri::command]
pub async fn warm_project_file_index(
    state: State<'_, AppState>,
    project_id: String,
    worktree_path: Option<String>,
) -> Result<(), String> {
    let projects = state.store.list_projects().await;
    if let Some(proj) = projects.into_iter().find(|p| p.id == project_id) {
        state
            .file_index
            .warm_background(proj.id, proj.repo_path, worktree_path);
    }
    Ok(())
}

/// Fuzzy-search files within a project/worktree natively in Rust using shared Base + Delta cache.
/// Returns only top `limit` matches so WebView stays featherweight.
#[tauri::command]
pub async fn search_project_files(
    state: State<'_, AppState>,
    project_id: String,
    worktree_path: Option<String>,
    query: String,
    limit: Option<usize>,
    use_regex: Option<bool>,
) -> Result<FileSearchResult, String> {
    let projects = state.store.list_projects().await;
    let proj = projects
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| "Project not found".to_string())?;

    state
        .file_index
        .search(
            &proj.id,
            &proj.repo_path,
            worktree_path.as_deref(),
            &query,
            limit.unwrap_or(80),
            use_regex.unwrap_or(false),
        )
        .await
}

fn looks_binary(bytes: &[u8]) -> bool {
    let probe = &bytes[..bytes.len().min(8192)];
    probe.contains(&0u8)
}

#[tauri::command]
pub async fn read_text_file(path: String) -> Result<TextFileContent, String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("File path cannot be empty".into());
    }
    let meta = tokio::fs::metadata(&trimmed)
        .await
        .map_err(|e| format!("Cannot read file metadata: {}", e))?;
    if !meta.is_file() {
        return Err("Target path is not a file".into());
    }
    let size_bytes = meta.len();
    let file = tokio::fs::File::open(&trimmed)
        .await
        .map_err(|e| format!("Failed to open file: {}", e))?;
    let cap = size_bytes.min(MAX_READ_BYTES + 1) as usize;
    let mut buf = Vec::with_capacity(cap);
    file.take(MAX_READ_BYTES + 1)
        .read_to_end(&mut buf)
        .await
        .map_err(|e| format!("Failed to read file: {}", e))?;

    let truncated = size_bytes > MAX_READ_BYTES || (buf.len() as u64) > MAX_READ_BYTES;
    let slice = if (buf.len() as u64) > MAX_READ_BYTES {
        &buf[..MAX_READ_BYTES as usize]
    } else {
        &buf[..]
    };

    if looks_binary(slice) {
        return Ok(TextFileContent {
            path: trimmed,
            content: String::new(),
            size_bytes,
            truncated,
            is_binary: true,
        });
    }

    let content = if !truncated {
        String::from_utf8(buf)
            .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned())
    } else {
        String::from_utf8_lossy(slice).into_owned()
    };

    Ok(TextFileContent {
        path: trimmed,
        content,
        size_bytes,
        truncated,
        is_binary: false,
    })
}

fn image_mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

fn decode_basic_uri_percent(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(val) = u8::from_str_radix(hex, 16) {
                out.push(val);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// Safely resolve a local relative image referenced in Markdown and return a `data:` URL.
/// Rejects remote/script schemes and restricts extensions and file size (8 MB cap).
#[tauri::command]
pub async fn read_local_image_data_url(
    base_file_path: String,
    src: String,
    root_path: Option<String>,
) -> Result<String, String> {
    const MAX_IMG_BYTES: u64 = 8 * 1024 * 1024;
    let raw_trimmed = src.trim();
    if raw_trimmed.is_empty() {
        return Err("Image source is empty".into());
    }
    let lower = raw_trimmed.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("blob:")
        || lower.starts_with("javascript:")
        || lower.starts_with("vbscript:")
    {
        return Err("Non-local image scheme rejected".into());
    }

    let without_frag = raw_trimmed
        .split('#')
        .next()
        .unwrap_or(raw_trimmed)
        .split('?')
        .next()
        .unwrap_or(raw_trimmed);
    let decoded = decode_basic_uri_percent(without_frag).replace('\\', "/");
    let rel = decoded.trim();
    if rel.is_empty() {
        return Err("Image path is empty".into());
    }

    let base_dir = std::path::Path::new(base_file_path.trim())
        .parent()
        .ok_or_else(|| "Cannot determine parent directory of markdown file".to_string())?;

    let mut candidate = if rel.starts_with('/') {
        if let Some(root) = root_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            std::path::Path::new(root).join(rel.trim_start_matches('/'))
        } else {
            base_dir.join(rel.trim_start_matches('/'))
        }
    } else {
        base_dir.join(rel)
    };

    if !candidate.is_file() && rel.starts_with('/') {
        candidate = base_dir.join(rel.trim_start_matches('/'));
    }

    let ext = candidate
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    let mime = image_mime_for_ext(ext)
        .ok_or_else(|| format!("Unsupported image extension: .{}", ext))?;

    let meta = tokio::fs::metadata(&candidate)
        .await
        .map_err(|e| format!("Image not found: {}", e))?;
    if !meta.is_file() || meta.len() > MAX_IMG_BYTES {
        return Err("Image is missing or exceeds 8MB limit".into());
    }

    let bytes = tokio::fs::read(&candidate)
        .await
        .map_err(|e| format!("Failed to read image: {}", e))?;
    Ok(format!("data:{};base64,{}", mime, BASE64.encode(&bytes)))
}

#[tauri::command]
pub async fn open_with_default_app(path: String) -> Result<(), String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("File path cannot be empty".into());
    }
    tokio::task::spawn_blocking(move || {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let win_path = trimmed.replace('/', "\\");
            std::process::Command::new("cmd")
                .args(["/C", "start", "", &win_path])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Failed to open with default app: {}", e))?;
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .arg(&trimmed)
                .spawn()
                .map_err(|e| format!("Failed to open file: {}", e))?;
            return Ok(());
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open")
                .arg(&trimmed)
                .spawn()
                .map_err(|e| format!("Failed to open file: {}", e))?;
            return Ok(());
        }
    })
    .await
    .map_err(|e| format!("Open default app task failed: {}", e))?
}

#[tauri::command]
pub async fn open_in_vscode(path: String, line: Option<u32>) -> Result<(), String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("File path cannot be empty".into());
    }
    let line_target = line.filter(|&l| l > 0);
    tokio::task::spawn_blocking(move || {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let win_path = trimmed.replace('/', "\\");
            let goto_arg = line_target.map(|l| format!("{}:{}", win_path, l));

            let direct = if let Some(ref goto) = goto_arg {
                std::process::Command::new("cmd")
                    .args(["/C", "code", "-g", goto])
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
            } else {
                std::process::Command::new("cmd")
                    .args(["/C", "code", &win_path])
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
            };
            if direct.is_ok() {
                return Ok(());
            }

            let mut candidates: Vec<PathBuf> = Vec::new();
            if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
                candidates.push(
                    PathBuf::from(local_app)
                        .join("Programs")
                        .join("Microsoft VS Code")
                        .join("bin")
                        .join("code.cmd"),
                );
            }
            if let Ok(prog_files) = std::env::var("ProgramFiles") {
                candidates.push(
                    PathBuf::from(prog_files)
                        .join("Microsoft VS Code")
                        .join("bin")
                        .join("code.cmd"),
                );
            }
            for bin in candidates {
                if bin.is_file() {
                    let mut cmd = std::process::Command::new(&bin);
                    if let Some(ref goto) = goto_arg {
                        cmd.args(["-g", goto]);
                    } else {
                        cmd.arg(&win_path);
                    }
                    cmd.creation_flags(CREATE_NO_WINDOW)
                        .spawn()
                        .map_err(|e| format!("Failed to launch VS Code: {}", e))?;
                    return Ok(());
                }
            }
            return Err("VS Code(`code`)를 찾을 수 없습니다. PATH를 확인해주세요.".into());
        }
        #[cfg(not(windows))]
        {
            let mut cmd = std::process::Command::new("code");
            if let Some(l) = line_target {
                cmd.args(["-g", &format!("{}:{}", trimmed, l)]);
            } else {
                cmd.arg(&trimmed);
            }
            cmd.spawn()
                .map_err(|e| format!("Failed to launch VS Code: {}", e))?;
            Ok(())
        }
    })
    .await
    .map_err(|e| format!("VS Code launcher task failed: {}", e))?
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkspaceTextMatch {
    pub relative_path: String,
    pub line: u32,
    pub col: u16,
    pub line_text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkspaceTextSearchResult {
    pub root_path: String,
    pub matches: Vec<WorkspaceTextMatch>,
    pub truncated: bool,
    pub elapsed_ms: u64,
    pub regex_error: Option<String>,
}

const MAX_WORKSPACE_SEARCH_MATCHES: usize = 400;
const MAX_MATCHES_PER_FILE: usize = 40;
const MAX_LINE_PREVIEW_CHARS: usize = 220;
const MAX_UNTRACKED_SCAN_FILES: usize = 200;

/// Monotonic search generation token: whenever a newer Ctrl+Shift+F query arrives,
/// any still-running older `git grep` child process is killed immediately via watch notification.
static WORKSPACE_SEARCH_GEN: AtomicU64 = AtomicU64::new(0);
static WORKSPACE_SEARCH_CANCEL: std::sync::OnceLock<tokio::sync::watch::Sender<u64>> =
    std::sync::OnceLock::new();

fn workspace_search_cancel_tx() -> &'static tokio::sync::watch::Sender<u64> {
    WORKSPACE_SEARCH_CANCEL.get_or_init(|| {
        let (tx, _rx) = tokio::sync::watch::channel(0u64);
        tx
    })
}

fn truncate_preview_line(raw: &str) -> String {
    let trimmed = raw.trim_end_matches(['\r', '\n']);
    if trimmed.chars().count() <= MAX_LINE_PREVIEW_CHARS {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(MAX_LINE_PREVIEW_CHARS).collect();
    out.push('…');
    out
}

fn parse_git_grep_line(line_str: &str) -> Option<(String, u32, u16, &str)> {
    // Format with `--column`: relative/path:line:col:content
    let first_colon = line_str.find(':')?;
    let rest1 = &line_str[first_colon + 1..];
    let second_colon = rest1.find(':')?;
    let line_no = rest1[..second_colon].parse::<u32>().ok()?;
    let rest2 = &rest1[second_colon + 1..];
    let (col, content) = if let Some(third_colon) = rest2.find(':') {
        if let Ok(col_1based) = rest2[..third_colon].parse::<u32>() {
            (
                col_1based.saturating_sub(1).min(u16::MAX as u32) as u16,
                &rest2[third_colon + 1..],
            )
        } else {
            (0, rest2)
        }
    } else {
        (0, rest2)
    };
    Some((line_str[..first_colon].replace('\\', "/"), line_no, col, content))
}

fn clean_windows_root_path(raw: &str) -> String {
    let trimmed = raw.trim();
    #[cfg(windows)]
    {
        if let Some(rest) = trimmed.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{}", rest);
        }
        if let Some(rest) = trimmed.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
    }
    trimmed.to_string()
}

fn uses_pcre_syntax(query: &str) -> bool {
    ["\\d", "\\D", "\\w", "\\W", "\\s", "\\S", "(?"]
        .iter()
        .any(|tok| query.contains(tok))
}

fn scan_untracked_files_for_search(
    root: &str,
    re: &regex::Regex,
    matches: &mut Vec<WorkspaceTextMatch>,
    max_matches: usize,
    my_gen: u64,
    started: std::time::Instant,
    timeout: std::time::Duration,
) -> bool {
    if matches.len() >= max_matches
        || started.elapsed() > timeout
        || WORKSPACE_SEARCH_GEN.load(Ordering::Relaxed) != my_gen
    {
        return matches.len() >= max_matches;
    }

    let mut cmd = std::process::Command::new("git");
    cmd.current_dir(root);
    cmd.args([
        "-c",
        "core.quotepath=false",
        "-C",
        root,
        "ls-files",
        "--others",
        "--exclude-standard",
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let Ok(out) = cmd.output() else {
        return false;
    };
    if !out.status.success() {
        return false;
    }

    let root_path = std::path::Path::new(root);
    let mut truncated = false;
    for rel_raw in String::from_utf8_lossy(&out.stdout)
        .lines()
        .take(MAX_UNTRACKED_SCAN_FILES)
    {
        if started.elapsed() > timeout
            || WORKSPACE_SEARCH_GEN.load(Ordering::Relaxed) != my_gen
        {
            break;
        }
        if matches.len() >= max_matches {
            truncated = true;
            break;
        }
        let rel = rel_raw.trim_end_matches('\r').replace('\\', "/");
        if rel.is_empty() {
            continue;
        }
        let full = root_path.join(&rel);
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
            if let Some(m) = re.find(line) {
                let col = line[..m.start()].chars().count().min(u16::MAX as usize) as u16;
                matches.push(WorkspaceTextMatch {
                    relative_path: rel.clone(),
                    line: (idx + 1) as u32,
                    col,
                    line_text: truncate_preview_line(line),
                });
                per_file += 1;
                if matches.len() >= max_matches {
                    truncated = true;
                    break;
                }
                if per_file >= MAX_MATCHES_PER_FILE {
                    break;
                }
            }
        }
    }
    truncated
}

async fn run_git_grep_search(
    root: &str,
    query: &str,
    use_regex: bool,
    case_sensitive: bool,
    whole_word: bool,
    max_matches: usize,
    re: &regex::Regex,
    my_gen: u64,
    mut cancel_rx: tokio::sync::watch::Receiver<u64>,
) -> Option<(Vec<WorkspaceTextMatch>, bool)> {
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, BufReader};

    if *cancel_rx.borrow() != my_gen || WORKSPACE_SEARCH_GEN.load(Ordering::Relaxed) != my_gen {
        return Some((Vec::new(), false));
    }
    // POSIX ERE (`git grep -E`) treats `\d`, `\w`, `\s`, `(?...)` as literals rather than PCRE classes;
    // route those queries to the Rust `regex::Regex` scanner so regex searches match accurately.
    if use_regex && uses_pcre_syntax(query) {
        return None;
    }

    let mut cmd = tokio::process::Command::new("git");
    cmd.current_dir(root);
    cmd.args([
        "-c",
        "core.quotepath=false",
        "-C",
        root,
        "grep",
        "--threads=4",
        "-n",
        "--column",
        "-I",
        "--no-color",
        "--max-count",
        &MAX_MATCHES_PER_FILE.to_string(),
    ]);
    if use_regex {
        cmd.arg("-E");
    } else {
        cmd.arg("-F");
    }
    if !case_sensitive {
        cmd.arg("-i");
    }
    if whole_word {
        cmd.arg("-w");
    }
    cmd.arg("-e").arg(query);
    cmd.stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().ok()?;
    let stdout = child.stdout.take()?;
    let mut reader = BufReader::new(stdout);
    let mut matches = Vec::with_capacity(max_matches.min(128));
    let mut truncated = false;
    let mut cancelled = false;
    let started = std::time::Instant::now();
    let timeout = std::time::Duration::from_secs(6);
    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(deadline);
    let mut buf = Vec::with_capacity(512);

    loop {
        if WORKSPACE_SEARCH_GEN.load(Ordering::Relaxed) != my_gen {
            cancelled = true;
            let _ = child.kill().await;
            break;
        }
        buf.clear();
        tokio::select! {
            biased;
            _ = cancel_rx.changed() => {
                if *cancel_rx.borrow() != my_gen {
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
            read_res = reader.read_until(b'\n', &mut buf) => {
                match read_res {
                    Ok(0) => break,
                    Ok(_) => {
                        let line_str = String::from_utf8_lossy(&buf);
                        let Some((rel_path, line_no, col, content)) = parse_git_grep_line(&line_str) else {
                            continue;
                        };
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
    // git grep exits 0 (matches), 1 (no matches), >1 (not a git repo or error)
    if let Some(st) = status {
        if !truncated && !matches!(st.code(), Some(0) | Some(1)) {
            return None;
        }
    }

    // Fast supplemental scan of untracked files only when tracked results did not fill cap
    if !truncated && matches.len() < max_matches {
        let root_owned = root.to_string();
        let re_clone = re.clone();
        let mut untracked_matches = Vec::new();
        let remaining = max_matches.saturating_sub(matches.len());
        let untracked_trunc = tokio::task::spawn_blocking(move || {
            scan_untracked_files_for_search(
                &root_owned,
                &re_clone,
                &mut untracked_matches,
                remaining,
                my_gen,
                started,
                timeout,
            );
            let hit_cap = untracked_matches.len() >= remaining;
            (untracked_matches, hit_cap)
        })
        .await
        .ok();
        if let Some((extra, extra_trunc)) = untracked_trunc {
            matches.extend(extra);
            if extra_trunc {
                truncated = true;
            }
        }
    }

    Some((matches, truncated))
}

fn run_fallback_text_search(
    root: &str,
    files: Vec<String>,
    re: &regex::Regex,
    max_matches: usize,
    my_gen: u64,
) -> (Vec<WorkspaceTextMatch>, bool) {
    use std::path::Path;
    use std::time::{Duration, Instant};

    let root_path = Path::new(root);
    let mut matches = Vec::with_capacity(max_matches.min(128));
    let mut truncated = false;
    let started = Instant::now();
    let timeout = Duration::from_secs(6);

    for rel in files {
        if WORKSPACE_SEARCH_GEN.load(Ordering::Relaxed) != my_gen {
            return (Vec::new(), false);
        }
        if started.elapsed() > timeout || matches.len() >= max_matches {
            truncated = true;
            break;
        }
        let full = root_path.join(&rel);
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
            if let Some(m) = re.find(line) {
                let col = line[..m.start()].chars().count().min(u16::MAX as usize) as u16;
                matches.push(WorkspaceTextMatch {
                    relative_path: rel.clone(),
                    line: (idx + 1) as u32,
                    col,
                    line_text: truncate_preview_line(line),
                });
                per_file += 1;
                if matches.len() >= max_matches {
                    truncated = true;
                    break;
                }
                if per_file >= MAX_MATCHES_PER_FILE {
                    break;
                }
            }
        }
    }

    (matches, truncated)
}

/// Fast workspace-wide text / regex search (Ctrl+Shift+F inside CodeViewerModal).
/// Uses native `git grep` (multithreaded, .gitignore-aware) with safe fallback and hard caps
/// so 20k+ file repos stay responsive without memory spikes.
#[tauri::command]
pub async fn search_workspace_text(
    root_path: String,
    query: String,
    use_regex: Option<bool>,
    case_sensitive: Option<bool>,
    whole_word: Option<bool>,
    max_results: Option<usize>,
) -> Result<WorkspaceTextSearchResult, String> {
    let trimmed_root = clean_windows_root_path(&root_path);
    if trimmed_root.is_empty() {
        return Err("Root path cannot be empty".into());
    }
    let q = query.trim().to_string();
    if q.is_empty() {
        return Ok(WorkspaceTextSearchResult {
            root_path: trimmed_root,
            matches: Vec::new(),
            truncated: false,
            elapsed_ms: 0,
            regex_error: None,
        });
    }

    let is_regex = use_regex.unwrap_or(false);
    let is_case = case_sensitive.unwrap_or(false);
    let is_word = whole_word.unwrap_or(false);
    let limit = max_results
        .unwrap_or(MAX_WORKSPACE_SEARCH_MATCHES)
        .clamp(1, MAX_WORKSPACE_SEARCH_MATCHES);

    let pattern = if is_regex {
        if is_word {
            format!(r"\b(?:{})\b", q)
        } else {
            q.clone()
        }
    } else {
        let escaped = regex::escape(&q);
        if is_word {
            format!(r"\b{}\b", escaped)
        } else {
            escaped
        }
    };

    let compiled = match regex::RegexBuilder::new(&pattern)
        .case_insensitive(!is_case)
        .size_limit(4 * 1024 * 1024)
        .build()
    {
        Ok(r) => r,
        Err(e) => {
            return Ok(WorkspaceTextSearchResult {
                root_path: trimmed_root,
                matches: Vec::new(),
                truncated: false,
                elapsed_ms: 0,
                regex_error: Some(e.to_string()),
            });
        }
    };

    let my_gen = WORKSPACE_SEARCH_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let cancel_tx = workspace_search_cancel_tx();
    let _ = cancel_tx.send(my_gen);
    let cancel_rx = cancel_tx.subscribe();
    let started = std::time::Instant::now();
    let git_res = run_git_grep_search(
        &trimmed_root,
        &q,
        is_regex,
        is_case,
        is_word,
        limit,
        &compiled,
        my_gen,
        cancel_rx,
    )
    .await;

    let (matches, truncated) = match git_res {
        Some(res) => res,
        None => {
            let files = crate::store::file_index::scan_directory_files(&trimmed_root)
                .await
                .unwrap_or_default();
            let root_fb = trimmed_root.clone();
            tokio::task::spawn_blocking(move || {
                run_fallback_text_search(&root_fb, files, &compiled, limit, my_gen)
            })
            .await
            .map_err(|e| format!("Workspace fallback search worker failed: {}", e))?
        }
    };

    Ok(WorkspaceTextSearchResult {
        root_path: trimmed_root,
        matches,
        truncated,
        elapsed_ms: started.elapsed().as_millis() as u64,
        regex_error: None,
    })
}
