use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use tauri::{AppHandle, State};
use tokio::sync::Mutex;

use crate::team::author::{
    assign_pr_reviewers_via_gh, evaluate_track_b_candidate, fetch_pr_for_author_review,
    list_my_open_prs_via_gh, make_prompted_pr_key, normalize_selected_reviewers,
    resolve_project_repo_url, MyOpenPrItem, PrReviewCandidate, SubmitTeamReviewInput,
    SubmitTeamReviewResult, MAX_REVIEWERS_PER_REQUEST,
};
use crate::team::jobs::AutoReviewJob;
use crate::team::marker::{remove_reviewer_from_jjdr_marker, upsert_jjdr_review_marker};
use crate::team::remotes::{extract_repo_url_from_pr_url, resolve_author_candidate_repos};
use crate::team::reviewers::{list_assignable_repo_reviewers, search_github_reviewers_for_repo};
use crate::team::types::{
    normalize_github_id, normalize_repo_url, GithubReviewerCandidate, GithubTestResult,
    ReviewRequestWithAssignments, TeamStatusSnapshot,
};
use crate::AppState;

const OPEN_PR_CACHE_TTL: Duration = Duration::from_secs(20);
const OPEN_PR_CACHE_PRUNE_TTL: Duration = Duration::from_secs(60);

fn open_pr_cache() -> &'static Mutex<HashMap<String, (Instant, Vec<MyOpenPrItem>)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, Vec<MyOpenPrItem>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

async fn open_pr_project_lock(project_id: &str) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    let map = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().await;
    if guard.len() > 64 {
        guard.retain(|_, v| Arc::strong_count(v) > 1);
    }
    Arc::clone(
        guard
            .entry(project_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(()))),
    )
}

#[tauri::command]
pub async fn get_team_status(state: State<'_, AppState>) -> Result<TeamStatusSnapshot, String> {
    Ok(state.team_poller.snapshot().await)
}

