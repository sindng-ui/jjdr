use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::flow::cleanup::{
    export_pr_bundle_to_project, remove_flow_dir_if_exists, FlowCleanupBundleResult,
    FlowCleanupCompleteResult,
};
use crate::flow::prompts::{
    build_short_dispatch_instruction, build_stage_prompt, FlowPromptKind, PromptContext,
};
use crate::flow::storage::{
    append_pr_log, archive_flow_if_exists, check_flow_doc_file, export_flow_doc_to_project,
    init_flow, list_archives, load_flow_state, read_archive_doc, save_flow_doc, save_flow_state,
    scan_flows_in_worktrees, with_worktree_lock,
};
use crate::flow::{
    now_ms, stage_spec, FlowArchiveSummary, FlowPresetId, FlowReviewEventKind, FlowSessionMode,
    FlowStageDocCheck, FlowStageId, FlowStageKind, FlowStageStatus, FlowState, FLOW_PROMPT_FILE,
};
use crate::store::projects::ProjectConfig;
use crate::AppState;

#[derive(Debug, Deserialize)]
pub struct FlowInitInput {
    pub project_id: String,
    pub worktree_path: String,
    pub branch: String,
    pub goal: String,
    #[serde(default)]
    pub preset: Option<FlowPresetId>,
}

#[derive(Debug, Deserialize)]
pub struct FlowStartPlanInput {
    pub project_id: String,
    pub worktree_path: String,
    pub goal: String,
    #[serde(default)]
    pub preset: Option<FlowPresetId>,
}

#[derive(Debug, Serialize)]
pub struct FlowInitOutput {
    pub state: FlowState,
    pub prompt_instruction: String,
    pub doc_path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct FlowPreparePromptInput {
    pub project_id: String,
    pub worktree_path: String,
    pub kind: FlowPromptKind,
    #[serde(default)]
    pub target_stage: Option<FlowStageId>,
    #[serde(default)]
    pub mark_current: Option<FlowStageStatus>,
    #[serde(default)]
    pub session_mode: Option<FlowSessionMode>,
    #[serde(default)]
    pub feedback: Option<String>,
    #[serde(default)]
    pub is_draft_pr: bool,
}

#[derive(Debug, Serialize)]
pub struct FlowPreparedPrompt {
    pub state: FlowState,
    pub prompt_instruction: String,
    pub doc_path: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct FlowSaveDocOutput {
    pub abs_path: String,
    pub updated_ms: u64,
    pub state: FlowState,
}

#[derive(Debug, Clone)]
struct ProjectPromptMeta {
    default_branch: String,
    build_policy: Option<String>,
    verify_command: Option<String>,
    flow_context_docs: Vec<String>,
    plan_skill: Option<String>,
    review_skill: Option<String>,
}

impl ProjectPromptMeta {
    fn from_project(proj: Option<&ProjectConfig>) -> Self {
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
        }
    }

