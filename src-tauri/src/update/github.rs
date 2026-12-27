use std::cmp::Ordering;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::update::semver::{
    compare_versions, is_newer_version, is_prerelease_version, normalize_version, parse_version,
};
use crate::update::win_http::format_reqwest_error;

pub const DEFAULT_RELEASES_MANIFEST_URL: &str =
    "https://github.com/sindng-ui/jjdr/releases/latest/download/latest.json";
pub const DEFAULT_BETA_MANIFEST_URL: &str =
    "https://github.com/sindng-ui/jjdr/releases/download/beta-channel/beta.json";
pub const DEFAULT_RELEASES_API_URL: &str =
    "https://api.github.com/repos/sindng-ui/jjdr/releases/latest";
pub const DEFAULT_RELEASES_LIST_API_URL: &str =
    "https://api.github.com/repos/sindng-ui/jjdr/releases?per_page=10";
pub const DEFAULT_RELEASES_PAGE_URL: &str =
    "https://github.com/sindng-ui/jjdr/releases/latest";

pub const ENV_UPDATE_FEED_URL: &str = "JJDR_UPDATE_FEED_URL";
pub const ENV_UPDATE_BETA_FEED_URL: &str = "JJDR_UPDATE_BETA_FEED_URL";
pub const ENV_CURRENT_VERSION_OVERRIDE: &str = "JJDR_CURRENT_VERSION_OVERRIDE";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateChannel {
    Stable,
    Beta,
}

impl UpdateChannel {
    pub fn parse_lossy(raw: Option<&str>) -> Self {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("beta") => Self::Beta,
            _ => Self::Stable,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stable => "stable",
            Self::Beta => "beta",
        }
    }
}

fn default_result_channel() -> String {
    "stable".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubReleaseAsset {
    pub name: String,
    pub browser_download_url: String,
    #[serde(default)]
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubReleasePayload {
    pub tag_name: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub html_url: Option<String>,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub prerelease: bool,
    #[serde(default)]
    pub assets: Vec<GitHubReleaseAsset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: String,
    pub release_notes: String,
    pub release_url: String,
    pub published_at: Option<String>,
    pub asset_name: Option<String>,
    pub asset_download_url: Option<String>,
    pub asset_size_bytes: Option<u64>,
    #[serde(default)]
    pub is_prerelease: bool,
    #[serde(default = "default_result_channel")]
    pub channel: String,
    #[serde(default)]
    pub is_rollback: bool,
}

pub fn build_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {}", e))
}

pub fn resolve_custom_feed_url() -> Option<String> {
    std::env::var(ENV_UPDATE_FEED_URL)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn resolve_custom_beta_feed_url() -> Option<String> {
    std::env::var(ENV_UPDATE_BETA_FEED_URL)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn resolve_feed_url() -> String {
    resolve_custom_feed_url().unwrap_or_else(|| DEFAULT_RELEASES_MANIFEST_URL.to_string())
}

pub fn resolve_current_version(app_version: &str) -> String {
    let raw = std::env::var(ENV_CURRENT_VERSION_OVERRIDE)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| app_version.to_string());
    normalize_version(&raw)
}

/// Prefer NSIS Windows `.exe` installer first, then `.msi` installer, ignoring signature files.
pub fn select_windows_installer_asset(
    assets: &[GitHubReleaseAsset],
) -> Option<&GitHubReleaseAsset> {
    let candidates: Vec<&GitHubReleaseAsset> = assets
        .iter()
        .filter(|a| {
            let lower = a.name.to_ascii_lowercase();
            !lower.ends_with(".sig") && !lower.ends_with(".sha256")
        })
        .collect();

    if let Some(setup_exe) = candidates.iter().find(|a| {
        let lower = a.name.to_ascii_lowercase();
        lower.ends_with(".exe") && (lower.contains("setup") || lower.contains("x64"))
    }) {
        return Some(*setup_exe);
    }
    if let Some(any_exe) = candidates
        .iter()
        .find(|a| a.name.to_ascii_lowercase().ends_with(".exe"))
    {
        return Some(*any_exe);
    }
    candidates
        .iter()
        .find(|a| a.name.to_ascii_lowercase().ends_with(".msi"))
        .copied()
}

pub fn build_check_result(
    current_version: &str,
    payload: GitHubReleasePayload,
) -> UpdateCheckResult {
    build_check_result_for_channel(current_version, payload, UpdateChannel::Stable)
}

pub fn build_check_result_for_channel(
    current_version: &str,
    payload: GitHubReleasePayload,
    channel: UpdateChannel,
) -> UpdateCheckResult {
    let current_norm = normalize_version(current_version);
    let latest_norm = normalize_version(&payload.tag_name);
    let is_prerelease = payload.prerelease || is_prerelease_version(&latest_norm);
    let eligible = match channel {
        UpdateChannel::Beta => !payload.draft,
        UpdateChannel::Stable => !payload.draft && !is_prerelease,
    };
    let has_update = eligible && is_newer_version(&current_norm, &latest_norm);

    let asset = select_windows_installer_asset(&payload.assets);
    let release_name = payload
        .name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("jjdr v{}", latest_norm));
    let release_notes = payload.body.unwrap_or_default().trim().to_string();
    let release_url = payload
        .html_url
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_RELEASES_PAGE_URL.to_string());

    UpdateCheckResult {
        current_version: current_norm,
        latest_version: latest_norm,
        has_update,
        release_name,
        release_notes,
        release_url,
        published_at: payload.published_at,
        asset_name: asset.map(|a| a.name.clone()),
        asset_download_url: asset.map(|a| a.browser_download_url.clone()),
        asset_size_bytes: asset.and_then(|a| if a.size > 0 { Some(a.size) } else { None }),
        is_prerelease,
        channel: channel.as_str().to_string(),
        is_rollback: false,
    }
}

