use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeInfo {
    pub path: String,
    pub head: String,
    pub branch: String,
    pub is_main: bool,
    pub is_bare: bool,
    pub is_detached: bool,
    pub is_merged: bool,
    pub dirty_count: usize,
    pub added_lines: usize,
    pub deleted_lines: usize,
    pub changed_files: Vec<String>,
    pub overlap_files: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rebase_branch: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffDetail {
    pub worktree_path: String,
    pub branch: String,
    pub stat_summary: String,
    pub diff_text: String,
    pub changed_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RepoInspectInfo {
    pub canonical_path: String,
    pub suggested_name: String,
    pub current_branch: String,
    pub default_branch: String,
    pub branches: Vec<String>,
    pub detected_env_files: Vec<String>,
    pub suggested_verify_commands: Vec<String>,
    pub suggested_setup_commands: Vec<String>,
}

pub fn build_git_command(cwd: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never");
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

use super::process_tree::{run_command_with_tree_timeout, summarize_git_subcommand};

pub async fn run_git_with_timeout(
    cwd: &Path,
    args: &[&str],
    timeout: std::time::Duration,
) -> Result<String, String> {
    let mut cmd = build_git_command(cwd);
    cmd.args(args);
    let label = summarize_git_subcommand(args);
    let output = run_command_with_tree_timeout(&mut cmd, timeout, &label).await?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        return Err(if !stderr.is_empty() { stderr } else { stdout });
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

/// Run a boolean probe git command (such as `git show-ref --verify --quiet`), distinguishing:
/// - `Ok(true)`: exit code 0 (ref exists)
/// - `Ok(false)`: exit code 1 (ref does not exist)
/// - `Err(msg)`: timeout, spawn failure, or unexpected exit code (>= 2)
pub async fn run_git_status_with_timeout(
    cwd: &Path,
    args: &[&str],
    timeout: std::time::Duration,
) -> Result<bool, String> {
    let mut cmd = build_git_command(cwd);
    cmd.args(args);
    let label = summarize_git_subcommand(args);
    let output = run_command_with_tree_timeout(&mut cmd, timeout, &label).await?;

    match output.status.code() {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        other => {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let detail = if !stderr.is_empty() { stderr } else { stdout };
            if detail.is_empty() {
                Err(format!("{} exited with unexpected status {:?}", label, other))
            } else {
                Err(detail)
            }
        }
    }
}

pub async fn run_git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    run_git_with_timeout(cwd, args, std::time::Duration::from_secs(20)).await
}

/// Run `git` under the shared global `git_inspect_semaphore()` (`Semaphore(4)`) with timeout + process-tree cleanup.
pub async fn run_git_with_semaphore(
    cwd: &Path,
    args: &[&str],
    timeout: std::time::Duration,
) -> Result<String, String> {
    let sem = crate::git::worktree::git_inspect_semaphore();
    let _permit = sem
        .acquire_owned()
        .await
        .map_err(|_| "git semaphore closed".to_string())?;
    run_git_with_timeout(cwd, args, timeout).await
}

/// Normalize path separators for consistent Windows/Unix comparison.
pub fn normalize_path(path: &str) -> String {
    let cleaned = path.replace('\\', "/");
    let trimmed = cleaned.trim_end_matches('/');
    #[cfg(windows)]
    {
        trimmed.to_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

pub async fn validate_git_repo(repo_path: &str) -> Result<String, String> {
    let path = Path::new(repo_path);
    if !path.exists() {
        return Err(format!("Path does not exist: {}", repo_path));
    }
    let root = run_git(path, &["rev-parse", "--show-toplevel"]).await?;
    Ok(root.trim().to_string())
}

pub async fn detect_current_branch(repo_path: &Path) -> String {
    run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .await
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "HEAD".to_string())
}

pub async fn list_local_branches(repo_path: &Path) -> Vec<String> {
    run_git(
        repo_path,
        &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
    )
    .await
    .map(|out| {
        out.lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect()
    })
    .unwrap_or_default()
}

pub async fn detect_default_branch(repo_path: &Path) -> String {
    if let Ok(sym) =
        run_git(repo_path, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).await
    {
        let trimmed = sym.trim();
        if let Some(name) = trimmed.strip_prefix("origin/") {
            return name.to_string();
        }
    }
    for candidate in ["main", "master"] {
        if run_git(repo_path, &["rev-parse", "--verify", candidate])
            .await
            .is_ok()
        {
            return candidate.to_string();
        }
    }
    run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .await
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "main".to_string())
}

pub async fn inspect_git_repo(repo_path: &str) -> Result<RepoInspectInfo, String> {
    let canonical = validate_git_repo(repo_path).await?;
    let root = PathBuf::from(&canonical);

    let suggested_name = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("project")
        .to_string();

    let (current_branch, default_branch, branches) = tokio::join!(
        detect_current_branch(&root),
        detect_default_branch(&root),
        list_local_branches(&root)
    );

    let env_candidates = [
        ".env",
        ".env.local",
        ".env.development",
        ".env.development.local",
        ".env.test",
    ];
    let mut detected_env_files = Vec::new();
    for rel in env_candidates {
        if root.join(rel).is_file() {
            detected_env_files.push(rel.to_string());
        }
    }

    let mut suggested_verify_commands = Vec::new();
    let mut suggested_setup_commands = Vec::new();

    if root.join("package.json").is_file() {
        if root.join("pnpm-lock.yaml").is_file() {
            suggested_setup_commands.push("pnpm install".into());
            suggested_verify_commands.push("pnpm test".into());
            suggested_verify_commands.push("pnpm build".into());
        } else if root.join("bun.lockb").is_file() || root.join("bun.lock").is_file() {
            suggested_setup_commands.push("bun install".into());
            suggested_verify_commands.push("bun test".into());
            suggested_verify_commands.push("bun run build".into());
        } else if root.join("yarn.lock").is_file() {
            suggested_setup_commands.push("yarn install".into());
            suggested_verify_commands.push("yarn test".into());
            suggested_verify_commands.push("yarn build".into());
        } else {
            suggested_setup_commands.push("npm ci".into());
            suggested_setup_commands.push("npm install".into());
            suggested_verify_commands.push("npm test".into());
            suggested_verify_commands.push("npm run build".into());
        }
    }
    if root.join("Cargo.toml").is_file() || root.join("src-tauri/Cargo.toml").is_file() {
        suggested_verify_commands.push("cargo test".into());
        suggested_verify_commands.push("cargo check".into());
    }
    if root.join("pyproject.toml").is_file() || root.join("requirements.txt").is_file() {
        suggested_setup_commands.push("uv sync".into());
        suggested_verify_commands.push("pytest".into());
    }
    if root.join("go.mod").is_file() {
        suggested_verify_commands.push("go test ./...".into());
    }

    Ok(RepoInspectInfo {
        canonical_path: canonical,
        suggested_name,
        current_branch,
        default_branch,
        branches,
        detected_env_files,
        suggested_verify_commands,
        suggested_setup_commands,
    })
}

pub async fn inspect_worktree_changes(
    wt_path: &Path,
    default_branch: &str,
    is_main: bool,
) -> (usize, usize, usize, Vec<String>) {
    if !tokio::fs::try_exists(wt_path).await.unwrap_or(false) {
        return (0, 0, 0, Vec::new());
    }

    let mut changed_set = HashSet::<String>::new();
    let mut dirty_count = 0usize;

    if let Ok(status_out) = run_git(wt_path, &["--no-optional-locks", "status", "--porcelain"]).await {
        for line in status_out.lines() {
            if line.len() > 3 {
                dirty_count += 1;
                let path_part = line[3..].trim();
                let final_path = path_part
                    .rsplit_once(" -> ")
                    .map(|(_, r)| r)
                    .unwrap_or(path_part)
                    .trim_matches('"');
                changed_set.insert(final_path.to_string());
            }
        }
    }

    let (mut added, mut deleted) = if dirty_count > 0 {
        parse_numstat(
            &run_git(wt_path, &["--no-optional-locks", "diff", "--numstat", "HEAD"])
                .await
                .unwrap_or_default(),
            &mut changed_set,
        )
    } else {
        (0, 0)
    };

    if !is_main {
        let range = format!("{}...HEAD", default_branch);
        if let Ok(branch_numstat) =
            run_git(wt_path, &["--no-optional-locks", "diff", "--numstat", &range]).await
        {
            let (b_add, b_del) = parse_numstat(&branch_numstat, &mut changed_set);
            if added == 0 && deleted == 0 {
                added = b_add;
                deleted = b_del;
            }
        }
    }

    let mut files: Vec<String> = changed_set.into_iter().collect();
    files.sort();
    (dirty_count, added, deleted, files)
}

fn parse_numstat(output: &str, files_out: &mut HashSet<String>) -> (usize, usize) {
    let mut added = 0usize;
    let mut deleted = 0usize;
    for line in output.lines() {
        let mut parts = line.split('\t');
        let a = parts.next().unwrap_or("0").parse::<usize>().unwrap_or(0);
        let d = parts.next().unwrap_or("0").parse::<usize>().unwrap_or(0);
        if let Some(file) = parts.next() {
            let trimmed = file.trim();
            if !trimmed.is_empty() {
                files_out.insert(trimmed.to_string());
            }
        }
        added += a;
        deleted += d;
    }
    (added, deleted)
}

const MAX_DIFF_BYTES: usize = 256 * 1024;

/// Truncates a byte slice at `max_bytes` without splitting a multi-byte UTF-8 character.
fn truncate_utf8_bytes(bytes: &[u8], max_bytes: usize) -> String {
    if bytes.len() <= max_bytes {
        return String::from_utf8_lossy(bytes).to_string();
    }
    if max_bytes == 0 {
        return String::new();
    }
    let mut end = max_bytes;
    if bytes[max_bytes - 1] >= 0x80 {
        let mut lead = max_bytes - 1;
        let mut steps = 0;
        while lead > 0 && (bytes[lead] & 0xC0) == 0x80 && steps < 3 {
            lead -= 1;
            steps += 1;
        }
        let b = bytes[lead];
        if b >= 0xC0 {
            let char_len = if b >= 0xF0 {
                4
            } else if b >= 0xE0 {
                3
            } else {
                2
            };
            if lead + char_len > max_bytes {
                end = lead;
            }
        }
    }
    String::from_utf8_lossy(&bytes[..end]).to_string()
}

/// Stream-caps `git` stdout at `max_bytes` so huge diffs never spike RAM, and terminates early when exceeded.
async fn run_git_capped(cwd: &Path, args: &[&str], max_bytes: usize) -> Result<(String, bool), String> {
    let mut child = build_git_command(cwd)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Failed to spawn git: {}", e))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Missing git stdout".to_string())?;
    let mut stderr = child.stderr.take();

    let mut buf = Vec::with_capacity(max_bytes.min(64 * 1024));
    let mut limited = stdout.take((max_bytes + 1) as u64);
    let read_res = limited.read_to_end(&mut buf).await;

    if let Err(err) = read_res {
        let _ = child.kill().await;
        let _ = child.wait().await;
        return Err(format!("Failed reading git stdout: {}", err));
    }

    if buf.len() > max_bytes {
        let _ = child.kill().await;
        let _ = child.wait().await;
        return Ok((truncate_utf8_bytes(&buf, max_bytes), true));
    }

    let mut err_buf = Vec::new();
    if let Some(ref mut s_err) = stderr {
        let _ = s_err.take(16 * 1024).read_to_end(&mut err_buf).await;
    }
    let status = child
        .wait()
        .await
        .map_err(|e| format!("Failed waiting for git: {}", e))?;
    if !status.success() {
        let stderr_str = String::from_utf8_lossy(&err_buf).trim().to_string();
        let stdout_str = String::from_utf8_lossy(&buf).trim().to_string();
        return Err(if !stderr_str.is_empty() { stderr_str } else { stdout_str });
    }

    Ok((String::from_utf8_lossy(&buf).to_string(), false))
}

pub async fn get_worktree_diff(
    worktree_path: &str,
    default_branch: &str,
) -> Result<DiffDetail, String> {
    let wt = PathBuf::from(worktree_path);
    let branch = run_git(&wt, &["rev-parse", "--abbrev-ref", "HEAD"])
        .await
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

    let stat = run_git(&wt, &["--no-optional-locks", "diff", "--shortstat", "HEAD"])
        .await
        .unwrap_or_default()
        .trim()
        .to_string();

    let (mut diff_text, mut truncated) =
        run_git_capped(&wt, &["--no-optional-locks", "diff", "HEAD"], MAX_DIFF_BYTES)
            .await
            .unwrap_or_default();
    if diff_text.trim().is_empty() && !truncated && !branch.is_empty() && branch != default_branch {
        let range = format!("{}...HEAD", default_branch);
        (diff_text, truncated) =
            run_git_capped(&wt, &["--no-optional-locks", "diff", &range], MAX_DIFF_BYTES)
                .await
                .unwrap_or_default();
    }

    if truncated {
        diff_text.push_str("\n\n... [Diff truncated at 256 KB for performance] ...");
    }

    let (_, _, _, changed_files) = inspect_worktree_changes(&wt, default_branch, false).await;

    Ok(DiffDetail {
        worktree_path: worktree_path.to_string(),
        branch,
        stat_summary: if stat.is_empty() {
            format!("{} files changed", changed_files.len())
        } else {
            stat
        },
        diff_text,
        changed_files,
    })
}

#[cfg(test)]
mod tests {
    use super::truncate_utf8_bytes;

    #[test]
    fn truncate_utf8_bytes_never_splits_multibyte_korean_char() {
        // "가나다" is 9 bytes (3 bytes each)
        let sample = "가나다라마바사".as_bytes();
        let cut_mid = truncate_utf8_bytes(sample, 4);
        assert_eq!(cut_mid, "가");
        let cut_mid2 = truncate_utf8_bytes(sample, 5);
        assert_eq!(cut_mid2, "가");
        let cut_exact = truncate_utf8_bytes(sample, 6);
        assert_eq!(cut_exact, "가나");
    }
}