    fn build_context(
        self,
        flow: &FlowState,
        feedback: Option<String>,
        is_draft_pr: bool,
    ) -> PromptContext {
        PromptContext {
            goal: flow.goal.clone(),
            branch: flow.branch.clone(),
            default_branch: self.default_branch,
            build_policy: self.build_policy,
            verify_command: self.verify_command,
            flow_context_docs: self.flow_context_docs,
            plan_skill: self.plan_skill,
            review_skill: self.review_skill,
            stage_skills: HashMap::new(),
            preset: flow.preset,
            feedback,
            is_draft_pr,
        }
    }
}

fn resolve_stage_doc_abs_path(wt_path: &PathBuf, flow: &FlowState) -> Option<String> {
    flow.stage_doc_filename(flow.current_stage)
        .map(|f| wt_path.join(crate::flow::FLOW_DIR_NAME).join(f))
        .map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn flow_init_worktree(
    state: State<'_, AppState>,
    input: FlowInitInput,
) -> Result<FlowInitOutput, String> {
    let projects = state.store.list_projects().await;
    let proj = projects
        .into_iter()
        .find(|p| p.id == input.project_id)
        .ok_or_else(|| "Project not found".to_string())?;

    let repo_path = PathBuf::from(&proj.repo_path);
    let wt_path = PathBuf::from(&input.worktree_path);
    let project_id = proj.id.clone();
    let branch = input.branch.clone();
    let goal = input.goal.clone();
    let preset_opt = input.preset;
    let prompt_meta = ProjectPromptMeta::from_project(Some(&proj));

    tokio::task::spawn_blocking(move || {
        with_worktree_lock(&wt_path, || {
            let mut flow = init_flow(&repo_path, &wt_path, &project_id, &branch, &goal)?;
            if let Some(p) = preset_opt {
                flow.apply_preset(p, now_ms());
                save_flow_state(&wt_path, &flow)?;
            }
            let has_goal = !goal.trim().is_empty();
            if has_goal {
                let prompt_ctx = prompt_meta.build_context(&flow, None, false);
                let full_prompt = build_stage_prompt(FlowPromptKind::Plan, &prompt_ctx);
                let _ = save_flow_doc(&wt_path, FLOW_PROMPT_FILE, &full_prompt)?;
            }
            let doc_path = resolve_stage_doc_abs_path(&wt_path, &flow);
            Ok(FlowInitOutput {
                state: flow,
                prompt_instruction: if has_goal {
                    build_short_dispatch_instruction("plan")
                } else {
                    String::new()
                },
                doc_path,
            })
        })
    })
    .await
    .map_err(|e| format!("Flow init task failed: {}", e))?
}

#[tauri::command]
pub async fn flow_start_plan(
    state: State<'_, AppState>,
    input: FlowStartPlanInput,
) -> Result<FlowPreparedPrompt, String> {
    let goal = input.goal.trim().to_string();
    if goal.is_empty() {
        return Err("개발 목표(Goal)를 입력해 주세요.".to_string());
    }
    let projects = state.store.list_projects().await;
    let proj = projects.into_iter().find(|p| p.id == input.project_id);
    let wt_path = PathBuf::from(&input.worktree_path);
    let prompt_meta = ProjectPromptMeta::from_project(proj.as_ref());
    let preset_opt = input.preset;

    tokio::task::spawn_blocking(move || {
        with_worktree_lock(&wt_path, || {
            let mut flow =
                load_flow_state(&wt_path).ok_or_else(|| "Flow state not found".to_string())?;
            let ts = now_ms();
            flow.start_plan_with_goal(goal, preset_opt, ts);

            let prompt_ctx = prompt_meta.build_context(&flow, None, false);
            let full_prompt = build_stage_prompt(FlowPromptKind::Plan, &prompt_ctx);
            let _ = save_flow_doc(&wt_path, FLOW_PROMPT_FILE, &full_prompt)?;
            save_flow_state(&wt_path, &flow)?;

            let doc_path = resolve_stage_doc_abs_path(&wt_path, &flow);
            Ok(FlowPreparedPrompt {
                prompt_instruction: build_short_dispatch_instruction("plan"),
                state: flow,
                doc_path,
            })
        })
    })
    .await
    .map_err(|e| format!("Start plan task failed: {}", e))?
}

#[tauri::command]
pub async fn flow_scan_worktrees(
    worktree_paths: Vec<String>,
) -> Result<HashMap<String, FlowState>, String> {
    tokio::task::spawn_blocking(move || scan_flows_in_worktrees(&worktree_paths))
        .await
        .map_err(|e| format!("Flow scan failed: {}", e))
}

#[tauri::command]
pub async fn flow_get_state(worktree_path: String) -> Result<Option<FlowState>, String> {
    tokio::task::spawn_blocking(move || load_flow_state(&PathBuf::from(&worktree_path)))
        .await
        .map_err(|e| format!("Flow load failed: {}", e))
}

#[tauri::command]
pub async fn flow_check_stage_doc(
    worktree_path: String,
    stage: FlowStageId,
) -> Result<FlowStageDocCheck, String> {
    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&worktree_path);
        with_worktree_lock(&wt, || {
            let mut flow = load_flow_state(&wt)
                .ok_or_else(|| "Flow state not found in worktree".to_string())?;
            let ts = now_ms();
            let stage = stage.canonical();

            // ActionGate stages (e.g., Build) have no mandatory doc; AI completion flips directly to AwaitingApproval.
            if stage_spec(stage).kind == FlowStageKind::ActionGate {
                if flow.apply_stage_doc_check(stage, false, None, ts) {
                    save_flow_state(&wt, &flow)?;
                }
                return Ok(FlowStageDocCheck {
                    exists: false,
                    non_empty: false,
                    updated_ms: None,
                    abs_path: None,
                    state: flow,
                });
            }

            let (exists, non_empty, mtime, abs_path) = match flow.stage_doc_filename(stage) {
                Some(fname) => check_flow_doc_file(&wt, fname)?,
                None => (false, false, None, None),
            };
            if flow.apply_stage_doc_check(stage, non_empty, mtime, ts) {
                save_flow_state(&wt, &flow)?;
            }

            Ok(FlowStageDocCheck {
                exists,
                non_empty,
                updated_ms: mtime,
                abs_path,
                state: flow,
            })
        })
    })
    .await
    .map_err(|e| format!("Flow doc check failed: {}", e))?
}

