#[cfg(not(test))]
use std::sync::Arc;

#[cfg(not(test))]
use chrono::Utc;
#[cfg(not(test))]
use tauri::AppHandle;
#[cfg(not(test))]
use tracing::info;

#[cfg(not(test))]
use crate::team::github_api::GithubApiClient;
use crate::team::github_api::GhRestReview;
use crate::team::jobs::{AutoReviewJob, AutoReviewJobPhase};
#[cfg(not(test))]
use crate::team::model_routing::resolve_worker_spec_for_tier;
#[cfg(not(test))]
use crate::team::orchestrator::AutoReviewOrchestrator;
use crate::team::rereview::{
    assess_github_rereview, merge_local_completed_rereview, RereviewAssessment,
};
use crate::team::types::make_github_request_id;

/// Deterministic plan for a manually triggered retry or follow-up re-review job.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManualRereviewPlan {
    pub is_rereview: bool,
    pub review_round: u32,
    pub previous_reviewed_sha: Option<String>,
}

/// Generate a collision-free request ID for a manually re-triggered review/re-review so existing
/// `Acked` history entries and archived Markdown reports for the same SHA are never overwritten.
pub fn make_manual_rereview_request_id(
    repo_url: &str,
    pr_number: u64,
    head_sha: &str,
    review_round: u32,
    now_ms: i64,
) -> String {
    let base = make_github_request_id(repo_url, pr_number, head_sha);
    let ts_suffix = now_ms.unsigned_abs() % 1_000_000_000;
    format!("{}:r{}-{}", base, review_round.max(1), ts_suffix)
}

/// Compute the next review round and whether to use the first-review prompt (retrying a failed
/// round-1 job with zero prior completed reviews) or the re-review prompt (`round >= 2`).
pub fn compute_manual_rereview_plan(
    base_job: &AutoReviewJob,
    all_jobs: &[AutoReviewJob],
    gh_reviews: &[GhRestReview],
    my_github_id: Option<&str>,
    target_head_sha: &str,
) -> ManualRereviewPlan {
    let gh_assessment = my_github_id
        .map(|id| assess_github_rereview(gh_reviews, id, target_head_sha))
        .unwrap_or_else(RereviewAssessment::default);

    let merged = merge_local_completed_rereview(
        gh_assessment,
        all_jobs,
        &base_job.repo_url,
        base_job.pr_number,
        target_head_sha,
    );

    let max_local_round = all_jobs
        .iter()
        .filter(|j| {
            j.repo_url.eq_ignore_ascii_case(&base_job.repo_url)
                && j.pr_number == base_job.pr_number
                && j.review_verified != Some(false)
                && matches!(
                    j.phase,
                    AutoReviewJobPhase::ReadyForAck | AutoReviewJobPhase::Acked
                )
        })
        .map(|j| j.review_round.max(1))
        .max()
        .unwrap_or(0);

    let base_completed_round = if matches!(
        base_job.phase,
        AutoReviewJobPhase::ReadyForAck | AutoReviewJobPhase::Acked
    ) && base_job.review_verified != Some(false)
    {
        base_job.review_round.max(1)
    } else {
        base_job.review_round.saturating_sub(1)
    };

    let prior_rounds = merged
        .previous_review_count
        .max(max_local_round)
        .max(base_completed_round);

    // Failed round-1 job with no prior completed/submitted reviews retries as a fresh round-1 review!
    if base_job.phase == AutoReviewJobPhase::Failed && prior_rounds == 0 {
        return ManualRereviewPlan {
            is_rereview: false,
            review_round: 1,
            previous_reviewed_sha: None,
        };
    }

    let review_round = prior_rounds.saturating_add(1).max(2);

    let previous_reviewed_sha = merged.previous_reviewed_sha.or_else(|| {
        let trimmed = base_job.head_sha.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_ascii_lowercase())
    });

    ManualRereviewPlan {
        is_rereview: true,
        review_round,
        previous_reviewed_sha,
    }
}

