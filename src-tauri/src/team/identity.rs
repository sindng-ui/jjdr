use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::team::types::normalize_github_id;
use tokio::process::Command;
use uuid::Uuid;

use crate::store::projects::ProjectConfig;
use crate::team::remotes::collect_all_project_repo_urls;

/// Load or create a stable per-PC UUID stored in `<config_dir>/device_id.txt`.
pub fn load_or_create_device_id(config_dir: &Path) -> String {
    let path = config_dir.join("device_id.txt");
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let trimmed = existing.trim();
        if trimmed.len() >= 8 && trimmed.len() <= 64 {
            return trimmed.to_string();
        }
    }
    let fresh = format!("pc-{}", Uuid::new_v4());
    let _ = std::fs::create_dir_all(config_dir);
    let _ = std::fs::write(&path, &fresh);
    fresh
}

/// Normalize a GitHub / corporate GHE host input (e.g. `https://github.sec.samsung.net/api/v3`,
/// `git@github.sec.samsung.net:org/repo.git`, `github.sec.samsung.net:2222`, or `127.0.0.1:8080`)
/// into a clean lowercase hostname (preserving ports only for `localhost` / `127.0.0.1` test servers).
pub fn normalize_github_host(raw: &str) -> Option<String> {
    let mut s = raw.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    if s.is_empty() {
        return None;
    }

    // Strip URL scheme (https://, http://, ssh://, git://)
    for scheme in ["https://", "http://", "ssh://", "git://"] {
        if s.len() > scheme.len() && s[..scheme.len()].eq_ignore_ascii_case(scheme) {
            s = &s[scheme.len()..];
            break;
        }
    }

    // Drop path / query / fragment
    let authority = s.split(&['/', '?', '#'][..]).next()?.trim();
    if authority.is_empty() {
        return None;
    }

    // Drop optional userinfo (e.g. git@github.sec.samsung.net)
    let host_and_port = authority.rsplit('@').next().unwrap_or(authority).trim();
    if host_and_port.is_empty() {
        return None;
    }

    let lowered = host_and_port.to_ascii_lowercase();

    // Preserve explicit port only for local mock servers (`127.0.0.1:PORT`, `localhost:PORT`).
    // For remote hosts, strip `:port` or SCP `:org/repo` suffix so `gh auth token --hostname`
    // and `https://<host>/api/v3` always receive the bare hostname.
    let cleaned = if let Some((h, rest)) = lowered.split_once(':') {
        let is_local = h == "127.0.0.1" || h == "localhost";
        if is_local && !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()) {
            lowered
        } else {
            h.to_string()
        }
    } else {
        lowered
    };

    if cleaned.is_empty() || cleaned.len() > 253 {
        return None;
    }

    let host_only = cleaned.split(':').next().unwrap_or(&cleaned);
    if host_only.is_empty()
        || (!host_only.contains('.') && host_only != "localhost")
        || !cleaned
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':'))
    {
        return None;
    }

    Some(cleaned)
}

/// Extract hostname (e.g. `github.sec.samsung.net`) from a normalized repo URL `host/org/repo`.
pub fn extract_host_from_normalized_repo(norm_repo: &str) -> Option<String> {
    let host = norm_repo.split('/').next()?.trim();
    normalize_github_host(host)
}

/// Parse top-level host entries from GitHub CLI `hosts.yml` (fast, zero-subprocess).
pub fn parse_gh_hosts_yml(content: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for line in content.lines() {
        if line.starts_with(' ') || line.starts_with('\t') {
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed == "---" {
            continue;
        }
        let Some((raw_key, _)) = trimmed.split_once(':') else {
            continue;
        };
        if let Some(host) = normalize_github_host(raw_key) {
            if seen.insert(host.clone()) {
                out.push(host);
            }
        }
    }

    out
}

/// Parse authenticated hostnames from `gh auth status` stdout/stderr output.
pub fn parse_gh_auth_status_hosts(output: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for line in output.lines() {
        let lower = line.to_ascii_lowercase();
        if lower.contains("failed to log in") || lower.contains("not logged") {
            continue;
        }
        if let Some(idx) = lower.find("logged in to ") {
            let after = &line[idx + "logged in to ".len()..];
            if let Some(raw_token) = after.split_whitespace().next() {
                let candidate = raw_token.trim_end_matches(|c| matches!(c, ',' | ':' | ';' | ')'));
                if let Some(host) = normalize_github_host(candidate) {
                    if seen.insert(host.clone()) {
                        out.push(host);
                    }
                }
            }
        }
    }

    out
}

fn candidate_gh_hosts_yml_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Ok(dir) = std::env::var("GH_CONFIG_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            paths.push(PathBuf::from(trimmed).join("hosts.yml"));
        }
    }
    #[cfg(windows)]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            let trimmed = appdata.trim();
            if !trimmed.is_empty() {
                paths.push(PathBuf::from(trimmed).join("GitHub CLI").join("hosts.yml"));
            }
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let trimmed = profile.trim();
            if !trimmed.is_empty() {
                paths.push(
                    PathBuf::from(trimmed)
                        .join(".config")
                        .join("gh")
                        .join("hosts.yml"),
                );
            }
        }
    }
    #[cfg(not(windows))]
    {
        if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
            let trimmed = xdg.trim();
            if !trimmed.is_empty() {
                paths.push(PathBuf::from(trimmed).join("gh").join("hosts.yml"));
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                paths.push(
                    PathBuf::from(trimmed)
                        .join(".config")
                        .join("gh")
                        .join("hosts.yml"),
                );
            }
        }
    }
    paths
}

