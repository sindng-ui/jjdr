use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use chrono::Utc;
use tauri::{AppHandle, State};

use crate::commands::team::resolve_my_github_id;
use crate::commands::team_author_helpers::{
    apply_duplicate_request_guard, apply_optimistic_requested_reviewers, cancel_pr_review_on_github,
    compute_effective_request_ts, ensure_pr_is_open, fetch_fresh_reviews_and_comments_for_guard,
    fetch_my_open_prs_for_local_project, format_reviewer_targets_desc,
    inspect_pr_remote_fallback_for_project, inspect_remote_pr_for_review_request,
    inspect_worktree_push_status_inner, open_pr_cache, open_pr_project_lock, pr_marker_lock,
    short_sha_label, try_list_my_open_prs_from_poller_cache, RerequestTeamReviewResult,
    OPEN_PR_CACHE_PRUNE_TTL, OPEN_PR_CACHE_TTL,
};
pub use crate::commands::team_author_helpers::WorktreePushStatus;
use crate::store::team_settings::ReviewModelTier;
use crate::team::author::{
    evaluate_track_b_candidate, fetch_pr_for_author_review, make_prompted_pr_key,
    normalize_selected_reviewers, resolve_project_repo_url, MyOpenPrItem, PrReviewCandidate,
    SubmitTeamReviewInput, SubmitTeamReviewResult, MAX_REVIEWERS_PER_REQUEST,
};
use crate::team::author_assign::{assign_reviewers_with_partial_fallback, filter_out_pr_author};
use crate::team::marker::upsert_jjdr_review_marker_full;
use crate::team::remotes::{
    extract_repo_url_from_pr_url, match_project_for_repo, resolve_author_candidate_repos,
};
use crate::team::types::{
    normalize_github_id, normalize_repo_url, MyAuthoredOpenPr, ReviewRequestWithAssignments,
};
use crate::AppState;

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
        match match_project_for_repo(&projects, &hint_repo, my_github_id.as_deref()).await {
            Some((p, _)) => p,
            None => {
                return inspect_remote_pr_for_review_request(
                    state.team_poller.api(),
                    pr_url_hint.as_deref().unwrap_or(&hint_repo),
                    pr_number,
                )
                .await;
            }
        }
    } else if let Some(hint) = pr_url_hint.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return inspect_remote_pr_for_review_request(state.team_poller.api(), hint, pr_number)
            .await;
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
    if fetched.is_none() {
        if let Some(remote) = inspect_pr_remote_fallback_for_project(
            state.team_poller.api(),
            &candidate_repos,
            pr_number,
            &project.id,
            &project.name,
            &effective_worktree_path,
            my_github_id.as_deref(),
            &state.prompted_prs,
            manual,
        )
        .await
        {
            return Ok(remote);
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
    let project = projects.into_iter().find(|p| p.id == input.project_id);
    if project.is_none() && !input.project_id.starts_with("remote:") {
        return Err(format!("Project not found: {}", input.project_id));
    }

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
        None => match project.as_ref() {
            Some(proj) => resolve_project_repo_url(&proj.repo_path).await?,
            None => {
                return Err(format!(
                    "Unable to resolve repository URL for remote project: {}",
                    input.project_id
                ))
            }
        },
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

    let pr_lock = pr_marker_lock(&norm_repo, input.pr_number);
    let _pr_guard = pr_lock.lock().await;

    // 1. Fetch latest PR detail + fresh ETag-cached reviews/comments to guard against
    //    duplicate same-SHA requests BEFORE mutating the PR body marker or GitHub reviewers.
    let mut pr_detail = state
        .team_poller
        .api()
        .fetch_pr_detail(&norm_repo, input.pr_number)
        .await
        .map_err(|err| {
            format!(
                "Failed to fetch PR detail before requesting reviewers: {}",
                err
            )
        })?;
    ensure_pr_is_open(&pr_detail, input.pr_number)?;
    let reviewers = filter_out_pr_author(
        &reviewers,
        pr_detail.user.as_ref().map(|u| u.login.as_str()),
    );
    if reviewers.is_empty() {
        return Err(
            "PR 작성자 본인에게는 리뷰를 요청할 수 없습니다. 다른 팀원을 선택해 주세요."
                .to_string(),
        );
    }
    selected_tiers.retain(|k, _| reviewers.iter().any(|r| r == k));
    let current_body = pr_detail.body.clone().unwrap_or_default();
    let effective_sha = if !pr_detail.head.sha.trim().is_empty() {
        pr_detail.head.sha.clone()
    } else {
        input.head_sha.clone()
    };
    let (cached_reviews, cached_comments) =
        fetch_fresh_reviews_and_comments_for_guard(&state.team_poller, &norm_repo, input.pr_number)
            .await;

    let fallback_marker = state
        .team_poller
        .tracked_fallback_marker(&norm_repo, input.pr_number);
    let partition = apply_duplicate_request_guard(
        &state.team_diagnostics,
        &norm_repo,
        input.pr_number,
        &current_body,
        fallback_marker.as_ref(),
        &effective_sha,
        &reviewers,
        Some(&selected_tiers),
        &cached_reviews,
        &cached_comments,
    );
    let skipped_reviewers = partition.skipped_already_reviewed;
    let reviewers = partition.allowed;
    if reviewers.is_empty() {
        return Ok(SubmitTeamReviewResult {
            reviewers_sent: Vec::new(),
            skipped_reviewers,
            failed_reviewers: Vec::new(),
            gh_assigned: false,
            gh_error: None,
        });
    }
    selected_tiers.retain(|k, _| reviewers.iter().any(|r| r == k));

    let now_ms = Utc::now().timestamp_millis();
    let effective_req_ts_used = compute_effective_request_ts(
        state.team_poller.api(),
        &pr_detail,
        &reviewers,
        &cached_reviews,
        &cached_comments,
    );
    let next_body = upsert_jjdr_review_marker_full(
        &current_body,
        &reviewers,
        Some(&selected_tiers),
        &effective_sha,
        effective_req_ts_used,
        false,
        fallback_marker.as_ref(),
    );
    state
        .team_poller
        .api()
        .update_pr_body(&norm_repo, input.pr_number, &next_body)
        .await
        .map_err(|err| {
            format!(
                "Failed to tag PR with jjdr auto-review marker before requesting reviewers: {}",
                err
            )
        })?;

    // 2. Assign reviewers on GitHub AFTER the marker v2 tier metadata is persisted.
    // Supports HTTP 422 partial-success fallback + explicit rollback failure warnings.
    let assign_outcome = assign_reviewers_with_partial_fallback(
        state.team_poller.api(),
        &norm_repo,
        input.pr_number,
        &reviewers,
        Some(&selected_tiers),
        &effective_sha,
        effective_req_ts_used,
        &current_body,
        next_body,
        project.as_ref().map(|p| p.repo_path.as_str()),
        false,
        fallback_marker.as_ref(),
    )
    .await
    .map_err(|err| format!("GitHub reviewer assignment failed: {}", err))?;

    let reviewers = assign_outcome.assigned;
    let failed_reviewers = assign_outcome.failed;
    let assign_warning = assign_outcome.warning;
    selected_tiers.retain(|k, _| reviewers.iter().any(|r| r == k));

    apply_optimistic_requested_reviewers(
        &mut pr_detail,
        &reviewers,
        assign_outcome.final_body,
        effective_req_ts_used,
        state.team_poller.api().estimated_server_now_ms(),
    );
    let updated_pr_for_cache = Some(pr_detail);

    // Guarantee this repo is watched & persist authored PR metadata before optimistic upsert
    state.team_poller.track_authored_pr_with_meta(
        &norm_repo,
        input.pr_number,
        &reviewers,
        effective_req_ts_used,
        Some(&selected_tiers),
        &effective_sha,
        now_ms,
    );
    state.team_poller.add_extra_watched_repo(&norm_repo).await;
    state
        .team_poller
        .api()
        .clear_etags_for_pr(&norm_repo, input.pr_number);
    state
        .team_poller
        .clear_pr_poll_cooldowns(&norm_repo, input.pr_number);
    if !assign_outcome.unconfirmed.is_empty() {
        state.team_diagnostics.record(
            "author",
            "warning",
            &norm_repo,
            input.pr_number,
            "github_reviewer_not_in_requested",
            assign_warning.clone(),
        );
    }
    if let Some(ref pr_for_cache) = updated_pr_for_cache {
        let optimistic = crate::team::poller::build_authored_review_entry_with_fallback_marker_at(
            &norm_repo,
            pr_for_cache,
            &cached_reviews,
            &cached_comments,
            fallback_marker.as_ref(),
            state.team_poller.api().estimated_server_now_ms(),
        );
        if !optimistic.assignments.is_empty() {
            state
                .team_poller
                .upsert_authored_review_optimistic(&app, optimistic, Some(pr_for_cache))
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
            format_reviewer_targets_desc(
                &reviewers,
                Some(&selected_tiers),
                Some(ReviewModelTier::Medium)
            )
        )),
    );

    // Trigger coalesced delayed verification poll to guard against GitHub read-replica lag
    state.team_poller.schedule_delayed_verify_poll(
        app,
        Arc::clone(&state.store),
        norm_repo,
        input.pr_number,
        2_000,
    );

    Ok(SubmitTeamReviewResult {
        reviewers_sent: reviewers,
        skipped_reviewers,
        failed_reviewers,
        gh_assigned: true,
        gh_error: assign_warning,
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
    force: bool,
) -> Result<RerequestTeamReviewResult, String> {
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

    let pr_lock = pr_marker_lock(&norm_repo, pr_number);
    let _pr_guard = pr_lock.lock().await;

    let mut pr_detail = state
        .team_poller
        .api()
        .fetch_pr_detail(&norm_repo, pr_number)
        .await
        .map_err(|e| format!("PR 상세 조회 실패: {}", e))?;
    ensure_pr_is_open(&pr_detail, pr_number)?;
    let my_gh_id = resolve_my_github_id(&state).await;
    let reviewers = filter_out_pr_author(
        &filter_out_pr_author(&reviewers, my_gh_id.as_deref()),
        pr_detail.user.as_ref().map(|u| u.login.as_str()),
    );
    if reviewers.is_empty() {
        return Err("본인 또는 PR 작성자에게는 리뷰를 재요청할 수 없습니다.".to_string());
    }

    let (cached_reviews, cached_comments) =
        fetch_fresh_reviews_and_comments_for_guard(&state.team_poller, &norm_repo, pr_number).await;
    let current_body = pr_detail.body.clone().unwrap_or_default();
    let head_sha_short = short_sha_label(&pr_detail.head.sha);
    let mut normalized_tiers: Option<BTreeMap<String, ReviewModelTier>> = reviewer_tiers
        .map(|raw_map| {
            raw_map
                .into_iter()
                .filter_map(|(k, v)| normalize_github_id(&k).map(|nk| (nk, v)))
                .collect::<BTreeMap<_, _>>()
        })
        .filter(|m| !m.is_empty());

    let fallback_marker = state
        .team_poller
        .tracked_fallback_marker(&norm_repo, pr_number);
    let (reviewers, skipped_reviewers) = if force {
        (reviewers, Vec::new())
    } else {
        let partition = apply_duplicate_request_guard(
            &state.team_diagnostics,
            &norm_repo,
            pr_number,
            &current_body,
            fallback_marker.as_ref(),
            &pr_detail.head.sha,
            &reviewers,
            normalized_tiers.as_ref(),
            &cached_reviews,
            &cached_comments,
        );
        (partition.allowed, partition.skipped_already_reviewed)
    };
    if reviewers.is_empty() {
        return Ok(RerequestTeamReviewResult {
            reviewers_sent: Vec::new(),
            skipped_reviewers,
            failed_reviewers: Vec::new(),
            warning: None,
            head_sha_short,
        });
    }
    if let Some(ref mut map) = normalized_tiers {
        map.retain(|k, _| reviewers.iter().any(|r| r == k));
        if map.is_empty() {
            normalized_tiers = None;
        }
    }

    let now_ms = Utc::now().timestamp_millis();
    let effective_req_ts = compute_effective_request_ts(
        state.team_poller.api(),
        &pr_detail,
        &reviewers,
        &cached_reviews,
        &cached_comments,
    );
    let next_body = upsert_jjdr_review_marker_full(
        &current_body,
        &reviewers,
        normalized_tiers.as_ref(),
        &pr_detail.head.sha,
        effective_req_ts,
        force,
        fallback_marker.as_ref(),
    );
    state
        .team_poller
        .api()
        .update_pr_body(&norm_repo, pr_number, &next_body)
        .await
        .map_err(|e| format!("PR 마커 갱신 실패: {}", e))?;

    let projects = state.store.list_projects().await;
    let fallback_path = match_project_for_repo(&projects, &norm_repo, my_gh_id.as_deref())
        .await
        .map(|(p, _)| p.repo_path);
    let assign_outcome = assign_reviewers_with_partial_fallback(
        state.team_poller.api(),
        &norm_repo,
        pr_number,
        &reviewers,
        normalized_tiers.as_ref(),
        &pr_detail.head.sha,
        effective_req_ts,
        &current_body,
        next_body,
        fallback_path.as_deref(),
        force,
        fallback_marker.as_ref(),
    )
    .await
    .map_err(|err| format!("GitHub 리뷰 재요청 실패: {}", err))?;

    let reviewers = assign_outcome.assigned;
    let failed_reviewers = assign_outcome.failed;
    let assign_warning = assign_outcome.warning;
    if let Some(ref mut map) = normalized_tiers {
        map.retain(|k, _| reviewers.iter().any(|r| r == k));
        if map.is_empty() {
            normalized_tiers = None;
        }
    }

    state.team_poller.track_authored_pr_with_meta(
        &norm_repo,
        pr_number,
        &reviewers,
        effective_req_ts,
        normalized_tiers.as_ref(),
        &pr_detail.head.sha,
        now_ms,
    );
    state.team_poller.add_extra_watched_repo(&norm_repo).await;
    state
        .team_poller
        .api()
        .clear_etags_for_pr(&norm_repo, pr_number);
    state
        .team_poller
        .clear_pr_poll_cooldowns(&norm_repo, pr_number);
    if !assign_outcome.unconfirmed.is_empty() {
        state.team_diagnostics.record(
            "author",
            "warning",
            &norm_repo,
            pr_number,
            "github_reviewer_not_in_requested",
            assign_warning.clone(),
        );
    }
    apply_optimistic_requested_reviewers(
        &mut pr_detail,
        &reviewers,
        assign_outcome.final_body,
        effective_req_ts,
        state.team_poller.api().estimated_server_now_ms(),
    );
    let optimistic = crate::team::poller::build_authored_review_entry_with_fallback_marker_at(
        &norm_repo,
        &pr_detail,
        &cached_reviews,
        &cached_comments,
        fallback_marker.as_ref(),
        state.team_poller.api().estimated_server_now_ms(),
    );
    if !optimistic.assignments.is_empty() {
        state
            .team_poller
            .upsert_authored_review_optimistic(&app, optimistic, Some(&pr_detail))
            .await;
    }

    let targets_desc = format_reviewer_targets_desc(&reviewers, normalized_tiers.as_ref(), None);
    state.team_diagnostics.record(
        "author",
        "rerequested",
        &norm_repo,
        pr_number,
        if force {
            "force_rerequest"
        } else if reviewers.len() > 1 {
            "batch_rerequest"
        } else {
            "one_click_rerequest"
        },
        Some(format!("{} 리뷰 재요청 완료", targets_desc)),
    );

    state.team_poller.schedule_delayed_verify_poll(
        app,
        Arc::clone(&state.store),
        norm_repo,
        pr_number,
        2_000,
    );

    Ok(RerequestTeamReviewResult {
        reviewers_sent: reviewers,
        skipped_reviewers,
        failed_reviewers,
        warning: assign_warning,
        head_sha_short,
    })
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
    force: Option<bool>,
) -> Result<RerequestTeamReviewResult, String> {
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
        force.unwrap_or(false),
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
    force: Option<bool>,
) -> Result<RerequestTeamReviewResult, String> {
    rerequest_authored_team_reviewers_inner(
        app,
        state,
        repo_url,
        pr_number,
        reviewer_ids,
        reviewer_tiers,
        force.unwrap_or(false),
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
        drop(guard);
        if let Some(poller_items) =
            try_list_my_open_prs_from_poller_cache(&state.team_poller, &project_id).await
        {
            return Ok(poller_items);
        }
    }

    let my_github_id = resolve_my_github_id(&state).await;
    let items =
        fetch_my_open_prs_for_local_project(&project.repo_path, my_github_id.as_deref()).await?;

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
    if !team.enabled || !team.track_outgoing_prs {
        return Ok(Vec::new());
    }
    Ok(state.team_poller.list_authored_reviews().await)
}

#[tauri::command]
pub async fn list_my_authored_open_prs(
    state: State<'_, AppState>,
) -> Result<Vec<MyAuthoredOpenPr>, String> {
    let team = state.store.get_settings().await.team;
    if !team.enabled || !team.track_outgoing_prs {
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

    let pr_lock = pr_marker_lock(&norm_repo, pr_number);
    let _pr_guard = pr_lock.lock().await;

    let updated_body = cancel_pr_review_on_github(
        state.team_poller.api(),
        &norm_repo,
        pr_number,
        &reviewer,
    )
    .await?;

    state
        .team_poller
        .api()
        .clear_etags_for_pr(&norm_repo, pr_number);
    state
        .team_poller
        .clear_pr_poll_cooldowns(&norm_repo, pr_number);
    state
        .team_poller
        .remove_authored_pr_reviewer(&norm_repo, pr_number, &reviewer);
    state
        .team_poller
        .remove_authored_reviewer_optimistic(
            &app,
            &norm_repo,
            pr_number,
            &reviewer,
            updated_body.as_deref(),
        )
        .await;

    state.team_poller.schedule_delayed_verify_poll(
        app,
        Arc::clone(&state.store),
        norm_repo,
        pr_number,
        2_000,
    );
    Ok(())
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

    let (dirty_count, ahead_count, local_head_sha, remote_pr_head_sha, pushed) =
        inspect_worktree_push_status_inner(
            state.team_poller.api(),
            worktree_path,
            &norm_repo,
            pr_number,
            &base_head_sha,
        )
        .await;

    Ok(WorktreePushStatus {
        dirty_count,
        ahead_count,
        local_head_sha,
        remote_pr_head_sha,
        pushed,
    })
}
