use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, State, WebviewUrl,
    WebviewWindowBuilder,
};

use crate::store::overlay::{
    clamp_overlay_duration_secs, compute_overlay_position, is_window_obscured_by_occluders,
    needs_overlay_window_reconfigure, overlay_dimensions_for_mode, BgOverlayPayload,
    OverlayActionSentEvent, OverlayAppliedState, OverlayOpenCardEvent, ScreenRect,
    OVERLAY_HEIGHT_LOGICAL, OVERLAY_IDLE_DESTROY_SECS, OVERLAY_MARGIN_LOGICAL,
    OVERLAY_WIDTH_LOGICAL, OVERLAY_WINDOW_LABEL, PILL_HEIGHT_LOGICAL, PILL_WIDTH_LOGICAL,
};
use crate::AppState;

#[cfg(windows)]
mod win_vis {
    use std::ffi::c_void;

    use crate::store::overlay::{is_window_obscured_by_occluders, ScreenRect};

    type Hwnd = *mut c_void;
    type Bool = i32;

    #[repr(C)]
    #[derive(Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    const GW_HWNDPREV: u32 = 3;
    const GWL_EXSTYLE: i32 = -20;
    const WS_EX_TRANSPARENT: i32 = 0x0000_0020;
    const WS_EX_TOOLWINDOW: i32 = 0x0000_0080;
    const WS_EX_NOACTIVATE: i32 = 0x0800_0000;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;
    const DWMWA_CLOAKED: u32 = 14;

    #[link(name = "user32")]
    extern "system" {
        fn IsWindowVisible(hwnd: Hwnd) -> Bool;
        fn IsIconic(hwnd: Hwnd) -> Bool;
        fn GetForegroundWindow() -> Hwnd;
        fn GetWindowRect(hwnd: Hwnd, rect: *mut Rect) -> Bool;
        fn GetWindow(hwnd: Hwnd, cmd: u32) -> Hwnd;
        fn GetWindowLongW(hwnd: Hwnd, index: i32) -> i32;
        fn SetWindowLongW(hwnd: Hwnd, index: i32, new_long: i32) -> i32;
        fn SetWindowPos(
            hwnd: Hwnd,
            hwnd_insert_after: Hwnd,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> Bool;
    }

    pub fn set_overlay_no_activate(hwnd: Hwnd, no_activate: bool) {
        if hwnd.is_null() {
            return;
        }
        unsafe {
            let ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
            let next = if no_activate {
                ex | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
            } else {
                (ex | WS_EX_TOOLWINDOW) & !WS_EX_NOACTIVATE
            };
            if next != ex {
                let _ = SetWindowLongW(hwnd, GWL_EXSTYLE, next);
                let _ = SetWindowPos(
                    hwnd,
                    std::ptr::null_mut(),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
            }
        }
    }

    pub fn apply_overlay_non_activating_style(hwnd: Hwnd) {
        set_overlay_no_activate(hwnd, true);
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(
            hwnd: Hwnd,
            attr: u32,
            pv_attr: *mut c_void,
            cb_attr: u32,
        ) -> i32;
    }

    unsafe fn is_cloaked(hwnd: Hwnd) -> bool {
        let mut cloaked: u32 = 0;
        let hr = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32).cast::<c_void>(),
            std::mem::size_of::<u32>() as u32,
        );
        hr == 0 && cloaked != 0
    }

