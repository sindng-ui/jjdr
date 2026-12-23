use std::future::Future;

use crate::team::diagnostics::TeamDiagnosticLog;
use crate::team::github_api::GithubApiClient;
use crate::team::identity::{
    discover_authenticated_gh_hosts_all, normalize_github_host, read_authenticated_gh_hosts_fast,
    run_gh_whoami_for_host, select_preferred_github_host_from_sources,
};
use crate::team::rate_limit::is_rate_limit_error_text;
use crate::team::types::normalize_github_id;

const MAX_CANDIDATE_HOSTS: usize = 4;

/// Records when the primary preferred host failed and identity resolution recovered via another
/// locally authenticated `gh` host (e.g. `ecodesamsung` -> `github.sec.samsung.net`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GithubHostFallback {
    pub failed_host: String,
    pub failed_reason: String,
    pub resolved_host: String,
}

/// Successful GitHub / GHE login resolution result with provenance for diagnostics.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedGithubIdentity {
    pub github_id: String,
    pub resolved_host: String,
    pub method: &'static str,
    pub fallback: Option<GithubHostFallback>,
}

/// Pure helper constructing deduplicated candidate hosts for identity probing.
/// When `has_explicit_override` is true, never falls back to unrelated hosts so user intent is respected.
pub fn build_candidate_hosts(
    preferred_host: &str,
    has_explicit_override: bool,
    authenticated_gh_hosts: &[String],
) -> Vec<String> {
    let mut out = Vec::new();
    let push_unique = |list: &mut Vec<String>, candidate: &str| {
        if list.len() >= MAX_CANDIDATE_HOSTS {
            return;
        }
        if let Some(norm) = normalize_github_host(candidate) {
            if !list.iter().any(|h| h.eq_ignore_ascii_case(&norm)) {
                list.push(norm);
            }
        }
    };

    push_unique(&mut out, preferred_host);
    if has_explicit_override {
        return out;
    }

    // Prefer non-github.com corporate GHE hosts first, then github.com if authenticated.
    for host in authenticated_gh_hosts {
        if !host.eq_ignore_ascii_case("github.com") {
            push_unique(&mut out, host);
        }
    }
    for host in authenticated_gh_hosts {
        if host.eq_ignore_ascii_case("github.com") {
            push_unique(&mut out, host);
        }
    }

    if out.is_empty() {
        out.push("github.com".to_string());
    }
    out
}

/// Returns `true` when the primary in-process HTTP error is already definitive (rate limit or 401),
/// so spawning a secondary `gh api user` CLI subprocess would only waste time or quota.
pub fn should_skip_cli_fallback(api_err: &str) -> bool {
    if is_rate_limit_error_text(api_err) {
        return true;
    }
    let low = api_err.to_ascii_lowercase();
    low.contains("bad credentials")
        || low.contains("github http 401")
        || low.contains("no github auth token found")
}

/// Format structured, concise (<= 240 chars) diagnostic context for `github_id_detect_failed`
/// so users immediately see which host(s) were tried, which `gh` hosts exist, and the root cause.
pub fn format_id_detect_failure_detail(
    tried_hosts: &[String],
    gh_hosts: &[String],
    host_override: Option<&str>,
    id_override_raw: &str,
    cause: &str,
) -> String {
    let mut parts: Vec<String> = Vec::new();

    let trimmed_id = id_override_raw.trim();
    if !trimmed_id.is_empty() && normalize_github_id(trimmed_id).is_none() {
        let preview: String = trimmed_id.chars().take(32).collect();
        parts.push(format!("invalid_id_override={}", preview));
    }

    if let Some(primary) = tried_hosts.first() {
        parts.push(format!("host={}", primary));
    }
    if tried_hosts.len() > 1 {
        parts.push(format!("tried={}", tried_hosts.join(",")));
    }
    if !gh_hosts.is_empty() {
        parts.push(format!("gh_hosts={}", gh_hosts.join(",")));
    } else {
        parts.push("gh_hosts=none".to_string());
    }
    if let Some(ov) = host_override.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("host_override={}", ov));
    }

    let prefix = parts.join(" | ");
    let clean_cause: String = cause
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let full = if clean_cause.is_empty() {
        prefix
    } else if prefix.is_empty() {
        clean_cause
    } else {
        format!("{} | cause={}", prefix, clean_cause)
    };
    full.chars().take(240).collect()
}

