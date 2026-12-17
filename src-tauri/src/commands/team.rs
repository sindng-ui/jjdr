use std::collections::HashSet;

use tauri::{AppHandle, State};

use crate::git::inspect::normalize_path;
use crate::git::repoless_worktree::{
    clear_repoless_repo_cache as clear_repoless_cache_sync,
    get_repoless_cache_stats as get_repoless_cache_stats_sync, RepolessCacheStats,
};

use crate::team::diagnostics::TeamDiagnosticEvent;
use crate::team::jobs::AutoReviewJob;
use crate::team::preflight::enrich_github_test_with_preflight;
use crate::team::reviewers::{list_assignable_repo_reviewers, search_github_reviewers_for_repo};
use crate::team::types::{
    normalize_github_id, normalize_repo_url, GithubReviewerCandidate, GithubTestResult,
    TeamStatusSnapshot,
};
use crate::AppState;

#[tauri::command]
pub async fn get_team_status(state: State<'_, AppState>) -> Result<TeamStatusSnapshot, String> {
    Ok(state.team_poller.snapshot().await)
}

#[tauri::command]
pub async fn get_team_diagnostics(
    state: State<'_, AppState>,
) -> Result<Vec<TeamDiagnosticEvent>, String> {
    Ok(state.team_diagnostics.list())
}

#[tauri::command]
pub async fn clear_team_diagnostics(state: State<'_, AppState>) -> Result<(), String> {
    state.team_diagnostics.clear();
    Ok(())
}

#[tauri::command]
pub async fn test_github_auto_review_connection(
    state: State<'_, AppState>,
    host_override: Option<String>,
) -> Result<GithubTestResult, String> {
    let mut res = state
        .team_poller
        .test_github_connection_with_host(&state.store, host_override.as_deref())
        .await;
    let team = state.store.get_settings().await.team;
    let default_proj_agent = state
        .store
        .list_projects()
        .await
        .into_iter()
        .find(|p| !p.default_agent.trim().is_empty())
        .map(|p| p.default_agent);
    enrich_github_test_with_preflight(
        &mut res,
        &team,
        default_proj_agent.as_deref(),
        state.team_poller.api(),
        state.store.local_dir(),
    )
    .await;
    Ok(res)
}

#[tauri::command]
pub async fn detect_team_github_id(
    state: State<'_, AppState>,
    host_override: Option<String>,
) -> Result<String, String> {
    state
        .team_poller
        .detect_github_id_with_host(&state.store, host_override.as_deref())
        .await
}

#[tauri::command]
pub async fn poll_github_reviews_now(
    app: AppHandle,
    state: State<'_, AppState>,
    clear_etags: Option<bool>,
) -> Result<TeamStatusSnapshot, String> {
    let team = state.store.get_settings().await.team;
    if clear_etags.unwrap_or(false) {
        state.team_poller.api().clear_etag_cache();
    }
    state.team_poller.reset_manual_sync_cooldowns();
    if team.enabled {
        let _ = state
            .team_poller
            .run_poll_cycle(&app, &state.store, &team)
            .await;
    } else {
        state.team_poller.notify_wakeup(false);
    }
    Ok(state.team_poller.snapshot().await)
}

#[tauri::command]
pub async fn list_repo_reviewers(
    state: State<'_, AppState>,
    repo_url: String,
    already_requested: Option<Vec<String>>,
    force_refresh: Option<bool>,
    pr_author_id: Option<String>,
) -> Result<Vec<GithubReviewerCandidate>, String> {
    let norm_repo = normalize_repo_url(&repo_url)
        .ok_or_else(|| format!("Invalid repository URL: {}", repo_url))?;
    let my_id = resolve_my_github_id(&state).await;
    let already = already_requested.unwrap_or_default();
    list_assignable_repo_reviewers(
        state.team_poller.api(),
        &norm_repo,
        my_id.as_deref(),
        pr_author_id.as_deref(),
        &already,
        force_refresh.unwrap_or(false),
    )
    .await
}

#[tauri::command]
pub async fn search_github_reviewers(
    state: State<'_, AppState>,
    repo_url: String,
    query: String,
    already_requested: Option<Vec<String>>,
    pr_author_id: Option<String>,
) -> Result<Vec<GithubReviewerCandidate>, String> {
    let norm_repo = normalize_repo_url(&repo_url)
        .ok_or_else(|| format!("Invalid repository URL: {}", repo_url))?;
    let my_id = resolve_my_github_id(&state).await;
    let already = already_requested.unwrap_or_default();
    search_github_reviewers_for_repo(
        state.team_poller.api(),
        &norm_repo,
        &query,
        my_id.as_deref(),
        pr_author_id.as_deref(),
        &already,
    )
    .await
}

#[tauri::command]
pub async fn list_auto_review_jobs(
    state: State<'_, AppState>,
) -> Result<Vec<AutoReviewJob>, String> {
    Ok(state.auto_review.list_jobs())
}

#[tauri::command]
pub async fn ack_auto_review_job(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
) -> Result<(), String> {
    state.auto_review.ack_job(&app, &request_id).await
}

#[tauri::command]
pub async fn cancel_auto_review_job(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
) -> Result<(), String> {
    state.auto_review.cancel_local_job(&app, &request_id).await;
    Ok(())
}

#[tauri::command]
pub async fn retry_auto_review_now(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
) -> Result<(), String> {
    state.auto_review.retry_job_now(&app, &request_id).await
}

#[tauri::command]
pub async fn rerun_auto_review_as_rereview(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
) -> Result<AutoReviewJob, String> {
    let my_github_id = resolve_my_github_id(&state).await;
    state
        .auto_review
        .rerun_job_as_rereview(
            &app,
            state.team_poller.api(),
            my_github_id.as_deref(),
            &request_id,
        )
        .await
}

pub(crate) async fn resolve_my_github_id(state: &State<'_, AppState>) -> Option<String> {
    let team = state.store.get_settings().await.team;
    if let Some(id) = normalize_github_id(&team.github_id_override) {
        return Some(id);
    }
    let snap = state.team_poller.snapshot().await;
    if let Some(id) = snap.github_id.and_then(|s| normalize_github_id(&s)) {
        return Some(id);
    }
    state
        .team_poller
        .detect_github_id(&state.store)
        .await
        .ok()
        .and_then(|s| normalize_github_id(&s))
}

#[tauri::command]
pub async fn get_repoless_cache_stats(
    state: State<'_, AppState>,
) -> Result<RepolessCacheStats, String> {
    let dir = state.store.local_dir().clone();
    tokio::task::spawn_blocking(move || get_repoless_cache_stats_sync(&dir))
        .await
        .map_err(|e| format!("Failed to read repoless cache stats: {}", e))
}

#[tauri::command]
pub async fn clear_repoless_repo_cache(state: State<'_, AppState>) -> Result<usize, String> {
    let dir = state.store.local_dir().clone();
    let active_repos: HashSet<String> = state
        .auto_review
        .list_jobs()
        .into_iter()
        .filter(|j| !matches!(j.phase, crate::team::jobs::AutoReviewJobPhase::Acked))
        .map(|j| normalize_path(&j.repo_path))
        .collect();
    tokio::task::spawn_blocking(move || clear_repoless_cache_sync(&dir, &active_repos))
        .await
        .map_err(|e| format!("Failed to clear repoless cache: {}", e))?
}