    /// Returns `true` when `main_hwnd` is visible on screen to the user:
    /// not hidden, not minimized, not cloaked, and either focused or not covered by other windows
    /// stacked above it (e.g. visible on a secondary monitor or split-screen layout).
    pub fn is_hwnd_visible_to_user(main_hwnd: Hwnd, overlay_hwnd: Option<Hwnd>) -> bool {
        if main_hwnd.is_null() {
            return false;
        }
        unsafe {
            if IsWindowVisible(main_hwnd) == 0 || IsIconic(main_hwnd) != 0 || is_cloaked(main_hwnd)
            {
                return false;
            }
            if GetForegroundWindow() == main_hwnd {
                return true;
            }

            let mut target = Rect::default();
            if GetWindowRect(main_hwnd, &mut target) == 0 {
                return false;
            }
            let target_rect = ScreenRect {
                left: target.left,
                top: target.top,
                right: target.right,
                bottom: target.bottom,
            };

            let mut occluders: Vec<ScreenRect> = Vec::new();
            let mut cur = GetWindow(main_hwnd, GW_HWNDPREV);
            let mut steps = 0usize;
            while !cur.is_null() && steps < 128 {
                steps += 1;
                if Some(cur) != overlay_hwnd
                    && IsWindowVisible(cur) != 0
                    && IsIconic(cur) == 0
                {
                    let ex = GetWindowLongW(cur, GWL_EXSTYLE);
                    let is_passthrough_overlay =
                        (ex & WS_EX_TRANSPARENT) != 0 || (ex & WS_EX_TOOLWINDOW) != 0;
                    if !is_passthrough_overlay {
                        let mut r = Rect::default();
                        if GetWindowRect(cur, &mut r) != 0 {
                            let sr = ScreenRect {
                                left: r.left,
                                top: r.top,
                                right: r.right,
                                bottom: r.bottom,
                            };
                            let overlaps_target = sr.width() >= 40
                                && sr.height() >= 40
                                && sr.left < target_rect.right
                                && sr.right > target_rect.left
                                && sr.top < target_rect.bottom
                                && sr.bottom > target_rect.top;
                            // Skip expensive cross-process DwmGetWindowAttribute IPC for non-overlapping windows
                            if overlaps_target && !is_cloaked(cur) {
                                occluders.push(sr);
                            }
                        }
                    }
                }
                cur = GetWindow(cur, GW_HWNDPREV);
            }

            !is_window_obscured_by_occluders(target_rect, &occluders)
        }
    }
}

/// True when the main jjdr window is currently visible to the user (focused OR unobscured on screen,
/// such as on a secondary monitor or split-screen). Notifications are suppressed while `true`.
pub async fn is_main_visible_to_user(app: &AppHandle) -> bool {
    if crate::commands::window_bounds::is_display_off_or_locked() {
        return false;
    }
    const VIS_CACHE_TTL: Duration = Duration::from_millis(500);
    if let Ok(guard) = app.state::<AppState>().main_vis_cache.lock() {
        if let Some((ts, cached)) = *guard {
            if ts.elapsed() < VIS_CACHE_TTL {
                return cached;
            }
        }
    }

    let result = compute_main_visible_to_user(app).await;
    if let Ok(mut guard) = app.state::<AppState>().main_vis_cache.lock() {
        *guard = Some((std::time::Instant::now(), result));
    }
    result
}

async fn compute_main_visible_to_user(app: &AppHandle) -> bool {
    let Some(main) = app.get_webview_window("main") else {
        return false;
    };
    let visible = main.is_visible().unwrap_or(false);
    let minimized = main.is_minimized().unwrap_or(false);
    if !visible || minimized {
        return false;
    }
    if main.is_focused().unwrap_or(false) {
        return true;
    }

    #[cfg(windows)]
    {
        let hwnds = main.hwnd().ok().map(|h| {
            let overlay_raw = app
                .get_webview_window(OVERLAY_WINDOW_LABEL)
                .and_then(|w| w.hwnd().ok())
                .map(|oh| oh.0 as isize);
            (h.0 as isize, overlay_raw)
        });
        if let Some((hwnd_raw, overlay_hwnd_raw)) = hwnds {
            return tokio::task::spawn_blocking(move || {
                win_vis::is_hwnd_visible_to_user(
                    hwnd_raw as *mut std::ffi::c_void,
                    overlay_hwnd_raw.map(|h| h as *mut std::ffi::c_void),
                )
            })
            .await
            .unwrap_or(false);
        }
    }

    let _ = is_window_obscured_by_occluders;
    let _ = ScreenRect { left: 0, top: 0, right: 0, bottom: 0 };
    false
}

