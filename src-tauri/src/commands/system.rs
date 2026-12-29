use std::collections::HashMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, State};

use crate::herdr::types::{HerdrHealth, StateBatchPayload, TemplateInfo, TemplatesResult};
use crate::store::projects::{AppSettings, PersistedBundle, PersistedUiState, WorktreeCardMeta};
use crate::AppState;

#[tauri::command]
pub async fn get_initial_state(state: State<'_, AppState>) -> Result<StateBatchPayload, String> {
    Ok(state.hub.snapshot(&state.herdr).await)
}

#[tauri::command]
pub async fn get_herdr_health(state: State<'_, AppState>) -> Result<HerdrHealth, String> {
    Ok(state.herdr.health().await)
}

#[tauri::command]
pub async fn reconnect_herdr(state: State<'_, AppState>) -> Result<HerdrHealth, String> {
    // Route all reconnects through the supervisor so `events.subscribe` is always re-established
    // without racing a parallel `hc connect` child process. Also reset the dedicated stream pipe
    // and clear cached doc versions so post-reconnect writes stay strictly consistent.
    let mut seq_rx = state.hub.subscribe_reconnect_seq();
    state.attach.detach_all(&state.stream_herdr).await;
    state.stream_herdr.disconnect().await;
    state.store.clear_doc_versions().await;
    state.herdr.disconnect().await;
    state.hub.request_reconnect();
    let _ = tokio::time::timeout(std::time::Duration::from_secs(6), seq_rx.changed()).await;
    if state.herdr.is_connected().await {
        state.hub.sync_terminals_now(&state.herdr).await;
    }
    Ok(state.herdr.health().await)
}

#[tauri::command]
pub async fn list_templates(state: State<'_, AppState>) -> Result<Vec<TemplateInfo>, String> {
    let val = state
        .herdr
        .call("templates.list", json!({}))
        .await
        .map_err(|e| e.to_string())?;
    let parsed: TemplatesResult = serde_json::from_value(val).unwrap_or_default();
    Ok(parsed.templates)
}

#[tauri::command]
pub async fn load_persisted_bundle(state: State<'_, AppState>) -> Result<PersistedBundle, String> {
    let bundle = state.store.load_bundle(&state.herdr).await;
    state.team_poller.notify_wakeup(false);
    Ok(bundle)
}

/// Pure in-memory read of `worktree_meta` (zero disk I/O, zero `herdr` RPC, zero poller wakeup).
#[tauri::command]
pub async fn get_worktree_meta(
    state: State<'_, AppState>,
) -> Result<HashMap<String, WorktreeCardMeta>, String> {
    Ok(state.store.get_worktree_meta().await)
}

#[tauri::command]
pub async fn save_ui_state(
    state: State<'_, AppState>,
    ui_state: PersistedUiState,
) -> Result<(), String> {
    state.store.save_ui_state(&state.herdr, ui_state).await;
    Ok(())
}

