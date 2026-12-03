/// Pure geometry calculations for Windows frameless (`decorations: false`) window
/// maximization clamping (`WM_GETMINMAXINFO`), preventing multi-monitor overflow
/// and taskbar-covering Borderless Fullscreen input traps.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MaxBounds {
    /// X offset relative to the monitor's top-left (`rcMonitor.left`).
    pub max_pos_x: i32,
    /// Y offset relative to the monitor's top-left (`rcMonitor.top`).
    pub max_pos_y: i32,
    /// Maximum width clamped to the monitor's work area (`rcWork`).
    pub max_width: i32,
    /// Maximum height clamped to the monitor's work area (`rcWork`).
    pub max_height: i32,
    /// Absolute virtual-screen left of the work area.
    pub work_left: i32,
    /// Absolute virtual-screen top of the work area.
    pub work_top: i32,
}

/// Computes `MINMAXINFO.ptMaxPosition` (relative to `rcMonitor`) and `ptMaxSize`
/// strictly bounded to `rcWork` (the monitor work area excluding the OS taskbar).
///
/// When `rcWork == rcMonitor` (e.g. a secondary monitor with no taskbar, or an auto-hide taskbar),
/// Windows DWM promotes a frameless (`decorations: false`) window covering 100% of `rcMonitor`
/// into Exclusive/Borderless Fullscreen (DirectFlip), which can swallow pointer clicks on other
/// monitors until the window is minimized. Trimming 1px from `max_height` prevents DWM fullscreen
/// promotion cleanly while staying visually indistinguishable.
pub fn clamp_max_rect_to_work_area(
    monitor_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
) -> MaxBounds {
    let (mon_left, mon_top, mon_right, mon_bottom) = monitor_rect;
    let (raw_w_left, raw_w_top, raw_w_right, raw_w_bottom) = work_rect;

    let work_left = raw_w_left.clamp(mon_left, mon_right);
    let work_top = raw_w_top.clamp(mon_top, mon_bottom);
    let work_right = raw_w_right.clamp(work_left, mon_right);
    let work_bottom = raw_w_bottom.clamp(work_top, mon_bottom);

    let covers_entire_monitor = work_left == mon_left
        && work_top == mon_top
        && work_right == mon_right
        && work_bottom == mon_bottom;

    let raw_height = (work_bottom - work_top).max(1);
    let max_height = if covers_entire_monitor && raw_height > 1 {
        raw_height - 1
    } else {
        raw_height
    };

    MaxBounds {
        max_pos_x: work_left - mon_left,
        max_pos_y: work_top - mon_top,
        max_width: (work_right - work_left).max(1),
        max_height,
        work_left,
        work_top,
    }
}

/// Returns `true` if `window_rect` overflows outside `work_rect` on any edge
/// (for instance, frameless `WS_MAXIMIZE` bleeding onto a secondary monitor).
pub fn rect_overflows_work_area(
    window_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
) -> bool {
    let (wl, wt, wr, wb) = window_rect;
    let (rl, rt, rr, rb) = work_rect;
    wl < rl || wt < rt || wr > rr || wb > rb
}

/// Returns `true` if `window_rect` either overflows the monitor work area or
/// covers 100% of `monitor_rect` (triggering Windows DWM frameless fullscreen promotion).
pub fn rect_needs_maximized_clamp(
    window_rect: (i32, i32, i32, i32),
    monitor_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
) -> bool {
    if rect_overflows_work_area(window_rect, work_rect) {
        return true;
    }
    let (wl, wt, wr, wb) = window_rect;
    let (ml, mt, mr, mb) = monitor_rect;
    wl <= ml && wt <= mt && wr >= mr && wb >= mb
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_primary_monitor_with_bottom_taskbar() {
        let mon = (0, 0, 1920, 1080);
        let work = (0, 0, 1920, 1032);
        let b = clamp_max_rect_to_work_area(mon, work);
        assert_eq!(b.max_pos_x, 0);
        assert_eq!(b.max_pos_y, 0);
        assert_eq!(b.max_width, 1920);
        assert_eq!(b.max_height, 1032);
        assert!(!rect_overflows_work_area((0, 0, 1920, 1032), work));
        assert!(rect_overflows_work_area((-8, -8, 1928, 1040), work));
    }

    #[test]
    fn clamps_negative_coordinate_left_monitor_with_mixed_dpi_and_top_taskbar() {
        // Secondary left monitor (-2560..0) next to primary (0..1920), taskbar on top (48px)
        let mon = (-2560, -120, 0, 1320);
        let work = (-2560, -72, 0, 1320);
        let b = clamp_max_rect_to_work_area(mon, work);
        assert_eq!(b.max_pos_x, 0);
        assert_eq!(b.max_pos_y, 48);
        assert_eq!(b.max_width, 2560);
        assert_eq!(b.max_height, 1392);
        assert_eq!(b.work_left, -2560);
        assert_eq!(b.work_top, -72);
        // Bleeding 1px onto the right monitor (x > 0) MUST be flagged as overflow!
        assert!(rect_overflows_work_area((-2560, -72, 8, 1320), work));
    }

    #[test]
    fn clamps_left_side_taskbar_work_area_accurately() {
        let mon = (1920, 0, 3840, 1080);
        let work = (1980, 0, 3840, 1080);
        let b = clamp_max_rect_to_work_area(mon, work);
        assert_eq!(b.max_pos_x, 60);
        assert_eq!(b.max_pos_y, 0);
        assert_eq!(b.max_width, 1860);
        assert_eq!(b.max_height, 1080);
    }

    #[test]
    fn trims_1px_when_work_area_equals_full_monitor_to_avoid_dwm_fullscreen_trap() {
        // Secondary monitor without taskbar (or auto-hide taskbar): rcWork == rcMonitor
        let mon = (1920, 0, 3840, 1080);
        let work = (1920, 0, 3840, 1080);
        let b = clamp_max_rect_to_work_area(mon, work);
        assert_eq!(b.max_pos_x, 0);
        assert_eq!(b.max_pos_y, 0);
        assert_eq!(b.max_width, 1920);
        assert_eq!(b.max_height, 1079);
        assert!(rect_needs_maximized_clamp((1920, 0, 3840, 1080), mon, work));
        assert!(!rect_needs_maximized_clamp((1920, 0, 3840, 1079), mon, work));
    }
}
