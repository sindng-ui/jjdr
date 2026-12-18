use std::collections::BTreeMap;

use crate::store::team_settings::ReviewModelTier;
use crate::team::author::assign_pr_reviewers_via_gh;
use crate::team::github_api::{GhRestPull, GithubApiClient};
use crate::team::marker::{upsert_jjdr_review_marker_full, JjdrReviewMarker};
use crate::team::types::normalize_github_id;

/// Outcome of batch reviewer assignment with HTTP 422 per-reviewer partial fallback and
/// explicit PR body rollback warning reporting.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PartialAssignOutcome {
    pub assigned: Vec<String>,
    pub failed: Vec<String>,
    pub unconfirmed: Vec<String>,
    pub warning: Option<String>,
    pub final_body: String,
}

fn find_unconfirmed_reviewers(assigned: &[String], confirmed: Option<&[String]>) -> Vec<String> {
    let Some(confirmed_list) = confirmed else {
        return Vec::new();
    };
    assigned
        .iter()
        .filter(|rev| !confirmed_list.iter().any(|c| c.eq_ignore_ascii_case(rev)))
        .cloned()
        .collect()
}

fn format_unconfirmed_warning(unconfirmed: &[String]) -> Option<String> {
    if unconfirmed.is_empty() {
        return None;
    }
    let handles = unconfirmed
        .iter()
        .map(|r| format!("@{}", r))
        .collect::<Vec<_>>()
        .join(", ");
    Some(format!(
        "{}이(가) GitHub 요청 목록에 반영되지 않았습니다 (미제출 Pending 드래프트 리뷰·레포 권한·팀 설정 확인 필요)",
        handles
    ))
}

/// Reject review requests against closed/merged/draft PRs BEFORE mutating the PR body marker.
pub fn ensure_pr_is_open(pr_detail: &GhRestPull, pr_number: u64) -> Result<(), String> {
    let state = pr_detail.state.trim();
    if !state.is_empty() && !state.eq_ignore_ascii_case("open") {
        return Err(format!(
            "PR #{} is already {} and cannot receive new review requests",
            pr_number, state
        ));
    }
    if pr_detail.draft {
        return Err(format!(
            "PR #{} is a Draft PR and cannot receive jjdr auto-review requests yet. Mark it 'Ready for Review' on GitHub first.",
            pr_number
        ));
    }
    Ok(())
}

/// Remove the actual PR author from a candidate reviewer list (GitHub always rejects
/// requesting review from the PR author with HTTP 422, even when another teammate submits).
pub fn filter_out_pr_author(reviewers: &[String], pr_author_login: Option<&str>) -> Vec<String> {
    let pr_author = pr_author_login.and_then(normalize_github_id);
    reviewers
        .iter()
        .filter(|r| pr_author.as_deref() != Some(r.as_str()))
        .cloned()
        .collect()
}

pub fn is_unassignable_422_error(err: &str) -> bool {
    let low = err.to_ascii_lowercase();
    low.contains("422")
        || low.contains("unprocessable")
        || low.contains("not a collaborator")
        || low.contains("cannot be requested")
}

