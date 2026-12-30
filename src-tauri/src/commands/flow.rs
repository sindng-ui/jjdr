use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::flow_autopilot::apply_optional_autopilot_on_init;
use crate::commands::flow_recovery::{
    prompt_stage_for_skill, resolve_stage_doc_abs_path, ProjectPromptMeta,
};
use crate::flow::build_summary::has_worktree_code_changes;
use crate::flow::cleanup::{
    export_pr_bundle_to_project, remove_flow_dir_if_exists, FlowCleanupBundleResult,
    FlowCleanupCompleteResult,
};
use crate::flow::prompts::{
    build_dispatch_instruction_for_prompt_kind, build_short_dispatch_instruction_with_doc,
    build_stage_prompt, FlowPromptKind,
};
use crate::flow::storage::{
    append_pr_log, archive_flow_if_exists, check_flow_doc_file, export_flow_doc_to_project,
    init_flow_with_config, list_archives, list_existing_flow_docs, load_flow_state,
    read_archive_doc, save_flow_doc, save_flow_state, scan_flows_in_worktrees, with_worktree_lock,
};
use crate::flow::{
    discover_repo_skills, now_ms, resolve_stage_meta, sanitize_custom_stages,
    sanitize_project_pipeline, sanitize_stage_skills, FlowArchiveSummary, FlowCustomStageSpec,
    FlowPresetId, FlowReviewEventKind, FlowSessionMode, FlowSkillChainMode, FlowStageDocCheck,
    FlowStageId, FlowStageKind, FlowStageStatus, FlowState, RepoSkillInfo, FLOW_PROMPT_FILE,
    STAGE_NOTE_NO_CHANGES,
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
    #[serde(default)]
    pub autopilot: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct FlowStartPlanInput {
    pub project_id: String,
    pub worktree_path: String,
    pub goal: String,
    #[serde(default)]
    pub preset: Option<FlowPresetId>,
    #[serde(default)]
    pub autopilot: Option<bool>,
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
    #[serde(default)]
    pub reviewers: Vec<String>,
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
    let autopilot_opt = input.autopilot;
    let prompt_meta = ProjectPromptMeta::from_project(Some(&proj));

    tokio::task::spawn_blocking(move || {
        with_worktree_lock(&wt_path, || {
            let mut flow = init_flow_with_config(
                &repo_path,
                &wt_path,
                &project_id,
                &branch,
                &goal,
                &prompt_meta.custom_stages,
                &prompt_meta.pipeline,
            )?;
            let ts = now_ms();
            if let Some(p) = preset_opt {
                flow.apply_preset(p, ts);
            }
            apply_optional_autopilot_on_init(&mut flow, autopilot_opt, ts);
            if preset_opt.is_some() || autopilot_opt.is_some() {
                save_flow_state(&wt_path, &flow)?;
            }
            let has_goal = !goal.trim().is_empty();
            let prompt_instruction = if has_goal {
                let prompt_ctx = prompt_meta.build_context(
                    &flow,
                    &FlowStageId::Plan,
                    Vec::new(),
                    None,
                    false,
                );
                let full_prompt = build_stage_prompt(FlowPromptKind::Plan, &prompt_ctx);
                let _ = save_flow_doc(&wt_path, FLOW_PROMPT_FILE, &full_prompt)?;
                build_short_dispatch_instruction_with_doc(
                    "plan",
                    prompt_ctx.resolve_stage_skill(&FlowStageId::Plan),
                    prompt_ctx.skill_chain_mode,
                    Some("01-plan.md"),
                )
            } else {
                String::new()
            };
            let doc_path = resolve_stage_doc_abs_path(&wt_path, &flow);
            Ok(FlowInitOutput {
                state: flow,
                prompt_instruction,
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
    let autopilot_opt = input.autopilot;

    tokio::task::spawn_blocking(move || {
        with_worktree_lock(&wt_path, || {
            let mut flow =
                load_flow_state(&wt_path).ok_or_else(|| "Flow state not found".to_string())?;
            let ts = now_ms();
            let prev_plan_doc_rev = flow
                .stages
                .get(&FlowStageId::Plan)
                .map(|r| r.doc_revision)
                .unwrap_or(0);
            flow.apply_project_flow_config(&prompt_meta.custom_stages, &prompt_meta.pipeline, ts);
            flow.start_plan_with_goal(goal, preset_opt, ts);
            apply_optional_autopilot_on_init(&mut flow, autopilot_opt, ts);

            let prompt_ctx =
                prompt_meta.build_context(&flow, &FlowStageId::Plan, Vec::new(), None, false);
            let full_prompt = build_stage_prompt(FlowPromptKind::Plan, &prompt_ctx);
            let _ = save_flow_doc(&wt_path, FLOW_PROMPT_FILE, &full_prompt)?;
            save_flow_state(&wt_path, &flow)?;

            let doc_path = resolve_stage_doc_abs_path(&wt_path, &flow);
            let prompt_instruction = build_dispatch_instruction_for_prompt_kind(
                FlowPromptKind::Plan,
                "plan",
                prompt_ctx.resolve_stage_skill(&FlowStageId::Plan),
                prompt_ctx.skill_chain_mode,
                Some("01-plan.md"),
                prev_plan_doc_rev,
                false,
            );
            Ok(FlowPreparedPrompt {
                prompt_instruction,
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
    state: State<'_, AppState>,
    worktree_path: String,
    stage: FlowStageId,
    mark_waiting_if_missing: Option<bool>,
    ai_running: Option<bool>,
    action_gate_waiting_reason: Option<String>,
) -> Result<FlowStageDocCheck, String> {
    let allow_mark_waiting = mark_waiting_if_missing.unwrap_or(false);
    let is_ai_running = ai_running.unwrap_or(false);
    let mut effective_waiting_reason = action_gate_waiting_reason
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    // Layer-2 ActionGate cross-check: before marking Build complete on an idle edge, verify
    // real code changes exist (either dirty files or commits ahead of default_branch).
    if allow_mark_waiting && !is_ai_running && effective_waiting_reason.is_none() {
        let wt_probe = PathBuf::from(&worktree_path);
        let stage_probe = stage.canonical();
        let probe_project_id = tokio::task::spawn_blocking(move || {
            let flow = load_flow_state(&wt_probe)?;
            let is_active_code_edit_action_gate =
                resolve_stage_meta(&stage_probe, &flow.custom_stages).kind == FlowStageKind::ActionGate
                    && flow.stages.get(&stage_probe).map(|r| r.status) == Some(FlowStageStatus::Active)
                    && (stage_probe == FlowStageId::Build
                        || flow.custom_stage_spec(&stage_probe).map(|c| c.allow_code_edits).unwrap_or(false));
            if is_active_code_edit_action_gate {
                Some(flow.project_id)
            } else {
                None
            }
        })
        .await
        .ok()
        .flatten();

        if let Some(pid) = probe_project_id {
            let default_branch = state
                .store
                .list_projects()
                .await
                .into_iter()
                .find(|p| p.id == pid)
                .map(|p| p.default_branch)
                .unwrap_or_else(|| "main".into());
            if let Ok(false) = has_worktree_code_changes(std::path::Path::new(&worktree_path), &default_branch).await {
                effective_waiting_reason = Some(STAGE_NOTE_NO_CHANGES.to_string());
            }
        }
    }

    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&worktree_path);
        with_worktree_lock(&wt, || {
            let mut flow = load_flow_state(&wt)
                .ok_or_else(|| "Flow state not found in worktree".to_string())?;
            let ts = now_ms();
            let stage = stage.canonical();

            if resolve_stage_meta(&stage, &flow.custom_stages).kind == FlowStageKind::ActionGate {
                if flow.apply_stage_doc_check_with_reason(
                    stage,
                    false,
                    None,
                    ts,
                    allow_mark_waiting,
                    is_ai_running,
                    effective_waiting_reason.as_deref(),
                ) {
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

            let (exists, non_empty, mtime, abs_path) = match flow.stage_doc_filename(&stage) {
                Some(fname) => check_flow_doc_file(&wt, &fname)?,
                None => (false, false, None, None),
            };
            if flow.apply_stage_doc_check(
                stage,
                non_empty,
                mtime,
                ts,
                allow_mark_waiting,
                is_ai_running,
            ) {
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
    let comment_fix_template = if input.kind == FlowPromptKind::CodeReviewFix {
        Some(
            state
                .store
                .get_settings()
                .await
                .team
                .comment_fix_prompt_template,
        )
    } else {
        None
    };
    let wt_path = PathBuf::from(&input.worktree_path);
    let prompt_meta = ProjectPromptMeta::from_project(proj.as_ref());
    let reviewers = input.reviewers;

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

            let skill_stage = prompt_stage_for_skill(input.kind, &flow.current_stage);
            let prior_docs = list_existing_flow_docs(&wt_path);
            let mut prompt_ctx = prompt_meta.build_context(
                &flow,
                &skill_stage,
                prior_docs,
                input.feedback,
                input.is_draft_pr,
            );
            if input.kind == FlowPromptKind::CodeReviewFix {
                prompt_ctx.reviewers = reviewers;
                prompt_ctx.comment_fix_template = comment_fix_template;
            }
            let full_prompt = build_stage_prompt(input.kind, &prompt_ctx);
            let _ = save_flow_doc(&wt_path, FLOW_PROMPT_FILE, &full_prompt)?;
            if state_mutated {
                save_flow_state(&wt_path, &flow)?;
            }

            let doc_path = resolve_stage_doc_abs_path(&wt_path, &flow);
            let resolved_skill = prompt_ctx.resolve_stage_skill(&skill_stage);
            let dispatch_doc = match input.kind {
                FlowPromptKind::Build
                | FlowPromptKind::PrCreate
                | FlowPromptKind::CodeReviewFix => None,
                _ => prompt_ctx.target_doc_filename.as_deref(),
            };
            let raw_doc_rev = flow
                .stages
                .get(&flow.current_stage)
                .map(|r| r.doc_revision)
                .unwrap_or(0);
            let cur_doc_rev = if input.kind == FlowPromptKind::CodeReviewFix {
                raw_doc_rev.saturating_sub(1)
            } else {
                raw_doc_rev
            };
            let has_feedback = prompt_ctx
                .feedback
                .as_deref()
                .map(str::trim)
                .is_some_and(|s| !s.is_empty());
            let prompt_instruction = build_dispatch_instruction_for_prompt_kind(
                input.kind,
                flow.current_stage.label(),
                resolved_skill,
                prompt_ctx.skill_chain_mode,
                dispatch_doc,
                cur_doc_rev,
                has_feedback,
            );
            Ok(FlowPreparedPrompt {
                prompt_instruction,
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
    mark_intermediate: Option<FlowStageStatus>,
) -> Result<FlowState, String> {
    tokio::task::spawn_blocking(move || {
        let wt = PathBuf::from(&worktree_path);
        with_worktree_lock(&wt, || {
            let mut flow =
                load_flow_state(&wt).ok_or_else(|| "Flow state not found".to_string())?;
            flow.jump_to_stage(
                target,
                mark_intermediate.unwrap_or(FlowStageStatus::Skipped),
                now_ms(),
            );
            save_flow_state(&wt, &flow)?;
            Ok(flow)
        })
    })
    .await
    .map_err(|e| format!("Flow skip failed: {}", e))?
}

#[tauri::command]
pub async fn flow_sync_pr_status(
    state: State<'_, AppState>,
    worktree_path: String,
    pr_number: Option<u32>,
    pr_url: Option<String>,
    has_changes_requested: bool,
    all_approved: bool,
    is_merged: bool,
) -> Result<Option<FlowState>, String> {
    super::flow_recovery::sync_flow_pr_status_inner(
        &state,
        worktree_path,
        pr_number,
        pr_url,
        has_changes_requested,
        all_approved,
        is_merged,
    )
    .await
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
                .stage_doc_filename(&canonical_stage)
                .ok_or_else(|| format!("Stage {:?} has no markdown document", canonical_stage))?;
            let (abs_path, updated_ms) = save_flow_doc(&wt, &filename, &content)?;
            let ts = now_ms();
            flow.apply_manual_doc_save(
                canonical_stage,
                &filename,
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
                .stage_doc_filename(&stage.canonical())
                .ok_or_else(|| format!("Stage {:?} has no exportable document", stage))?;
            export_flow_doc_to_project(&wt, &filename, &flow.branch)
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
    #[serde(default)] pub include_files: Vec<String>,
    #[serde(default = "default_true")] pub include_readme: bool,
}

#[derive(Debug, Deserialize)]
pub struct FlowCompleteCleanupInput {
    pub project_id: String,
    pub project_name: String,
    pub worktree_path: String,
    #[serde(default = "default_true")] pub save_archive: bool,
    #[serde(default)] pub export_bundle: bool,
    #[serde(default)] pub bundle_folder_name: String,
    #[serde(default)] pub bundle_include_files: Vec<String>,
    #[serde(default = "default_true")] pub bundle_include_readme: bool,
    #[serde(default)] pub remove_flow_dir: bool,
}

fn default_true() -> bool { true }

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

#[tauri::command]
pub async fn flow_discover_repo_skills(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<RepoSkillInfo>, String> {
    let projects = state.store.list_projects().await;
    let proj = projects
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| "Project not found".to_string())?;
    let repo_path = PathBuf::from(proj.repo_path);
    tokio::task::spawn_blocking(move || discover_repo_skills(&repo_path))
        .await
        .map_err(|e| format!("Discover repo skills failed: {}", e))
}

#[derive(Debug, Deserialize)]
pub struct FlowSaveProjectConfigInput {
    pub project_id: String,
    #[serde(default)]
    pub flow_pipeline: Vec<String>,
    #[serde(default)]
    pub flow_custom_stages: Vec<FlowCustomStageSpec>,
    #[serde(default)]
    pub flow_stage_skills: HashMap<String, String>,
    #[serde(default)]
    pub flow_skill_chain_mode: Option<String>,
    #[serde(default)]
    pub apply_to_worktree_path: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct FlowSaveProjectConfigOutput {
    pub projects: Vec<ProjectConfig>,
    pub updated_flow: Option<FlowState>,
}

#[tauri::command]
pub async fn flow_save_project_config(
    state: State<'_, AppState>,
    input: FlowSaveProjectConfigInput,
) -> Result<FlowSaveProjectConfigOutput, String> {
    let projects = state.store.list_projects().await;
    let mut proj = projects
        .into_iter()
        .find(|p| p.id == input.project_id)
        .ok_or_else(|| "Project not found".to_string())?;

    let sanitized_custom = sanitize_custom_stages(&input.flow_custom_stages);
    let sanitized_pipeline: Vec<String> =
        sanitize_project_pipeline(&input.flow_pipeline, &sanitized_custom)
            .into_iter()
            .map(|s| s.as_str().to_string())
            .collect();
    let mut sanitized_skills = sanitize_stage_skills(&input.flow_stage_skills);
    // Keep custom stage `skill` mirrored with `flow_stage_skills`
    for custom in &sanitized_custom {
        if let Some(ref s) = custom.skill {
            sanitized_skills
                .entry(custom.id.clone())
                .or_insert_with(|| s.clone());
        }
    }
    let mode = FlowSkillChainMode::from_opt_str(input.flow_skill_chain_mode.as_deref());

    proj.flow_custom_stages = sanitized_custom.clone();
    proj.flow_pipeline = sanitized_pipeline.clone();
    proj.flow_plan_skill = sanitized_skills.get("plan").cloned();
    proj.flow_review_skill = sanitized_skills.get("self_review").cloned();
    proj.flow_stage_skills = sanitized_skills;
    proj.flow_skill_chain_mode = Some(mode.as_str().to_string());

    let updated_projects = state.store.upsert_project(&state.herdr, proj).await;

    let updated_flow = if let Some(wt_raw) = input
        .apply_to_worktree_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        let wt = PathBuf::from(wt_raw);
        tokio::task::spawn_blocking(move || -> Result<Option<FlowState>, String> {
            with_worktree_lock(&wt, || {
                let Some(mut flow) = load_flow_state(&wt) else {
                    return Ok(None);
                };
                flow.apply_project_flow_config(&sanitized_custom, &sanitized_pipeline, now_ms());
                save_flow_state(&wt, &flow)?;
                Ok(Some(flow))
            })
        })
        .await
        .map_err(|e| format!("Apply flow config to worktree failed: {}", e))??
    } else {
        None
    };

    Ok(FlowSaveProjectConfigOutput {
        projects: updated_projects,
        updated_flow,
    })
}
