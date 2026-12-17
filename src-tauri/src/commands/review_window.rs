use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, State};

use crate::commands::system::WindowBoundsSnapshot;
use crate::AppState;

pub const REVIEW_MIN_W: f64 = 380.0;
pub const REVIEW_MAX_W: f64 = 700.0;
pub const REVIEW_MIN_H: f64 = 500.0;
pub const REVIEW_DEFAULT_W: f64 = 460.0;
pub const REVIEW_DEFAULT_H: f64 = 760.0;
pub const REVIEW_TERMINAL_EXTRA_W: f64 = 580.0;

#[derive(Debug, Clone, Copy)]
pub struct ReviewMonitorRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub scale: f64,
}

fn find_monitor_for_point(
    monitors: &[ReviewMonitorRect],
    px: i32,
    py: i32,
) -> Option<ReviewMonitorRect> {
    monitors
        .iter()
        .copied()
        .find(|m| px >= m.x && px < m.x + m.w && py >= m.y && py < m.y + m.h)
}

/// Pure placement calculator for entering Review-Only compact partial mode.
pub fn compute_review_only_placement(
    saved: Option<&WindowBoundsSnapshot>,
    work: ReviewMonitorRect,
    saved_matched_monitor: bool,
) -> (f64, f64, i32, i32) {
    let scale = work.scale.max(0.5);
    let work_w_log = (work.w as f64 / scale).max(REVIEW_MIN_W);
    let work_h_log = (work.h as f64 / scale).max(REVIEW_MIN_H);
    let max_w = REVIEW_MAX_W.min(work_w_log);

    let (next_w, next_h) = if let Some(sb) = saved {
        (
            sb.width.clamp(REVIEW_MIN_W.min(max_w), max_w),
            sb.height.clamp(REVIEW_MIN_H.min(work_h_log), work_h_log),
        )
    } else {
        (
            REVIEW_DEFAULT_W.min(max_w),
            REVIEW_DEFAULT_H.min(work_h_log).max(REVIEW_MIN_H.min(work_h_log)),
        )
    };

    let phys_w = (next_w * scale).round() as i32;
    let phys_h = (next_h * scale).round() as i32;
    let max_x = work.x + (work.w - phys_w).max(0);
    let max_y = work.y + (work.h - phys_h).max(0);

    let (tx, ty) = if let (Some(sb), true) = (saved, saved_matched_monitor) {
        if let (Some(sx), Some(sy)) = (sb.x, sb.y) {
            (sx.clamp(work.x, max_x), sy.clamp(work.y, max_y))
        } else {
            // Default smart right-edge dock with modest top inset
            (max_x, (work.y + ((work.h - phys_h).max(0) / 4)).clamp(work.y, max_y))
        }
    } else {
        (max_x, (work.y + ((work.h - phys_h).max(0) / 4)).clamp(work.y, max_y))
    };

    (next_w, next_h, tx, ty)
}

/// Pure dock-aware placement calculator when expanding Review-Only mode to show the embedded
/// terminal inspector side-by-side (`+580px` logical width, expanding away from nearest screen edge).
pub fn compute_terminal_expanded_placement(
    cur_x: i32,
    cur_y: i32,
    cur_w_phys: i32,
    cur_h_phys: i32,
    work: ReviewMonitorRect,
) -> (i32, i32, i32, i32) {
    let scale = work.scale.max(0.5);
    let work_w_log = (work.w as f64 / scale).max(REVIEW_MIN_W);
    let cur_w_log = (cur_w_phys as f64 / scale).max(REVIEW_MIN_W);
    let target_w_log = (cur_w_log + REVIEW_TERMINAL_EXTRA_W).min(work_w_log);
    let new_w_phys = ((target_w_log * scale).round() as i32).min(work.w);
    let new_h_phys = cur_h_phys.min(work.h).max((REVIEW_MIN_H * scale).round() as i32);

    let win_center_x = cur_x + cur_w_phys / 2;
    let work_center_x = work.x + work.w / 2;
    let max_x = work.x + (work.w - new_w_phys).max(0);
    let max_y = work.y + (work.h - new_h_phys).max(0);

    let target_x = if win_center_x > work_center_x {
        // Docked on right half -> expand leftward keeping right edge anchored
        (cur_x + cur_w_phys - new_w_phys).clamp(work.x, max_x)
    } else {
        // Docked on left/center -> expand rightward keeping left edge anchored
        cur_x.clamp(work.x, max_x)
    };
    let target_y = cur_y.clamp(work.y, max_y);
    (target_x, target_y, new_w_phys, new_h_phys)
}