#[tauri::command]
pub async fn flow_prepare_stage_prompt(
    state: State<'_, AppState>,
    input: FlowPreparePromptInput,
) -> Result<FlowPreparedPrompt, String> {
    let projects = state.store.list_projects().await;
    let proj = projects.into_iter().find(|p| p.id == input.project_id);
    let wt_path = PathBuf::from(&input.worktree_path);
    let prompt_meta = ProjectPromptMeta::from_project(proj.as_ref());

    tokio::task::spawn_blocking(move || {
        with_worktree_lock(&wt_path, || {
            let mut flow =
                load_flow_state(&wt_path).ok_or_else(|| "Flow state not found".to_string())?;
            let ts = now_ms();
            let state_mutated = flow.apply_prompt_dispatch(
                input.kind,
                input.target_stage,
                input.mark_current,
                input.session_mode,
                ts,
            );

            let prompt_ctx =
                prompt_meta.build_context(&flow, input.feedback, input.is_draft_pr);
            let full_prompt = build_stage_prompt(input.kind, &prompt_ctx);
            let _ = save_flow_doc(&wt_path, FLOW_PROMPT_FILE, &full_prompt)?;
            if state_mutated {
                save_flow_state(&wt_path, &flow)?;
            }

            let doc_path = resolve_stage_doc_abs_path(&wt_path, &flow);
            Ok(FlowPreparedPrompt {
                prompt_instruction: build_short_dispatch_instruction(flow.current_stage.label()),
                state: flow,
                doc_path,
            })
        })
    })
    .await
    .map_err(|e| format!("Prepare prompt task failed: {}", e))?
}

#[tauri::command]
pub async fn flow_transition_stage(
    worktree_path: String,
    target: FlowStageId,
    mark_current: FlowStageStatus,
    session_mode: Option<FlowSessionMode>,
) -> Result<FlowState, String> {
    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&worktree_path);
        with_worktree_lock(&wt, || {
            let mut flow =
                load_flow_state(&wt).ok_or_else(|| "Flow state not found".to_string())?;
            flow.transition_to(target, mark_current, session_mode, now_ms());
            save_flow_state(&wt, &flow)?;
            Ok(flow)
        })
    })
    .await
    .map_err(|e| format!("Flow transition failed: {}", e))?
}

#[tauri::command]
pub async fn flow_skip_to_stage(
    worktree_path: String,
    target: FlowStageId,
) -> Result<FlowState, String> {
    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&worktree_path);
        with_worktree_lock(&wt, || {
            let mut flow =
                load_flow_state(&wt).ok_or_else(|| "Flow state not found".to_string())?;
            flow.skip_to_stage(target, now_ms());
            save_flow_state(&wt, &flow)?;
            Ok(flow)
        })
    })
    .await
    .map_err(|e| format!("Flow skip failed: {}", e))?
}