#[tauri::command]
pub async fn test_github_auto_review_connection(
    state: State<'_, AppState>,
    host_override: Option<String>,
) -> Result<GithubTestResult, String> {
    Ok(state
        .team_poller
        .test_github_connection_with_host(&state.store, host_override.as_deref())
        .await)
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
) -> Result<Vec<GithubReviewerCandidate>, String> {
    let norm_repo = normalize_repo_url(&repo_url)
        .ok_or_else(|| format!("Invalid repository URL: {}", repo_url))?;
    let my_id = resolve_my_github_id(&state).await;
    let already = already_requested.unwrap_or_default();
    list_assignable_repo_reviewers(
        state.team_poller.api(),
        &norm_repo,
        my_id.as_deref(),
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
    state.auto_review.ack_job(&app, &request_id).await;
    Ok(())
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

async fn resolve_my_github_id(state: &State<'_, AppState>) -> Option<String> {
    let snap = state.team_poller.snapshot().await;
    if let Some(id) = snap.github_id.and_then(|s| normalize_github_id(&s)) {
        return Some(id);
    }
    let team = state.store.get_settings().await.team;
    if let Some(id) = normalize_github_id(&team.github_id_override) {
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
pub async fn inspect_pr_for_review_request(
    state: State<'_, AppState>,
    project_id: String,
    worktree_path: String,
    pr_number: u64,
    pr_url_hint: Option<String>,
    manual: bool,
) -> Result<PrReviewCandidate, String> {
    let projects = state.store.list_projects().await;
    let project = projects
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| format!("Project not found: {}", project_id))?;

    let my_github_id = resolve_my_github_id(&state).await;
    let candidate_repos = resolve_author_candidate_repos(
        Path::new(&project.repo_path),
        pr_url_hint.as_deref(),
        my_github_id.as_deref(),
    )
    .await;
    if candidate_repos.is_empty() {
        return Err("git remote is not configured for this project".to_string());
    }

    let mut fetched: Option<(String, crate::team::author::AuthorPrDetails)> = None;
    let mut last_err = String::new();
    for cand in &candidate_repos {
        match fetch_pr_for_author_review(&project.repo_path, cand, pr_number).await {
            Ok(details) => {
                let canonical = extract_repo_url_from_pr_url(&details.pr_url)
                    .unwrap_or_else(|| cand.clone());
                fetched = Some((canonical, details));
                break;
            }
            Err(err) => {
                last_err = err;
            }
        }
    }
    let (repo_url, details) = fetched.ok_or_else(|| {
        if last_err.is_empty() {
            format!("PR #{} not found in configured remotes", pr_number)
        } else {
            last_err
        }
    })?;

    let key = make_prompted_pr_key(&repo_url, details.pr_number, &details.head_sha);
    let already_prompted = state
        .prompted_prs
        .lock()
        .map(|guard| guard.has(&key))
        .unwrap_or(false);

    let eval = evaluate_track_b_candidate(
        &details,
        my_github_id.as_deref(),
        Utc::now().timestamp_millis(),
        already_prompted,
        manual,
    );

    let pr_url = if !details.pr_url.trim().is_empty() {
        details.pr_url
    } else {
        pr_url_hint.unwrap_or_default()
    };

    Ok(PrReviewCandidate {
        repo_url,
        project_id: project.id,
        project_name: project.name,
        worktree_path,
        pr_number: details.pr_number,
        pr_url,
        pr_title: details.pr_title,
        base_branch: details.base_branch,
        head_branch: details.head_branch,
        head_sha: details.head_sha,
        author_id: details.author_id,
        is_draft: details.is_draft,
        created_at_ms: details.created_at_ms,
        already_requested_reviewers: details.already_requested_reviewers,
        eligible_for_auto_prompt: eval.eligible,
        skip_reason: eval.skip_reason,
    })
}

#[tauri::command]
pub async fn submit_team_review_request(
    app: AppHandle,
    state: State<'_, AppState>,
    input: SubmitTeamReviewInput,
) -> Result<SubmitTeamReviewResult, String> {
    let projects = state.store.list_projects().await;
    let project = projects
        .into_iter()
        .find(|p| p.id == input.project_id)
        .ok_or_else(|| format!("Project not found: {}", input.project_id))?;

    let author_id = resolve_my_github_id(&state).await.ok_or_else(|| {
        "GitHub ID is not configured (detect or enter it in Team Settings)".to_string()
    })?;

    let reviewers = normalize_selected_reviewers(
        &input.reviewer_ids,
        Some(&author_id),
        MAX_REVIEWERS_PER_REQUEST,
    );
    if reviewers.is_empty() {
        return Err("Select at least one valid GitHub reviewer (excluding yourself)".to_string());
    }

    let norm_repo = match normalize_repo_url(&input.repo_url)
        .or_else(|| extract_repo_url_from_pr_url(&input.pr_url))
    {
        Some(url) => url,
        None => resolve_project_repo_url(&project.repo_path).await?,
    };

    // Primary: GitHub REST API (`POST /repos/{o}/{r}/pulls/{n}/requested_reviewers`)
    // Fallback: `gh pr edit --add-reviewer`
    let assign_res = match state
        .team_poller
        .api()
        .request_pr_reviewers(&norm_repo, input.pr_number, &reviewers)
        .await
    {
        Ok(()) => Ok(()),
        Err(api_err) => {
            match assign_pr_reviewers_via_gh(
                &project.repo_path,
                &norm_repo,
                input.pr_number,
                &reviewers,
            )
            .await
            {
                Ok(()) => Ok(()),
                Err(gh_err) => Err(format!("{} (gh fallback: {})", api_err, gh_err)),
            }
        }
    };

    if let Err(err) = assign_res {
        return Err(format!("GitHub reviewer assignment failed: {}", err));
    }

    // Embed hidden `<!-- jjdr:auto-review {...} -->` marker in PR body so ONLY reviews
    // requested through jjdr trigger automatic AI reviews on reviewer PCs (even when the PR
    // was created earlier on GitHub Web / CLI before requesting review from jjdr).
    let now_ms = Utc::now().timestamp_millis();
    let body_res = match state
        .team_poller
        .api()
        .fetch_pr_body(&norm_repo, input.pr_number)
        .await
    {
        Ok(current_body) => {
            let next_body =
                upsert_jjdr_review_marker(&current_body, &reviewers, &input.head_sha, now_ms);
            state
                .team_poller
                .api()
                .update_pr_body(&norm_repo, input.pr_number, &next_body)
                .await
        }
        Err(err) => Err(err),
    };
    if let Err(err) = body_res {
        return Err(format!(
            "Reviewers were assigned on GitHub, but failed to tag PR for jjdr auto-review: {}",
            err
        ));
    }

    let key = make_prompted_pr_key(&norm_repo, input.pr_number, &input.head_sha);
    if let Ok(mut guard) = state.prompted_prs.lock() {
        guard.mark(key);
    }

    // Trigger immediate background poll so Outgoing view reflects the newly requested reviewers
    let poller = Arc::clone(&state.team_poller);
    let store = Arc::clone(&state.store);
    tauri::async_runtime::spawn(async move {
        let team = store.get_settings().await.team;
        if team.enabled {
            let _ = poller.run_poll_cycle(&app, &store, &team).await;
        }
    });

    Ok(SubmitTeamReviewResult {
        reviewers_sent: reviewers,
        gh_assigned: true,
        gh_error: None,
    })
}

#[tauri::command]
pub async fn dismiss_pr_review_prompt(
    state: State<'_, AppState>,
    repo_url: String,
    pr_number: u64,
    head_sha: String,
) -> Result<(), String> {
    let key = make_prompted_pr_key(&repo_url, pr_number, &head_sha);
    if let Ok(mut guard) = state.prompted_prs.lock() {
        guard.mark(key);
    }
    Ok(())
}

#[tauri::command]
pub async fn list_my_open_prs(
    state: State<'_, AppState>,
    project_id: String,
    force_refresh: Option<bool>,
) -> Result<Vec<MyOpenPrItem>, String> {
    let projects = state.store.list_projects().await;
    let project = projects
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| format!("Project not found: {}", project_id))?;

    let force = force_refresh.unwrap_or(false);
    let proj_lock = open_pr_project_lock(&project_id).await;
    let _in_flight = proj_lock.lock().await;

    if !force {
        let guard = open_pr_cache().lock().await;
        if let Some((cached_at, items)) = guard.get(&project_id) {
            if cached_at.elapsed() < OPEN_PR_CACHE_TTL {
                return Ok(items.clone());
            }
        }
    }

    let my_github_id = resolve_my_github_id(&state).await;
    let candidate_repos = resolve_author_candidate_repos(
        Path::new(&project.repo_path),
        None,
        my_github_id.as_deref(),
    )
    .await;
    if candidate_repos.is_empty() {
        return Err("git remote is not configured for this project".to_string());
    }

    let mut items: Vec<MyOpenPrItem> = Vec::new();
    let mut succeeded = false;
    let mut last_err = String::new();
    for cand in &candidate_repos {
        match list_my_open_prs_via_gh(&project.repo_path, cand).await {
            Ok(list) => {
                succeeded = true;
                if !list.is_empty() {
                    items = list;
                    break;
                }
            }
            Err(err) => {
                last_err = err;
            }
        }
    }
    if !succeeded {
        return Err(if last_err.is_empty() {
            "gh pr list failed".to_string()
        } else {
            last_err
        });
    }

    {
        let mut guard = open_pr_cache().lock().await;
        guard.retain(|_, (ts, _)| ts.elapsed() < OPEN_PR_CACHE_PRUNE_TTL);
        guard.insert(project_id, (Instant::now(), items.clone()));
    }

    Ok(items)
}

#[tauri::command]
pub async fn list_authored_team_reviews(
    state: State<'_, AppState>,
) -> Result<Vec<ReviewRequestWithAssignments>, String> {
    let team = state.store.get_settings().await.team;
    if !team.enabled {
        return Ok(Vec::new());
    }
    Ok(state.team_poller.list_authored_reviews().await)
}

#[tauri::command]
pub async fn cancel_authored_team_review(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_url: String,
    pr_number: u64,
    reviewer_id: String,
) -> Result<(), String> {
    let norm_repo = normalize_repo_url(&repo_url)
        .ok_or_else(|| format!("Invalid repository URL: {}", repo_url))?;
    let reviewer = normalize_github_id(&reviewer_id)
        .ok_or_else(|| format!("Invalid reviewer ID: {}", reviewer_id))?;

    state
        .team_poller
        .api()
        .remove_pr_reviewers(&norm_repo, pr_number, std::slice::from_ref(&reviewer))
        .await?;

    // Best-effort: remove cancelled reviewer from hidden jjdr PR body marker too
    if let Ok(current_body) = state
        .team_poller
        .api()
        .fetch_pr_body(&norm_repo, pr_number)
        .await
    {
        let next_body = remove_reviewer_from_jjdr_marker(
            &current_body,
            &reviewer,
            Utc::now().timestamp_millis(),
        );
        if next_body != current_body {
            let _ = state
                .team_poller
                .api()
                .update_pr_body(&norm_repo, pr_number, &next_body)
                .await;
        }
    }

    let poller = Arc::clone(&state.team_poller);
    let store = Arc::clone(&state.store);
    tauri::async_runtime::spawn(async move {
        let team = store.get_settings().await.team;
        if team.enabled {
            let _ = poller.run_poll_cycle(&app, &store, &team).await;
        }
    });
    Ok(())
}