/// Assign `reviewers` to a PR with:
/// 1. Batch `POST /requested_reviewers` (fast path: 1 API call).
/// 2. If 2+ reviewers fail with HTTP 422 (e.g. one non-collaborator in a multi-reviewer batch),
///    retry each reviewer individually so valid collaborators succeed and invalid handles are
///    reported in `failed`, then re-write the PR body marker to contain ONLY `assigned`.
/// 3. Optional `gh pr edit` fallback when REST fails for non-422 reasons.
/// 4. Explicit rollback warning if restoring `original_body` also fails after total failure.
#[allow(clippy::too_many_arguments)]
pub async fn assign_reviewers_with_partial_fallback(
    api: &GithubApiClient,
    norm_repo: &str,
    pr_number: u64,
    reviewers: &[String],
    selected_tiers: Option<&BTreeMap<String, ReviewModelTier>>,
    head_sha: &str,
    effective_req_ts: i64,
    original_body: &str,
    written_body: String,
    fallback_repo_path: Option<&str>,
    force_rerequest: bool,
    fallback_marker: Option<&JjdrReviewMarker>,
) -> Result<PartialAssignOutcome, String> {
    match api
        .request_pr_reviewers_with_verify(norm_repo, pr_number, reviewers)
        .await
    {
        Ok(confirmed) => {
            let unconfirmed = find_unconfirmed_reviewers(reviewers, confirmed.as_deref());
            let warning = format_unconfirmed_warning(&unconfirmed);
            Ok(PartialAssignOutcome {
                assigned: reviewers.to_vec(),
                failed: Vec::new(),
                unconfirmed,
                warning,
                final_body: written_body,
            })
        }
        Err(api_err) => {
            if reviewers.len() > 1 && is_unassignable_422_error(&api_err) {
                let mut assigned = Vec::new();
                let mut failed = Vec::new();
                let mut failed_reasons = Vec::new();
                let mut unconfirmed = Vec::new();
                for rev in reviewers {
                    match api
                        .request_pr_reviewers_with_verify(
                            norm_repo,
                            pr_number,
                            std::slice::from_ref(rev),
                        )
                        .await
                    {
                        Ok(confirmed) => {
                            if let Some(ref list) = confirmed {
                                if !list.iter().any(|c| c.eq_ignore_ascii_case(rev)) {
                                    unconfirmed.push(rev.clone());
                                }
                            }
                            assigned.push(rev.clone());
                        }
                        Err(e) => {
                            failed.push(rev.clone());
                            failed_reasons.push(format!("@{} ({})", rev, e));
                        }
                    }
                }
                if !assigned.is_empty() {
                    let pruned_tiers: Option<BTreeMap<String, ReviewModelTier>> =
                        selected_tiers.map(|map| {
                            map.iter()
                                .filter(|(k, _)| assigned.iter().any(|a| a == *k))
                                .map(|(k, &v)| (k.clone(), v))
                                .collect()
                        });
                    let pruned_body = upsert_jjdr_review_marker_full(
                        original_body,
                        &assigned,
                        pruned_tiers.as_ref(),
                        head_sha,
                        effective_req_ts,
                        force_rerequest,
                        fallback_marker,
                    );
                    let mut warning = format!(
                        "일부 리뷰어는 레포 권한이 없거나 지정할 수 없어 제외되었습니다: {}",
                        failed.iter().map(|r| format!("@{}", r)).collect::<Vec<_>>().join(", ")
                    );
                    if let Some(unconf_msg) = format_unconfirmed_warning(&unconfirmed) {
                        warning.push_str(&format!(" · {}", unconf_msg));
                    }
                    let final_body = match api.update_pr_body(norm_repo, pr_number, &pruned_body).await {
                        Ok(()) => pruned_body,
                        Err(rb_err) => {
                            warning.push_str(&format!(" (PR 본문 마커 정리 실패: {})", rb_err));
                            written_body
                        }
                    };
                    return Ok(PartialAssignOutcome {
                        assigned,
                        failed,
                        unconfirmed,
                        warning: Some(warning),
                        final_body,
                    });
                }
                let combined_err = if failed_reasons.is_empty() {
                    api_err
                } else {
                    failed_reasons.join("; ")
                };
                return Err(rollback_body_or_annotate_error(
                    api,
                    norm_repo,
                    pr_number,
                    original_body,
                    combined_err,
                )
                .await);
            }

            if let Some(repo_path) = fallback_repo_path.filter(|p| !p.trim().is_empty()) {
                match assign_pr_reviewers_via_gh(repo_path, norm_repo, pr_number, reviewers).await {
                    Ok(()) => {
                        return Ok(PartialAssignOutcome {
                            assigned: reviewers.to_vec(),
                            failed: Vec::new(),
                            unconfirmed: Vec::new(),
                            warning: None,
                            final_body: written_body,
                        });
                    }
                    Err(gh_err) => {
                        let combined = format!("{} (gh fallback: {})", api_err, gh_err);
                        return Err(rollback_body_or_annotate_error(
                            api,
                            norm_repo,
                            pr_number,
                            original_body,
                            combined,
                        )
                        .await);
                    }
                }
            }

            Err(rollback_body_or_annotate_error(
                api,
                norm_repo,
                pr_number,
                original_body,
                api_err,
            )
            .await)
        }
    }
}

async fn rollback_body_or_annotate_error(
    api: &GithubApiClient,
    norm_repo: &str,
    pr_number: u64,
    original_body: &str,
    primary_err: String,
) -> String {
    match api.update_pr_body(norm_repo, pr_number, original_body).await {
        Ok(()) => primary_err,
        Err(rb_err) => format!(
            "{} [경고: PR 본문 마커 롤백에도 실패했습니다 — GitHub PR 본문 확인 필요: {}]",
            primary_err, rb_err
        ),
    }
}