/// Choose the higher SemVer candidate between a Beta feed result and a Stable feed result.
/// When versions are equal, prefer the non-prerelease (Stable) candidate.
pub fn pick_higher_candidate(
    beta: Option<UpdateCheckResult>,
    stable: Option<UpdateCheckResult>,
) -> Option<UpdateCheckResult> {
    match (beta, stable) {
        (Some(b), Some(s)) => match compare_versions(&b.latest_version, &s.latest_version) {
            Some(Ordering::Greater) => Some(b),
            Some(Ordering::Less) => Some(s),
            Some(Ordering::Equal) => {
                if !s.is_prerelease {
                    Some(s)
                } else {
                    Some(b)
                }
            }
            None => {
                if b.has_update && !s.has_update {
                    Some(b)
                } else {
                    Some(s)
                }
            }
        },
        (Some(b), None) => Some(b),
        (None, Some(s)) => Some(s),
        (None, None) => None,
    }
}

fn check_http_status(status: u16, body: &str) -> Result<(), String> {
    if status == 404 {
        return Err("No published GitHub release found yet (404).".into());
    }
    if status == 403 {
        let lower = body.to_ascii_lowercase();
        if lower.contains("rate limit") {
            return Err("GitHub API rate limit exceeded. Please try again shortly.".into());
        }
        return Err("Access denied by server or corporate proxy (HTTP 403).".into());
    }
    if !(200..300).contains(&status) {
        return Err(format!("Release server returned HTTP {}", status));
    }
    Ok(())
}

fn parse_release_response(
    status: u16,
    body: &str,
    current_version: &str,
    channel: UpdateChannel,
) -> Result<UpdateCheckResult, String> {
    check_http_status(status, body)?;

    let payload = serde_json::from_str::<GitHubReleasePayload>(body)
        .map_err(|e| format!("Invalid release JSON payload: {}", e))?;

    Ok(build_check_result_for_channel(current_version, payload, channel))
}