#[tauri::command]
pub async fn is_main_visible_on_screen(app: AppHandle) -> bool {
    is_main_visible_to_user(&app).await
}

fn position_overlay_window(
    app: &AppHandle,
    overlay: &tauri::WebviewWindow,
    position: &str,
    width_logical: f64,
    height_logical: f64,
) {
    let monitor = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());

    let _ = overlay.set_size(LogicalSize::new(width_logical, height_logical));

    if let Some(mon) = monitor {
        let area = mon.work_area();
        let scale = mon.scale_factor();
        let win_w = (width_logical * scale).round() as i32;
        let win_h = (height_logical * scale).round() as i32;
        let margin = (OVERLAY_MARGIN_LOGICAL * scale).round() as i32;

        let (x, y) = compute_overlay_position(
            area.position.x,
            area.position.y,
            area.size.width as i32,
            area.size.height as i32,
            win_w,
            win_h,
            margin,
            position,
        );
        let _ = overlay.set_position(PhysicalPosition::new(x, y));
    }
}

pub fn hide_overlay_window(app: &AppHandle) {
    let mut already_hidden = false;
    if let Ok(mut applied) = app.state::<AppState>().bg_overlay_applied.lock() {
        if let Some(prev) = applied.as_mut() {
            if !prev.visible {
                already_hidden = true;
            } else {
                prev.visible = false;
            }
        }
    }
    if already_hidden {
        return;
    }
    if let Some(win) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        // Clear payload in overlay webview so CSS animations stop running while hidden
        let _ = app.emit_to(OVERLAY_WINDOW_LABEL, "jjdr:bg-overlay-clear", ());
        // Ensure a hidden transparent overlay can never swallow clicks on Windows DWM
        let _ = win.set_ignore_cursor_events(true);
        let _ = win.hide();
    }
}

pub fn destroy_overlay_window(app: &AppHandle) {
    if let Ok(mut applied) = app.state::<AppState>().bg_overlay_applied.lock() {
        *applied = None;
    }
    if let Some(win) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        let _ = win.destroy();
    }
}

/// Serialized overlay hide called from `WindowEvent::Focused(true)` so it can never race
/// an in-flight `show_bg_overlay` WebView2 creation.
pub async fn hide_overlay_serialized(app: &AppHandle, my_gen: u64) {
    let st = app.state::<AppState>();
    let _op_guard = st.bg_overlay_op_lock.lock().await;
    if st.bg_overlay_gen.load(Ordering::SeqCst) != my_gen {
        return;
    }
    hide_overlay_window(app);
    schedule_overlay_idle_destroy(app, my_gen);
}

/// Schedules destruction of the hidden secondary WebView2 overlay after `OVERLAY_IDLE_DESTROY_SECS`
/// (5 minutes) so foreground sessions reclaim ~50-100MB RAM when Living Pill is idle.
pub fn schedule_overlay_idle_destroy(app: &AppHandle, my_gen: u64) {
    if app.get_webview_window(OVERLAY_WINDOW_LABEL).is_none() {
        return;
    }
    let app_clone = app.clone();
    let gen_ref = app.state::<AppState>().bg_overlay_gen.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(OVERLAY_IDLE_DESTROY_SECS)).await;
        if gen_ref.load(Ordering::SeqCst) != my_gen {
            return;
        }
        let st = app_clone.state::<AppState>();
        let _op_guard = st.bg_overlay_op_lock.lock().await;
        if gen_ref.load(Ordering::SeqCst) != my_gen {
            return;
        }
        let still_hidden = st
            .bg_overlay_applied
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|s| !s.visible))
            .unwrap_or(true);
        if still_hidden {
            destroy_overlay_window(&app_clone);
        }
    });
}