fn query_monitors_and_target(
    app: &AppHandle,
    win: &tauri::WebviewWindow,
    cur_pos: Option<PhysicalPosition<i32>>,
    cur_scale: f64,
    saved_bounds: Option<&WindowBoundsSnapshot>,
) -> (ReviewMonitorRect, bool) {
    let available: Vec<ReviewMonitorRect> = app
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let a = m.work_area();
            ReviewMonitorRect {
                x: a.position.x,
                y: a.position.y,
                w: a.size.width as i32,
                h: a.size.height as i32,
                scale: m.scale_factor().max(0.5),
            }
        })
        .collect();

    let fallback = cur_pos
        .and_then(|p| {
            find_monitor_for_point(&available, p.x + 32, p.y + 32)
                .or_else(|| find_monitor_for_point(&available, p.x, p.y))
        })
        .or_else(|| available.first().copied())
        .unwrap_or(ReviewMonitorRect {
            x: 0,
            y: 0,
            w: (1920.0 * cur_scale) as i32,
            h: (1040.0 * cur_scale) as i32,
            scale: cur_scale,
        });

    let matched = saved_bounds.and_then(|sb| {
        let (sx, sy) = (sb.x?, sb.y?);
        find_monitor_for_point(&available, sx + 32, sy + 32)
            .or_else(|| find_monitor_for_point(&available, sx, sy))
    });

    match matched {
        Some(m) => (m, true),
        None => {
            let cur_mon = win
                .current_monitor()
                .ok()
                .flatten()
                .map(|m| {
                    let a = m.work_area();
                    ReviewMonitorRect {
                        x: a.position.x,
                        y: a.position.y,
                        w: a.size.width as i32,
                        h: a.size.height as i32,
                        scale: m.scale_factor().max(0.5),
                    }
                })
                .unwrap_or(fallback);
            (cur_mon, false)
        }
    }
}

fn capture_bounds(win: &tauri::WebviewWindow) -> Result<WindowBoundsSnapshot, String> {
    let scale = win.scale_factor().unwrap_or(1.0).max(0.5);
    let inner = win.inner_size().map_err(|e| e.to_string())?;
    let pos = win.outer_position().ok();
    Ok(WindowBoundsSnapshot {
        x: pos.map(|p| p.x),
        y: pos.map(|p| p.y),
        width: (inner.width as f64 / scale).round(),
        height: (inner.height as f64 / scale).round(),
        maximized: win.is_maximized().unwrap_or(false),
    })
}

/// Switch the main window into or out of Review-Only partial mode (`380..=700px` max width).
#[tauri::command]
pub async fn window_apply_review_only_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    active: bool,
    saved_bounds: Option<WindowBoundsSnapshot>,
) -> Result<WindowBoundsSnapshot, String> {
    let _guard = state.window_mode_lock.lock().await;
    let Some(win) = app.get_webview_window("main") else {
        return Ok(WindowBoundsSnapshot {
            x: None,
            y: None,
            width: if active { 1380.0 } else { REVIEW_DEFAULT_W },
            height: if active { 860.0 } else { REVIEW_DEFAULT_H },
            maximized: false,
        });
    };

    let prev = capture_bounds(&win)?;
    let cur_scale = win.scale_factor().unwrap_or(1.0).max(0.5);
    let cur_pos = win.outer_position().ok();

    crate::commands::window_bounds::release_stuck_mouse_capture();
    if win.is_fullscreen().unwrap_or(false) {
        let _ = win.set_fullscreen(false);
    }
    if prev.maximized {
        let _ = win.unmaximize();
    }

    let (work, saved_matched) =
        query_monitors_and_target(&app, &win, cur_pos, cur_scale, saved_bounds.as_ref());
    let work_h_log = (work.h as f64 / work.scale).max(REVIEW_MIN_H);

    if active {
        let (next_w, next_h, tx, ty) =
            compute_review_only_placement(saved_bounds.as_ref(), work, saved_matched);
        let phys_w = (next_w * work.scale).round() as i32;
        let phys_h = (next_h * work.scale).round() as i32;
        let _ = win.set_max_size(None::<LogicalSize<f64>>);
        if crate::commands::window_bounds::set_window_bounds_atomic(&win, tx, ty, phys_w, phys_h)
            .is_err()
        {
            let _ = win.set_position(PhysicalPosition::new(tx, ty));
            let _ = win.set_size(LogicalSize::new(next_w, next_h));
        }
        let _ = win.set_max_size(Some(LogicalSize::new(REVIEW_MAX_W, work_h_log)));
    } else {
        let _ = win.set_max_size(None::<LogicalSize<f64>>);
        let work_w_log = (work.w as f64 / work.scale).max(960.0);
        let (next_w, next_h, should_max) = if let Some(ref sb) = saved_bounds {
            (
                sb.width.clamp(960.0_f64.min(work_w_log), work_w_log),
                sb.height.clamp(620.0_f64.min(work_h_log), work_h_log),
                sb.maximized,
            )
        } else {
            (
                1380.0_f64.clamp(960.0_f64.min(work_w_log), work_w_log),
                860.0_f64.clamp(620.0_f64.min(work_h_log), work_h_log),
                false,
            )
        };
        let phys_w = (next_w * work.scale).round() as i32;
        let phys_h = (next_h * work.scale).round() as i32;
        let max_x = work.x + (work.w - phys_w).max(0);
        let max_y = work.y + (work.h - phys_h).max(0);
        let (tx, ty) = if let (Some(ref sb), true) = (&saved_bounds, saved_matched) {
            if let (Some(sx), Some(sy)) = (sb.x, sb.y) {
                (sx.clamp(work.x, max_x), sy.clamp(work.y, max_y))
            } else {
                (
                    work.x + ((work.w - phys_w).max(0) / 2),
                    work.y + ((work.h - phys_h).max(0) / 2),
                )
            }
        } else {
            (
                work.x + ((work.w - phys_w).max(0) / 2),
                work.y + ((work.h - phys_h).max(0) / 2),
            )
        };
        if should_max {
            let _ = win.set_position(PhysicalPosition::new(tx, ty));
            let _ = win.maximize();
            crate::commands::window_bounds::clamp_maximized_bounds_if_overflowing(&win);
        } else if crate::commands::window_bounds::set_window_bounds_atomic(
            &win, tx, ty, phys_w, phys_h,
        )
        .is_err()
        {
            let _ = win.set_position(PhysicalPosition::new(tx, ty));
            let _ = win.set_size(LogicalSize::new(next_w, next_h));
        }
    }

    Ok(prev)
}