#[cfg(not(test))]
impl AutoReviewOrchestrator {
    /// Manually trigger a follow-up re-review for an existing `ReadyForAck`, `Acked`, or `Failed`
    /// auto-review job using the re-review prompt template and round-matched AI/model tier.
    pub async fn rerun_job_as_rereview(
        self: &Arc<Self>,
        app: &AppHandle,
        api: &GithubApiClient,
        my_github_id: Option<&str>,
        request_id: &str,
    ) -> Result<AutoReviewJob, String> {
        let (base_job, has_other_in_flight) = {
            let guard = self
                .jobs
                .lock()
                .map_err(|_| "Auto-review job lock poisoned".to_string())?;
            let base = guard
                .find(request_id)
                .cloned()
                .ok_or_else(|| format!("Auto-review job not found: {}", request_id))?;
            if base.phase.is_in_flight() || base.phase == AutoReviewJobPhase::CleaningUp {
                return Err("이미 진행 중이거나 정리 중인 리뷰 작업입니다.".to_string());
            }
            let in_flight = guard.jobs().iter().any(|j| {
                j.request_id != base.request_id
                    && j.repo_url.eq_ignore_ascii_case(&base.repo_url)
                    && j.pr_number == base.pr_number
                    && j.phase.is_in_flight()
            });
            (base, in_flight)
        };

        if has_other_in_flight {
            return Err(format!(
                "PR #{}의 자동 리뷰가 이미 진행 중입니다.",
                base_job.pr_number
            ));
        }

        // Refresh latest PR head SHA & title from GitHub (non-fatal fallback to existing job metadata)
        let fresh_pr = api.fetch_pr_detail(&base_job.repo_url, base_job.pr_number).await.ok();
        if let Some(ref pr) = fresh_pr {
            let state = pr.state.trim();
            if !state.is_empty() && !state.eq_ignore_ascii_case("open") {
                return Err(format!(
                    "PR #{}은 이미 {} 상태여서 재-리뷰를 실행할 수 없습니다.",
                    base_job.pr_number, state
                ));
            }
        }
        let target_head_sha = fresh_pr
            .as_ref()
            .map(|p| p.head.sha.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&base_job.head_sha)
            .to_string();
        let target_pr_title = fresh_pr
            .as_ref()
            .map(|p| p.title.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&base_job.pr_title)
            .to_string();
        let target_base_branch = fresh_pr
            .as_ref()
            .map(|p| p.base.ref_name.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&base_job.base_branch)
            .to_string();
        let target_head_branch = fresh_pr
            .as_ref()
            .map(|p| p.head.ref_name.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&base_job.head_branch)
            .to_string();
        let target_pr_url = fresh_pr
            .as_ref()
            .map(|p| p.html_url.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&base_job.pr_url)
            .to_string();

        let gh_reviews = match api
            .fetch_pr_reviews_with_etag(&base_job.repo_url, base_job.pr_number, false)
            .await
        {
            Ok(crate::team::github_api::EtagFetch::Modified(list)) => list,
            _ => Vec::new(),
        };

        // Preserve any existing `ReadyForAck` worktree until the reviewer explicitly stamps it.
        // Round 2 launches into its own non-colliding detached worktree directory.

        let all_jobs = self.list_jobs();
        let plan = compute_manual_rereview_plan(
            &base_job,
            &all_jobs,
            &gh_reviews,
            my_github_id,
            &target_head_sha,
        );

        let team = self.store.get_settings().await.team;
        let project_default_agent = self
            .store
            .list_projects()
            .await
            .into_iter()
            .find(|p| p.id == base_job.project_id)
            .map(|p| p.default_agent)
            .unwrap_or_else(|| base_job.agent_id.clone());

        let worker_spec =
            resolve_worker_spec_for_tier(&team, &project_default_agent, base_job.requested_tier);

        let now = Utc::now().timestamp_millis();
        let new_request_id = make_manual_rereview_request_id(
            &base_job.repo_url,
            base_job.pr_number,
            &target_head_sha,
            plan.review_round,
            now,
        );

        self.clear_sha_dismissed(&base_job.repo_url, base_job.pr_number, &target_head_sha);

        let new_job = AutoReviewJob {
            request_id: new_request_id.clone(),
            repo_url: base_job.repo_url.clone(),
            project_id: base_job.project_id.clone(),
            project_name: base_job.project_name.clone(),
            repo_path: base_job.repo_path.clone(),
            fetch_remote: base_job.fetch_remote.clone(),
            pr_number: base_job.pr_number,
            pr_url: target_pr_url,
            pr_title: target_pr_title,
            base_branch: target_base_branch,
            head_branch: target_head_branch,
            head_sha: target_head_sha,
            author_id: base_job.author_id.clone(),
            worktree_path: None,
            report_path: None,
            terminal_address: None,
            agent_id: worker_spec.agent_id,
            model: worker_spec.model,
            phase: AutoReviewJobPhase::Queued,
            fallback_used: false,
            resume_attempts: 0,
            last_error: None,
            created_ms: now,
            updated_ms: now,
            is_rereview: plan.is_rereview,
            review_round: plan.review_round,
            previous_reviewed_sha: plan.previous_reviewed_sha,
            requested_at_ms: api.estimated_server_now_ms(),
            review_verified: None,
            completion_evidence: None,
            requested_tier: base_job.requested_tier,
            actual_tier: worker_spec.tier,
            review_started_ms: None,
            review_duration_ms: None,
            cleanup_stage: None,
            cleanup_worktree_path: None,
            retry_count: 0,
            next_retry_ms: None,
            baseline_review_ids: Vec::new(),
            baseline_comment_ids: Vec::new(),
            user_triggered: true,
            ready_for_ack_since_ms: None,
        };

        let claimed_job = {
            let mut guard = self
                .jobs
                .lock()
                .map_err(|_| "Auto-review job lock poisoned".to_string())?;
            let has_other_in_flight = guard.jobs().iter().any(|j| {
                j.repo_url.eq_ignore_ascii_case(&base_job.repo_url)
                    && j.pr_number == base_job.pr_number
                    && j.phase.is_in_flight()
            });
            if has_other_in_flight {
                return Err(format!(
                    "PR #{}의 자동 리뷰가 이미 진행 중입니다.",
                    base_job.pr_number
                ));
            }
            guard.upsert(new_job.clone());
            guard.try_claim_for_launch(
                &new_request_id,
                team.global_max_auto_review_workers,
                team.per_project_max_workers,
                now,
            )
        };
        let should_launch_now = claimed_job.is_some();
        let returned_job = claimed_job.unwrap_or(new_job);
        self.sync_review_keep_awake();
        self.emit_jobs(app);

        info!(
            "Manual {} triggered for PR #{} -> round #{} (agent={}, model={}, launch_now={})",
            if returned_job.is_rereview { "re-review" } else { "retry" },
            returned_job.pr_number,
            returned_job.review_round,
            returned_job.agent_id,
            if returned_job.model.is_empty() { "default" } else { &returned_job.model },
            should_launch_now
        );

        if should_launch_now {
            let orch = Arc::clone(self);
            let app_launch = app.clone();
            let req_id_launch = new_request_id.clone();
            tauri::async_runtime::spawn(async move {
                orch.launch_job(&app_launch, &req_id_launch, false, None)
                    .await;
            });
        }

        Ok(returned_job)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::github_api::GhRestUser;

    fn mk_job(
        id: &str,
        sha: &str,
        phase: AutoReviewJobPhase,
        review_round: u32,
        updated_ms: i64,
    ) -> AutoReviewJob {
        AutoReviewJob {
            request_id: id.into(),
            repo_url: "github.corp.com/team/jjdr".into(),
            project_id: "p1".into(),
            project_name: "jjdr".into(),
            repo_path: "K:/repos/jjdr".into(),
            fetch_remote: Some("origin".into()),
            pr_number: 55,
            pr_url: "https://github.corp.com/team/jjdr/pull/55".into(),
            pr_title: "feat: manual rerun".into(),
            base_branch: "main".into(),
            head_branch: "feat/rerun".into(),
            head_sha: sha.into(),
            author_id: "alice".into(),
            worktree_path: None,
            report_path: None,
            terminal_address: None,
            agent_id: "claude".into(),
            model: String::new(),
            phase,
            fallback_used: false,
            resume_attempts: 0,
            last_error: None,
            created_ms: updated_ms,
            updated_ms,
            is_rereview: review_round >= 2,
            review_round,
            previous_reviewed_sha: None,
            requested_at_ms: updated_ms,
            review_verified: None,
            completion_evidence: None,
            requested_tier: crate::store::team_settings::ReviewModelTier::Medium,
            actual_tier: crate::store::team_settings::ReviewModelTier::Medium,
            review_started_ms: None,
            review_duration_ms: None,
            cleanup_stage: None,
            cleanup_worktree_path: None,
            retry_count: 0,
            next_retry_ms: None,
            baseline_review_ids: Vec::new(),
            baseline_comment_ids: Vec::new(),
            user_triggered: false,
            ready_for_ack_since_ms: None,
        }
    }

    #[test]
    fn computes_monotonic_rereview_rounds_across_local_and_github_history() {
        let first_done = mk_job("r1", "sha_v1", AutoReviewJobPhase::Acked, 1, 100);
        let plan2 = compute_manual_rereview_plan(
            &first_done,
            &[first_done.clone()],
            &[],
            Some("bob"),
            "sha_v1",
        );
        assert_eq!(plan2.review_round, 2);
        assert_eq!(plan2.previous_reviewed_sha.as_deref(), Some("sha_v1"));

        // Re-running after a 2nd-round completed job advances to round 3
        let second_done = mk_job("r2", "sha_v2", AutoReviewJobPhase::Acked, 2, 200);
        let plan3 = compute_manual_rereview_plan(
            &second_done,
            &[first_done.clone(), second_done.clone()],
            &[],
            Some("bob"),
            "sha_v2",
        );
        assert_eq!(plan3.review_round, 3);
        assert_eq!(plan3.previous_reviewed_sha.as_deref(), Some("sha_v1"));

        // If GitHub already has 3 submitted reviews by me, advances to round 4
        let gh_reviews = vec![
            GhRestReview {
                id: 1,
                user: Some(GhRestUser { login: "bob".into(), name: None, avatar_url: None }),
                state: "COMMENTED".into(),
                body: None,
                commit_id: Some("sha_v1".into()),
                submitted_at: Some("2026-12-01T10:00:00Z".into()),
            },
            GhRestReview {
                id: 2,
                user: Some(GhRestUser { login: "bob".into(), name: None, avatar_url: None }),
                state: "COMMENTED".into(),
                body: None,
                commit_id: Some("sha_v2".into()),
                submitted_at: Some("2026-12-01T11:00:00Z".into()),
            },
            GhRestReview {
                id: 3,
                user: Some(GhRestUser { login: "bob".into(), name: None, avatar_url: None }),
                state: "CHANGES_REQUESTED".into(),
                body: None,
                commit_id: Some("sha_v3".into()),
                submitted_at: Some("2026-12-01T12:00:00Z".into()),
            },
        ];
        let plan4 = compute_manual_rereview_plan(
            &second_done,
            &[first_done, second_done.clone()],
            &gh_reviews,
            Some("bob"),
            "sha_v4",
        );
        assert_eq!(plan4.review_round, 4);
        assert!(plan4.is_rereview);
        assert_eq!(plan4.previous_reviewed_sha.as_deref(), Some("sha_v3"));

        // Retrying a failed round-1 job with zero prior reviews stays round-1 (`is_rereview = false`)
        let failed_r1 = mk_job("f1", "sha_v1", AutoReviewJobPhase::Failed, 1, 100);
        let retry_plan = compute_manual_rereview_plan(
            &failed_r1,
            &[failed_r1.clone()],
            &[],
            Some("bob"),
            "sha_v1",
        );
        assert!(!retry_plan.is_rereview);
        assert_eq!(retry_plan.review_round, 1);
        assert_eq!(retry_plan.previous_reviewed_sha, None);
    }

    #[test]
    fn generates_unique_manual_rereview_request_ids() {
        let id = make_manual_rereview_request_id(
            "github.corp.com/team/jjdr",
            55,
            "ABCDEF1234567890",
            3,
            1_764_612_345_678,
        );
        assert!(id.starts_with("gh:github.corp.com/team/jjdr#55@abcdef123456:r3-"));
    }
}