/// Async command is REQUIRED on Windows Tauri v2 when calling `WebviewWindowBuilder::build()`
/// to prevent WebView2 COM main-thread deadlock / input routing corruption.
#[tauri::command]
pub async fn show_bg_overlay(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: BgOverlayPayload,
    force_preview: Option<bool>,
) -> Result<bool, String> {
    let _op_guard = state.bg_overlay_op_lock.lock().await;
    let preview = force_preview.unwrap_or(false) || payload.is_preview;

    // Never spawn or update Living Pill while display is off or OS session is locked
    if !preview && crate::commands::window_bounds::is_display_off_or_locked() {
        hide_overlay_window(&app);
        return Ok(false);
    }

    // Never show notifications while main app is visible on screen (unless explicit settings preview)
    if !preview && is_main_visible_to_user(&app).await {
        hide_overlay_window(&app);
        return Ok(false);
    }

    let mut payload = payload;
    let duration_secs = clamp_overlay_duration_secs(payload.duration_secs);
    payload.duration_secs = duration_secs;

    if let Ok(mut guard) = state.bg_overlay_payload.lock() {
        *guard = Some(payload.clone());
    }

    let mut created_now = false;
    let overlay = match app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        Some(win) => win,
        None => {
            created_now = true;
            WebviewWindowBuilder::new(
                &app,
                OVERLAY_WINDOW_LABEL,
                WebviewUrl::App("index.html?overlay=1".into()),
            )
            .title("jjdr — Priority Alert")
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .focused(false)
            .shadow(false)
            .visible(false)
            .inner_size(OVERLAY_WIDTH_LOGICAL, OVERLAY_HEIGHT_LOGICAL)
            .build()
            .map_err(|e| format!("Failed to create bg overlay window: {}", e))?
        }
    };

    // Re-check visibility ONLY after async WebView2 creation so returning to main never flashes overlay
    // while avoiding duplicate 128-window Win32 Z-order scans on steady-state updates.
    if created_now && !preview && is_main_visible_to_user(&app).await {
        let abort_gen = state.bg_overlay_gen.fetch_add(1, Ordering::SeqCst) + 1;
        hide_overlay_window(&app);
        schedule_overlay_idle_destroy(&app, abort_gen);
        return Ok(false);
    }

    let need_reconfigure = created_now
        || state
            .bg_overlay_applied
            .lock()
            .ok()
            .map(|g| needs_overlay_window_reconfigure(g.as_ref(), &payload.mode, &payload.position))
            .unwrap_or(true);

    if need_reconfigure {
        let (w_log, h_log) = overlay_dimensions_for_mode(&payload.mode);
        position_overlay_window(&app, &overlay, &payload.position, w_log, h_log);
        #[cfg(windows)]
        if let Ok(hwnd) = overlay.hwnd() {
            win_vis::apply_overlay_non_activating_style(hwnd.0);
        }
        let _ = overlay.set_ignore_cursor_events(false);
        let _ = overlay.set_always_on_top(true);
    }
    let _ = app.emit_to(OVERLAY_WINDOW_LABEL, "jjdr:bg-overlay-update", &payload);
    if need_reconfigure {
        // Show without focusing so user typing in another app is NEVER interrupted
        let _ = overlay.show();
        if let Ok(mut applied) = state.bg_overlay_applied.lock() {
            *applied = Some(OverlayAppliedState {
                visible: true,
                mode: payload.mode.clone(),
                position: payload.position.clone(),
            });
        }
    }

    // Guaranteed Rust-side timer:
    // - Settings preview: auto-hide after `duration_secs`
    // - Real alert: collapse smoothly into compact Living Pill after `duration_secs`
    // - Compact pill / expanded drawer: stay pinned while main window is hidden
    let my_gen = state.bg_overlay_gen.fetch_add(1, Ordering::SeqCst) + 1;
    if preview || payload.mode == "alert" {
        let gen_ref = state.bg_overlay_gen.clone();
        let app_clone = app.clone();
        let stamp = payload.stamp.clone();
        let pos = payload.position.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(duration_secs)).await;
            if gen_ref.load(Ordering::SeqCst) != my_gen {
                return;
            }
            let st = app_clone.state::<AppState>();
            let _op_guard = st.bg_overlay_op_lock.lock().await;
            if gen_ref.load(Ordering::SeqCst) != my_gen {
                return;
            }
            if preview {
                let next_gen = gen_ref.fetch_add(1, Ordering::SeqCst) + 1;
                hide_overlay_window(&app_clone);
                schedule_overlay_idle_destroy(&app_clone, next_gen);
                if let Ok(mut g) = st.bg_overlay_payload.lock() {
                    if g.as_ref().map(|p| p.is_preview).unwrap_or(false) {
                        *g = None;
                    }
                }
            } else {
                let collapsed = {
                    let mut g = st.bg_overlay_payload.lock().ok();
                    g.as_mut().and_then(|opt| {
                        opt.as_mut().map(|p| {
                            p.mode = "pill".to_string();
                            p.clone()
                        })
                    })
                };
                if let (Some(win), Some(next_payload)) =
                    (app_clone.get_webview_window(OVERLAY_WINDOW_LABEL), collapsed)
                {
                    position_overlay_window(
                        &app_clone,
                        &win,
                        &pos,
                        PILL_WIDTH_LOGICAL,
                        PILL_HEIGHT_LOGICAL,
                    );
                    if let Ok(mut applied) = st.bg_overlay_applied.lock() {
                        *applied = Some(OverlayAppliedState {
                            visible: true,
                            mode: "pill".to_string(),
                            position: pos.clone(),
                        });
                    }
                    let _ = app_clone.emit_to(
                        OVERLAY_WINDOW_LABEL,
                        "jjdr:bg-overlay-update",
                        &next_payload,
                    );
                }
                let _ = app_clone.emit_to("main", "jjdr:overlay-dismissed", stamp);
            }
        });
    }

    Ok(true)
}

