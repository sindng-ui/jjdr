use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::git::inspect::run_git_with_semaphore;
use crate::store::team_settings::ReviewModelTier;
use crate::team::author::{MyOpenPrItem, PrReviewCandidate};
use crate::team::diagnostics::TeamDiagnosticLog;
use crate::team::duplicate_guard::{partition_reviewers_for_request, DuplicateRequestPartition};
use crate::team::github_api::{
    parse_rfc3339_ms, GhRestIssueComment, GhRestPull, GhRestReview, GhRestUser, GithubApiClient,
};
use crate::team::marker::{parse_jjdr_review_marker, JjdrReviewMarker};
use crate::team::poller::GithubReviewPoller;
use crate::team::remotes::extract_repo_url_from_pr_url;
use crate::team::types::{normalize_github_id, normalize_repo_url, split_normalized_repo};

/// Structured response for `rerequest_authored_team_review(s)` so the UI can report
/// both sent reviewers and any reviewers skipped by the duplicate same-SHA guard.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RerequestTeamReviewResult {
    pub reviewers_sent: Vec<String>,
    #[serde(default)]
    pub skipped_reviewers: Vec<String>,
    #[serde(default)]
    pub failed_reviewers: Vec<String>,
    #[serde(default)]
    pub warning: Option<String>,
    #[serde(default)]
    pub head_sha_short: String,
}

pub(crate) const OPEN_PR_CACHE_TTL: Duration = Duration::from_secs(20);
pub(crate) const OPEN_PR_CACHE_PRUNE_TTL: Duration = Duration::from_secs(60);

pub(crate) fn open_pr_cache(
) -> &'static tokio::sync::Mutex<HashMap<String, (Instant, Vec<MyOpenPrItem>)>> {
    static CACHE: OnceLock<tokio::sync::Mutex<HashMap<String, (Instant, Vec<MyOpenPrItem>)>>> =
        OnceLock::new();
    CACHE.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()))
}

pub(crate) async fn open_pr_project_lock(project_id: &str) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: OnceLock<tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
        OnceLock::new();
    let map = LOCKS.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()));
    let mut guard = map.lock().await;
    if guard.len() > 64 {
        guard.retain(|_, v| Arc::strong_count(v) > 1);
    }
    Arc::clone(
        guard
            .entry(project_id.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(()))),
    )
}

