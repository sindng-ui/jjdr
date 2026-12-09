use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};

use crate::symbols::analysis::{
    find_symbol_implementations as run_find_implementations,
    find_symbol_references as run_find_references, get_call_hierarchy as run_call_hierarchy,
    get_symbol_hover_info as run_hover_info,
};
use crate::symbols::store::{
    compute_file_outline, resolve_companion_file, resolve_import_or_include_file,
    resolve_include_file, ProgressCallback,
};
use crate::symbols::types::{
    CallHierarchyResult, IncludeResolveResult, OutlineSymbol, SymbolCacheStats, SymbolHoverInfo,
    SymbolIndexStatus, SymbolMatch, SymbolReferenceResult, WorkspaceSymbolMatch,
};
use crate::AppState;

/// Lazily start background symbol indexing for a single project ONLY when Settings `symbol_index_enabled` is ON.
#[tauri::command]
pub async fn warm_project_symbol_index(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    worktree_path: Option<String>,
) -> Result<SymbolIndexStatus, String> {
    let settings = state.store.get_settings().await;
    if !settings.symbol_index_enabled {
        return Ok(SymbolIndexStatus {
            project_id,
            state: "disabled".to_string(),
            indexed_files: 0,
            total_files: 0,
            symbol_count: 0,
            from_cache: false,
            estimated_ram_bytes: 0,
            elapsed_ms: 0,
            error: None,
        });
    }

    let projects = state.store.list_projects().await;
    let proj = projects
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| "Project not found".to_string())?;

    let cb: ProgressCallback = Arc::new(move |progress| {
        let _ = app.emit_to("main", "jjdr:symbol-index-progress", progress);
    });

    Ok(state
        .symbol_index
        .warm_project(proj.id, proj.repo_path, worktree_path, Some(cb))
        .await)
}