/// Generic sequential host probe supporting deterministic unit testing without live HTTP / CLI calls.
pub async fn probe_hosts_with_fn<F, Fut>(
    candidate_hosts: &[String],
    mut probe_host: F,
) -> Result<ResolvedGithubIdentity, (String, String)>
where
    F: FnMut(String) -> Fut,
    Fut: Future<Output = Result<(String, &'static str), String>>,
{
    let mut first_failure: Option<(String, String)> = None;
    let mut last_failure: Option<(String, String)> = None;

    for (idx, host) in candidate_hosts.iter().enumerate() {
        match probe_host(host.clone()).await {
            Ok((github_id, method)) => {
                let fallback = if idx > 0 {
                    first_failure.as_ref().map(|(failed_host, failed_reason)| {
                        GithubHostFallback {
                            failed_host: failed_host.clone(),
                            failed_reason: failed_reason.clone(),
                            resolved_host: host.clone(),
                        }
                    })
                } else {
                    None
                };
                return Ok(ResolvedGithubIdentity {
                    github_id,
                    resolved_host: host.clone(),
                    method,
                    fallback,
                });
            }
            Err(err) => {
                if first_failure.is_none() {
                    first_failure = Some((host.clone(), err.clone()));
                }
                last_failure = Some((host.clone(), err));
            }
        }
    }

    Err(first_failure
        .or(last_failure)
        .unwrap_or_else(|| ("github.com".to_string(), "no candidate host available".to_string())))
}

/// Resolve GitHub / GHE identity using the in-process `GithubApiClient` (`GET /user`, 30s timeout,
/// same path as `Test GitHub Auth`) first, falling back to `gh api user` CLI (12s, non-interactive)
/// and across other locally authenticated `gh` hosts when no explicit `host_override` is set.
pub async fn probe_github_identity_with_fallback(
    api: &GithubApiClient,
    normalized_repos: &[String],
    host_override: Option<&str>,
    id_override_raw: &str,
) -> Result<ResolvedGithubIdentity, String> {
    let explicit_host = host_override.and_then(normalize_github_host);
    let (candidates, discovered_gh_hosts) = if let Some(ref explicit) = explicit_host {
        (vec![explicit.clone()], None)
    } else {
        let env_host = std::env::var("GH_HOST")
            .ok()
            .or_else(|| std::env::var("GITHUB_HOST").ok());
        // Discover authenticated gh hosts ONCE (avoids spawning `gh auth status` twice).
        let gh_hosts = discover_authenticated_gh_hosts_all().await;
        let preferred_host = select_preferred_github_host_from_sources(
            None,
            normalized_repos,
            env_host.as_deref(),
            &gh_hosts,
        );
        let cands = build_candidate_hosts(&preferred_host, false, &gh_hosts);
        (cands, Some(gh_hosts))
    };

    let outcome = probe_hosts_with_fn(&candidates, |host| async move {
        match api.fetch_authenticated_user_login(&host).await {
            Ok(login) => Ok((login, "api_user")),
            Err(api_err) => {
                if should_skip_cli_fallback(&api_err) {
                    return Err(api_err);
                }
                match run_gh_whoami_for_host(Some(&host)).await {
                    Ok(login) => Ok((login, "gh_cli")),
                    Err(_) => Err(api_err),
                }
            }
        }
    })
    .await;

    match outcome {
        Ok(resolved) => Ok(resolved),
        Err((_failed_host, cause)) => {
            let gh_hosts = discovered_gh_hosts.unwrap_or_else(read_authenticated_gh_hosts_fast);
            Err(format_id_detect_failure_detail(
                &candidates,
                &gh_hosts,
                explicit_host.as_deref(),
                id_override_raw,
                &cause,
            ))
        }
    }
}

/// Record diagnostic events when identity detection fell back across hosts or recovered from error.
pub fn record_identity_resolution_diagnostics(
    diagnostics: &TeamDiagnosticLog,
    resolved: &ResolvedGithubIdentity,
    was_error: bool,
) {
    if let Some(ref fb) = resolved.fallback {
        diagnostics.record(
            "poller",
            "fallback",
            &fb.resolved_host,
            0,
            "github_host_fallback",
            Some(format!(
                "primary={} failed ({}) -> recovered via {} (@{}, {})",
                fb.failed_host,
                fb.failed_reason,
                fb.resolved_host,
                resolved.github_id,
                resolved.method
            )),
        );
    }
    if was_error {
        diagnostics.record(
            "poller",
            "completed",
            &resolved.resolved_host,
            0,
            "github_id_recovered",
            Some(format!(
                "@{} via {} ({})",
                resolved.github_id, resolved.resolved_host, resolved.method
            )),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_multi_host_fallback_candidates_only_when_override_absent() {
        let auth = vec![
            "ecodesamsung".to_string(),
            "github.sec.samsung.net".to_string(),
            "github.com".to_string(),
        ];
        // Note: "ecodesamsung" without dot fails hostname validation; real domains have dots
        let auth_valid = vec![
            "code.sec.samsung.net".to_string(),
            "github.sec.samsung.net".to_string(),
            "github.com".to_string(),
        ];
        assert_eq!(
            build_candidate_hosts("code.sec.samsung.net", false, &auth_valid),
            vec![
                "code.sec.samsung.net".to_string(),
                "github.sec.samsung.net".to_string(),
                "github.com".to_string(),
            ]
        );
        // Explicit override must never fall back to sibling hosts
        assert_eq!(
            build_candidate_hosts("github.sec.samsung.net", true, &auth_valid),
            vec!["github.sec.samsung.net".to_string()]
        );
        // Ignores invalid non-dotted tokens gracefully
        assert_eq!(
            build_candidate_hosts("github.sec.samsung.net", false, &auth),
            vec![
                "github.sec.samsung.net".to_string(),
                "github.com".to_string(),
            ]
        );
    }

    #[tokio::test]
    async fn primary_host_succeeds_without_fallback() {
        let hosts = vec![
            "github.sec.samsung.net".to_string(),
            "code.sec.samsung.net".to_string(),
        ];
        let mut called = Vec::new();
        let res = probe_hosts_with_fn(&hosts, |h| {
            called.push(h.clone());
            async move { Ok(("alice".to_string(), "api_user")) }
        })
        .await
        .expect("primary should succeed");

        assert_eq!(called, vec!["github.sec.samsung.net".to_string()]);
        assert_eq!(res.github_id, "alice");
        assert_eq!(res.resolved_host, "github.sec.samsung.net");
        assert_eq!(res.method, "api_user");
        assert!(res.fallback.is_none());
    }

    #[tokio::test]
    async fn falls_back_to_second_authenticated_host_when_primary_fails() {
        let hosts = vec![
            "code.sec.samsung.net".to_string(),
            "github.sec.samsung.net".to_string(),
        ];
        let res = probe_hosts_with_fn(&hosts, |h| async move {
            if h == "code.sec.samsung.net" {
                Err("connection timed out".to_string())
            } else {
                Ok(("bob".to_string(), "api_user"))
            }
        })
        .await
        .expect("fallback host should succeed");

        assert_eq!(res.github_id, "bob");
        assert_eq!(res.resolved_host, "github.sec.samsung.net");
        let fb = res.fallback.expect("fallback metadata must be populated");
        assert_eq!(fb.failed_host, "code.sec.samsung.net");
        assert_eq!(fb.resolved_host, "github.sec.samsung.net");
        assert!(fb.failed_reason.contains("timed out"));
    }

    #[test]
    fn skips_cli_fallback_on_rate_limit_or_401_only() {
        assert!(should_skip_cli_fallback("GitHub API rate limit (HTTP 403, wait 60s)"));
        assert!(should_skip_cli_fallback("GitHub HTTP 401 (https://ghe/api/v3/user): Bad credentials"));
        assert!(should_skip_cli_fallback("No GitHub auth token found for 'github.com'"));
        assert!(!should_skip_cli_fallback("error sending request for url: timed out"));
    }

    #[test]
    fn formats_diagnostic_failure_detail_with_invalid_id_and_hosts_within_240_chars() {
        let detail = format_id_detect_failure_detail(
            &[
                "code.sec.samsung.net".to_string(),
                "github.sec.samsung.net".to_string(),
            ],
            &[
                "code.sec.samsung.net".to_string(),
                "github.sec.samsung.net".to_string(),
            ],
            None,
            "alice@samsung.com",
            "gh api user timed out (12s) [host=code.sec.samsung.net]",
        );
        assert!(detail.contains("invalid_id_override=alice@samsung.com"));
        assert!(detail.contains("host=code.sec.samsung.net"));
        assert!(detail.contains("gh_hosts=code.sec.samsung.net,github.sec.samsung.net"));
        assert!(detail.contains("cause="));
        assert!(detail.chars().count() <= 240);
    }

    #[test]
    fn records_fallback_and_recovery_events_into_diagnostic_log() {
        let log = TeamDiagnosticLog::new();
        let resolved = ResolvedGithubIdentity {
            github_id: "alice".to_string(),
            resolved_host: "github.sec.samsung.net".to_string(),
            method: "api_user",
            fallback: Some(GithubHostFallback {
                failed_host: "code.sec.samsung.net".to_string(),
                failed_reason: "timed out".to_string(),
                resolved_host: "github.sec.samsung.net".to_string(),
            }),
        };
        record_identity_resolution_diagnostics(&log, &resolved, true);

        let items = log.list();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].reason, "github_id_recovered");
        assert_eq!(items[0].kind, "completed");
        assert_eq!(items[1].reason, "github_host_fallback");
        assert_eq!(items[1].kind, "fallback");
        assert!(items[1]
            .detail
            .as_deref()
            .unwrap_or("")
            .contains("code.sec.samsung.net"));
    }
}
