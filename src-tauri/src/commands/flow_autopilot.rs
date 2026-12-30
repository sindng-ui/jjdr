use std::path::PathBuf;

use serde::Deserialize;
use tauri::State;

use crate::flow::storage::{load_flow_state, save_flow_state, with_worktree_lock};
use crate::flow::{now_ms, FlowState};
use crate::team::author::resolve_project_repo_url;
use crate::AppState;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlowAutopilotUpdateAction {
    Pause,
    Resume,
    Complete,
    RecordSelfReviewFix,
}

#[derive(Debug, Deserialize)]
pub struct FlowUpdateAutopilotInput {
    pub worktree_path: String,
    pub action: FlowAutopilotUpdateAction,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub auto_resumable: Option<bool>,
    #[serde(default)]
    pub pr_number: Option<u32>,
    #[serde(default)]
    pub reset_fix_attempts: Option<bool>,
}

pub(crate) fn apply_optional_autopilot_on_init(
    flow: &mut FlowState,
    autopilot: Option<bool>,
    ts: u64,
) {
    if let Some(enabled) = autopilot {
        flow.set_autopilot_enabled(enabled, ts);
    }
}

#[tauri::command]
pub async fn flow_set_autopilot(
    worktree_path: String,
    enabled: bool,
) -> Result<FlowState, String> {
    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&worktree_path);
        with_worktree_lock(&wt, || {
            let mut flow =
                load_flow_state(&wt).ok_or_else(|| "Flow state not found".to_string())?;
            flow.set_autopilot_enabled(enabled, now_ms());
            save_flow_state(&wt, &flow)?;
            Ok(flow)
        })
    })
    .await
    .map_err(|e| format!("Set flow autopilot failed: {}", e))?
}

#[tauri::command]
pub async fn flow_update_autopilot(
    input: FlowUpdateAutopilotInput,
) -> Result<FlowState, String> {
    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&input.worktree_path);
        with_worktree_lock(&wt, || {
            let mut flow =
                load_flow_state(&wt).ok_or_else(|| "Flow state not found".to_string())?;
            let ts = now_ms();
            match input.action {
                FlowAutopilotUpdateAction::Pause => {
                    flow.pause_autopilot(
                        input.reason.unwrap_or_else(|| "human_decision".into()),
                        input.detail,
                        input.auto_resumable.unwrap_or(false),
                        ts,
                    );
                }
                FlowAutopilotUpdateAction::Resume => {
                    flow.resume_autopilot(input.reset_fix_attempts.unwrap_or(false), ts);
                }
                FlowAutopilotUpdateAction::Complete => {
                    flow.complete_autopilot(input.pr_number, ts);
                }
                FlowAutopilotUpdateAction::RecordSelfReviewFix => {
                    flow.record_autopilot_self_review_fix(ts);
                }
            }
            save_flow_state(&wt, &flow)?;
            Ok(flow)
        })
    })
    .await
    .map_err(|e| format!("Update flow autopilot failed: {}", e))?
}

#[tauri::command]
pub async fn flow_resolve_project_repo_url(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Option<String>, String> {
    let projects = state.store.list_projects().await;
    let Some(proj) = projects.into_iter().find(|p| p.id == project_id) else {
        return Ok(None);
    };
    match resolve_project_repo_url(&proj.repo_path).await {
        Ok(url) if !url.trim().is_empty() => Ok(Some(url)),
        _ => Ok(None),
    }
}