#[tauri::command]
pub async fn hide_bg_overlay(
    app: AppHandle,
    state: State<'_, AppState>,
    destroy: Option<bool>,
) -> Result<(), String> {
    let _op_guard = state.bg_overlay_op_lock.lock().await;
    let next_gen = state.bg_overlay_gen.fetch_add(1, Ordering::SeqCst) + 1;
    if let Ok(mut g) = state.bg_overlay_payload.lock() {
        if destroy.unwrap_or(false) || g.as_ref().map(|p| p.is_preview).unwrap_or(false) {
            *g = None;
        }
    }
    if destroy.unwrap_or(false) {
        destroy_overlay_window(&app);
    } else {
        hide_overlay_window(&app);
        schedule_overlay_idle_destroy(&app, next_gen);
    }
    Ok(())
}

#[tauri::command]
pub async fn dismiss_bg_overlay(
    app: AppHandle,
    state: State<'_, AppState>,
    stamp: String,
    collapse_only: Option<bool>,
) -> Result<(), String> {
    let _op_guard = state.bg_overlay_op_lock.lock().await;
    let next_gen = state.bg_overlay_gen.fetch_add(1, Ordering::SeqCst) + 1;
    if collapse_only.unwrap_or(false) {
        let mut pos_for_resize = "top_center".to_string();
        if let Ok(mut g) = state.bg_overlay_payload.lock() {
            if let Some(p) = g.as_mut() {
                p.mode = "pill".to_string();
                pos_for_resize = p.position.clone();
            }
        }
        if let Some(overlay) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
            #[cfg(windows)]
            if let Ok(hwnd) = overlay.hwnd() {
                win_vis::apply_overlay_non_activating_style(hwnd.0);
            }
            position_overlay_window(
                &app,
                &overlay,
                &pos_for_resize,
                PILL_WIDTH_LOGICAL,
                PILL_HEIGHT_LOGICAL,
            );
            if let Ok(mut applied) = state.bg_overlay_applied.lock() {
                *applied = Some(OverlayAppliedState {
                    visible: true,
                    mode: "pill".to_string(),
                    position: pos_for_resize,
                });
            }
        }
    } else {
        hide_overlay_window(&app);
        schedule_overlay_idle_destroy(&app, next_gen);
    }
    let _ = app.emit_to("main", "jjdr:overlay-dismissed", stamp);
    Ok(())
}