#[tauri::command]
pub async fn get_symbol_index_status(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<SymbolIndexStatus, String> {
    let settings = state.store.get_settings().await;
    if !settings.symbol_index_enabled {
        return Ok(SymbolIndexStatus {
            project_id,
            state: "disabled".to_string(),
            indexed_files: 0,
            total_files: 0,
            symbol_count: 0,
            from_cache: false,
            estimated_ram_bytes: 0,
            elapsed_ms: 0,
            error: None,
        });
    }
    Ok(state.symbol_index.get_status(&project_id).await)
}

#[tauri::command]
pub async fn get_symbol_cache_stats(
    state: State<'_, AppState>,
) -> Result<SymbolCacheStats, String> {
    Ok(state.symbol_index.cache_stats().await)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn lookup_symbol_definitions(
    state: State<'_, AppState>,
    project_id: String,
    worktree_path: Option<String>,
    current_rel_path: String,
    current_line: u32,
    symbol_name: String,
    qualifier: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<SymbolMatch>, String> {
    let settings = state.store.get_settings().await;
    if !settings.symbol_index_enabled {
        return Ok(Vec::new());
    }

    let projects = state.store.list_projects().await;
    let proj = projects
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| "Project not found".to_string())?;

    Ok(state
        .symbol_index
        .lookup_definitions(
            &proj.id,
            &proj.repo_path,
            worktree_path.as_deref(),
            &current_rel_path,
            current_line,
            &symbol_name,
            qualifier.as_deref(),
            limit.unwrap_or(25),
        )
        .await)
}

/// Instant single-file symbol outline (Ctrl+Shift+O). Works even when background indexing is OFF.
#[tauri::command]
pub async fn get_file_symbol_outline(
    abs_path: String,
    rel_path: String,
) -> Result<Vec<OutlineSymbol>, String> {
    compute_file_outline(abs_path, rel_path).await
}

/// Resolve a C/C++ `#include "..."` path to a file inside the project/worktree (works even with index OFF).
#[tauri::command]
pub async fn resolve_include_path(
    root_path: String,
    current_rel_path: String,
    include_target: String,
) -> Result<Option<IncludeResolveResult>, String> {
    Ok(resolve_include_file(root_path, current_rel_path, include_target).await)
}

/// Resolve `#include`, TS/JS `import`, Rust `mod`/`use`, or Python `import`/`from` to a workspace file.
#[tauri::command]
pub async fn resolve_import_path(
    root_path: String,
    current_rel_path: String,
    import_target: String,
) -> Result<Option<IncludeResolveResult>, String> {
    Ok(resolve_import_or_include_file(root_path, current_rel_path, import_target).await)
}

/// Resolve C/C++ header <-> source companion file (Alt+O).
#[tauri::command]
pub async fn resolve_companion_file_cmd(
    root_path: String,
    current_rel_path: String,
) -> Result<Option<IncludeResolveResult>, String> {
    Ok(resolve_companion_file(root_path, current_rel_path).await)
}

/// Workspace-wide fuzzy symbol search (Ctrl+T / Ctrl+P `#symbol`).
#[tauri::command]
pub async fn search_workspace_symbols(
    state: State<'_, AppState>,
    project_id: String,
    worktree_path: Option<String>,
    query: String,
    kind_filter: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<WorkspaceSymbolMatch>, String> {
    let settings = state.store.get_settings().await;
    if !settings.symbol_index_enabled {
        return Ok(Vec::new());
    }

    let projects = state.store.list_projects().await;
    let proj = projects
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| "Project not found".to_string())?;

    Ok(state
        .symbol_index
        .search_workspace_symbols(
            &proj.id,
            &proj.repo_path,
            worktree_path.as_deref(),
            &query,
            kind_filter.as_deref(),
            limit.unwrap_or(60),
        )
        .await)
}

#[tauri::command]
pub async fn clear_symbol_index_cache(
    state: State<'_, AppState>,
    clear_disk: Option<bool>,
) -> Result<SymbolCacheStats, String> {
    state
        .symbol_index
        .clear_cache(clear_disk.unwrap_or(false))
        .await;
    Ok(state.symbol_index.cache_stats().await)
}

/// On-demand AST-verified Find All References (Shift+F12). Works even when symbol index is OFF.
#[tauri::command]
pub async fn find_symbol_references(
    root_path: String,
    symbol_name: String,
    max_results: Option<usize>,
) -> Result<SymbolReferenceResult, String> {
    Ok(run_find_references(root_path, symbol_name, max_results.unwrap_or(200)).await)
}

/// On-demand Call Hierarchy (`incoming` callers or `outgoing` callees).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn get_call_hierarchy(
    state: State<'_, AppState>,
    project_id: String,
    root_path: String,
    rel_path: String,
    line: u32,
    symbol_name: String,
    direction: String,
) -> Result<CallHierarchyResult, String> {
    let projects = state.store.list_projects().await;
    let repo_path = projects
        .into_iter()
        .find(|p| p.id == project_id)
        .map(|p| p.repo_path)
        .unwrap_or_else(|| root_path.clone());
    Ok(run_call_hierarchy(
        &state.symbol_index,
        &project_id,
        &repo_path,
        root_path,
        rel_path,
        line,
        symbol_name,
        direction,
    )
    .await)
}

/// On-demand Go to Implementation (Ctrl+F12).
#[tauri::command]
pub async fn find_symbol_implementations(
    root_path: String,
    symbol_name: String,
    max_results: Option<usize>,
) -> Result<Vec<SymbolMatch>, String> {
    Ok(run_find_implementations(root_path, symbol_name, max_results.unwrap_or(60)).await)
}

/// On-demand Hover preview (Ctrl+Hover): signature + doc comment.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn get_symbol_hover_info(
    state: State<'_, AppState>,
    project_id: String,
    worktree_path: Option<String>,
    current_rel_path: String,
    current_line: u32,
    symbol_name: String,
    qualifier: Option<String>,
) -> Result<Option<SymbolHoverInfo>, String> {
    let settings = state.store.get_settings().await;
    if !settings.symbol_index_enabled {
        return Ok(None);
    }
    let projects = state.store.list_projects().await;
    let proj = match projects.into_iter().find(|p| p.id == project_id) {
        Some(p) => p,
        None => return Ok(None),
    };
    Ok(run_hover_info(
        &state.symbol_index,
        &proj.id,
        &proj.repo_path,
        worktree_path.as_deref(),
        &current_rel_path,
        current_line,
        &symbol_name,
        qualifier.as_deref(),
    )
    .await)
}
