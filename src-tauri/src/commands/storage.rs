use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::git::inspect::normalize_path;
use crate::git::storage_probe::{
    inspect_volume_storage_opts, is_cross_drive, volume_root_exists, VolumeStorageInfo,
};
use crate::git::worktree_paths::{
    build_managed_worktree_dir, collect_configured_worktree_roots, resolve_effective_worktree_root,
    sweep_stale_trash_dirs_async, validate_worktree_root_path, WorktreeRootValidation,
    WorktreeTargetPreview, WorktreeTrashCleanupResult, WORKTREE_CRITICAL_SPACE_BLOCK_BYTES,
    WORKTREE_LOW_SPACE_WARN_BYTES,
};
use crate::AppState;

const MAX_EXTRA_CLEANUP_ROOTS: usize = 4;

#[derive(Debug, Clone, Serialize)]
pub struct ProjectsStorageSnapshot {
    pub global_root: Option<VolumeStorageInfo>,
    pub by_project_id: HashMap<String, VolumeStorageInfo>,
}

/// Inspect drive media kind (Dev Drive ReFS / SSD / HDD / Network) and O(1) free/total space.
#[tauri::command]
pub async fn inspect_path_storage(path: String) -> Result<Option<VolumeStorageInfo>, String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Ok(None);
    }
    tokio::task::spawn_blocking(move || inspect_volume_storage_opts(&PathBuf::from(trimmed), false))
        .await
        .map_err(|e| format!("Storage probe failed: {}", e))
}

/// Validate a candidate global or per-project Worktree Root directory against safety & C++/C# rules.
#[tauri::command]
pub async fn validate_worktree_root(
    state: State<'_, AppState>,
    path: String,
) -> Result<WorktreeRootValidation, String> {
    let projects = state.store.list_projects().await;
    let repo_paths: Vec<String> = projects.into_iter().map(|p| p.repo_path).collect();
    tokio::task::spawn_blocking(move || validate_worktree_root_path(&path, &repo_paths))
        .await
        .map_err(|e| format!("Worktree root validation failed: {}", e))
}

/// Preview the resolved destination directory, drive media, and free space before creating a worktree.
#[tauri::command]
pub async fn preview_worktree_target(
    state: State<'_, AppState>,
    project_id: String,
    branch_name: String,
) -> Result<WorktreeTargetPreview, String> {
    let projects = state.store.list_projects().await;
    let proj = projects
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| "Project not found".to_string())?;
    let settings = state.store.get_settings().await;
    let effective_root = resolve_effective_worktree_root(&proj, &settings);
    let effective_branch = if branch_name.trim().is_empty() {
        "new-branch".to_string()
    } else {
        branch_name.trim().to_string()
    };

    tokio::task::spawn_blocking(move || {
        let repo_path = PathBuf::from(&proj.repo_path);
        let target_dir =
            build_managed_worktree_dir(&repo_path, &effective_branch, effective_root.as_deref());
        let cross_drive = is_cross_drive(&repo_path, &target_dir);
        let probe_path = effective_root
            .as_deref()
            .or_else(|| target_dir.parent())
            .unwrap_or(&target_dir);

        if !volume_root_exists(probe_path) {
            return WorktreeTargetPreview {
                resolved_dir: target_dir.to_string_lossy().to_string(),
                uses_custom_root: effective_root.is_some(),
                cross_drive,
                warnings: vec![
                    "대상 드라이브가 현재 마운트되어 있지 않습니다. Dev Drive 연결 상태 또는 Settings의 Worktree 저장 경로를 확인해 주세요."
                        .to_string(),
                ],
                storage: None,
            };
        }

        let storage = inspect_volume_storage_opts(probe_path, false);

        let mut warnings = Vec::new();
        if let Some(ref st) = storage {
            // Put highest-severity disk space alerts first, followed by HDD advisory.
            if st.total_bytes > 0 && st.free_bytes < WORKTREE_CRITICAL_SPACE_BLOCK_BYTES {
                let gb = st.free_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
                warnings.push(format!(
                    "여유 공간 부족 ({:.1} GB 남음 · 3 GB 미만): 체크박스 확인 후에만 생성됩니다.",
                    gb
                ));
            } else if st.total_bytes > 0 && st.free_bytes < WORKTREE_LOW_SPACE_WARN_BYTES {
                let gb = st.free_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
                warnings.push(format!(
                    "대상 드라이브 여유 공간이 {:.1} GB로 적습니다 (권장 15 GB 이상).",
                    gb
                ));
            }
            if st.is_hdd {
                warnings.push(format!(
                    "대상 볼륨({})이 HDD입니다. Settings에서 SSD/Dev Drive를 Worktree 루트로 지정하면 빌드 속도가 크게 향상됩니다.",
                    st.drive_root
                ));
            }
        }

        WorktreeTargetPreview {
            resolved_dir: target_dir.to_string_lossy().to_string(),
            uses_custom_root: effective_root.is_some(),
            cross_drive,
            warnings,
            storage,
        }
    })
    .await
    .map_err(|e| format!("Worktree preview failed: {}", e))
}