#[tauri::command]
pub async fn flow_sync_pr_status(
    worktree_path: String,
    pr_number: Option<u32>,
    pr_url: Option<String>,
    has_changes_requested: bool,
    all_approved: bool,
    is_merged: bool,
) -> Result<Option<FlowState>, String> {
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
                is_merged,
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

#[tauri::command]
pub async fn flow_save_doc(
    worktree_path: String,
    stage: FlowStageId,
    content: String,
) -> Result<FlowSaveDocOutput, String> {
    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&worktree_path);
        with_worktree_lock(&wt, || {
            // Validate flow state BEFORE writing to avoid polluting non-Flow or removed worktrees.
            let mut flow =
                load_flow_state(&wt).ok_or_else(|| "Flow state not found".to_string())?;
            let canonical_stage = stage.canonical();
            let filename = flow
                .stage_doc_filename(canonical_stage)
                .ok_or_else(|| format!("Stage {:?} has no markdown document", canonical_stage))?;
            let (abs_path, updated_ms) = save_flow_doc(&wt, filename, &content)?;
            let ts = now_ms();
            flow.apply_manual_doc_save(
                canonical_stage,
                filename,
                updated_ms,
                !content.trim().is_empty(),
                ts,
            );
            save_flow_state(&wt, &flow)?;
            Ok(FlowSaveDocOutput {
                abs_path,
                updated_ms,
                state: flow,
            })
        })
    })
    .await
    .map_err(|e| format!("Save flow doc failed: {}", e))?
}

#[tauri::command]
pub async fn flow_export_doc(worktree_path: String, stage: FlowStageId) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&worktree_path);
        with_worktree_lock(&wt, || {
            let flow = load_flow_state(&wt).ok_or_else(|| "Flow state not found".to_string())?;
            let filename = flow
                .stage_doc_filename(stage.canonical())
                .ok_or_else(|| format!("Stage {:?} has no exportable document", stage))?;
            export_flow_doc_to_project(&wt, filename, &flow.branch)
        })
    })
    .await
    .map_err(|e| format!("Export flow doc failed: {}", e))?
}

#[tauri::command]
pub async fn flow_append_pr_log(
    worktree_path: String,
    entry: String,
) -> Result<Option<FlowState>, String> {
    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&worktree_path);
        with_worktree_lock(&wt, || {
            let Some(mut flow) = load_flow_state(&wt) else {
                return Ok(None);
            };
            let mtime = append_pr_log(&wt, &entry)?;
            let ts = now_ms();
            if let Some(rec) = flow.stages.get_mut(&FlowStageId::CodeReview) {
                rec.doc_file = Some("04-pr-log.md".into());
                rec.doc_updated_ms = Some(mtime);
                rec.doc_revision = rec.doc_revision.saturating_add(1);
            }
            flow.updated_ms = ts;
            save_flow_state(&wt, &flow)?;
            Ok(Some(flow))
        })
    })
    .await
    .map_err(|e| format!("Append PR log failed: {}", e))?
}

#[derive(Debug, Deserialize)]
pub struct FlowExportPrBundleInput {
    pub project_id: String,
    pub worktree_path: String,
    pub folder_name: String,
    #[serde(default)]
    pub include_files: Vec<String>,
    #[serde(default = "default_true")]
    pub include_readme: bool,
}

#[derive(Debug, Deserialize)]
pub struct FlowCompleteCleanupInput {
    pub project_id: String,
    pub project_name: String,
    pub worktree_path: String,
    #[serde(default = "default_true")]
    pub save_archive: bool,
    #[serde(default)]
    pub export_bundle: bool,
    #[serde(default)]
    pub bundle_folder_name: String,
    #[serde(default)]
    pub bundle_include_files: Vec<String>,
    #[serde(default = "default_true")]
    pub bundle_include_readme: bool,
    #[serde(default)]
    pub remove_flow_dir: bool,
}

fn default_true() -> bool {
    true
}

#[tauri::command]
pub async fn flow_record_review_event(
    worktree_path: String,
    kind: FlowReviewEventKind,
    reviewers: Vec<String>,
    summary: String,
    dedupe_key: Option<String>,
) -> Result<Option<FlowState>, String> {
    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&worktree_path);
        with_worktree_lock(&wt, || {
            let Some(mut flow) = load_flow_state(&wt) else {
                return Ok(None);
            };
            let ts = now_ms();
            let id = dedupe_key.unwrap_or_default();
            if flow
                .review_tracker
                .record_event(id, kind, reviewers, summary, ts)
            {
                flow.updated_ms = ts;
                save_flow_state(&wt, &flow)?;
                Ok(Some(flow))
            } else {
                Ok(None)
            }
        })
    })
    .await
    .map_err(|e| format!("Record review event failed: {}", e))?
}

