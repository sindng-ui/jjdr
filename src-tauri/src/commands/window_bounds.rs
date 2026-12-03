use tauri::WebviewWindow;

#[cfg(windows)]
mod win_bounds {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicIsize, Ordering};

    use tauri::WebviewWindow;

    use crate::store::window_bounds::{clamp_max_rect_to_work_area, rect_needs_maximized_clamp};

    type Hwnd = *mut c_void;
    type Hmonitor = *mut c_void;
    type Bool = i32;

    const GWLP_WNDPROC: i32 = -4;
    const WM_ACTIVATE: u32 = 0x0006;
    const WM_CANCELMODE: u32 = 0x001F;
    const WM_GETMINMAXINFO: u32 = 0x0024;
    const WM_SYSCOMMAND: u32 = 0x0112;
    const WA_INACTIVE: usize = 0;
    const SC_MINIMIZE: usize = 0xF020;
    const SC_MAXIMIZE: usize = 0xF030;
    const SC_RESTORE: usize = 0xF120;
    const MONITOR_DEFAULTTONEAREST: u32 = 2;
    const VK_LBUTTON: i32 = 0x01;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct MinMaxInfo {
        pt_reserved: Point,
        pt_max_size: Point,
        pt_max_position: Point,
        pt_min_track_size: Point,
        pt_max_track_size: Point,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn MonitorFromWindow(hwnd: Hwnd, flags: u32) -> Hmonitor;
        fn GetMonitorInfoW(hmon: Hmonitor, lpmi: *mut MonitorInfo) -> Bool;
        fn GetWindowRect(hwnd: Hwnd, rect: *mut Rect) -> Bool;
        fn SetWindowPos(
            hwnd: Hwnd,
            hwnd_insert_after: Hwnd,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> Bool;
        fn ReleaseCapture() -> Bool;
        fn GetAsyncKeyState(vkey: i32) -> i16;
        fn SetWindowLongPtrW(hwnd: Hwnd, index: i32, new_long: isize) -> isize;
        fn CallWindowProcW(
            prev_wnd_func: isize,
            hwnd: Hwnd,
            msg: u32,
            wparam: usize,
            lparam: isize,
        ) -> isize;
    }

    static ORIG_MAIN_WNDPROC: AtomicIsize = AtomicIsize::new(0);
    static GUARDED_MAIN_HWND: AtomicIsize = AtomicIsize::new(0);

    unsafe fn get_monitor_rects(hwnd: Hwnd) -> Option<((i32, i32, i32, i32), (i32, i32, i32, i32))> {
        let hmon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if hmon.is_null() {
            return None;
        }
        let mut mi = MonitorInfo {
            cb_size: std::mem::size_of::<MonitorInfo>() as u32,
            rc_monitor: Rect::default(),
            rc_work: Rect::default(),
            dw_flags: 0,
        };
        if GetMonitorInfoW(hmon, &mut mi) == 0 {
            return None;
        }
        Some((
            (
                mi.rc_monitor.left,
                mi.rc_monitor.top,
                mi.rc_monitor.right,
                mi.rc_monitor.bottom,
            ),
            (mi.rc_work.left, mi.rc_work.top, mi.rc_work.right, mi.rc_work.bottom),
        ))
    }

    unsafe extern "system" fn main_subclass_wndproc(
        hwnd: Hwnd,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize {
        if msg == WM_CANCELMODE
            || (msg == WM_ACTIVATE && (wparam & 0xFFFF) == WA_INACTIVE)
            || (msg == WM_SYSCOMMAND
                && matches!(wparam & 0xFFF0, SC_MAXIMIZE | SC_RESTORE | SC_MINIMIZE))
        {
            let _ = ReleaseCapture();
        }

        let orig = ORIG_MAIN_WNDPROC.load(Ordering::Acquire);
        let res = if orig != 0 {
            CallWindowProcW(orig, hwnd, msg, wparam, lparam)
        } else {
            0
        };

        if msg == WM_GETMINMAXINFO && lparam != 0 {
            if let Some((mon, work)) = get_monitor_rects(hwnd) {
                let bounds = clamp_max_rect_to_work_area(mon, work);
                let mmi = &mut *(lparam as *mut MinMaxInfo);
                mmi.pt_max_position.x = bounds.max_pos_x;
                mmi.pt_max_position.y = bounds.max_pos_y;
                mmi.pt_max_size.x = bounds.max_width;
                mmi.pt_max_size.y = bounds.max_height;
                mmi.pt_max_track_size.x = mmi.pt_max_track_size.x.max(bounds.max_width);
                mmi.pt_max_track_size.y = mmi.pt_max_track_size.y.max(bounds.max_height);
                return 0;
            }
        }

        res
    }

    pub fn install_main_window_guards(win: &WebviewWindow) {
        let Ok(hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_ptr = hwnd.0;
        let hwnd_val = hwnd_ptr as isize;
        if GUARDED_MAIN_HWND.swap(hwnd_val, Ordering::SeqCst) == hwnd_val {
            return;
        }
        unsafe {
            let prev = SetWindowLongPtrW(
                hwnd_ptr,
                GWLP_WNDPROC,
                main_subclass_wndproc as *const () as usize as isize,
            );
            if prev != 0 {
                ORIG_MAIN_WNDPROC.store(prev, Ordering::Release);
            }
        }
    }

    pub fn release_stuck_mouse_capture() {
        unsafe {
            let _ = ReleaseCapture();
        }
    }

    pub fn is_primary_mouse_button_down() -> bool {
        unsafe { (GetAsyncKeyState(VK_LBUTTON) as u16 & 0x8000) != 0 }
    }

    pub fn clamp_maximized_bounds_if_overflowing(win: &WebviewWindow) {
        let Ok(hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_ptr = hwnd.0;
        unsafe {
            let mut wr = Rect::default();
            if GetWindowRect(hwnd_ptr, &mut wr) == 0 {
                return;
            }
            let Some((mon, work)) = get_monitor_rects(hwnd_ptr) else {
                return;
            };
            if rect_needs_maximized_clamp((wr.left, wr.top, wr.right, wr.bottom), mon, work) {
                let bounds = clamp_max_rect_to_work_area(mon, work);
                let _ = SetWindowPos(
                    hwnd_ptr,
                    std::ptr::null_mut(),
                    bounds.work_left,
                    bounds.work_top,
                    bounds.max_width,
                    bounds.max_height,
                    SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
            }
        }
    }

    pub fn toggle_maximize_safe(win: &WebviewWindow) -> Result<(), String> {
        release_stuck_mouse_capture();
        if win.is_fullscreen().unwrap_or(false) {
            let _ = win.set_fullscreen(false);
        }
        let is_max = win.is_maximized().unwrap_or(false);
        if is_max {
            win.unmaximize().map_err(|e| e.to_string())?;
        } else {
            win.maximize().map_err(|e| e.to_string())?;
            clamp_maximized_bounds_if_overflowing(win);
        }
        Ok(())
    }
}

pub fn install_main_window_guards(win: &WebviewWindow) {
    #[cfg(windows)]
    win_bounds::install_main_window_guards(win);
    #[cfg(not(windows))]
    let _ = win;
}

pub fn release_stuck_mouse_capture() {
    #[cfg(windows)]
    win_bounds::release_stuck_mouse_capture();
}

pub fn is_primary_mouse_button_down() -> bool {
    #[cfg(windows)]
    {
        win_bounds::is_primary_mouse_button_down()
    }
    #[cfg(not(windows))]
    {
        true
    }
}

pub fn clamp_maximized_bounds_if_overflowing(win: &WebviewWindow) {
    #[cfg(windows)]
    win_bounds::clamp_maximized_bounds_if_overflowing(win);
    #[cfg(not(windows))]
    let _ = win;
}

pub fn toggle_maximize_safe(win: &WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    {
        win_bounds::toggle_maximize_safe(win)
    }
    #[cfg(not(windows))]
    {
        let is_max = win.is_maximized().unwrap_or(false);
        if is_max {
            win.unmaximize().map_err(|e| e.to_string())?;
        } else {
            win.maximize().map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}
