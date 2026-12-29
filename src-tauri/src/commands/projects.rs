use std::collections::HashMap;
use std::path::Path;

use serde::Deserialize;
use tauri::State;
use uuid::Uuid;

use crate::flow::{
    sanitize_custom_stages, sanitize_project_pipeline, sanitize_stage_skills, FlowCustomStageSpec,
    FlowSkillChainMode,
};
use crate::git::bootstrap::BootstrapConfig;
use crate::git::worktree::{
    detect_default_branch, inspect_git_repo as inspect_repo_impl, validate_git_repo,
    RepoInspectInfo,
};
use crate::store::projects::ProjectConfig;
use crate::team::remotes::invalidate_project_remotes_cache;
use crate::AppState;

#[tauri::command]
pub async fn inspect_git_repo(repo_path: String) -> Result<RepoInspectInfo, String> {
    inspect_repo_impl(&repo_path).await
}

#[derive(Debug, Deserialize)]
pub struct UpsertProjectInput {
    pub id: Option<String>,
    pub name: String,
    pub repo_path: String,
    pub color: String,
    pub default_branch: Option<String>,
    pub default_agent: Option<String>,
    pub verify_command: Option<String>,
    #[serde(default)]
    pub build_policy: Option<String>,
    #[serde(default)]
    pub flow_context_docs: Option<Vec<String>>,
    #[serde(default)]
    pub flow_plan_skill: Option<String>,
    #[serde(default)]
    pub flow_review_skill: Option<String>,
    #[serde(default)]
    pub flow_pipeline: Option<Vec<String>>,
    #[serde(default)]
    pub flow_custom_stages: Option<Vec<FlowCustomStageSpec>>,
    #[serde(default)]
    pub flow_stage_skills: Option<HashMap<String, String>>,
    #[serde(default)]
    pub flow_skill_chain_mode: Option<String>,
    pub bootstrap: Option<BootstrapConfig>,
    pub group: Option<String>,
    #[serde(default)]
    pub worktree_root_mode: Option<String>,
    #[serde(default)]
    pub worktree_root_override: Option<String>,
}

#[tauri::command]
pub async fn list_projects(state: State<'_, AppState>) -> Result<Vec<ProjectConfig>, String> {
    Ok(state.store.list_projects().await)
}

