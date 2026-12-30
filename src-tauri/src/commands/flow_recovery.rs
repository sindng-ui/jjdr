use std::collections::HashMap;
use std::path::PathBuf;

use tauri::State;

use crate::commands::flow::FlowSaveDocOutput;
use crate::commands::team::resolve_my_github_id;
use crate::flow::build_summary::{
    collect_flow_build_summary, is_worktree_branch_merged_into_default, FlowBuildSummary,
};
use crate::flow::doc_recovery::{find_candidate_stage_docs, import_candidate_doc_to_stage};
use crate::flow::pr_detect::{detect_open_pr_for_branch, FlowDetectedPr};
use crate::flow::prompts::{FlowPromptKind, PromptContext};
use crate::flow::storage::{load_flow_state, save_flow_state, with_worktree_lock};
use crate::flow::{
    now_ms, FlowCandidateDoc, FlowCustomStageSpec, FlowSkillChainMode, FlowStageId, FlowState,
};
use crate::store::projects::ProjectConfig;
use crate::AppState;

#[derive(Debug, Clone)]
pub(crate) struct ProjectPromptMeta {
    pub default_branch: String,
    pub build_policy: Option<String>,
    pub verify_command: Option<String>,
    pub flow_context_docs: Vec<String>,
    pub plan_skill: Option<String>,
    pub review_skill: Option<String>,
    pub stage_skills: HashMap<String, String>,
    pub skill_chain_mode: FlowSkillChainMode,
    pub custom_stages: Vec<FlowCustomStageSpec>,
    pub pipeline: Vec<String>,
}

impl ProjectPromptMeta {
    pub(crate) fn from_project(proj: Option<&ProjectConfig>) -> Self {
        Self {
            default_branch: proj
                .map(|p| p.default_branch.clone())
                .unwrap_or_else(|| "main".into()),
            build_policy: proj.and_then(|p| p.build_policy.clone()),
            verify_command: proj.and_then(|p| p.verify_command.clone()),
            flow_context_docs: proj
                .map(|p| p.flow_context_docs.clone())
                .unwrap_or_default(),
            plan_skill: proj.and_then(|p| p.flow_plan_skill.clone()),
            review_skill: proj.and_then(|p| p.flow_review_skill.clone()),
            stage_skills: proj
                .map(|p| p.flow_stage_skills.clone())
                .unwrap_or_default(),
            skill_chain_mode: FlowSkillChainMode::from_opt_str(
                proj.and_then(|p| p.flow_skill_chain_mode.as_deref()),
            ),
            custom_stages: proj
                .map(|p| p.flow_custom_stages.clone())
                .unwrap_or_default(),
            pipeline: proj.map(|p| p.flow_pipeline.clone()).unwrap_or_default(),
        }
    }

    pub(crate) fn build_context(
        &self,
        flow: &FlowState,
        active_stage: &FlowStageId,
        available_prior_docs: Vec<String>,
        feedback: Option<String>,
        is_draft_pr: bool,
    ) -> PromptContext {
        let custom_stage = flow
            .custom_stage_spec(active_stage)
            .cloned()
            .or_else(|| match active_stage {
                FlowStageId::Custom(cid) => {
                    self.custom_stages.iter().find(|c| c.id == *cid).cloned()
                }
                _ => None,
            });
        let target_doc_filename = flow.stage_doc_filename(active_stage);
        let target_stage_label = Some(
            custom_stage
                .as_ref()
                .map(|c| c.label.clone())
                .unwrap_or_else(|| active_stage.label().to_string()),
        );
        let target_allow_code_edits = custom_stage
            .as_ref()
            .map(|c| c.allow_code_edits)
            .unwrap_or(matches!(active_stage, FlowStageId::Build));
        PromptContext {
            goal: flow.goal.clone(),
            branch: flow.branch.clone(),
            default_branch: self.default_branch.clone(),
            build_policy: self.build_policy.clone(),
            verify_command: self.verify_command.clone(),
            flow_context_docs: self.flow_context_docs.clone(),
            plan_skill: self.plan_skill.clone(),
            review_skill: self.review_skill.clone(),
            stage_skills: self.stage_skills.clone(),
            skill_chain_mode: self.skill_chain_mode,
            custom_stage,
            available_prior_docs,
            preset: flow.preset,
            feedback,
            is_draft_pr,
            target_doc_filename,
            target_stage_label,
            target_allow_code_edits,
            pr_number: flow.pr_number.map(u64::from),
            pr_url: flow.pr_url.clone(),
            review_round: flow.review_tracker.current_round.max(1),
            reviewers: Vec::new(),
            comment_fix_template: None,
            autopilot: flow.autopilot.is_active(),
        }
    }
}

pub(crate) fn resolve_stage_doc_abs_path(wt_path: &PathBuf, flow: &FlowState) -> Option<String> {
    flow.stage_doc_filename(&flow.current_stage)
        .map(|f| wt_path.join(crate::flow::FLOW_DIR_NAME).join(f))
        .map(|p| p.to_string_lossy().to_string())
}

pub(crate) fn prompt_stage_for_skill(
    kind: FlowPromptKind,
    current_stage: &FlowStageId,
) -> FlowStageId {
    match kind {
        FlowPromptKind::Plan | FlowPromptKind::PlanRevise => FlowStageId::Plan,
        FlowPromptKind::Build => FlowStageId::Build,
        FlowPromptKind::SelfReview | FlowPromptKind::SelfReviewFix => FlowStageId::SelfReview,
        FlowPromptKind::PrDraft | FlowPromptKind::PrCreate => FlowStageId::Pr,
        FlowPromptKind::CodeReviewFix => FlowStageId::CodeReview,
        FlowPromptKind::PrSummary => FlowStageId::Cleanup,
        FlowPromptKind::CustomStage
        | FlowPromptKind::CustomStageRevise
        | FlowPromptKind::SyncStageDoc => current_stage.clone(),
    }
}

