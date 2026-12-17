use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use chrono::Utc;

use crate::team::author::PrReviewCandidate;
use crate::team::github_api::{
    parse_rfc3339_ms, GhRestIssueComment, GhRestPull, GhRestReview, GhRestUser, GithubApiClient,
};
use crate::team::remotes::extract_repo_url_from_pr_url;
use crate::team::types::{normalize_github_id, normalize_repo_url, split_normalized_repo};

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