#[tauri::command]
pub async fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    mut settings: AppSettings,
) -> Result<AppSettings, String> {
    let prev_settings = state.store.get_settings().await;
    if let Some(ref raw_root) = settings.worktree_root_dir {
        let trimmed = raw_root.trim().to_string();
        if trimmed.is_empty() {
            settings.worktree_root_dir = None;
        } else {
            let repo_paths: Vec<String> = state
                .store
                .list_projects()
                .await
                .into_iter()
                .map(|p| p.repo_path)
                .collect();
            let check_path = trimmed.clone();
            let validation = tokio::task::spawn_blocking(move || {
                crate::git::worktree_paths::validate_worktree_root_path(&check_path, &repo_paths)
            })
            .await
            .map_err(|e| format!("Worktree root validation failed: {}", e))?;
            if !validation.ok {
                return Err(validation
                    .error
                    .unwrap_or_else(|| "유효하지 않은 Worktree 루트 경로입니다.".to_string()));
            }
            settings.worktree_root_dir = Some(trimmed);
        }
    }
    let prev_team = prev_settings.team;
    let newly_enabled = crate::store::team_settings::apply_receiving_cutoff_transition(
        &prev_team,
        &mut settings.team,
        chrono::Utc::now().timestamp_millis(),
    );
    settings.team.normalize_worker_caps();
    let host_or_id_changed = prev_team.github_host_override.trim()
        != settings.team.github_host_override.trim()
        || prev_team.github_id_override.trim() != settings.team.github_id_override.trim();
    let discovery_scope_changed = prev_team.watched_repo_urls != settings.team.watched_repo_urls
        || prev_team.allow_repoless_auto_review != settings.team.allow_repoless_auto_review
        || prev_settings.app_mode != settings.app_mode;
    let outgoing_changed = prev_team.track_outgoing_prs != settings.team.track_outgoing_prs;
    let paused_changed = prev_team.auto_review_paused != settings.team.auto_review_paused;
    let resumed_or_cap_increased = newly_enabled
        || (prev_team.auto_review_paused && !settings.team.auto_review_paused)
        || settings.team.global_max_auto_review_workers > prev_team.global_max_auto_review_workers
        || settings.team.per_project_max_workers > prev_team.per_project_max_workers;

    settings.team.ack_teardown_mode =
        crate::store::team_settings::normalize_ack_teardown_mode(&settings.team.ack_teardown_mode);
    let ack_mode_changed = prev_team.ack_teardown_mode != settings.team.ack_teardown_mode;
    let symbol_enabled = settings.symbol_index_enabled;
    let saved = settings.clone();
    state.store.save_settings(&state.herdr, settings).await;
    if !symbol_enabled {
        state.symbol_index.clear_cache(false).await;
    }
    if host_or_id_changed {
        state
            .team_poller
            .reset_identity_and_discovery_caches(Some(&saved.team.github_id_override))
            .await;
        let snap = state.team_poller.snapshot().await;
        let _ = app.emit_to("main", "jjdr:team-state-changed", &snap);
    } else if discovery_scope_changed {
        state.team_poller.reset_manual_sync_cooldowns();
    }
    if outgoing_changed || paused_changed {
        state.team_poller.clear_discovery_cache();
    }
    if prev_team.track_outgoing_prs && !saved.team.track_outgoing_prs {
        state.team_poller.clear_outgoing_state(&app).await;
    } else if !prev_team.track_outgoing_prs && saved.team.track_outgoing_prs {
        state.team_poller.reset_manual_sync_cooldowns();
    }
    state.team_poller.notify_wakeup(
        newly_enabled || host_or_id_changed || discovery_scope_changed || resumed_or_cap_increased,
    );
    if saved.team.enabled && !saved.team.auto_review_paused && resumed_or_cap_increased {
        state.auto_review.trigger_dispatch_next_queued(&app);
    }
    if ack_mode_changed {
        state.auto_review.notify_wakeup();
    }
    Ok(saved)
}

#[tauri::command]
pub async fn update_tray_summary(
    app: AppHandle,
    needs_you: usize,
    ready: usize,
    running: usize,
) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("jjdr-tray") {
        let tooltip = format!(
            "jjdr — Needs You: {} | Ready: {} | Running: {}",
            needs_you, ready, running
        );
        let _ = tray.set_tooltip(Some(tooltip));
    }
    Ok(())
}

#[tauri::command]
pub async fn request_preview_refresh(
    state: State<'_, AppState>,
    address: String,
) -> Result<(), String> {
    let hub: Arc<_> = state.hub.clone();
    hub.request_preview_urgent(address);
    Ok(())
}

