use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, State};

use crate::herdr::types::{HerdrHealth, StateBatchPayload, TemplateInfo, TemplatesResult};
use crate::store::projects::{AppSettings, PersistedBundle, PersistedUiState};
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
    state: State<'_, AppState>,
    mut settings: AppSettings,
) -> Result<(), String> {
    let prev_team = state.store.get_settings().await.team;
    let newly_enabled = !prev_team.enabled && settings.team.enabled;
    if newly_enabled {
        settings.team.enabled_since_ms = Some(chrono::Utc::now().timestamp_millis());
    } else if !settings.team.enabled {
        settings.team.enabled_since_ms = None;
    } else if settings.team.enabled_since_ms.is_none() {
        settings.team.enabled_since_ms = prev_team
            .enabled_since_ms
            .or_else(|| Some(chrono::Utc::now().timestamp_millis()));
    }

    let symbol_enabled = settings.symbol_index_enabled;
    state.store.save_settings(&state.herdr, settings).await;
    if !symbol_enabled {
        state.symbol_index.clear_cache(false).await;
    }
    state.team_poller.notify_wakeup(newly_enabled);
    Ok(())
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

#[tauri::command]
pub async fn window_toggle_companion_size(
    app: AppHandle,
    target_companion: bool,
    saved_full_width: Option<f64>,
    saved_full_height: Option<f64>,
) -> Result<WindowSizeSnapshot, String> {
    let Some(win) = app.get_webview_window("main") else {
        return Ok(WindowSizeSnapshot {
            width: if target_companion { 420.0 } else { 1380.0 },
            height: 860.0,
        });
    };

    crate::commands::window_bounds::release_stuck_mouse_capture();
    if win.is_fullscreen().unwrap_or(false) {
        let _ = win.set_fullscreen(false);
    }
    if win.is_maximized().unwrap_or(false) {
        let _ = win.unmaximize();
    }

    let scale = win.scale_factor().unwrap_or(1.0).max(0.5);
    let cur_inner = win.inner_size().map_err(|e| e.to_string())?;
    let cur_w = (cur_inner.width as f64 / scale).round();
    let cur_h = (cur_inner.height as f64 / scale).round();

    let monitor = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten());
    let (work_x, work_y, work_w_phys, work_h_phys) = monitor
        .map(|m| {
            let a = m.work_area();
            (
                a.position.x,
                a.position.y,
                a.size.width as i32,
                a.size.height as i32,
            )
        })
        .unwrap_or((0, 0, (1920.0 * scale) as i32, (1040.0 * scale) as i32));

    let work_w_log = (work_w_phys as f64 / scale).max(640.0);
    let work_h_log = (work_h_phys as f64 / scale).max(480.0);

    let (next_w, next_h) = if target_companion {
        (420.0_f64.min(work_w_log), cur_h.clamp(560.0, work_h_log))
    } else {
        let fw = saved_full_width.unwrap_or(1380.0);
        let fh = saved_full_height.unwrap_or(860.0);
        (fw.clamp(960.0, work_w_log), fh.clamp(620.0, work_h_log))
    };

    win.set_size(LogicalSize::new(next_w, next_h))
        .map_err(|e| e.to_string())?;

    if let Ok(pos) = win.outer_position() {
        let new_w_phys = (next_w * scale).round() as i32;
        let new_h_phys = (next_h * scale).round() as i32;
        let max_x = work_x + (work_w_phys - new_w_phys).max(0);
        let max_y = work_y + (work_h_phys - new_h_phys).max(0);
        let clamped_x = pos.x.clamp(work_x, max_x);
        let clamped_y = pos.y.clamp(work_y, max_y);
        if clamped_x != pos.x || clamped_y != pos.y {
            let _ = win.set_position(PhysicalPosition::new(clamped_x, clamped_y));
        }
    }

    if target_companion {
        Ok(WindowSizeSnapshot {
            width: cur_w,
            height: cur_h,
        })
    } else {
        Ok(WindowSizeSnapshot {
            width: next_w,
            height: next_h,
        })
    }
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