/// Batch O(1) storage snapshot for the configured global root and all registered projects.
#[tauri::command]
pub async fn inspect_projects_storage(
    state: State<'_, AppState>,
) -> Result<ProjectsStorageSnapshot, String> {
    let projects = state.store.list_projects().await;
    let settings = state.store.get_settings().await;
    tokio::task::spawn_blocking(move || {
        let global_root = settings
            .worktree_root_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|p| inspect_volume_storage_opts(&PathBuf::from(p), true));
        let mut by_project_id = HashMap::with_capacity(projects.len());
        for proj in projects {
            if let Some(info) = inspect_volume_storage_opts(&PathBuf::from(&proj.repo_path), false) {
                by_project_id.insert(proj.id, info);
            }
        }
        ProjectsStorageSnapshot {
            global_root,
            by_project_id,
        }
    })
    .await
    .map_err(|e| format!("Projects storage inspection failed: {}", e))
}

/// Manually clean lingering depth-1 `.jjdr-trash-*` directories inside configured worktree roots
/// (plus any validated unsaved root candidates passed from Settings UI).
#[tauri::command]
pub async fn cleanup_worktree_trash_dirs(
    state: State<'_, AppState>,
    extra_roots: Option<Vec<String>>,
) -> Result<WorktreeTrashCleanupResult, String> {
    let projects = state.store.list_projects().await;
    let settings = state.store.get_settings().await;
    let mut roots = collect_configured_worktree_roots(&projects, &settings);

    if let Some(extras) = extra_roots {
        let candidates: Vec<String> = extras
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .take(MAX_EXTRA_CLEANUP_ROOTS)
            .collect();
        if !candidates.is_empty() {
            let repo_paths: Vec<String> = projects.iter().map(|p| p.repo_path.clone()).collect();
            let mut seen: HashSet<String> = roots
                .iter()
                .map(|p| normalize_path(&p.to_string_lossy()))
                .collect();
            let validated_extras = tokio::task::spawn_blocking(move || {
                let mut valid = Vec::new();
                for cand in candidates {
                    let check = validate_worktree_root_path(&cand, &repo_paths);
                    if check.ok
                        && !check.normalized_path.is_empty()
                        && Path::new(&check.normalized_path).is_dir()
                    {
                        valid.push(PathBuf::from(check.normalized_path));
                    }
                }
                valid
            })
            .await
            .unwrap_or_default();
            for p in validated_extras {
                let norm = normalize_path(&p.to_string_lossy());
                if !norm.is_empty() && seen.insert(norm) {
                    roots.push(p);
                }
            }
        }
    }

    Ok(sweep_stale_trash_dirs_async(roots, 0, true).await)
}
