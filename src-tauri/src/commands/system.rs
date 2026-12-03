use std::sync::Arc;

use serde_json::json;
use tauri::{AppHandle, Manager, State};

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
