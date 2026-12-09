use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::Serialize;
use tauri::{AppHandle, State};
use tokio::sync::Mutex;

use crate::commands::team::resolve_my_github_id;
use crate::git::inspect::run_git;
use crate::store::team_settings::ReviewModelTier;
use crate::team::author::{
    assign_pr_reviewers_via_gh, evaluate_track_b_candidate, fetch_pr_for_author_review,
    list_my_open_prs_via_gh, make_prompted_pr_key, normalize_selected_reviewers,
    resolve_project_repo_url, MyOpenPrItem, PrReviewCandidate, SubmitTeamReviewInput,
    SubmitTeamReviewResult, MAX_REVIEWERS_PER_REQUEST,
};
use crate::team::github_api::parse_rfc3339_ms;
use crate::team::marker::{
    remove_reviewer_from_jjdr_marker, upsert_jjdr_review_marker,
    upsert_jjdr_review_marker_with_tiers,
};
use crate::team::remotes::{
    extract_repo_url_from_pr_url, match_project_for_repo, resolve_author_candidate_repos,
};
use crate::team::types::{
    normalize_github_id, normalize_repo_url, MyAuthoredOpenPr, ReviewRequestWithAssignments,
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
pub async fn inspect_pr_for_review_request(
    state: State<'_, AppState>,
    project_id: String,
    worktree_path: String,
    pr_number: u64,
    pr_url_hint: Option<String>,
    manual: bool,
) -> Result<PrReviewCandidate, String> {
    let projects = state.store.list_projects().await;
    let my_github_id = resolve_my_github_id(&state).await;

    let project = if let Some(found) = projects.iter().find(|p| p.id == project_id).cloned() {
        found
    } else if let Some(hint_repo) = pr_url_hint
        .as_deref()
        .and_then(extract_repo_url_from_pr_url)
    {
        match_project_for_repo(&projects, &hint_repo, my_github_id.as_deref())
            .await
            .map(|(p, _)| p)
            .ok_or_else(|| {
                format!(
                    "등록된 로컬 프로젝트 중 '{}'와 일치하는 레포를 찾지 못했습니다.",
                    hint_repo
                )
            })?
    } else {
        return Err(format!("Project not found: {}", project_id));
    };

    let effective_worktree_path = if worktree_path.trim().is_empty() {
        project.repo_path.clone()
    } else {
        worktree_path
    };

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
        worktree_path: effective_worktree_path,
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

    // Normalize per-reviewer tiers (default to Medium for any selected reviewer without an explicit tier)
    let mut normalized_tiers: BTreeMap<String, ReviewModelTier> = BTreeMap::new();
    for (k, &tier) in &input.reviewer_tiers {
        if let Some(norm_k) = normalize_github_id(k) {
            normalized_tiers.insert(norm_k, tier);
        }
    }
    let mut selected_tiers: BTreeMap<String, ReviewModelTier> = BTreeMap::new();
    for r in &reviewers {
        let tier = normalized_tiers
            .get(r)
            .copied()
            .unwrap_or(ReviewModelTier::Medium);
        selected_tiers.insert(r.clone(), tier);
    }

    // 1. Fetch latest PR detail and embed the hidden v2 marker (`reviewer_tiers`) FIRST so
    //    reviewer PCs never observe `requested_reviewers` before the requested tier is recorded.
    let (cached_reviews, cached_comments) = state
        .team_poller
        .cached_reviews_and_comments(&norm_repo, input.pr_number)
        .await;
    let mut latest_reviewer_activity_ms: i64 = 0;
    for rev in &cached_reviews {
        let matched = rev
            .user
            .as_ref()
            .and_then(|u| normalize_github_id(&u.login))
            .map(|id| reviewers.contains(&id))
            .unwrap_or(false);
        if matched {
            if let Some(ts) = rev.submitted_at.as_deref().and_then(parse_rfc3339_ms) {
                latest_reviewer_activity_ms = latest_reviewer_activity_ms.max(ts);
            }
        }
    }
    for cmt in &cached_comments {
        let matched = cmt
            .user
            .as_ref()
            .and_then(|u| normalize_github_id(&u.login))
            .map(|id| reviewers.contains(&id))
            .unwrap_or(false);
        if matched {
            if let Some(ts) = parse_rfc3339_ms(&cmt.created_at)
                .or_else(|| parse_rfc3339_ms(&cmt.updated_at))
            {
                latest_reviewer_activity_ms = latest_reviewer_activity_ms.max(ts);
            }
        }
    }
    let now_ms = Utc::now().timestamp_millis();
    let mut effective_sha = input.head_sha.clone();
    let mut updated_pr_for_cache = None;
    let body_res = match state
        .team_poller
        .api()
        .fetch_pr_detail(&norm_repo, input.pr_number)
        .await
    {
        Ok(mut pr_detail) => {
            let current_body = pr_detail.body.clone().unwrap_or_default();
            if !pr_detail.head.sha.trim().is_empty() {
                effective_sha = pr_detail.head.sha.clone();
            }
            let pr_updated_ms = parse_rfc3339_ms(&pr_detail.updated_at).unwrap_or(0);
            let effective_req_ts = now_ms
                .max(pr_updated_ms.saturating_add(1_000))
                .max(latest_reviewer_activity_ms.saturating_add(1_000));
            let next_body = upsert_jjdr_review_marker_with_tiers(
                &current_body,
                &reviewers,
                Some(&selected_tiers),
                &effective_sha,
                effective_req_ts,
            );
            let res = state
                .team_poller
                .api()
                .update_pr_body(&norm_repo, input.pr_number, &next_body)
                .await;
            if res.is_ok() {
                pr_detail.body = Some(next_body);
                pr_detail.updated_at = chrono::DateTime::from_timestamp_millis(effective_req_ts)
                    .map(|dt| dt.to_rfc3339())
                    .unwrap_or_else(|| Utc::now().to_rfc3339());
                for r in &reviewers {
                    if !pr_detail
                        .requested_reviewers
                        .iter()
                        .any(|u| normalize_github_id(&u.login).as_deref() == Some(r.as_str()))
                    {
                        pr_detail
                            .requested_reviewers
                            .push(crate::team::github_api::GhRestUser {
                                login: r.clone(),
                                name: None,
                                avatar_url: None,
                            });
                    }
                }
                updated_pr_for_cache = Some(pr_detail);
            }
            res
        }
        Err(err) => Err(err),
    };
    if let Err(err) = body_res {
        return Err(format!(
            "Failed to tag PR with jjdr auto-review marker before requesting reviewers: {}",
            err
        ));
    }

    // 2. Assign reviewers on GitHub AFTER the marker v2 tier metadata is persisted.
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

    // Guarantee this repo is watched & clear stale ETag before optimistic upsert + delayed re-poll
    state.team_poller.add_extra_watched_repo(&norm_repo).await;
    state.team_poller.api().clear_etags_for_repo(&norm_repo);
    if let Some(ref pr_for_cache) = updated_pr_for_cache {
        let optimistic = crate::team::poller::build_authored_review_entry_with_comments(
            &norm_repo,
            pr_for_cache,
            &cached_reviews,
            &cached_comments,
        );
        if !optimistic.assignments.is_empty() {
            state
                .team_poller
                .upsert_authored_review_optimistic(&app, optimistic)
                .await;
        }
    }

    let key = make_prompted_pr_key(&norm_repo, input.pr_number, &effective_sha);
    if let Ok(mut guard) = state.prompted_prs.lock() {
        guard.mark(key);
    }

    state.team_diagnostics.record(
        "author",
        "rerequested",
        &norm_repo,
        input.pr_number,
        "review_requested",
        Some(format!(
            "요청 대상: {}",
            reviewers
                .iter()
                .map(|r| {
                    let tier = selected_tiers
                        .get(r)
                        .copied()
                        .unwrap_or(ReviewModelTier::Medium);
                    format!("@{}({})", r, tier.label_ko())
                })
                .collect::<Vec<_>>()
                .join(", ")
        )),
    );

    // Trigger immediate + 2.5s delayed verification poll to guard against GitHub read-replica lag
    let poller = Arc::clone(&state.team_poller);
    let store = Arc::clone(&state.store);
    let repo_for_poll = norm_repo.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        let team = store.get_settings().await.team;
        if team.enabled {
            let _ = poller.run_poll_cycle(&app, &store, &team).await;
            tokio::time::sleep(std::time::Duration::from_millis(3000)).await;
            poller.api().clear_etags_for_repo(&repo_for_poll);
            let latest_team = store.get_settings().await.team;
            if latest_team.enabled {
                let _ = poller.run_poll_cycle(&app, &store, &latest_team).await;
            }
        }
    });

    Ok(SubmitTeamReviewResult {
        reviewers_sent: reviewers,
        gh_assigned: true,
        gh_error: None,
    })
}

