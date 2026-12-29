use std::collections::{HashMap, HashSet};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, State};
use tokio::task::JoinSet;

use crate::commands::terminals::{
    call_terminal_run_safe, normalize_agent_argv_with_codex_mode,
};
use crate::git::bootstrap::{run_bootstrap, BootstrapResult};
use crate::git::storage_probe::{inspect_volume_storage_opts, volume_root_exists};
use crate::git::worktree::{
    attach_worktree_branch as attach_branch_impl, create_worktree_with_options, get_worktree_diff,
    list_worktrees_with_status_opts, normalize_path, remove_worktree,
    rename_worktree_branch as rename_branch_impl, DiffDetail, WorktreeInfo,
};
use crate::git::worktree_paths::{
    build_managed_worktree_dir, resolve_effective_worktree_root,
    WORKTREE_CRITICAL_SPACE_BLOCK_BYTES,
};
use crate::AppState;

#[derive(Debug, Deserialize)]
pub struct CreateWorktreeInput {
    pub project_id: String,
    pub branch_name: String,
    pub base_branch: Option<String>,
    pub custom_dir: Option<String>,
    pub launch_argv: Option<Vec<String>>,
    pub initial_prompt: Option<String>,
    pub session_name: Option<String>,
    pub autonomous: Option<bool>,
    #[serde(default)]
    pub request_id: Option<String>,
    #[serde(default)]
    pub flow_enabled: bool,
    #[serde(default)]
    pub flow_goal: Option<String>,
    #[serde(default)]
    pub allow_low_space: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorktreeCreateProgressEvent {
    pub request_id: String,
    pub project_id: String,
    pub phase: String,
}

fn emit_create_progress(
    app: &AppHandle,
    request_id: Option<&str>,
    project_id: &str,
    phase: &str,
) {
    let Some(req_id) = request_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let _ = app.emit_to(
        "main",
        "jjdr:worktree-create-progress",
        WorktreeCreateProgressEvent {
            request_id: req_id.to_string(),
            project_id: project_id.to_string(),
            phase: phase.to_string(),
        },
    );
}

#[derive(Debug, Serialize)]
pub struct CreateWorktreeOutput {
    pub worktree_path: String,
    pub branch_name: String,
    pub bootstrap: BootstrapResult,
    pub terminal_address: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RemoveWorktreeInput {
    pub project_id: String,
    pub worktree_path: String,
    pub branch_name: Option<String>,
    pub force: bool,
    pub delete_branch: bool,
    pub terminal_addresses: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct RenameBranchInput {
    pub project_id: String,
    pub old_branch: String,
    pub new_branch: String,
}

#[derive(Debug, Deserialize)]
pub struct AttachWorktreeBranchInput {
    pub project_id: String,
    pub worktree_path: String,
    pub branch_name: String,
    pub create_new: bool,
}

#[tauri::command]
pub async fn list_all_worktrees(
    state: State<'_, AppState>,
) -> Result<HashMap<String, Vec<WorktreeInfo>>, String> {
    let projects = state.store.list_projects().await;
    let hdd_low_io = state.store.get_settings().await.hdd_low_io_mode;
    let mut join_set = JoinSet::new();

    for proj in projects {
        let id = proj.id.clone();
        let repo = proj.repo_path.clone();
        let def_branch = proj.default_branch.clone();
        join_set.spawn(async move {
            let list = list_worktrees_with_status_opts(&repo, Some(&def_branch), hdd_low_io)
                .await
                .unwrap_or_default();
            (id, list)
        });
    }

    let mut result = HashMap::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok((id, list)) = res {
            result.insert(id, list);
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn list_project_worktrees(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<WorktreeInfo>, String> {
    let projects = state.store.list_projects().await;
    let hdd_low_io = state.store.get_settings().await.hdd_low_io_mode;
    let proj = projects
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| "Project not found".to_string())?;
    list_worktrees_with_status_opts(&proj.repo_path, Some(&proj.default_branch), hdd_low_io).await
}

#[tauri::command]
pub async fn create_worktree_and_launch(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateWorktreeInput,
) -> Result<CreateWorktreeOutput, String> {
    let projects = state.store.list_projects().await;
    let proj = projects
        .into_iter()
        .find(|p| p.id == input.project_id)
        .ok_or_else(|| "Project not found".to_string())?;

    let settings = state.store.get_settings().await;
    let effective_root = resolve_effective_worktree_root(&proj, &settings);

    {
        let probe_target = if let Some(dir) = input
            .custom_dir
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            std::path::PathBuf::from(dir)
        } else if let Some(ref root_dir) = effective_root {
            root_dir.clone()
        } else {
            let candidate = build_managed_worktree_dir(
                std::path::Path::new(&proj.repo_path),
                &input.branch_name,
                None,
            );
            candidate
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or(candidate)
        };
        let check_space = !input.allow_low_space;
        let probe_res = tokio::task::spawn_blocking(move || {
            if !volume_root_exists(&probe_target) {
                return (false, None);
            }
            let st = if check_space {
                inspect_volume_storage_opts(&probe_target, false)
            } else {
                None
            };
            (true, st)
        })
        .await
        .map_err(|e| format!("Worktree storage check failed: {}", e))?;

        if !probe_res.0 {
            return Err(
                "대상 Worktree 드라이브를 찾을 수 없습니다. Dev Drive 마운트 상태 또는 Settings의 Worktree 저장 경로를 확인해 주세요."
                    .to_string(),
            );
        }
        if let Some(st) = probe_res.1 {
            if st.total_bytes > 0 && st.free_bytes < WORKTREE_CRITICAL_SPACE_BLOCK_BYTES {
                let free_gb = st.free_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
                return Err(format!(
                    "LOW_DISK_SPACE: 대상 드라이브({}) 여유 공간이 {:.1} GB로 부족합니다(최소 3 GB 권장). 불필요한 워크트리를 정리하거나 확인 후 진행해 주세요.",
                    st.drive_root, free_gb
                ));
            }
        }
    }

    let req_id = input.request_id.as_deref();
    emit_create_progress(&app, req_id, &proj.id, "git_worktree");

    let wt_path = create_worktree_with_options(
        &proj.repo_path,
        &input.branch_name,
        input.base_branch.as_deref(),
        input.custom_dir.as_deref(),
        effective_root.as_deref(),
        settings.hdd_low_io_mode,
    )
    .await?;

    let has_bootstrap = !proj.bootstrap.copy_files.is_empty()
        || proj
            .bootstrap
            .setup_command
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty());
    if has_bootstrap {
        emit_create_progress(&app, req_id, &proj.id, "bootstrap");
    }
    let bootstrap = run_bootstrap(&proj.repo_path, &wt_path, &proj.bootstrap).await;

    let mut effective_initial_prompt = input.initial_prompt;
    let trimmed_goal = input
        .flow_goal
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    if input.flow_enabled || trimmed_goal.is_some() {
        let repo_p = std::path::PathBuf::from(&proj.repo_path);
        let wt_p = std::path::PathBuf::from(&wt_path);
        let pid = proj.id.clone();
        let br = input.branch_name.clone();
        let goal_opt = trimmed_goal.clone();
        let custom_stages = proj.flow_custom_stages.clone();
        let flow_pipeline = proj.flow_pipeline.clone();
        let skill_chain_mode =
            crate::flow::FlowSkillChainMode::from_opt_str(proj.flow_skill_chain_mode.as_deref());
        let p_ctx = trimmed_goal.map(|g| crate::flow::prompts::PromptContext {
            goal: g,
            branch: br.clone(),
            default_branch: proj.default_branch.clone(),
            build_policy: proj.build_policy.clone(),
            verify_command: proj.verify_command.clone(),
            flow_context_docs: proj.flow_context_docs.clone(),
            plan_skill: proj.flow_plan_skill.clone(),
            review_skill: proj.flow_review_skill.clone(),
            stage_skills: proj.flow_stage_skills.clone(),
            skill_chain_mode,
            preset: crate::flow::FlowPresetId::Full,
            feedback: None,
            is_draft_pr: false,
            ..Default::default()
        });
        let wt_p_log = wt_path.clone();
        let init_res = tokio::task::spawn_blocking(move || -> Result<Option<String>, String> {
            crate::flow::storage::with_worktree_lock(&wt_p, || {
                let goal_str = goal_opt.as_deref().unwrap_or("");
                let _ = crate::flow::storage::init_flow_with_config(
                    &repo_p,
                    &wt_p,
                    &pid,
                    &br,
                    goal_str,
                    &custom_stages,
                    &flow_pipeline,
                )?;
                if let Some(ctx) = p_ctx {
                    let full_prompt = crate::flow::prompts::build_stage_prompt(
                        crate::flow::prompts::FlowPromptKind::Plan,
                        &ctx,
                    );
                    let _ = crate::flow::storage::save_flow_doc(
                        &wt_p,
                        crate::flow::FLOW_PROMPT_FILE,
                        &full_prompt,
                    )?;
                    let resolved_skill = ctx.resolve_stage_skill(&crate::flow::FlowStageId::Plan);
                    return Ok(Some(
                        crate::flow::prompts::build_short_dispatch_instruction_with_doc(
                            "plan",
                            resolved_skill,
                            ctx.skill_chain_mode,
                            Some("01-plan.md"),
                        ),
                    ));
                }
                Ok(None)
            })
        })
        .await;
        match init_res {
            Ok(Ok(Some(instr))) => {
                effective_initial_prompt = Some(instr);
            }
            Ok(Ok(None)) => {}
            Ok(Err(err)) => {
                eprintln!("[jjdr][flow] init_flow failed for {}: {}", wt_p_log, err);
            }
            Err(join_err) => {
                eprintln!(
                    "[jjdr][flow] init_flow task join failed for {}: {}",
                    wt_p_log, join_err
                );
            }
        }
    }

    let mut terminal_address = None;
    if let Some(raw_argv) = input.launch_argv.filter(|a| !a.is_empty()) {
        emit_create_progress(&app, req_id, &proj.id, "launching_ai");
        let autonomous = input.autonomous.unwrap_or(true);
        let codex_yolo_mode = state.store.get_settings().await.codex_yolo_mode;
        let argv = normalize_agent_argv_with_codex_mode(
            raw_argv,
            effective_initial_prompt,
            autonomous,
            &codex_yolo_mode,
        );

        let agent_name = argv[0].clone();
        let raw_name = input
            .session_name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                let slug = input.branch_name.replace(['/', '\\', ' '], "-");
                format!("{}-{}", proj.name, slug)
            });

        let mut labels = serde_json::Map::new();
        labels.insert("jjdr.project".into(), json!(proj.id));
        labels.insert("jjdr.worktree".into(), json!(normalize_path(&wt_path)));
        labels.insert("jjdr.branch".into(), json!(input.branch_name));
        labels.insert("jjdr.agent".into(), json!(agent_name));

        let is_gemini = argv
            .first()
            .map(|a| {
                a.replace('\\', "/")
                    .rsplit('/')
                    .next()
                    .unwrap_or(a)
                    .trim_end_matches(".exe")
                    .trim_end_matches(".cmd")
                    .trim_end_matches(".bat")
                    .eq_ignore_ascii_case("gemini")
            })
            .unwrap_or(false);
        let gemini_tag = if is_gemini {
            Some(uuid::Uuid::new_v4().to_string())
        } else {
            None
        };
        if let Some(ref tag) = gemini_tag {
            labels.insert("jjdr.gemini_tag".into(), json!(tag));
        }

        let mut params = json!({
            "argv": argv,
            "cwd": wt_path,
            "labels": serde_json::Value::Object(labels),
            "outlive_parent": true,
            "no_parent": true,
            "keep": true,
            "wait": false
        });
        if let Some(ref tag) = gemini_tag {
            params["env"] = json!({
                "JJDR_GEMINI_ADDR": tag
            });
        }

        let run_res = call_terminal_run_safe(&state.herdr, params, Some(&raw_name))
            .await
            .map_err(|e| format!("Worktree created, but failed to start session: {}", e))?;

        terminal_address = run_res
            .get("terminal")
            .and_then(|t| t.get("address"))
            .or_else(|| run_res.get("address"))
            .and_then(|v| v.as_str())
            .map(String::from);

        let hub = state.hub.clone();
        let herdr = state.herdr.clone();
        tokio::spawn(async move {
            hub.sync_terminals_now(&herdr).await;
        });
    }

