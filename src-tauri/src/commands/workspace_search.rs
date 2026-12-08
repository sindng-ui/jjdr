use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;

use crate::commands::files::looks_binary;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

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

fn unquote_git_path(raw: &str) -> String {
    let trimmed = raw.trim();
    let unquoted = if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    };
    unquoted.replace('\\', "/")
}

pub(crate) fn parse_git_grep_line(line_str: &str) -> Option<(String, u32, u16, &str)> {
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
    Some((unquote_git_path(&line_str[..first_colon]), line_no, col, content))
}

pub(crate) fn clean_windows_root_path(raw: &str) -> String {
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

pub(crate) fn uses_pcre_syntax(query: &str) -> bool {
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
        || WORKSPACE_SEARCH_GEN.load(Ordering::SeqCst) != my_gen
    {
        return matches.len() >= max_matches;
    }

    let mut cmd = std::process::Command::new("git");
    cmd.current_dir(root);
    cmd.args([
        "-c",
        "core.quotepath=false",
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
            || WORKSPACE_SEARCH_GEN.load(Ordering::SeqCst) != my_gen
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

#[allow(clippy::too_many_arguments)]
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

    if WORKSPACE_SEARCH_GEN.load(Ordering::SeqCst) != my_gen {
        return Some((Vec::new(), false));
    }
    // POSIX ERE (`git grep -E`) treats `\d`, `\w`, `\s`, `(?...)` as literals rather than PCRE classes,
    // and Windows `git grep -i` can miss non-ASCII case folding; route to Rust `regex::Regex` scanner.
    if (use_regex && uses_pcre_syntax(query)) || (!case_sensitive && !query.is_ascii()) {
        return None;
    }

    let mut cmd = tokio::process::Command::new("git");
    cmd.current_dir(root);
    cmd.args([
        "-c",
        "core.quotepath=false",
        "-c",
        "grep.heading=false",
        "-c",
        "grep.break=false",
        "-c",
        "grep.patternType=default",
        "grep",
        "--no-heading",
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
        if WORKSPACE_SEARCH_GEN.load(Ordering::SeqCst) != my_gen {
            cancelled = true;
            let _ = child.kill().await;
            break;
        }
        buf.clear();
        tokio::select! {
            biased;
            _ = cancel_rx.changed() => {
                if WORKSPACE_SEARCH_GEN.load(Ordering::SeqCst) != my_gen {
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
        if WORKSPACE_SEARCH_GEN.load(Ordering::SeqCst) != my_gen {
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

/// Fast workspace-wide text / regex search (Ctrl+Shift+F).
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
    cancel_tx.send_if_modified(|cur| {
        if my_gen > *cur {
            *cur = my_gen;
            true
        } else {
            false
        }
    });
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
            let files = crate::store::file_matcher::scan_directory_files(&trimmed_root)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_git_grep_lines_with_colons_and_quotes() {
        let parsed = parse_git_grep_line(r#"src\App.tsx:42:10:  const x = "a:b";"#).unwrap();
        assert_eq!(parsed.0, "src/App.tsx");
        assert_eq!(parsed.1, 42);
        assert_eq!(parsed.2, 9);
        assert_eq!(parsed.3, r#"  const x = "a:b";"#);

        let quoted = parse_git_grep_line(r#""docs/한글.md":7:1:테스트"#).unwrap();
        assert_eq!(quoted.0, "docs/한글.md");
        assert_eq!(quoted.1, 7);
        assert_eq!(quoted.2, 0);
        assert_eq!(quoted.3, "테스트");
    }

    #[test]
    fn detects_pcre_and_cleans_windows_prefix() {
        assert!(uses_pcre_syntax(r"\d{2,4}"));
        assert!(uses_pcre_syntax(r"(?:foo|bar)"));
        assert!(!uses_pcre_syntax("WorkspaceSearchModal"));

        #[cfg(windows)]
        assert_eq!(
            clean_windows_root_path(r"\\?\C:\repo\jjdr"),
            r"C:\repo\jjdr"
        );
    }

    #[tokio::test]
    async fn search_workspace_text_finds_plain_word_and_pcre_matches_in_temp_dir() {
        let unique = format!(
            "jjdr_ws_search_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let dir = std::env::temp_dir().join(unique);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(
            dir.join("src/sample.ts"),
            "export const AlphaToken = 1234;\nexport const alpha_other = '한글테스트';\n",
        )
        .unwrap();

        let root = dir.to_string_lossy().to_string();

        let plain = search_workspace_text(
            root.clone(),
            "alphatoken".into(),
            Some(false),
            Some(false),
            Some(false),
            Some(50),
        )
        .await
        .unwrap();
        assert!(plain.regex_error.is_none());
        assert_eq!(plain.matches.len(), 1);
        assert_eq!(plain.matches[0].line, 1);

        let word = search_workspace_text(
            root.clone(),
            "alpha".into(),
            Some(false),
            Some(false),
            Some(true),
            Some(50),
        )
        .await
        .unwrap();
        assert!(word.matches.is_empty());

        let pcre = search_workspace_text(
            root.clone(),
            r"\d{4}".into(),
            Some(true),
            Some(false),
            Some(false),
            Some(50),
        )
        .await
        .unwrap();
        assert_eq!(pcre.matches.len(), 1);
        assert_eq!(pcre.matches[0].line, 1);

        let korean = search_workspace_text(
            root,
            "한글테스트".into(),
            Some(false),
            Some(false),
            Some(false),
            Some(50),
        )
        .await
        .unwrap();
        assert_eq!(korean.matches.len(), 1);
        assert_eq!(korean.matches[0].line, 2);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