fn parse_releases_list_response(
    status: u16,
    body: &str,
    current_version: &str,
    channel: UpdateChannel,
) -> Result<UpdateCheckResult, String> {
    check_http_status(status, body)?;

    let payloads = serde_json::from_str::<Vec<GitHubReleasePayload>>(body)
        .map_err(|e| format!("Invalid releases list JSON payload: {}", e))?;

    let best = payloads
        .into_iter()
        .filter(|p| {
            if p.draft {
                return false;
            }
            // Ignore non-SemVer pointer releases such as `beta-channel`
            if parse_version(&p.tag_name).is_none() {
                return false;
            }
            if channel == UpdateChannel::Stable {
                let norm = normalize_version(&p.tag_name);
                return !p.prerelease && !is_prerelease_version(&norm);
            }
            true
        })
        .max_by(|a, b| {
            let va = normalize_version(&a.tag_name);
            let vb = normalize_version(&b.tag_name);
            compare_versions(&va, &vb).unwrap_or(Ordering::Equal)
        })
        .ok_or_else(|| "No eligible GitHub release found in list.".to_string())?;

    Ok(build_check_result_for_channel(current_version, best, channel))
}

async fn fetch_url_text(
    client: &reqwest::Client,
    feed_url: &str,
    current_version: &str,
) -> Result<(u16, String), String> {
    let ua = format!("jjdr-updater/{}", normalize_version(current_version));
    let accept = "application/vnd.github+json";

    match client
        .get(feed_url)
        .header(reqwest::header::USER_AGENT, &ua)
        .header(reqwest::header::ACCEPT, accept)
        .send()
        .await
    {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let body = resp.text().await.map_err(|e| {
                format!(
                    "Failed to read release response: {}",
                    format_reqwest_error(&e)
                )
            })?;
            Ok((status, body))
        }
        Err(primary_err) => {
            let primary_msg = format_reqwest_error(&primary_err);

            #[cfg(windows)]
            if feed_url.trim().starts_with("https://") {
                match crate::update::win_http::fetch_text_via_windows_proxy(
                    feed_url, &ua, accept, 12,
                )
                .await
                {
                    Ok(win_resp) => {
                        return Ok((win_resp.status, win_resp.body));
                    }
                    Err(fallback_err) => {
                        return Err(format!(
                            "Failed to reach release server: {} (Windows proxy fallback also failed: {})",
                            primary_msg, fallback_err
                        ));
                    }
                }
            }

            Err(format!("Failed to reach release server: {}", primary_msg))
        }
    }
}

async fn check_stable_cascade(
    client: &reqwest::Client,
    current_version: &str,
) -> Result<UpdateCheckResult, String> {
    if let Some(custom_url) = resolve_custom_feed_url() {
        return check_release_from_url_for_channel(
            client,
            &custom_url,
            current_version,
            UpdateChannel::Stable,
        )
        .await;
    }

    if let Ok(res) = check_release_from_url_for_channel(
        client,
        DEFAULT_RELEASES_MANIFEST_URL,
        current_version,
        UpdateChannel::Stable,
    )
    .await
    {
        return Ok(res);
    }

    if let Ok(res) = crate::update::web_fallback::check_release_via_web_redirect(
        client,
        crate::update::web_fallback::DEFAULT_RELEASES_BASE_URL,
        current_version,
    )
    .await
    {
        return Ok(res);
    }

    check_release_from_url_for_channel(
        client,
        DEFAULT_RELEASES_API_URL,
        current_version,
        UpdateChannel::Stable,
    )
    .await
}

async fn check_beta_cascade(
    client: &reqwest::Client,
    current_version: &str,
) -> Result<UpdateCheckResult, String> {
    if let Ok(res) = check_release_from_url_for_channel(
        client,
        DEFAULT_BETA_MANIFEST_URL,
        current_version,
        UpdateChannel::Beta,
    )
    .await
    {
        return Ok(res);
    }

    fetch_latest_from_releases_list(
        client,
        DEFAULT_RELEASES_LIST_API_URL,
        current_version,
        UpdateChannel::Beta,
    )
    .await
}