/// Shared atomic multi-reviewer re-request helper: performs a single `fetch_pr_detail`,
/// single marker v2 `update_pr_body`, single `request_pr_reviewers`, and single optimistic
/// cache update so concurrent per-reviewer re-requests can never race on the PR body marker.
async fn rerequest_authored_team_reviewers_inner(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_url: String,
    pr_number: u64,
    reviewer_ids: Vec<String>,
    reviewer_tiers: Option<BTreeMap<String, ReviewModelTier>>,
) -> Result<(), String> {
    let norm_repo = normalize_repo_url(&repo_url)
        .ok_or_else(|| format!("Invalid repository URL: {}", repo_url))?;
    let mut reviewers: Vec<String> = Vec::new();
    for raw in reviewer_ids {
        if let Some(norm) = normalize_github_id(&raw) {
            if !reviewers.iter().any(|r| r == &norm) {
                reviewers.push(norm);
            }
        }
    }
    if reviewers.is_empty() {
        return Err("Invalid reviewer IDs".to_string());
    }

    let mut pr_detail = state
        .team_poller
        .api()
        .fetch_pr_detail(&norm_repo, pr_number)
        .await
        .map_err(|e| format!("PR 상세 조회 실패: {}", e))?;

    let (cached_reviews, cached_comments) = state
        .team_poller
        .cached_reviews_and_comments(&norm_repo, pr_number)
        .await;
    let mut latest_reviewer_activity_ms: i64 = 0;
    for rev in &cached_reviews {
        if let Some(login) = rev.user.as_ref().and_then(|u| normalize_github_id(&u.login)) {
            if reviewers.iter().any(|r| r == &login) {
                if let Some(ts) = rev.submitted_at.as_deref().and_then(parse_rfc3339_ms) {
                    latest_reviewer_activity_ms = latest_reviewer_activity_ms.max(ts);
                }
            }
        }
    }
    for cmt in &cached_comments {
        if let Some(login) = cmt.user.as_ref().and_then(|u| normalize_github_id(&u.login)) {
            if reviewers.iter().any(|r| r == &login) {
                if let Some(ts) = parse_rfc3339_ms(&cmt.created_at)
                    .or_else(|| parse_rfc3339_ms(&cmt.updated_at))
                {
                    latest_reviewer_activity_ms = latest_reviewer_activity_ms.max(ts);
                }
            }
        }
    }

    let current_body = pr_detail.body.clone().unwrap_or_default();
    let now_ms = Utc::now().timestamp_millis();
    let pr_updated_ms = parse_rfc3339_ms(&pr_detail.updated_at).unwrap_or(0);
    let effective_req_ts = now_ms
        .max(pr_updated_ms.saturating_add(1_000))
        .max(latest_reviewer_activity_ms.saturating_add(1_000));
    let normalized_tiers: Option<BTreeMap<String, ReviewModelTier>> = reviewer_tiers
        .map(|raw_map| {
            raw_map
                .into_iter()
                .filter_map(|(k, v)| normalize_github_id(&k).map(|nk| (nk, v)))
                .collect::<BTreeMap<_, _>>()
        })
        .filter(|m| !m.is_empty());
    let next_body = if let Some(ref tier_map) = normalized_tiers {
        upsert_jjdr_review_marker_with_tiers(
            &current_body,
            &reviewers,
            Some(tier_map),
            &pr_detail.head.sha,
            effective_req_ts,
        )
    } else {
        upsert_jjdr_review_marker(&current_body, &reviewers, &pr_detail.head.sha, effective_req_ts)
    };
    state
        .team_poller
        .api()
        .update_pr_body(&norm_repo, pr_number, &next_body)
        .await
        .map_err(|e| format!("PR 마커 갱신 실패: {}", e))?;

    state
        .team_poller
        .api()
        .request_pr_reviewers(&norm_repo, pr_number, &reviewers)
        .await
        .map_err(|e| format!("GitHub 리뷰 재요청 실패: {}", e))?;

    state.team_poller.add_extra_watched_repo(&norm_repo).await;
    state.team_poller.api().clear_etags_for_repo(&norm_repo);
    pr_detail.body = Some(next_body);
    pr_detail.updated_at = chrono::DateTime::from_timestamp_millis(effective_req_ts)
        .map(|dt| dt.to_rfc3339())
        .unwrap_or_else(|| Utc::now().to_rfc3339());
    for reviewer in &reviewers {
        if !pr_detail
            .requested_reviewers
            .iter()
            .any(|u| normalize_github_id(&u.login).as_deref() == Some(reviewer.as_str()))
        {
            pr_detail
                .requested_reviewers
                .push(crate::team::github_api::GhRestUser {
                    login: reviewer.clone(),
                    name: None,
                    avatar_url: None,
                });
        }
    }
    let optimistic = crate::team::poller::build_authored_review_entry_with_comments(
        &norm_repo,
        &pr_detail,
        &cached_reviews,
        &cached_comments,
    );
    if !optimistic.assignments.is_empty() {
        state
            .team_poller
            .upsert_authored_review_optimistic(&app, optimistic)
            .await;
    }

    let targets_desc = reviewers
        .iter()
        .map(|r| {
            if let Some(tier) = normalized_tiers.as_ref().and_then(|m| m.get(r)) {
                format!("@{}({})", r, tier.label_ko())
            } else {
                format!("@{}", r)
            }
        })
        .collect::<Vec<_>>()
        .join(", ");
    state.team_diagnostics.record(
        "author",
        "rerequested",
        &norm_repo,
        pr_number,
        if reviewers.len() > 1 {
            "batch_rerequest"
        } else {
            "one_click_rerequest"
        },
        Some(format!("{} 리뷰 재요청 완료", targets_desc)),
    );

    let poller = Arc::clone(&state.team_poller);
    let store = Arc::clone(&state.store);
    let repo_for_poll = norm_repo.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        let team = store.get_settings().await.team;
        if team.enabled {
            let _ = poller.run_poll_cycle(&app, &store, &team).await;
            tokio::time::sleep(std::time::Duration::from_millis(3000)).await;
            poller.api().clear_etags_for_repo(&repo_for_poll);
            let latest_team = store.get_settings().await.team;
            if latest_team.enabled {
                let _ = poller.run_poll_cycle(&app, &store, &latest_team).await;
            }
        }
    });

    Ok(())
}