/// Temporarily expand Review-Only partial window (`+580px` dock-aware) to display the connected
/// terminal inspector side-by-side, and snap cleanly back to compact bounds when closed.
#[tauri::command]
pub async fn window_set_review_terminal_expanded(
    app: AppHandle,
    state: State<'_, AppState>,
    expanded: bool,
    saved_compact: Option<WindowBoundsSnapshot>,
) -> Result<WindowBoundsSnapshot, String> {
    let _guard = state.window_mode_lock.lock().await;
    let Some(win) = app.get_webview_window("main") else {
        return Ok(WindowBoundsSnapshot {
            x: None,
            y: None,
            width: REVIEW_DEFAULT_W,
            height: REVIEW_DEFAULT_H,
            maximized: false,
        });
    };

    let prev = capture_bounds(&win)?;
    let cur_scale = win.scale_factor().unwrap_or(1.0).max(0.5);
    let cur_pos = win.outer_position().ok();
    let cur_inner = win.inner_size().map_err(|e| e.to_string())?;
    let (work, saved_matched) = query_monitors_and_target(
        &app,
        &win,
        cur_pos,
        cur_scale,
        if expanded { None } else { saved_compact.as_ref() },
    );
    let work_h_log = (work.h as f64 / work.scale).max(REVIEW_MIN_H);

    if expanded {
        // Clear max_size BEFORE expanding so Windows never clamps to 700px
        let _ = win.set_max_size(None::<LogicalSize<f64>>);
        let cx = cur_pos.map(|p| p.x).unwrap_or(work.x);
        let cy = cur_pos.map(|p| p.y).unwrap_or(work.y);
        let (tx, ty, new_w, new_h) = compute_terminal_expanded_placement(
            cx,
            cy,
            cur_inner.width as i32,
            cur_inner.height as i32,
            work,
        );
        if crate::commands::window_bounds::set_window_bounds_atomic(&win, tx, ty, new_w, new_h)
            .is_err()
        {
            let _ = win.set_position(PhysicalPosition::new(tx, ty));
            let _ = win.set_size(LogicalSize::new(
                (new_w as f64 / work.scale).round(),
                (new_h as f64 / work.scale).round(),
            ));
        }
    } else {
        let (next_w, next_h, tx, ty) =
            compute_review_only_placement(saved_compact.as_ref(), work, saved_matched);
        let phys_w = (next_w * work.scale).round() as i32;
        let phys_h = (next_h * work.scale).round() as i32;
        if crate::commands::window_bounds::set_window_bounds_atomic(&win, tx, ty, phys_w, phys_h)
            .is_err()
        {
            let _ = win.set_position(PhysicalPosition::new(tx, ty));
            let _ = win.set_size(LogicalSize::new(next_w, next_h));
        }
        let _ = win.set_max_size(Some(LogicalSize::new(REVIEW_MAX_W, work_h_log)));
    }

    Ok(prev)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_leftward_when_docked_near_right_edge_and_rightward_near_left_edge() {
        let work = ReviewMonitorRect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1040,
            scale: 1.0,
        };
        // Docked right edge (x=1460, w=460 -> right=1920)
        let (rx, ry, rw, rh) = compute_terminal_expanded_placement(1460, 120, 460, 760, work);
        assert_eq!(rw, 1040);
        assert_eq!(rx + rw, 1920);
        assert_eq!(ry, 120);
        assert_eq!(rh, 760);

        // Docked left edge (x=20, w=460)
        let (lx, ly, lw, _) = compute_terminal_expanded_placement(20, 80, 460, 760, work);
        assert_eq!(lx, 20);
        assert_eq!(lw, 1040);
        assert_eq!(ly, 80);
    }

    #[test]
    fn clamps_review_only_saved_bounds_within_partial_range() {
        let work = ReviewMonitorRect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1040,
            scale: 1.0,
        };
        let oversized = WindowBoundsSnapshot {
            x: Some(100),
            y: Some(100),
            width: 1400.0,
            height: 700.0,
            maximized: false,
        };
        let (w, h, _, _) = compute_review_only_placement(Some(&oversized), work, true);
        assert_eq!(w, REVIEW_MAX_W);
        assert_eq!(h, 700.0);
    }
}