/// Check latest release using a rate-limit-free cascade:
/// - Stable: `latest.json` CDN -> `releases/latest` HTML -> `api.github.com/.../releases/latest`
/// - Beta: concurrently queries `beta-channel/beta.json` CDN (with `/releases?per_page=10` fallback)
///   and the Stable cascade via `tokio::join!`, picking whichever has the higher SemVer so Beta users
///   automatically transition to Stable once promoted.
pub async fn check_latest_release(
    client: &reqwest::Client,
    current_version: &str,
    channel: UpdateChannel,
) -> Result<UpdateCheckResult, String> {
    if channel == UpdateChannel::Stable {
        return check_stable_cascade(client, current_version).await;
    }

    match (resolve_custom_beta_feed_url(), resolve_custom_feed_url()) {
        (Some(beta_url), Some(stable_url)) => {
            let (beta_res, stable_res) = tokio::join!(
                check_release_from_url_for_channel(
                    client,
                    &beta_url,
                    current_version,
                    UpdateChannel::Beta,
                ),
                check_release_from_url_for_channel(
                    client,
                    &stable_url,
                    current_version,
                    UpdateChannel::Stable,
                )
            );
            let err = beta_res
                .as_ref()
                .err()
                .cloned()
                .or_else(|| stable_res.as_ref().err().cloned())
                .unwrap_or_else(|| "Failed to check custom beta/stable feeds.".into());
            let mut chosen = pick_higher_candidate(beta_res.ok(), stable_res.ok()).ok_or(err)?;
            chosen.channel = UpdateChannel::Beta.as_str().to_string();
            return Ok(chosen);
        }
        (Some(beta_url), None) => {
            return check_release_from_url_for_channel(
                client,
                &beta_url,
                current_version,
                UpdateChannel::Beta,
            )
            .await;
        }
        (None, Some(custom_url)) => {
            return check_release_from_url_for_channel(
                client,
                &custom_url,
                current_version,
                UpdateChannel::Beta,
            )
            .await;
        }
        (None, None) => {}
    }

    let (beta_res, stable_res) = tokio::join!(
        check_beta_cascade(client, current_version),
        check_stable_cascade(client, current_version)
    );

    let fallback_err = stable_res
        .as_ref()
        .err()
        .cloned()
        .or_else(|| beta_res.as_ref().err().cloned())
        .unwrap_or_else(|| "Failed to check beta/stable releases.".into());

    let mut chosen = pick_higher_candidate(beta_res.ok(), stable_res.ok()).ok_or(fallback_err)?;
    chosen.channel = UpdateChannel::Beta.as_str().to_string();
    Ok(chosen)
}

/// Fetch the latest Stable release for explicit rollback when currently running a prerelease build.
pub async fn check_stable_rollback_release(
    client: &reqwest::Client,
    current_version: &str,
) -> Result<UpdateCheckResult, String> {
    let mut res = check_stable_cascade(client, current_version).await?;
    res.is_rollback = true;
    res.is_prerelease = false;
    res.channel = UpdateChannel::Stable.as_str().to_string();
    res.has_update = is_prerelease_version(&res.current_version)
        && !res.latest_version.is_empty()
        && res.latest_version != res.current_version;
    Ok(res)
}

pub async fn check_release_from_url(
    client: &reqwest::Client,
    feed_url: &str,
    current_version: &str,
) -> Result<UpdateCheckResult, String> {
    check_release_from_url_for_channel(client, feed_url, current_version, UpdateChannel::Stable)
        .await
}

pub async fn check_release_from_url_for_channel(
    client: &reqwest::Client,
    feed_url: &str,
    current_version: &str,
    channel: UpdateChannel,
) -> Result<UpdateCheckResult, String> {
    let (status, body) = fetch_url_text(client, feed_url, current_version).await?;
    parse_release_response(status, &body, current_version, channel)
}

pub async fn fetch_latest_from_releases_list(
    client: &reqwest::Client,
    list_url: &str,
    current_version: &str,
    channel: UpdateChannel,
) -> Result<UpdateCheckResult, String> {
    let (status, body) = fetch_url_text(client, list_url, current_version).await?;
    parse_releases_list_response(status, &body, current_version, channel)
}

#[cfg(test)]
#[path = "github_tests.rs"]
mod tests;