/// 1-click author re-request for a specific reviewer chip on Outgoing Reviews.
/// Re-assigns the reviewer on GitHub AND updates ONLY that reviewer's `reviewer_ts` (and optional
/// `model_tier`) in the hidden v2 marker with the latest PR `head.sha`.
#[tauri::command]
pub async fn rerequest_authored_team_review(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_url: String,
    pr_number: u64,
    reviewer_id: String,
    model_tier: Option<ReviewModelTier>,
) -> Result<(), String> {
    let reviewer = normalize_github_id(&reviewer_id)
        .ok_or_else(|| format!("Invalid reviewer ID: {}", reviewer_id))?;
    let reviewer_tiers = model_tier.map(|tier| {
        let mut map = BTreeMap::new();
        map.insert(reviewer.clone(), tier);
        map
    });
    rerequest_authored_team_reviewers_inner(
        app,
        state,
        repo_url,
        pr_number,
        vec![reviewer],
        reviewer_tiers,
    )
    .await
}

/// Atomic batch author re-request for multiple reviewers on the same PR.
#[tauri::command]
pub async fn rerequest_authored_team_reviews(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_url: String,
    pr_number: u64,
    reviewer_ids: Vec<String>,
    reviewer_tiers: Option<BTreeMap<String, ReviewModelTier>>,
) -> Result<(), String> {
    rerequest_authored_team_reviewers_inner(
        app,
        state,
        repo_url,
        pr_number,
        reviewer_ids,
        reviewer_tiers,
    )
    .await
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
pub async fn list_my_authored_open_prs(
    state: State<'_, AppState>,
) -> Result<Vec<MyAuthoredOpenPr>, String> {
    let team = state.store.get_settings().await.team;
    if !team.enabled {
        return Ok(Vec::new());
    }
    Ok(state.team_poller.list_my_authored_open_prs().await)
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

#[derive(Debug, Clone, Serialize)]
pub struct WorktreePushStatus {
    pub dirty_count: usize,
    pub ahead_count: usize,
    pub local_head_sha: String,
    pub remote_pr_head_sha: String,
    pub pushed: bool,
}

#[tauri::command]
pub async fn inspect_worktree_push_status(
    state: State<'_, AppState>,
    worktree_path: Option<String>,
    repo_url: String,
    pr_number: u64,
    base_head_sha: String,
) -> Result<WorktreePushStatus, String> {
    let norm_repo = normalize_repo_url(&repo_url)
        .ok_or_else(|| format!("Invalid repository URL: {}", repo_url))?;

    let wt_trimmed = worktree_path.unwrap_or_default().trim().to_string();
    let (dirty_count, ahead_count, local_head_sha) = if !wt_trimmed.is_empty() {
        let wt_path = Path::new(&wt_trimmed);
        if wt_path.exists() {
            let (status_res, rev_res, ahead_res) = tokio::join!(
                run_git(wt_path, &["status", "--porcelain"]),
                run_git(wt_path, &["rev-parse", "HEAD"]),
                run_git(wt_path, &["rev-list", "--count", "@{u}..HEAD"]),
            );
            let dirty = status_res
                .map(|s| s.lines().filter(|l| !l.trim().is_empty()).count())
                .unwrap_or(0);
            let sha = rev_res.map(|s| s.trim().to_string()).unwrap_or_default();
            let ahead = ahead_res
                .ok()
                .and_then(|s| s.trim().parse::<usize>().ok())
                .unwrap_or(0);
            (dirty, ahead, sha)
        } else {
            (0, 0, String::new())
        }
    } else {
        (0, 0, String::new())
    };

    let remote_pr_head_sha = match state
        .team_poller
        .api()
        .fetch_pr_detail(&norm_repo, pr_number)
        .await
    {
        Ok(detail) => detail.head.sha.trim().to_string(),
        Err(_) => String::new(),
    };

    let base_trimmed = base_head_sha.trim();
    let pushed = !remote_pr_head_sha.is_empty()
        && !base_trimmed.is_empty()
        && !remote_pr_head_sha.eq_ignore_ascii_case(base_trimmed);

    Ok(WorktreePushStatus {
        dirty_count,
        ahead_count,
        local_head_sha,
        remote_pr_head_sha,
        pushed,
    })
}
