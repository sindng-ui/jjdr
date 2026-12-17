use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::git::inspect::run_git_with_semaphore;
use crate::store::team_settings::ReviewModelTier;
use crate::team::author::{assign_pr_reviewers_via_gh, PrReviewCandidate};
use crate::team::diagnostics::TeamDiagnosticLog;
use crate::team::duplicate_guard::{partition_reviewers_for_request, DuplicateRequestPartition};
use crate::team::github_api::{
    parse_rfc3339_ms, GhRestIssueComment, GhRestPull, GhRestReview, GhRestUser, GithubApiClient,
};
use crate::team::marker::parse_jjdr_review_marker;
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
    pub head_sha_short: String,
}

pub(crate) fn short_sha_label(sha: &str) -> String {
    sha.trim().chars().take(7).collect()
}

/// Fetch fresh reviews and issue comments for duplicate-request verification while keeping
/// poller ETag & LRU caches strictly synchronized (never leaves stale cache behind a fresh ETag).
pub(crate) async fn fetch_fresh_reviews_and_comments_for_guard(
    poller: &GithubReviewPoller,
    norm_repo: &str,
    pr_number: u64,
) -> (Vec<GhRestReview>, Vec<GhRestIssueComment>) {
    poller
        .fetch_fresh_reviews_and_comments_synced(norm_repo, pr_number)
        .await
}

/// Partition requested reviewers against `live_head_sha` and record a diagnostic event when
/// any reviewer is skipped due to already having completed a review on this exact commit.
pub(crate) fn apply_duplicate_request_guard(
    diagnostics: &TeamDiagnosticLog,
    norm_repo: &str,
    pr_number: u64,
    pr_body: &str,
    live_head_sha: &str,
    reviewers: &[String],
    requested_tiers: Option<&BTreeMap<String, ReviewModelTier>>,
    reviews: &[GhRestReview],
    comments: &[GhRestIssueComment],
) -> DuplicateRequestPartition {
    let existing_marker = parse_jjdr_review_marker(pr_body);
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

/// Reject review requests against closed/merged PRs BEFORE mutating the PR body marker.
pub(crate) fn ensure_pr_is_open(pr_detail: &GhRestPull, pr_number: u64) -> Result<(), String> {
    let state = pr_detail.state.trim();
    if !state.is_empty() && !state.eq_ignore_ascii_case("open") {
        return Err(format!(
            "PR #{} is already {} and cannot receive new review requests",
            pr_number, state
        ));
    }
    Ok(())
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
        .max(pr_updated_ms.saturating_add(1_000))
        .max(if latest_activity_ms > 0 {
            latest_activity_ms.saturating_add(6_000)
        } else {
            0
        })
}

/// Assign PR reviewers via REST API with optional `gh pr edit` fallback.
/// If assignment still fails after the PR body marker was already written, perform a
/// best-effort rollback of the PR body to `original_body` so phantom markers are not left behind.
pub(crate) async fn assign_reviewers_with_rollback(
    api: &GithubApiClient,
    norm_repo: &str,
    pr_number: u64,
    reviewers: &[String],
    original_body: &str,
    fallback_repo_path: Option<&str>,
) -> Result<(), String> {
    let assign_res = match api.request_pr_reviewers(norm_repo, pr_number, reviewers).await {
        Ok(()) => Ok(()),
        Err(api_err) => match fallback_repo_path.filter(|p| !p.trim().is_empty()) {
            Some(repo_path) => {
                match assign_pr_reviewers_via_gh(repo_path, norm_repo, pr_number, reviewers).await {
                    Ok(()) => Ok(()),
                    Err(gh_err) => Err(format!("{} (gh fallback: {})", api_err, gh_err)),
                }
            }
            None => Err(api_err),
        },
    };

    if let Err(err) = assign_res {
        let _ = api.update_pr_body(norm_repo, pr_number, original_body).await;
        return Err(err);
    }
    Ok(())
}

/// Apply an optimistic PR body, updated timestamp, and pending `requested_reviewers` onto a
/// fetched `GhRestPull` before updating `pulls_by_repo` and `authored_reviews`.
pub(crate) fn apply_optimistic_requested_reviewers(
    pr_detail: &mut GhRestPull,
    reviewers: &[String],
    next_body: String,
    effective_req_ts: i64,
) {
    pr_detail.body = Some(next_body);
    pr_detail.updated_at = chrono::DateTime::from_timestamp_millis(effective_req_ts)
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