pub(crate) fn format_reviewer_targets_desc(
    reviewers: &[String],
    tiers: Option<&BTreeMap<String, ReviewModelTier>>,
    default_tier: Option<ReviewModelTier>,
) -> String {
    reviewers
        .iter()
        .map(|r| {
            let tier = tiers.and_then(|m| m.get(r).copied()).or(default_tier);
            if let Some(t) = tier {
                format!("@{}({})", r, t.label_ko())
            } else {
                format!("@{}", r)
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

#[derive(Debug, Clone, Serialize)]
pub struct WorktreePushStatus {
    pub dirty_count: usize,
    pub ahead_count: usize,
    pub local_head_sha: String,
    pub remote_pr_head_sha: String,
    pub pushed: bool,
}

pub(crate) fn short_sha_label(sha: &str) -> String {
    sha.trim().chars().take(7).collect()
}

/// Fetch fresh reviews and issue comments for duplicate-request verification while keeping
/// poller ETag & LRU caches strictly synchronized (bypasses ETag on explicit manual mutations
/// so a stale 304 never hides a just-posted comment from timestamp calculation).
pub(crate) async fn fetch_fresh_reviews_and_comments_for_guard(
    poller: &GithubReviewPoller,
    norm_repo: &str,
    pr_number: u64,
) -> (Vec<GhRestReview>, Vec<GhRestIssueComment>) {
    poller
        .fetch_fresh_reviews_and_comments_for_mutation(norm_repo, pr_number)
        .await
}

/// Partition requested reviewers against `live_head_sha` and record a diagnostic event when
/// any reviewer is skipped due to already having completed a review on this exact commit.
#[allow(clippy::too_many_arguments)]
pub(crate) fn apply_duplicate_request_guard(
    diagnostics: &TeamDiagnosticLog,
    norm_repo: &str,
    pr_number: u64,
    pr_body: &str,
    fallback_marker: Option<&JjdrReviewMarker>,
    live_head_sha: &str,
    reviewers: &[String],
    requested_tiers: Option<&BTreeMap<String, ReviewModelTier>>,
    reviews: &[GhRestReview],
    comments: &[GhRestIssueComment],
) -> DuplicateRequestPartition {
    let existing_marker =
        parse_jjdr_review_marker(pr_body).or_else(|| fallback_marker.cloned());
    let partition = partition_reviewers_for_request(
        reviewers,
        live_head_sha,
        existing_marker.as_ref(),
        requested_tiers,
        reviews,
        comments,
    );
    if !partition.skipped_already_reviewed.is_empty() {
        diagnostics.record(
            "author",
            "skipped",
            norm_repo,
            pr_number,
            "duplicate_same_sha_blocked",
            Some(format!(
                "커밋 {}에 이미 리뷰 완료된 리뷰어 스킵: {}",
                short_sha_label(live_head_sha),
                partition
                    .skipped_already_reviewed
                    .iter()
                    .map(|r| format!("@{}", r))
                    .collect::<Vec<_>>()
                    .join(", ")
            )),
        );
    }
    partition
}

/// Inspect local worktree git status + remote PR head SHA for auto-rerequest detection.
pub(crate) async fn inspect_worktree_push_status_inner(
    api: &GithubApiClient,
    worktree_path: Option<String>,
    norm_repo: &str,
    pr_number: u64,
    base_head_sha: &str,
) -> (usize, usize, String, String, bool) {
    let wt_trimmed = worktree_path.unwrap_or_default().trim().to_string();
    let (dirty_count, ahead_count, local_head_sha) = if !wt_trimmed.is_empty() {
        let wt_path = Path::new(&wt_trimmed);
        if tokio::fs::try_exists(wt_path).await.unwrap_or(false) {
            let git_timeout = Duration::from_secs(6);
            let (status_res, rev_res, ahead_res) = tokio::join!(
                run_git_with_semaphore(wt_path, &["status", "--porcelain"], git_timeout),
                run_git_with_semaphore(wt_path, &["rev-parse", "HEAD"], git_timeout),
                run_git_with_semaphore(wt_path, &["rev-list", "--count", "@{u}..HEAD"], git_timeout),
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

    let remote_pr_head_sha = match api.fetch_pr_detail(norm_repo, pr_number).await {
        Ok(detail) => detail.head.sha.trim().to_string(),
        Err(_) => String::new(),
    };

    let base_trimmed = base_head_sha.trim();
    let pushed = !remote_pr_head_sha.is_empty()
        && !base_trimmed.is_empty()
        && !remote_pr_head_sha.eq_ignore_ascii_case(base_trimmed);

    (dirty_count, ahead_count, local_head_sha, remote_pr_head_sha, pushed)
}

const MAX_PR_MARKER_LOCKS: usize = 64;

/// Return a bounded per-PR async mutex to serialize concurrent PR body marker
/// read-modify-write sequences (`submit`, `rerequest`, `cancel`) on the same PR.
pub(crate) fn pr_marker_lock(norm_repo: &str, pr_number: u64) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<(String, u64), Arc<tokio::sync::Mutex<()>>>>> =
        OnceLock::new();
    let map_lock = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let key = (norm_repo.to_ascii_lowercase(), pr_number);
    let mut guard = map_lock.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(existing) = guard.get(&key) {
        return Arc::clone(existing);
    }
    if guard.len() >= MAX_PR_MARKER_LOCKS {
        // Evict idle locks that have no active external holders
        guard.retain(|_, v| Arc::strong_count(v) > 1);
    }
    let entry = Arc::new(tokio::sync::Mutex::new(()));
    guard.insert(key, Arc::clone(&entry));
    entry
}

/// Compute the latest review or issue-comment timestamp (ms) among `reviewers` from cached
/// GitHub responses so newly written marker timestamps always advance strictly past prior activity.
pub(crate) fn compute_latest_reviewer_activity_ms(
    reviewers: &[String],
    cached_reviews: &[GhRestReview],
    cached_comments: &[GhRestIssueComment],
) -> i64 {
    let mut latest_ms: i64 = 0;
    for rev in cached_reviews {
        if let Some(login) = rev.user.as_ref().and_then(|u| normalize_github_id(&u.login)) {
            if reviewers.iter().any(|r| r == &login) {
                if let Some(ts) = rev.submitted_at.as_deref().and_then(parse_rfc3339_ms) {
                    latest_ms = latest_ms.max(ts);
                }
            }
        }
    }
    for cmt in cached_comments {
        if let Some(login) = cmt.user.as_ref().and_then(|u| normalize_github_id(&u.login)) {
            if reviewers.iter().any(|r| r == &login) {
                if let Some(ts) = parse_rfc3339_ms(&cmt.created_at)
                    .or_else(|| parse_rfc3339_ms(&cmt.updated_at))
                {
                    latest_ms = latest_ms.max(ts);
                }
            }
        }
    }
    latest_ms
}

pub(crate) use crate::team::author_assign::ensure_pr_is_open;

/// Fetch my open PRs across candidate remotes for a local project (with fork upstream fallback).
pub(crate) async fn fetch_my_open_prs_for_local_project(
    repo_path: &str,
    my_github_id: Option<&str>,
) -> Result<Vec<crate::team::author::MyOpenPrItem>, String> {
    let candidate_repos = crate::team::remotes::resolve_author_candidate_repos(
        Path::new(repo_path),
        None,
        my_github_id,
    )
    .await;
    if candidate_repos.is_empty() {
        return Err("git remote is not configured for this project".to_string());
    }
    let mut items = Vec::new();
    let mut succeeded = false;
    let mut last_err = String::new();
    for cand in &candidate_repos {
        match crate::team::author::list_my_open_prs_via_gh(repo_path, cand).await {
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
    Ok(items)
}

/// Compute the effective marker request timestamp (ms) using GitHub-server-aligned time
/// (`api.estimated_server_now_ms()`) so local machine clock skew cannot cause new review
/// comments to appear older than the request marker.
pub(crate) fn compute_effective_request_ts(
    api: &GithubApiClient,
    pr_detail: &GhRestPull,
    reviewers: &[String],
    cached_reviews: &[GhRestReview],
    cached_comments: &[GhRestIssueComment],
) -> i64 {
    let latest_activity_ms =
        compute_latest_reviewer_activity_ms(reviewers, cached_reviews, cached_comments);
    let server_now_ms = api.estimated_server_now_ms();
    let pr_updated_ms = parse_rfc3339_ms(&pr_detail.updated_at).unwrap_or(0);
    server_now_ms
        .max(pr_updated_ms.saturating_add(2_000))
        .max(if latest_activity_ms > 0 {
            latest_activity_ms.saturating_add(2_000)
        } else {
            0
        })
}

/// Remove a reviewer from GitHub requested_reviewers and strip them from the PR body jjdr marker
/// (with 1 automatic retry on transient body-update failures so phantom reviewers don't reappear).
pub(crate) async fn cancel_pr_review_on_github(
    api: &GithubApiClient,
    norm_repo: &str,
    pr_number: u64,
    reviewer: &str,
) -> Result<Option<String>, String> {
    api.remove_pr_reviewers(norm_repo, pr_number, std::slice::from_ref(&reviewer.to_string()))
        .await?;
    let current_body = api
        .fetch_pr_body(norm_repo, pr_number)
        .await
        .map_err(|e| format!("GitHub 리뷰어 제거는 완료되었으나 PR 본문 조회에 실패했습니다: {}", e))?;
    let next_body = crate::team::marker::remove_reviewer_from_jjdr_marker(
        &current_body,
        reviewer,
        api.estimated_server_now_ms(),
    );
    if next_body == current_body {
        return Ok(None);
    }
    if let Err(err1) = api.update_pr_body(norm_repo, pr_number, &next_body).await {
        api.update_pr_body(norm_repo, pr_number, &next_body)
            .await
            .map_err(|err2| {
                format!(
                    "GitHub 리뷰어 제거 후 PR 본문 마커 정리에 실패했습니다 ({}; retry: {}). 잠시 후 다시 시도해 주세요.",
                    err1, err2
                )
            })?;
    }
    Ok(Some(next_body))
}

/// REST API fallback when local `gh pr view` fails (e.g. local project directory moved or deleted).
pub(crate) async fn inspect_pr_remote_fallback_for_project(
    api: &GithubApiClient,
    candidate_repos: &[String],
    pr_number: u64,
    project_id: &str,
    project_name: &str,
    effective_worktree_path: &str,
    my_github_id: Option<&str>,
    prompted_prs: &std::sync::Mutex<crate::team::author::PromptedPrStore>,
    manual: bool,
) -> Option<PrReviewCandidate> {
    for cand in candidate_repos {
        if let Ok(mut remote) = inspect_remote_pr_for_review_request(api, cand, pr_number).await {
            let details = crate::team::author::AuthorPrDetails {
                pr_number: remote.pr_number,
                pr_url: remote.pr_url.clone(),
                pr_title: remote.pr_title.clone(),
                state: "OPEN".to_string(),
                is_draft: remote.is_draft,
                created_at_ms: remote.created_at_ms,
                base_branch: remote.base_branch.clone(),
                head_branch: remote.head_branch.clone(),
                head_sha: remote.head_sha.clone(),
                author_id: remote.author_id.clone(),
                already_requested_reviewers: remote.already_requested_reviewers.clone(),
            };
            let key = crate::team::author::make_prompted_pr_key(
                &remote.repo_url,
                details.pr_number,
                &details.head_sha,
            );
            let already_prompted = prompted_prs.lock().map(|g| g.has(&key)).unwrap_or(false);
            let eval = crate::team::author::evaluate_track_b_candidate(
                &details,
                my_github_id,
                api.estimated_server_now_ms(),
                already_prompted,
                manual,
            );
            remote.project_id = project_id.to_string();
            remote.project_name = project_name.to_string();
            remote.worktree_path = effective_worktree_path.to_string();
            remote.eligible_for_auto_prompt = eval.eligible;
            remote.skip_reason = eval.skip_reason;
            return Some(remote);
        }
    }
    None
}

/// Apply an optimistic PR body, updated timestamp, and pending `requested_reviewers` onto a
/// fetched `GhRestPull` before updating `pulls_by_repo` and `authored_reviews`.
pub(crate) fn apply_optimistic_requested_reviewers(
    pr_detail: &mut GhRestPull,
    reviewers: &[String],
    next_body: String,
    effective_req_ts: i64,
    server_now_ms: i64,
) {
    pr_detail.body = Some(next_body);
    let pr_updated_ms = parse_rfc3339_ms(&pr_detail.updated_at).unwrap_or(0);
    // Never push optimistic `pr_detail.updated_at` into the future beyond server now,
    // so subsequent real GitHub events are never suppressed by `is_outgoing_pr_snapshot_changed`.
    let capped_updated_ms = pr_updated_ms.max(effective_req_ts.min(server_now_ms.max(pr_updated_ms)));
    pr_detail.updated_at = chrono::DateTime::from_timestamp_millis(capped_updated_ms)
        .map(|dt| dt.to_rfc3339())
        .unwrap_or_else(|| Utc::now().to_rfc3339());
    for reviewer in reviewers {
        if !pr_detail
            .requested_reviewers
            .iter()
            .any(|u| normalize_github_id(&u.login).as_deref() == Some(reviewer.as_str()))
        {
            pr_detail.requested_reviewers.push(GhRestUser {
                login: reviewer.clone(),
                name: None,
                avatar_url: None,
            });
        }
    }
}

/// Inspect a GitHub/GHE PR directly via REST API without requiring a registered local root project.
/// Enables Zero-Project manual review requests by PR URL or watched repo.
pub(crate) async fn inspect_remote_pr_for_review_request(
    api: &GithubApiClient,
    pr_url_hint: &str,
    pr_number: u64,
) -> Result<PrReviewCandidate, String> {
    let norm_repo = extract_repo_url_from_pr_url(pr_url_hint)
        .or_else(|| normalize_repo_url(pr_url_hint))
        .ok_or_else(|| {
            "로컬 프로젝트가 없을 때는 전체 GitHub PR URL(예: https://github.com/org/repo/pull/123)을 입력해 주세요."
                .to_string()
        })?;
    let detail = api.fetch_pr_detail(&norm_repo, pr_number).await?;
    if !detail.state.eq_ignore_ascii_case("open") {
        return Err(format!("PR #{} is not open (state: {})", pr_number, detail.state));
    }
    let project_name = split_normalized_repo(&norm_repo)
        .map(|(_, owner, repo)| format!("{}/{}", owner, repo))
        .unwrap_or_else(|| norm_repo.clone());
    let author_id = detail
        .user
        .as_ref()
        .and_then(|u| normalize_github_id(&u.login))
        .unwrap_or_default();
    let already_requested_reviewers: Vec<String> = detail
        .requested_reviewers
        .iter()
        .filter_map(|u| normalize_github_id(&u.login))
        .collect();
    Ok(PrReviewCandidate {
        repo_url: norm_repo.clone(),
        project_id: format!("remote:{}", norm_repo),
        project_name,
        worktree_path: String::new(),
        pr_number: if detail.number > 0 { detail.number } else { pr_number },
        pr_url: if detail.html_url.trim().is_empty() {
            format!("https://{}/pull/{}", norm_repo, pr_number)
        } else {
            detail.html_url
        },
        pr_title: detail.title,
        base_branch: detail.base.ref_name,
        head_branch: detail.head.ref_name,
        head_sha: detail.head.sha,
        author_id,
        is_draft: detail.draft,
        created_at_ms: parse_rfc3339_ms(&detail.created_at),
        already_requested_reviewers,
        eligible_for_auto_prompt: true,
        skip_reason: None,
    })
}

/// Reuses fresh in-memory poller caches (`my_open_prs` + `pulls_by_repo`) for `list_my_open_prs`
/// so opening the PR picker does not spawn a redundant `gh pr list` subprocess (GraphQL) when the
/// poller already synced this project's repos within the adaptive freshness window.
pub(crate) async fn try_list_my_open_prs_from_poller_cache(
    poller: &GithubReviewPoller,
    project_id: &str,
) -> Option<Vec<MyOpenPrItem>> {
    let is_rl = poller.api().is_rate_limited_now().is_some()
        || poller.api().is_graphql_rate_limited_now().is_some();
    let ttl_ms = crate::team::rate_limit::resolve_open_pr_poller_cache_ttl_ms(
        is_rl,
        poller.api().effective_remaining(),
    );
    let cached = poller.cached_my_open_prs_if_fresh(ttl_ms).await?;
    let matching: Vec<_> = cached
        .into_iter()
        .filter(|pr| pr.project_ids.iter().any(|pid| pid == project_id))
        .collect();
    if matching.is_empty() {
        return None;
    }
    let pulls_map = poller.shared_caches().pulls_by_repo;
    let pulls_guard = pulls_map.read().await;
    let mut items: Vec<MyOpenPrItem> = Vec::with_capacity(matching.len());
    for pr in matching {
        let rest_pr = pulls_guard
            .iter()
            .find(|(repo_key, _)| repo_key.eq_ignore_ascii_case(&pr.repo_url))
            .and_then(|(_, list)| list.iter().find(|p| p.number == pr.pr_number));
        let (base_branch, head_sha, is_draft, updated_at, already_requested_reviewers) =
            if let Some(p) = rest_pr {
                let reqs = p
                    .requested_reviewers
                    .iter()
                    .filter_map(|u| normalize_github_id(&u.login))
                    .collect();
                (
                    p.base.ref_name.clone(),
                    p.head.sha.clone(),
                    p.draft,
                    p.updated_at.clone(),
                    reqs,
                )
            } else {
                let ts = chrono::DateTime::<Utc>::from_timestamp_millis(pr.updated_ms)
                    .map(|dt| dt.to_rfc3339())
                    .unwrap_or_default();
                (String::new(), String::new(), false, ts, Vec::new())
            };
        items.push(MyOpenPrItem {
            pr_number: pr.pr_number,
            pr_url: pr.pr_url,
            pr_title: pr.pr_title,
            base_branch,
            head_branch: pr.head_branch,
            head_sha,
            is_draft,
            updated_at,
            already_requested_reviewers,
        });
    }
    Some(items)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::github_api::{GhRestBranchRef, GhRestUser};

    #[test]
    fn s15_optimistic_updated_at_never_exceeds_server_now_and_uses_2s_margin() {
        let mut pr = GhRestPull {
            number: 12,
            html_url: "https://github.com/org/repo/pull/12".into(),
            title: "Test".into(),
            body: None,
            state: "open".into(),
            draft: false,
            created_at: "2026-12-22T10:00:00Z".into(),
            updated_at: "2026-12-22T10:05:00Z".into(),
            user: Some(GhRestUser {
                login: "alice".into(),
                name: None,
                avatar_url: None,
            }),
            base: GhRestBranchRef::default(),
            head: GhRestBranchRef::default(),
            labels: vec![],
            requested_reviewers: vec![],
        };
        let server_now_ms = parse_rfc3339_ms("2026-12-22T10:05:00Z").unwrap();
        let effective_req_ts = server_now_ms + 2_000;
        apply_optimistic_requested_reviewers(
            &mut pr,
            &["bob".into()],
            "body".into(),
            effective_req_ts,
            server_now_ms,
        );
        let opt_updated_ms = parse_rfc3339_ms(&pr.updated_at).unwrap();
        assert_eq!(opt_updated_ms, server_now_ms);
        assert_eq!(pr.requested_reviewers.len(), 1);
        assert_eq!(pr.requested_reviewers[0].login, "bob");
    }
}