#[tauri::command]
pub async fn flow_export_pr_bundle(
    state: State<'_, AppState>,
    input: FlowExportPrBundleInput,
) -> Result<FlowCleanupBundleResult, String> {
    let projects = state.store.list_projects().await;
    let repo_path = projects
        .into_iter()
        .find(|p| p.id == input.project_id)
        .map(|p| PathBuf::from(p.repo_path))
        .unwrap_or_else(|| PathBuf::from(&input.worktree_path));

    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&input.worktree_path);
        with_worktree_lock(&wt, || {
            let flow = load_flow_state(&wt)
                .ok_or_else(|| "Flow state not found in worktree".to_string())?;
            export_pr_bundle_to_project(
                &repo_path,
                &wt,
                &flow,
                &input.folder_name,
                &input.include_files,
                input.include_readme,
                now_ms(),
            )
        })
    })
    .await
    .map_err(|e| format!("Export PR bundle failed: {}", e))?
}

#[tauri::command]
pub async fn flow_complete_cleanup(
    state: State<'_, AppState>,
    input: FlowCompleteCleanupInput,
) -> Result<FlowCleanupCompleteResult, String> {
    let local_dir = state.store.local_dir().clone();
    let projects = state.store.list_projects().await;
    let repo_path = projects
        .into_iter()
        .find(|p| p.id == input.project_id)
        .map(|p| PathBuf::from(p.repo_path))
        .unwrap_or_else(|| PathBuf::from(&input.worktree_path));

    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&input.worktree_path);
        let ts = now_ms();

        // 1. Export PR bundle into main repo FIRST (under worktree lock)
        let bundle = if input.export_bundle {
            with_worktree_lock(&wt, || {
                let flow = load_flow_state(&wt)
                    .ok_or_else(|| "Flow state not found in worktree".to_string())?;
                export_pr_bundle_to_project(
                    &repo_path,
                    &wt,
                    &flow,
                    &input.bundle_folder_name,
                    &input.bundle_include_files,
                    input.bundle_include_readme,
                    ts,
                )
            })
            .map(Some)?
        } else {
            None
        };

        // 2. Mark Cleanup stage done before archiving so snapshot records completion cleanly
        with_worktree_lock(&wt, || {
            if let Some(mut flow) = load_flow_state(&wt) {
                flow.mark_cleanup_done(ts);
                let _ = save_flow_state(&wt, &flow);
            }
        });

        // 3. Optional JJDR permanent archive snapshot (acquires its own worktree lock internally)
        let archive_dir = if input.save_archive {
            archive_flow_if_exists(
                &local_dir,
                &input.project_id,
                &input.project_name,
                &wt,
                None,
                None,
            )?
            .map(|s| s.archive_dir)
        } else {
            None
        };

        // 4. Optional local `.jjdr-flow/` cleanup (keep worktree, close Flow only)
        let flow_dir_removed = if input.remove_flow_dir {
            with_worktree_lock(&wt, || remove_flow_dir_if_exists(&wt))?
        } else {
            false
        };

        Ok(FlowCleanupCompleteResult {
            archive_dir,
            bundle,
            flow_dir_removed,
        })
    })
    .await
    .map_err(|e| format!("Complete flow cleanup failed: {}", e))?
}

#[tauri::command]
pub async fn flow_list_archives(
    state: State<'_, AppState>,
    project_id: Option<String>,
) -> Result<Vec<FlowArchiveSummary>, String> {
    let local_dir = state.store.local_dir().clone();
    tokio::task::spawn_blocking(move || list_archives(&local_dir, project_id.as_deref()))
        .await
        .map_err(|e| format!("List flow archives failed: {}", e))
}

#[tauri::command]
pub async fn flow_read_archive_doc(
    state: State<'_, AppState>,
    archive_dir: String,
    filename: String,
) -> Result<String, String> {
    let local_dir = state.store.local_dir().clone();
    tokio::task::spawn_blocking(move || read_archive_doc(&local_dir, &archive_dir, &filename))
        .await
        .map_err(|e| format!("Read archive doc failed: {}", e))?
}