/// Strips ANSI escape sequences, drops trailing whitespace-only PTY rows so bottom
/// composers/footers stay inside the slice, and returns up to the last `line_count` lines.
pub fn extract_raw_screen_tail_lines(raw_text: &str, line_count: usize) -> Vec<String> {
    let clean = crate::herdr::protocol::strip_ansi(raw_text);
    let mut all_lines: Vec<String> = clean.lines().map(|l| l.to_string()).collect();
    while all_lines
        .last()
        .map(|l| l.trim().is_empty())
        .unwrap_or(false)
    {
        all_lines.pop();
    }
    let start = all_lines.len().saturating_sub(line_count);
    all_lines[start..].to_vec()
}

/// On-demand raw ANSI-stripped screen tail read used by the post-dispatch AI submit guard
/// so live indicators (`Working (... esc to interrupt)`, empty `›` composer, box dividers,
/// and `? for shortcuts` footers) are preserved without smart-preview chrome stripping or
/// urgent preview cooldown delays (0% CPU when idle).
#[tauri::command]
pub async fn read_terminal_screen_tail(
    state: State<'_, AppState>,
    address: String,
    lines: Option<usize>,
) -> Result<Vec<String>, String> {
    let line_count = lines.unwrap_or(28).clamp(8, 60);
    let read_fut = state.herdr.call(
        "terminal.read",
        serde_json::json!({
            "terminal": address,
            "lines": line_count
        }),
    );
    match tokio::time::timeout(std::time::Duration::from_millis(1_200), read_fut).await {
        Ok(Ok(val)) => {
            if let Ok(read_res) = serde_json::from_value::<crate::herdr::types::ReadResult>(val) {
                return Ok(extract_raw_screen_tail_lines(&read_res.text, line_count));
            }
            Ok(Vec::new())
        }
        Ok(Err(_)) | Err(_) => Ok(Vec::new()),
    }
}