#[tauri::command]
pub async fn flow_find_candidate_docs(
    worktree_path: String,
    stage: FlowStageId,
    since_ms: Option<u64>,
) -> Result<Vec<FlowCandidateDoc>, String> {
    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&worktree_path);
        find_candidate_stage_docs(&wt, &stage, since_ms.unwrap_or(0))
    })
    .await
    .map_err(|e| format!("Find candidate flow docs failed: {}", e))
}

#[tauri::command]
pub async fn flow_import_stage_doc(
    worktree_path: String,
    stage: FlowStageId,
    source_relative_path: String,
) -> Result<FlowSaveDocOutput, String> {
    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&worktree_path);
        let (abs_path, updated_ms, state) =
            import_candidate_doc_to_stage(&wt, stage, &source_relative_path)?;
        Ok(FlowSaveDocOutput {
            abs_path,
            updated_ms,
            state,
        })
    })
    .await
    .map_err(|e| format!("Import flow stage doc failed: {}", e))?
}

#[tauri::command]
pub async fn flow_get_build_summary(
    state: State<'_, AppState>,
    project_id: String,
    worktree_path: String,
) -> Result<FlowBuildSummary, String> {
    let default_branch = state
        .store
        .list_projects()
        .await
        .into_iter()
        .find(|p| p.id == project_id)
        .map(|p| p.default_branch)
        .unwrap_or_else(|| "main".into());
    collect_flow_build_summary(&PathBuf::from(&worktree_path), &default_branch).await
}

#[tauri::command]
pub async fn flow_detect_branch_pr(
    state: State<'_, AppState>,
    project_id: String,
    worktree_path: String,
    branch: String,
) -> Result<Option<FlowDetectedPr>, String> {
    let projects = state.store.list_projects().await;
    let repo_path = projects
        .into_iter()
        .find(|p| p.id == project_id)
        .map(|p| p.repo_path)
        .unwrap_or_else(|| worktree_path.clone());
    let cached_open_prs = state.team_poller.list_my_authored_open_prs().await;
    let my_github_id = resolve_my_github_id(&state).await;
    detect_open_pr_for_branch(
        state.team_poller.api(),
        &cached_open_prs,
        &repo_path,
        &branch,
        my_github_id.as_deref(),
    )
    .await
}

const PASSIVE_MERGE_GRACE_AFTER_PR_MS: u64 = 30_000;

/// Authoritative backend handler for `flow_sync_pr_status`:
/// when `is_merged == true`, verifies against fresh-PR grace, open-PR cache, and live Git
/// (`is_worktree_branch_merged_into_default`) so stale `worktreesByProject` caches can never
/// falsely promote a freshly created open PR into `cleanup` and skip `code_review`.
pub(crate) async fn sync_flow_pr_status_inner(
    state: &State<'_, AppState>,
    worktree_path: String,
    pr_number: Option<u32>,
    pr_url: Option<String>,
    has_changes_requested: bool,
    all_approved: bool,
    is_merged: bool,
) -> Result<Option<FlowState>, String> {
    let mut effective_is_merged = is_merged;

    if effective_is_merged {
        let wt_snap = PathBuf::from(&worktree_path);
        let snapshot = tokio::task::spawn_blocking(move || load_flow_state(&wt_snap))
            .await
            .map_err(|e| format!("Flow PR sync snapshot failed: {}", e))?;
        let Some(snap) = snapshot else {
            return Ok(None);
        };
        if snap.current_stage != FlowStageId::Cleanup {
            let now = now_ms();
            let pr_ready_ms = snap
                .stages
                .get(&FlowStageId::Pr)
                .and_then(|r| r.completed_ms)
                .unwrap_or(0)
                .max(
                    snap.stages
                        .get(&FlowStageId::CodeReview)
                        .and_then(|r| r.started_ms)
                        .unwrap_or(0),
                );
            if pr_ready_ms > 0 && now.saturating_sub(pr_ready_ms) < PASSIVE_MERGE_GRACE_AFTER_PR_MS
            {
                effective_is_merged = false;
            } else {
                let target_pr = pr_number.or(snap.pr_number);
                let is_known_open = if let Some(pn) = target_pr {
                    let open_prs = state.team_poller.list_my_authored_open_prs().await;
                    open_prs.iter().any(|p| {
                        p.pr_number as u32 == pn
                            && p.project_ids.iter().any(|pid| pid == &snap.project_id)
                    })
                } else {
                    false
                };
                if is_known_open {
                    effective_is_merged = false;
                } else {
                    let default_branch = state
                        .store
                        .list_projects()
                        .await
                        .into_iter()
                        .find(|p| p.id == snap.project_id)
                        .map(|p| p.default_branch)
                        .unwrap_or_else(|| "main".into());
                    if !is_worktree_branch_merged_into_default(
                        &PathBuf::from(&worktree_path),
                        &default_branch,
                    )
                    .await
                    {
                        effective_is_merged = false;
                    }
                }
            }
        }
    }

    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&worktree_path);
        with_worktree_lock(&wt, || {
            let Some(mut flow) = load_flow_state(&wt) else {
                return Ok(None);
            };
            if flow.sync_pr_and_merge(
                pr_number,
                pr_url,
                has_changes_requested,
                all_approved,
                effective_is_merged,
                now_ms(),
            ) {
                save_flow_state(&wt, &flow)?;
                Ok(Some(flow))
            } else {
                Ok(None)
            }
        })
    })
    .await
    .map_err(|e| format!("Flow PR sync failed: {}", e))?
}