fn read_gh_hosts_from_config_files() -> Vec<String> {
    let mut hosts = Vec::new();
    let mut seen = HashSet::new();
    for path in candidate_gh_hosts_yml_paths() {
        if let Ok(content) = std::fs::read_to_string(&path) {
            for host in parse_gh_hosts_yml(&content) {
                if seen.insert(host.clone()) {
                    hosts.push(host);
                }
            }
        }
    }
    hosts
}

pub fn read_authenticated_gh_hosts_fast() -> Vec<String> {
    read_gh_hosts_from_config_files()
}

pub async fn discover_authenticated_gh_hosts_all() -> Vec<String> {
    discover_authenticated_gh_hosts().await
}

async fn discover_authenticated_gh_hosts() -> Vec<String> {
    let from_files = read_gh_hosts_from_config_files();
    if !from_files.is_empty() {
        return from_files;
    }

    // Fallback when gh stores auth state outside standard hosts.yml locations.
    let mut cmd = Command::new("gh");
    cmd.kill_on_drop(true);
    cmd.env("GH_PROMPT_DISABLED", "1");
    cmd.stdin(std::process::Stdio::null());
    cmd.args(["auth", "status"]);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let Ok(Ok(output)) = tokio::time::timeout(std::time::Duration::from_secs(6), cmd.output()).await
    else {
        return Vec::new();
    };

    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    parse_gh_auth_status_hosts(&combined)
}

/// Pure host selection priority (easily unit-testable):
/// 1. Explicit `host_override` (from Settings or draft UI input)
/// 2. Non-`github.com` corporate GHE host found in registered project remotes
/// 3. `GH_HOST` / `GITHUB_HOST` environment variable (non-`github.com` preferred)
/// 4. Authenticated `gh` CLI hosts (`hosts.yml` / `gh auth status`):
///    - If project remotes contain `github.com` AND `github.com` is authenticated, keep `github.com`
///    - Otherwise prefer an authenticated non-`github.com` GHE host (e.g. `github.sec.samsung.net`)
///    - Otherwise first authenticated host
/// 5. First host in project remotes
/// 6. Final fallback: `"github.com"`
pub fn select_preferred_github_host_from_sources(
    host_override: Option<&str>,
    normalized_repos: &[String],
    env_host: Option<&str>,
    authenticated_gh_hosts: &[String],
) -> String {
    if let Some(explicit) = host_override.and_then(normalize_github_host) {
        return explicit;
    }

    let repo_hosts: Vec<String> = normalized_repos
        .iter()
        .filter_map(|r| extract_host_from_normalized_repo(r))
        .collect();

    if let Some(ghe_repo_host) = repo_hosts
        .iter()
        .find(|h| !h.eq_ignore_ascii_case("github.com"))
    {
        return ghe_repo_host.clone();
    }

    let norm_env = env_host.and_then(normalize_github_host);
    if let Some(ref eh) = norm_env {
        if !eh.eq_ignore_ascii_case("github.com") {
            return eh.clone();
        }
    }

    let has_github_com_repo = repo_hosts
        .iter()
        .any(|h| h.eq_ignore_ascii_case("github.com"));
    let has_github_com_auth = authenticated_gh_hosts
        .iter()
        .any(|h| h.eq_ignore_ascii_case("github.com"));

    if has_github_com_repo && has_github_com_auth {
        return "github.com".to_string();
    }

    if let Some(ghe_auth_host) = authenticated_gh_hosts
        .iter()
        .find(|h| !h.eq_ignore_ascii_case("github.com"))
    {
        return ghe_auth_host.clone();
    }

    if let Some(eh) = norm_env {
        return eh;
    }

    if let Some(first_auth) = authenticated_gh_hosts.first() {
        return first_auth.clone();
    }

    if let Some(first_repo_host) = repo_hosts.first() {
        return first_repo_host.clone();
    }

    "github.com".to_string()
}

