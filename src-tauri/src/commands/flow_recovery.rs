use std::collections::HashMap;
use std::path::PathBuf;

use tauri::State;

use crate::commands::flow::FlowSaveDocOutput;
use crate::commands::team::resolve_my_github_id;
use crate::flow::build_summary::{collect_flow_build_summary, FlowBuildSummary};
use crate::flow::doc_recovery::{find_candidate_stage_docs, import_candidate_doc_to_stage};
use crate::flow::pr_detect::{detect_open_pr_for_branch, FlowDetectedPr};
use crate::flow::prompts::{FlowPromptKind, PromptContext};
use crate::flow::{
    FlowCandidateDoc, FlowCustomStageSpec, FlowSkillChainMode, FlowStageId, FlowState,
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
