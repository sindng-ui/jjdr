use std::path::PathBuf;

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

pub(crate) fn looks_binary(bytes: &[u8]) -> bool {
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
