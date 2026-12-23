use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use tokio::process::Command;

use crate::git::repoless_worktree::count_repoless_repos_missing_origin;
use crate::store::team_settings::{ReviewModelTier, TeamOrchestrationSettings};
use crate::team::github_api::GithubApiClient;
use crate::team::identity::read_authenticated_gh_hosts_fast;
use crate::team::types::{CliPreflightCheck, GithubTestResult};

/// Extract the executable command token from a configured agent string (e.g. `"claude --foo"` -> `"claude"`).
pub fn resolve_tier_binary_name(tier_agent: &str, fallback_agent: &str) -> String {
    let raw = if !tier_agent.trim().is_empty() {
        tier_agent.trim()
    } else if !fallback_agent.trim().is_empty() {
        fallback_agent.trim()
    } else {
        "claude"
    };
    raw.split_whitespace().next().unwrap_or("claude").to_string()
}

/// Probe whether an AI CLI executable is resolvable via PATH (or direct filesystem path).
/// Strictly bounded by a 2-second timeout with `CREATE_NO_WINDOW` and `kill_on_drop(true)`.
pub async fn probe_cli_binary_available(bin_name: &str) -> (bool, Option<String>) {
    let trimmed = bin_name.trim();
    if trimmed.is_empty() {
        return (false, Some("CLI 명령어가 비어 있습니다".to_string()));
    }
    let path_candidate = Path::new(trimmed);
    if path_candidate.is_absolute() || trimmed.contains('\\') || trimmed.contains('/') {
        let ok = tokio::fs::try_exists(path_candidate).await.unwrap_or(false);
        return if ok {
            (true, Some(trimmed.to_string()))
        } else {
            (false, Some(format!("경로에 파일 없음: {}", trimmed)))
        };
    }

    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("where.exe");
        c.arg(trimmed);
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = Command::new("which");
        c.arg(trimmed);
        c
    };
    cmd.kill_on_drop(true);
    cmd.stdin(std::process::Stdio::null());

    match tokio::time::timeout(Duration::from_secs(2), cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => {
            let first_line = String::from_utf8_lossy(&out.stdout)
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty())
                .map(|s| s.to_string());
            (true, first_line)
        }
        Ok(Ok(_)) => (false, Some(format!("PATH에서 '{}' 미발견", trimmed))),
        Ok(Err(e)) => (false, Some(format!("CLI 확인 실패: {}", e))),
        Err(_) => (false, Some("CLI 탐색 시간 초과 (2s)".to_string())),
    }
}

/// Enrich a `GithubTestResult` with local auto-review pre-flight diagnostics:
/// 1. GitHub server vs local PC clock skew (seconds),
/// 2. 3-Tier (High / Medium / Low) configured AI CLI binary availability on PATH,
/// 3. Zero-Project bare repo cache `origin` health count.
pub async fn enrich_github_test_with_preflight(
    res: &mut GithubTestResult,
    team: &TeamOrchestrationSettings,
    default_project_agent: Option<&str>,
    api: &GithubApiClient,
    local_dir: &Path,
) {
    if res.ok {
        let offset_ms = api.server_clock_offset_ms();
        res.server_clock_skew_secs = Some((offset_ms as f64 / 1000.0).round() as i64);
    }

    let fallback = default_project_agent.unwrap_or("claude");
    let tiers = [
        (ReviewModelTier::High, team.tier_config(ReviewModelTier::High)),
        (ReviewModelTier::Medium, team.tier_config(ReviewModelTier::Medium)),
        (ReviewModelTier::Low, team.tier_config(ReviewModelTier::Low)),
    ];

    let mut unique_bins: Vec<String> = Vec::new();
    let tier_bins: Vec<(&'static str, String)> = tiers
        .iter()
        .map(|(tier, cfg)| {
            let bin = resolve_tier_binary_name(&cfg.agent, fallback);
            if !unique_bins.iter().any(|b| b.eq_ignore_ascii_case(&bin)) {
                unique_bins.push(bin.clone());
            }
            (tier.as_str(), bin)
        })
        .collect();

    // Probe each distinct CLI binary concurrently (at most 3)
    let mut probed: HashMap<String, (bool, Option<String>)> = HashMap::new();
    let mut handles = Vec::with_capacity(unique_bins.len());
    for bin in unique_bins {
        handles.push(tokio::spawn(async move {
            let result = probe_cli_binary_available(&bin).await;
            (bin, result)
        }));
    }
    for h in handles {
        if let Ok((bin, outcome)) = h.await {
            probed.insert(bin.to_ascii_lowercase(), outcome);
        }
    }

    res.cli_checks = tier_bins
        .into_iter()
        .map(|(tier_str, bin)| {
            let (available, detail) = probed
                .get(&bin.to_ascii_lowercase())
                .cloned()
                .unwrap_or((false, Some("점검 실패".to_string())));
            CliPreflightCheck {
                tier: tier_str.to_string(),
                agent: bin,
                available,
                detail,
            }
        })
        .collect();

    res.authenticated_hosts = read_authenticated_gh_hosts_fast();

    let dir_owned = local_dir.to_path_buf();
    res.repoless_cache_origin_issues =
        tokio::task::spawn_blocking(move || count_repoless_repos_missing_origin(&dir_owned))
            .await
            .unwrap_or(0);
}