#[tauri::command]
pub async fn window_minimize(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        win.minimize().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn window_toggle_maximize(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        crate::commands::window_bounds::toggle_maximize_safe(&win)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn window_close(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        win.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn window_start_dragging(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        if !crate::commands::window_bounds::is_primary_mouse_button_down() {
            crate::commands::window_bounds::release_stuck_mouse_capture();
            return Ok(());
        }
        win.start_dragging().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowSizeSnapshot {
    pub width: f64,
    pub height: f64,
}

#[tauri::command]
pub async fn window_set_always_on_top(app: AppHandle, pinned: bool) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window("main") {
        win.set_always_on_top(pinned).map_err(|e| e.to_string())?;
    }
    Ok(pinned)
}

#[tauri::command]
pub async fn window_get_logical_size(app: AppHandle) -> Result<WindowSizeSnapshot, String> {
    let Some(win) = app.get_webview_window("main") else {
        return Ok(WindowSizeSnapshot {
            width: 1380.0,
            height: 860.0,
        });
    };
    let scale = win.scale_factor().unwrap_or(1.0).max(0.5);
    let inner = win.inner_size().map_err(|e| e.to_string())?;
    Ok(WindowSizeSnapshot {
        width: (inner.width as f64 / scale).round(),
        height: (inner.height as f64 / scale).round(),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowBoundsSnapshot {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
}

#[derive(Debug, Clone, Copy)]
struct MonitorWorkRect {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    scale: f64,
}

fn find_monitor_for_point(
    monitors: &[MonitorWorkRect],
    px: i32,
    py: i32,
) -> Option<MonitorWorkRect> {
    monitors
        .iter()
        .copied()
        .find(|m| px >= m.x && px < m.x + m.w && py >= m.y && py < m.y + m.h)
}

fn compute_target_window_placement(
    target_companion: bool,
    saved: Option<&WindowBoundsSnapshot>,
    work: MonitorWorkRect,
    saved_matched_monitor: bool,
) -> (f64, f64, i32, i32, bool) {
    let scale = work.scale.max(0.5);
    let work_w_log = (work.w as f64 / scale).max(640.0);
    let work_h_log = (work.h as f64 / scale).max(480.0);

    let (next_w, next_h, should_maximize) = if target_companion {
        if let Some(sb) = saved {
            let max_comp_w = 560.0_f64.min(work_w_log);
            let w = sb.width.clamp(340.0_f64.min(max_comp_w), max_comp_w);
            let h = sb.height.clamp(480.0_f64.min(work_h_log), work_h_log);
            (w, h, false)
        } else {
            // First switch to Companion: smart right-edge dock spanning work area height
            (420.0_f64.min(work_w_log), work_h_log.clamp(560.0_f64.min(work_h_log), work_h_log), false)
        }
    } else if let Some(sb) = saved {
        let w = sb.width.clamp(960.0_f64.min(work_w_log), work_w_log);
        let h = sb.height.clamp(620.0_f64.min(work_h_log), work_h_log);
        (w, h, sb.maximized)
    } else {
        let w = 1380.0_f64.clamp(960.0_f64.min(work_w_log), work_w_log);
        let h = 860.0_f64.clamp(620.0_f64.min(work_h_log), work_h_log);
        (w, h, false)
    };

    let new_w_phys = (next_w * scale).round() as i32;
    let new_h_phys = (next_h * scale).round() as i32;
    let max_x = work.x + (work.w - new_w_phys).max(0);
    let max_y = work.y + (work.h - new_h_phys).max(0);

    let (target_x, target_y) = if let (Some(sb), true) = (saved, saved_matched_monitor) {
        if let (Some(sx), Some(sy)) = (sb.x, sb.y) {
            (sx.clamp(work.x, max_x), sy.clamp(work.y, max_y))
        } else if target_companion {
            (max_x, work.y)
        } else {
            (
                work.x + ((work.w - new_w_phys).max(0) / 2),
                work.y + ((work.h - new_h_phys).max(0) / 2),
            )
        }
    } else if target_companion {
        // Smart right-edge dock on active monitor
        (max_x, work.y)
    } else {
        // Smart center on active monitor
        (
            work.x + ((work.w - new_w_phys).max(0) / 2),
            work.y + ((work.h - new_h_phys).max(0) / 2),
        )
    };

    (next_w, next_h, target_x, target_y, should_maximize)
}

#[tauri::command]
pub async fn window_toggle_companion_size(
    app: AppHandle,
    state: State<'_, AppState>,
    target_companion: bool,
    saved_bounds: Option<WindowBoundsSnapshot>,
) -> Result<WindowBoundsSnapshot, String> {
    let _mode_guard = state.window_mode_lock.lock().await;

    let Some(win) = app.get_webview_window("main") else {
        return Ok(WindowBoundsSnapshot {
            x: None,
            y: None,
            width: if target_companion { 1380.0 } else { 420.0 },
            height: 860.0,
            maximized: false,
        });
    };

    let was_maximized = win.is_maximized().unwrap_or(false);
    let cur_scale = win.scale_factor().unwrap_or(1.0).max(0.5);
    let cur_inner = win.inner_size().map_err(|e| e.to_string())?;
    let cur_w = (cur_inner.width as f64 / cur_scale).round();
    let cur_h = (cur_inner.height as f64 / cur_scale).round();
    let cur_pos = win.outer_position().ok();

    let prev_snapshot = WindowBoundsSnapshot {
        x: cur_pos.map(|p| p.x),
        y: cur_pos.map(|p| p.y),
        width: cur_w,
        height: cur_h,
        maximized: was_maximized,
    };

    crate::commands::window_bounds::release_stuck_mouse_capture();
    if win.is_fullscreen().unwrap_or(false) {
        let _ = win.set_fullscreen(false);
    }
    if was_maximized {
        let _ = win.unmaximize();
    }

    let available: Vec<MonitorWorkRect> = app
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let a = m.work_area();
            MonitorWorkRect {
                x: a.position.x,
                y: a.position.y,
                w: a.size.width as i32,
                h: a.size.height as i32,
                scale: m.scale_factor().max(0.5),
            }
        })
        .collect();

    let fallback_monitor = cur_pos
        .and_then(|p| {
            find_monitor_for_point(&available, p.x + 32, p.y + 32)
                .or_else(|| find_monitor_for_point(&available, p.x, p.y))
        })
        .or_else(|| available.first().copied())
        .or_else(|| {
            win.current_monitor()
                .ok()
                .flatten()
                .or_else(|| app.primary_monitor().ok().flatten())
                .map(|m| {
                    let a = m.work_area();
                    MonitorWorkRect {
                        x: a.position.x,
                        y: a.position.y,
                        w: a.size.width as i32,
                        h: a.size.height as i32,
                        scale: m.scale_factor().max(0.5),
                    }
                })
        })
        .unwrap_or(MonitorWorkRect {
            x: 0,
            y: 0,
            w: (1920.0 * cur_scale) as i32,
            h: (1040.0 * cur_scale) as i32,
            scale: cur_scale,
        });

    let matched_monitor = saved_bounds.as_ref().and_then(|sb| {
        let (sx, sy) = (sb.x?, sb.y?);
        // Probe slightly inside the saved top-left so edge-snapped windows match reliably
        find_monitor_for_point(&available, sx + 32, sy + 32)
            .or_else(|| find_monitor_for_point(&available, sx, sy))
    });

    let (target_work, saved_matched) = match matched_monitor {
        Some(m) => (m, true),
        None => (fallback_monitor, false),
    };

    let (next_w, next_h, target_x, target_y, should_maximize) = compute_target_window_placement(
        target_companion,
        saved_bounds.as_ref(),
        target_work,
        saved_matched,
    );

    if should_maximize {
        // Move to target monitor first without intermediate resize, then maximize + clamp once
        let _ = win.set_position(PhysicalPosition::new(target_x, target_y));
        let _ = win.maximize();
        crate::commands::window_bounds::clamp_maximized_bounds_if_overflowing(&win);
    } else {
        let phys_w = (next_w * target_work.scale).round() as i32;
        let phys_h = (next_h * target_work.scale).round() as i32;
        // Single atomic SetWindowPos on Windows avoids cross-DPI mis-scaling and duplicate WM_SIZE storms
        if crate::commands::window_bounds::set_window_bounds_atomic(
            &win, target_x, target_y, phys_w, phys_h,
        )
        .is_err()
        {
            let _ = win.set_position(PhysicalPosition::new(target_x, target_y));
            win.set_size(LogicalSize::new(next_w, next_h))
                .map_err(|e| e.to_string())?;
        }
    }

    Ok(prev_snapshot)
}

#[tauri::command]
pub async fn set_ui_zoom(app: AppHandle, factor: f64) -> Result<f64, String> {
    let clamped = if factor.is_finite() {
        (factor.clamp(0.70, 1.50) * 100.0).round() / 100.0
    } else {
        1.0
    };
    if let Some(win) = app.get_webview_window("main") {
        win.set_zoom(clamped).map_err(|e| e.to_string())?;
    }
    Ok(clamped)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RuntimePerfStats {
    pub terminal_count: usize,
    pub preview_count: usize,
    pub attached_streams: usize,
    pub file_index_projects: usize,
    pub file_index_files: usize,
    pub symbol_index_projects: usize,
    pub symbol_index_ram_bytes: u64,
    pub auto_review_jobs: usize,
}

#[tauri::command]
pub async fn get_runtime_perf_stats(
    state: tauri::State<'_, crate::AppState>,
) -> Result<RuntimePerfStats, String> {
    let (terminal_count, preview_count) = state.hub.counts().await;
    let (file_index_projects, file_index_files) = state.file_index.stats().await;
    let sym = state.symbol_index.cache_stats().await;
    let auto_review_jobs = state.auto_review.list_jobs().len();
    Ok(RuntimePerfStats {
        terminal_count,
        preview_count,
        attached_streams: state.attach.active_stream_count().await,
        file_index_projects,
        file_index_files,
        symbol_index_projects: sym.ram_projects,
        symbol_index_ram_bytes: sym.ram_estimated_bytes,
        auto_review_jobs,
    })
}

#[tauri::command]
pub async fn open_in_explorer(path: String) -> Result<(), String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("Path cannot be empty".into());
    }
    tokio::task::spawn_blocking(move || {
        #[cfg(windows)]
        {
            std::process::Command::new("explorer.exe")
                .arg(trimmed.replace('/', "\\"))
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {}", e))?;
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .arg(&trimmed)
                .spawn()
                .map_err(|e| format!("Failed to open Finder: {}", e))?;
            return Ok(());
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open")
                .arg(&trimmed)
                .spawn()
                .map_err(|e| format!("Failed to open file manager: {}", e))?;
            return Ok(());
        }
    })
    .await
    .map_err(|e| format!("Explorer launcher task failed: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn primary_1080p() -> MonitorWorkRect {
        MonitorWorkRect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1040,
            scale: 1.0,
        }
    }

    #[test]
    fn first_companion_switch_docks_right_edge() {
        let (w, h, x, y, max) =
            compute_target_window_placement(true, None, primary_1080p(), false);
        assert_eq!(w, 420.0);
        assert_eq!(h, 1040.0);
        assert_eq!(x, 1500);
        assert_eq!(y, 0);
        assert!(!max);
    }

    #[test]
    fn saved_companion_position_is_restored() {
        let saved = WindowBoundsSnapshot {
            x: Some(120),
            y: Some(60),
            width: 440.0,
            height: 820.0,
            maximized: false,
        };
        let (w, h, x, y, max) =
            compute_target_window_placement(true, Some(&saved), primary_1080p(), true);
        assert_eq!((w, h, x, y, max), (440.0, 820.0, 120, 60, false));
    }

    #[test]
    fn saved_full_maximized_is_restored() {
        let saved = WindowBoundsSnapshot {
            x: Some(100),
            y: Some(80),
            width: 1400.0,
            height: 900.0,
            maximized: true,
        };
        let (w, h, x, y, max) =
            compute_target_window_placement(false, Some(&saved), primary_1080p(), true);
        assert_eq!((w, h, x, y, max), (1400.0, 900.0, 100, 80, true));
    }

    #[test]
    fn disconnected_monitor_falls_back_safely_inside_active_monitor() {
        let secondary = MonitorWorkRect {
            x: 1920,
            y: 0,
            w: 1920,
            h: 1040,
            scale: 1.0,
        };
        assert!(find_monitor_for_point(&[primary_1080p()], 2200, 100).is_none());
        assert!(find_monitor_for_point(&[primary_1080p(), secondary], 2200, 100).is_some());

        let saved_on_disconnected = WindowBoundsSnapshot {
            x: Some(2500),
            y: Some(100),
            width: 420.0,
            height: 900.0,
            maximized: false,
        };
        let (w, h, x, y, max) = compute_target_window_placement(
            true,
            Some(&saved_on_disconnected),
            primary_1080p(),
            false,
        );
        assert_eq!((w, h, x, y, max), (420.0, 900.0, 1500, 0, false));
    }

    #[test]
    fn extract_raw_screen_tail_strips_trailing_blank_pty_rows_and_ansi() {
        let mut raw = String::from(
            "\x1b[32m› Read .jjdr-flow/prompt-latest.md (plan)\x1b[0m\n  plan.md.\n\n  GPT-6.1 Terra medium · ~\\repo\n",
        );
        for _ in 0..25 {
            raw.push_str("   \n");
        }
        let tail = extract_raw_screen_tail_lines(&raw, 8);
        assert_eq!(
            tail,
            vec![
                "› Read .jjdr-flow/prompt-latest.md (plan)",
                "  plan.md.",
                "",
                "  GPT-6.1 Terra medium · ~\\repo",
            ]
        );
    }
}