/// Resolve the target GitHub / GHE host for auth tests and `gh` identity lookups.
/// Short-circuits immediately with zero disk/process I/O when an explicit override or
/// corporate GHE remote is already known.
pub async fn resolve_preferred_github_host(
    host_override: Option<&str>,
    normalized_repos: &[String],
) -> String {
    if let Some(explicit) = host_override.and_then(normalize_github_host) {
        return explicit;
    }

    if let Some(ghe_repo_host) = normalized_repos
        .iter()
        .filter_map(|r| extract_host_from_normalized_repo(r))
        .find(|h| !h.eq_ignore_ascii_case("github.com"))
    {
        return ghe_repo_host;
    }

    let env_host = std::env::var("GH_HOST")
        .ok()
        .or_else(|| std::env::var("GITHUB_HOST").ok());
    let auth_hosts = discover_authenticated_gh_hosts().await;

    select_preferred_github_host_from_sources(
        host_override,
        normalized_repos,
        env_host.as_deref(),
        &auth_hosts,
    )
}

/// Collect canonical normalized remote URLs (`origin`, `upstream`, etc.) across all configured jjdr projects.
pub async fn collect_project_repo_urls(projects: &[ProjectConfig]) -> Vec<String> {
    collect_all_project_repo_urls(projects, None).await
}

/// Collect canonical normalized remote URLs across all configured jjdr projects, additionally
/// resolving cached upstream parent repos for single-remote personal forks owned by `my_github_id`.
pub async fn collect_project_repo_urls_for_user(
    projects: &[ProjectConfig],
    my_github_id: Option<&str>,
) -> Vec<String> {
    collect_all_project_repo_urls(projects, my_github_id).await
}

/// Auto-detect corporate GitHub / GHE login via a single `gh api user --jq .login` invocation.
pub async fn detect_github_id_via_gh(normalized_repos: &[String]) -> Result<String, String> {
    detect_github_id_via_gh_with_host(normalized_repos, None).await
}

/// Auto-detect GitHub / GHE login, respecting an optional explicit host override and
/// falling back to project remotes / `GH_HOST` / authenticated `gh` hosts.
pub async fn detect_github_id_via_gh_with_host(
    normalized_repos: &[String],
    host_override: Option<&str>,
) -> Result<String, String> {
    let explicit_host = host_override.and_then(normalize_github_host);
    let preferred_host =
        resolve_preferred_github_host(explicit_host.as_deref(), normalized_repos).await;

    run_gh_whoami(Some(&preferred_host)).await
}

pub(crate) async fn run_gh_whoami_for_host(gh_host: Option<&str>) -> Result<String, String> {
    run_gh_whoami(gh_host).await
}

async fn run_gh_whoami(gh_host: Option<&str>) -> Result<String, String> {
    let mut cmd = Command::new("gh");
    cmd.kill_on_drop(true);
    cmd.env("GH_PROMPT_DISABLED", "1");
    cmd.stdin(std::process::Stdio::null());
    cmd.args(["api", "user", "--jq", ".login"]);
    if let Some(host) = gh_host {
        cmd.env("GH_HOST", host);
    }
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let output = tokio::time::timeout(std::time::Duration::from_secs(12), cmd.output())
        .await
        .map_err(|_| match gh_host {
            Some(h) => format!("gh api user timed out (12s) [host={}]", h),
            None => "gh api user timed out (12s)".to_string(),
        })?
        .map_err(|e| format!("failed to run gh CLI: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            match gh_host {
                Some(h) => format!("gh CLI returned non-zero status for '{}' (run `gh auth login --hostname {}`)", h, h),
                None => "gh CLI returned non-zero status (run `gh auth login`)".to_string(),
            }
        } else {
            match gh_host {
                Some(h) if !stderr.contains(h) => format!("{} [host={}]", stderr, h),
                _ => stderr,
            }
        });
    }

    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    normalize_github_id(&raw).ok_or_else(|| format!("invalid login from gh: '{}'", raw))
}

#[cfg(test)]
#[path = "identity_tests.rs"]
mod tests;