#[tauri::command]
pub async fn get_bg_overlay_payload(
    state: State<'_, AppState>,
) -> Result<Option<BgOverlayPayload>, String> {
    let guard = state
        .bg_overlay_payload
        .lock()
        .map_err(|_| "overlay payload lock poisoned".to_string())?;
    Ok(guard.clone())
}

#[tauri::command]
pub async fn focus_main_from_overlay(
    app: AppHandle,
    state: State<'_, AppState>,
    card_key: String,
    address: String,
) -> Result<(), String> {
    let _op_guard = state.bg_overlay_op_lock.lock().await;
    let next_gen = state.bg_overlay_gen.fetch_add(1, Ordering::SeqCst) + 1;
    hide_overlay_window(&app);
    schedule_overlay_idle_destroy(&app, next_gen);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
    let _ = app.emit_to(
        "main",
        "jjdr:overlay-open-card",
        OverlayOpenCardEvent { card_key, address },
    );
    Ok(())
}

#[tauri::command]
pub async fn set_overlay_interactive_focus(
    app: AppHandle,
    interactive: bool,
) -> Result<(), String> {
    if let Some(overlay) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        #[cfg(windows)]
        if let Ok(hwnd) = overlay.hwnd() {
            win_vis::set_overlay_no_activate(hwnd.0, !interactive);
        }
        if interactive {
            let _ = overlay.set_focus();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn resize_overlay_window(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: String,
    position: String,
) -> Result<(), String> {
    let _op_guard = state.bg_overlay_op_lock.lock().await;
    state.bg_overlay_gen.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut guard) = state.bg_overlay_payload.lock() {
        if let Some(p) = guard.as_mut() {
            p.mode = mode.clone();
        }
    }
    if let Some(overlay) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        #[cfg(windows)]
        if let Ok(hwnd) = overlay.hwnd() {
            win_vis::apply_overlay_non_activating_style(hwnd.0);
        }
        let (w, h) = overlay_dimensions_for_mode(&mode);
        position_overlay_window(&app, &overlay, &position, w, h);
        if let Ok(mut applied) = state.bg_overlay_applied.lock() {
            *applied = Some(OverlayAppliedState {
                visible: true,
                mode,
                position,
            });
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn overlay_quick_reply(
    app: AppHandle,
    state: State<'_, AppState>,
    address: String,
    text: Option<String>,
    keys: Option<Vec<String>>,
) -> Result<(), String> {
    if let Some(overlay) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        #[cfg(windows)]
        if let Ok(hwnd) = overlay.hwnd() {
            win_vis::apply_overlay_non_activating_style(hwnd.0);
        }
    }

    let clean = text
        .as_deref()
        .map(|s| s.replace("\r\n", "\n").trim().to_string())
        .filter(|s| !s.is_empty());

    if let Some(ref body) = clean {
        crate::commands::terminals::send_terminal_text(
            state.clone(),
            address.clone(),
            body.clone(),
            Some(true),
        )
        .await?;
        tokio::time::sleep(Duration::from_millis(90)).await;
        crate::commands::terminals::send_terminal_keys(
            state.clone(),
            address.clone(),
            vec!["enter".to_string()],
        )
        .await?;
    } else if let Some(ref k) = keys {
        if !k.is_empty() {
            crate::commands::terminals::send_terminal_keys(
                state.clone(),
                address.clone(),
                k.clone(),
            )
            .await?;
        }
    }

    let _ = app.emit_to(
        "main",
        "jjdr:overlay-action-sent",
        OverlayActionSentEvent {
            address,
            text: clean,
            keys,
        },
    );
    Ok(())
}

#[tauri::command]
pub async fn dismiss_living_pill_session(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _op_guard = state.bg_overlay_op_lock.lock().await;
    let next_gen = state.bg_overlay_gen.fetch_add(1, Ordering::SeqCst) + 1;
    hide_overlay_window(&app);
    schedule_overlay_idle_destroy(&app, next_gen);
    let _ = app.emit_to("main", "jjdr:living-pill-hidden", ());
    Ok(())
}