    Ok(CreateWorktreeOutput {
        worktree_path: wt_path,
        branch_name: input.branch_name,
        bootstrap,
        terminal_address,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct WorktreeTeardownResultEvent {
    pub project_id: String,
    pub worktree_path: String,
    pub branch_name: String,
    pub ok: bool,
    pub error: Option<String>,
    pub worktrees: Option<Vec<WorktreeInfo>>,
}

#[tauri::command]
pub async fn teardown_worktree(
    app: AppHandle,
    state: State<'_, AppState>,
    input: RemoveWorktreeInput,
) -> Result<(), String> {
    let projects = state.store.list_projects().await;
    let proj = projects
        .into_iter()
        .find(|p| p.id == input.project_id)
        .ok_or_else(|| "Project not found".to_string())?;

    let hdd_low_io = state.store.get_settings().await.hdd_low_io_mode;
    let herdr = state.herdr.clone();
    let hub = state.hub.clone();
    let file_index = state.file_index.clone();
    let symbol_index = state.symbol_index.clone();
    let local_dir = state.store.local_dir().clone();
    let project_id = input.project_id.clone();
    let project_name = proj.name.clone();
    let repo_path = proj.repo_path.clone();
    let default_branch = proj.default_branch.clone();
    let worktree_path = input.worktree_path.clone();
    let branch_name = input.branch_name.clone();
    let branch_label = branch_name.clone().unwrap_or_else(|| worktree_path.clone());
    let force = input.force;
    let delete_branch = input.delete_branch;
    let initial_addrs = input.terminal_addresses;

    // Run full teardown completely in the background so UI modal closes immediately
    // and the user can continue working without waiting on OS file locks / large deletes.
    tokio::spawn(async move {
        let norm_wt = normalize_path(&worktree_path);
        let mut all_addrs: HashSet<String> = initial_addrs.into_iter().collect();
        {
            let term_map = hub.terminals.read().await;
            for t in term_map.values() {
                let term_cwd = normalize_path(&t.cwd);
                let label_wt = t
                    .labels
                    .get("jjdr.worktree")
                    .map(|s| normalize_path(s))
                    .unwrap_or_default();
                if term_cwd == norm_wt
                    || term_cwd.starts_with(&format!("{}/", norm_wt))
                    || label_wt == norm_wt
                {
                    all_addrs.insert(t.address.clone());
                }
            }
        }

        let had_sessions = !all_addrs.is_empty();
        if had_sessions {
            let mut kill_set = JoinSet::new();
            for addr in all_addrs {
                let client = herdr.clone();
                kill_set.spawn(async move {
                    let _ = client
                        .call("terminal.kill", json!({ "terminal": addr }))
                        .await;
                    let _ = client
                        .call("terminal.rm", json!({ "terminal": addr }))
                        .await;
                });
            }
            while kill_set.join_next().await.is_some() {}
            hub.sync_terminals_now(&herdr).await;
            // Give Windows processes (Node.js / Gemini CLI / ConPTY) a brief beat to release CWD handles
            tokio::time::sleep(Duration::from_millis(250)).await;
        }

        // Best-effort snapshot of `.jjdr-flow/` into permanent archive before directory removal
        {
            let ld = local_dir.clone();
            let pid = project_id.clone();
            let pname = project_name.clone();
            let wt = std::path::PathBuf::from(&worktree_path);
            let br = branch_name.clone();
            let _ = tokio::task::spawn_blocking(move || {
                let _ = crate::flow::storage::archive_flow_if_exists(
                    &ld,
                    &pid,
                    &pname,
                    &wt,
                    br.as_deref(),
                    None,
                );
            })
            .await;
        }

        let res = remove_worktree(
            &repo_path,
            &worktree_path,
            branch_name.as_deref(),
            force,
            delete_branch,
        )
        .await;

        file_index.evict_worktree(&project_id, &norm_wt).await;
        symbol_index.evict_worktree(&project_id, &norm_wt).await;
        hub.sync_terminals_now(&herdr).await;

        let latest =
            list_worktrees_with_status_opts(&repo_path, Some(&default_branch), hdd_low_io)
                .await
                .ok();

        // If a transient Windows error was returned but the worktree is already gone, treat as success
        let (ok, error) = match res {
            Ok(()) => (true, None),
            Err(err) => {
                let still_present = latest.as_ref().map_or(true, |list| {
                    list.iter().any(|w| normalize_path(&w.path) == norm_wt)
                });
                if !still_present {
                    (true, None)
                } else {
                    (false, Some(err))
                }
            }
        };

        let _ = app.emit_to(
            "main",
            "jjdr:worktree-teardown-result",
            WorktreeTeardownResultEvent {
                project_id,
                worktree_path,
                branch_name: branch_label,
                ok,
                error,
                worktrees: latest,
            },
        );
    });

    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct WorktreeBatchTeardownItemResult {
    pub project_id: String,
    pub worktree_path: String,
    pub branch_name: String,
    pub ok: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorktreeBatchTeardownResultEvent {
    pub items: Vec<WorktreeBatchTeardownItemResult>,
    pub worktrees_by_project: HashMap<String, Vec<WorktreeInfo>>,
}

/// Tears down multiple worktrees safely in the background:
/// - Refuses any ROOT repository path
/// - Kills all matching terminals up-front in parallel with a single 250ms handle-release pause
/// - Executes removals sequentially per Git repository (zero `.git/index.lock` contention)
///   and in parallel across distinct repositories.
#[tauri::command]
pub async fn teardown_worktrees_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<RemoveWorktreeInput>,
) -> Result<(), String> {
    if items.is_empty() {
        return Ok(());
    }
    let projects = state.store.list_projects().await;
    let proj_by_id: HashMap<String, (String, String, String)> = projects
        .into_iter()
        .map(|p| (p.id, (p.repo_path, p.default_branch, p.name)))
        .collect();

    let hdd_low_io = state.store.get_settings().await.hdd_low_io_mode;
    let herdr = state.herdr.clone();
    let hub = state.hub.clone();
    let file_index = state.file_index.clone();
    let symbol_index = state.symbol_index.clone();
    let local_dir = state.store.local_dir().clone();

    tokio::spawn(async move {
        // 1. Kill all terminals across all selected worktrees in parallel once
        let mut all_addrs: Vec<String> = Vec::new();
        for item in &items {
            all_addrs.extend(item.terminal_addresses.iter().cloned());
        }
        if !all_addrs.is_empty() {
            let mut set = tokio::task::JoinSet::new();
            for addr in all_addrs {
                let h = herdr.clone();
                set.spawn(async move {
                    let _ = h.call("terminal.kill", json!({ "terminal": addr })).await;
                    let _ = h.call("terminal.rm", json!({ "terminal": addr })).await;
                });
            }
            while set.join_next().await.is_some() {}
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }

        // 2. Group items by project_id so same-repo worktrees run sequentially (no .git lock race)
        let mut grouped: HashMap<String, Vec<RemoveWorktreeInput>> = HashMap::new();
        for item in items {
            grouped.entry(item.project_id.clone()).or_default().push(item);
        }

        let mut join_set = tokio::task::JoinSet::new();
        for (project_id, proj_items) in grouped {
            let proj_meta = proj_by_id.get(&project_id).cloned();
            let file_index_c = file_index.clone();
            let symbol_index_c = symbol_index.clone();
            let local_dir_c = local_dir.clone();
            join_set.spawn(async move {
                let mut results: Vec<WorktreeBatchTeardownItemResult> = Vec::new();
                let Some((repo_path, default_branch, project_name)) = proj_meta else {
                    for it in proj_items {
                        results.push(WorktreeBatchTeardownItemResult {
                            project_id: project_id.clone(),
                            worktree_path: it.worktree_path,
                            branch_name: it.branch_name.unwrap_or_default(),
                            ok: false,
                            error: Some("Project not found".to_string()),
                        });
                    }
                    return (project_id, results, None);
                };

                let norm_repo = normalize_path(&repo_path);
                for it in proj_items {
                    let norm_wt = normalize_path(&it.worktree_path);
                    let branch_label = it.branch_name.clone().unwrap_or_default();
                    if norm_wt == norm_repo {
                        results.push(WorktreeBatchTeardownItemResult {
                            project_id: project_id.clone(),
                            worktree_path: it.worktree_path,
                            branch_name: branch_label,
                            ok: false,
                            error: Some("Cannot delete ROOT repository worktree".to_string()),
                        });
                        continue;
                    }
                    // Archive `.jjdr-flow/` before deleting worktree
                    {
                        let ld = local_dir_c.clone();
                        let pid = project_id.clone();
                        let pname = project_name.clone();
                        let wt = std::path::PathBuf::from(&it.worktree_path);
                        let br = it.branch_name.clone();
                        let _ = tokio::task::spawn_blocking(move || {
                            let _ = crate::flow::storage::archive_flow_if_exists(
                                &ld,
                                &pid,
                                &pname,
                                &wt,
                                br.as_deref(),
                                None,
                            );
                        })
                        .await;
                    }
                    let res = remove_worktree(
                        &repo_path,
                        &it.worktree_path,
                        it.branch_name.as_deref(),
                        it.force,
                        it.delete_branch,
                    )
                    .await;
                    file_index_c.evict_worktree(&project_id, &norm_wt).await;
                    symbol_index_c
                        .evict_worktree(&project_id, &norm_wt)
                        .await;
                    let (ok, error) = match res {
                        Ok(()) => (true, None),
                        Err(e) => (false, Some(e)),
                    };
                    results.push(WorktreeBatchTeardownItemResult {
                        project_id: project_id.clone(),
                        worktree_path: it.worktree_path,
                        branch_name: branch_label,
                        ok,
                        error,
                    });
                }

                let latest =
                    list_worktrees_with_status_opts(&repo_path, Some(&default_branch), hdd_low_io)
                        .await
                        .ok();
                (project_id, results, latest)
            });
        }

        let mut all_results: Vec<WorktreeBatchTeardownItemResult> = Vec::new();
        let mut worktrees_by_project: HashMap<String, Vec<WorktreeInfo>> = HashMap::new();
        while let Some(joined) = join_set.join_next().await {
            if let Ok((proj_id, mut res_list, latest)) = joined {
                all_results.append(&mut res_list);
                if let Some(list) = latest {
                    worktrees_by_project.insert(proj_id, list);
                }
            }
        }

        hub.sync_terminals_now(&herdr).await;

        let _ = app.emit_to(
            "main",
            "jjdr:worktree-batch-teardown-result",
            WorktreeBatchTeardownResultEvent {
                items: all_results,
                worktrees_by_project,
            },
        );
    });

    Ok(())
}

#[tauri::command]
pub async fn rename_worktree_branch(
    state: State<'_, AppState>,
    input: RenameBranchInput,
) -> Result<(), String> {
    let projects = state.store.list_projects().await;
    let proj = projects
        .into_iter()
        .find(|p| p.id == input.project_id)
        .ok_or_else(|| "Project not found".to_string())?;
    rename_branch_impl(&proj.repo_path, &input.old_branch, &input.new_branch).await
}

#[tauri::command]
pub async fn attach_worktree_branch(
    state: State<'_, AppState>,
    input: AttachWorktreeBranchInput,
) -> Result<String, String> {
    let projects = state.store.list_projects().await;
    let proj = projects
        .into_iter()
        .find(|p| p.id == input.project_id)
        .ok_or_else(|| "Project not found".to_string())?;
    attach_branch_impl(
        &proj.repo_path,
        &input.worktree_path,
        &input.branch_name,
        input.create_new,
    )
    .await
}

#[tauri::command]
pub async fn fetch_worktree_diff(
    state: State<'_, AppState>,
    project_id: String,
    worktree_path: String,
) -> Result<DiffDetail, String> {
    let projects = state.store.list_projects().await;
    let default_branch = projects
        .into_iter()
        .find(|p| p.id == project_id)
        .map(|p| p.default_branch)
        .unwrap_or_else(|| "main".into());
    get_worktree_diff(&worktree_path, &default_branch).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_worktree_input_accepts_optional_request_id() {
        let legacy: CreateWorktreeInput = serde_json::from_str(
            r#"{"project_id":"p1","branch_name":"feat/test"}"#,
        )
        .expect("legacy payload without request_id should deserialize");
        assert_eq!(legacy.request_id, None);

        let with_id: CreateWorktreeInput = serde_json::from_str(
            r#"{"project_id":"p1","branch_name":"feat/test","request_id":"wtc-123"}"#,
        )
        .expect("payload with request_id should deserialize");
        assert_eq!(with_id.request_id.as_deref(), Some("wtc-123"));
    }
}