#[tauri::command]
pub async fn upsert_project(
    state: State<'_, AppState>,
    input: UpsertProjectInput,
) -> Result<Vec<ProjectConfig>, String> {
    let canonical_repo = validate_git_repo(&input.repo_path).await?;
    let default_branch = match input.default_branch.filter(|b| !b.trim().is_empty()) {
        Some(b) => b,
        None => detect_default_branch(Path::new(&canonical_repo)).await,
    };

    let existing_list = state.store.list_projects().await;
    let existing_proj = if let Some(ref pid) = input.id {
        existing_list.iter().find(|p| p.id == *pid).cloned()
    } else {
        None
    };

    let worktree_root_mode = match input.worktree_root_mode {
        Some(ref raw) => {
            let norm = crate::git::worktree_paths::normalize_worktree_root_mode(Some(raw));
            if norm == "global" {
                None
            } else {
                Some(norm.to_string())
            }
        }
        None => existing_proj
            .as_ref()
            .and_then(|p| p.worktree_root_mode.clone()),
    };
    let worktree_root_override = match input.worktree_root_override {
        Some(raw) => {
            let t = raw.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        }
        None => existing_proj
            .as_ref()
            .and_then(|p| p.worktree_root_override.clone()),
    };
    if worktree_root_mode.as_deref() == Some("custom") {
        let Some(ref custom_dir) = worktree_root_override else {
            return Err("프로젝트 전용 Worktree 루트 폴더를 지정해 주세요.".to_string());
        };
        let mut repo_paths: Vec<String> = existing_list.iter().map(|p| p.repo_path.clone()).collect();
        repo_paths.push(canonical_repo.clone());
        let dir_clone = custom_dir.clone();
        let validation = tokio::task::spawn_blocking(move || {
            crate::git::worktree_paths::validate_worktree_root_path(&dir_clone, &repo_paths)
        })
        .await
        .map_err(|e| format!("Worktree root validation failed: {}", e))?;
        if !validation.ok {
            return Err(validation
                .error
                .unwrap_or_else(|| "유효하지 않은 Worktree 루트 경로입니다.".to_string()));
        }
    }

    let flow_custom_stages = match input.flow_custom_stages {
        Some(raw) => sanitize_custom_stages(&raw),
        None => existing_proj
            .as_ref()
            .map(|p| p.flow_custom_stages.clone())
            .unwrap_or_default(),
    };
    let flow_pipeline = match input.flow_pipeline {
        Some(raw) => sanitize_project_pipeline(&raw, &flow_custom_stages)
            .into_iter()
            .map(|s| s.as_str().to_string())
            .collect(),
        None => existing_proj
            .as_ref()
            .map(|p| p.flow_pipeline.clone())
            .unwrap_or_default(),
    };

    let flow_plan_skill = input
        .flow_plan_skill
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let flow_review_skill = input
        .flow_review_skill
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut flow_stage_skills = match input.flow_stage_skills {
        Some(raw) => sanitize_stage_skills(&raw),
        None => existing_proj
            .as_ref()
            .map(|p| p.flow_stage_skills.clone())
            .unwrap_or_default(),
    };
    if let Some(ref s) = flow_plan_skill {
        flow_stage_skills.insert("plan".to_string(), s.clone());
    } else if existing_proj
        .as_ref()
        .and_then(|p| p.flow_plan_skill.as_deref())
        .is_some()
        && flow_stage_skills.get("plan").map(String::as_str)
            == existing_proj
                .as_ref()
                .and_then(|p| p.flow_plan_skill.as_deref())
    {
        flow_stage_skills.remove("plan");
    }
    if let Some(ref s) = flow_review_skill {
        flow_stage_skills.insert("self_review".to_string(), s.clone());
    } else if existing_proj
        .as_ref()
        .and_then(|p| p.flow_review_skill.as_deref())
        .is_some()
        && flow_stage_skills.get("self_review").map(String::as_str)
            == existing_proj
                .as_ref()
                .and_then(|p| p.flow_review_skill.as_deref())
    {
        flow_stage_skills.remove("self_review");
    }

    let flow_skill_chain_mode = match input.flow_skill_chain_mode {
        Some(ref raw) if !raw.trim().is_empty() => {
            Some(FlowSkillChainMode::from_opt_str(Some(raw)).as_str().to_string())
        }
        Some(_) => None,
        None => existing_proj
            .as_ref()
            .and_then(|p| p.flow_skill_chain_mode.clone()),
    };

    let project = ProjectConfig {
        id: input.id.unwrap_or_else(|| Uuid::new_v4().to_string()),
        name: input.name.trim().to_string(),
        repo_path: canonical_repo,
        color: input.color,
        default_branch,
        default_agent: input.default_agent.unwrap_or_else(|| "claude".into()),
        verify_command: input.verify_command.filter(|s| !s.trim().is_empty()),
        build_policy: input.build_policy.filter(|s| !s.trim().is_empty()),
        flow_context_docs: input
            .flow_context_docs
            .unwrap_or_default()
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .take(16)
            .collect(),
        flow_plan_skill,
        flow_review_skill,
        flow_pipeline,
        flow_custom_stages,
        flow_stage_skills,
        flow_skill_chain_mode,
        bootstrap: input.bootstrap.unwrap_or_default(),
        group: input.group.unwrap_or_else(|| "Default".into()),
        worktree_root_mode,
        worktree_root_override,
    };

    let list = state.store.upsert_project(&state.herdr, project).await;
    invalidate_project_remotes_cache(None);
    state.team_poller.notify_wakeup(false);
    Ok(list)
}

#[tauri::command]
pub async fn delete_project(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<ProjectConfig>, String> {
    let list = state
        .store
        .delete_project(&state.herdr, &project_id)
        .await;
    state.file_index.evict_project(&project_id).await;
    state.symbol_index.evict_project(&project_id).await;
    invalidate_project_remotes_cache(None);
    state.team_poller.notify_wakeup(false);
    Ok(list)
}

#[tauri::command]
pub async fn reorder_projects(
    state: State<'_, AppState>,
    ordered_ids: Vec<String>,
) -> Result<Vec<ProjectConfig>, String> {
    Ok(state
        .store
        .reorder_projects(&state.herdr, &ordered_ids)
        .await)
}
