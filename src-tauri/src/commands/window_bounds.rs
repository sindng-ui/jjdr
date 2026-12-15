use tauri::{AppHandle, WebviewWindow};

#[cfg(windows)]
mod win_bounds {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
    use std::sync::OnceLock;

    use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

    use crate::store::window_bounds::{clamp_max_rect_to_work_area, rect_needs_maximized_clamp};
    use crate::AppState;

    type Hwnd = *mut c_void;
    type Hmonitor = *mut c_void;
    type Handle = *mut c_void;
    type Bool = i32;

    const GWLP_WNDPROC: i32 = -4;
    const WM_ACTIVATE: u32 = 0x0006;
    const WM_CANCELMODE: u32 = 0x001F;
    const WM_GETMINMAXINFO: u32 = 0x0024;
    const WM_SYSCOMMAND: u32 = 0x0112;
    const WM_POWERBROADCAST: u32 = 0x0218;
    const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
    const WA_INACTIVE: usize = 0;
    const SC_MINIMIZE: usize = 0xF020;
    const SC_MAXIMIZE: usize = 0xF030;
    const SC_RESTORE: usize = 0xF120;
    const PBT_APMRESUMESUSPEND: usize = 0x0007;
    const PBT_APMRESUMEAUTOMATIC: usize = 0x0012;
    const PBT_POWERSETTINGCHANGE: usize = 0x8013;
    const WTS_SESSION_LOCK: usize = 0x7;
    const WTS_SESSION_UNLOCK: usize = 0x8;
    const NOTIFY_FOR_THIS_SESSION: u32 = 0;
    const DEVICE_NOTIFY_WINDOW_HANDLE: u32 = 0;
    const MONITOR_DEFAULTTONEAREST: u32 = 2;
    const VK_LBUTTON: i32 = 0x01;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;

    #[repr(C)]
    #[derive(Clone, Copy, PartialEq, Eq)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    // GUID_CONSOLE_DISPLAY_STATE {6FE69556-704A-47A0-8F24-C28D936FDA47}
    const GUID_CONSOLE_DISPLAY_STATE: Guid = Guid {
        data1: 0x6FE6_9556,
        data2: 0x704A,
        data3: 0x47A0,
        data4: [0x8F, 0x24, 0xC2, 0x8D, 0x93, 0x6F, 0xDA, 0x47],
    };

    #[repr(C)]
    struct PowerBroadcastSetting {
        power_setting: Guid,
        data_length: u32,
        data: [u8; 4],
    }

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
        fn RegisterPowerSettingNotification(
            recipient: Handle,
            power_setting_guid: *const Guid,
            flags: u32,
        ) -> Handle;
        fn UnregisterPowerSettingNotification(handle: Handle) -> Bool;
    }

    #[link(name = "wtsapi32")]
    extern "system" {
        fn WTSRegisterSessionNotification(hwnd: Hwnd, flags: u32) -> Bool;
        fn WTSUnRegisterSessionNotification(hwnd: Hwnd) -> Bool;
    }

    static ORIG_MAIN_WNDPROC: AtomicIsize = AtomicIsize::new(0);
    static GUARDED_MAIN_HWND: AtomicIsize = AtomicIsize::new(0);
    static POWER_NOTIFY_HANDLE: AtomicIsize = AtomicIsize::new(0);
    static WTS_REGISTERED: AtomicBool = AtomicBool::new(false);
    static MAIN_APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
    static WINDOW_FOCUSED: AtomicBool = AtomicBool::new(true);
    static DISPLAY_OFF: AtomicBool = AtomicBool::new(false);
    static SESSION_LOCKED: AtomicBool = AtomicBool::new(false);
    static LAST_EMITTED_BG: AtomicBool = AtomicBool::new(false);

    fn sync_effective_background_state() {
        let effective_bg = !WINDOW_FOCUSED.load(Ordering::Relaxed)
            || DISPLAY_OFF.load(Ordering::Relaxed)
            || SESSION_LOCKED.load(Ordering::Relaxed);
        let prev = LAST_EMITTED_BG.swap(effective_bg, Ordering::AcqRel);
        if prev == effective_bg {
            return;
        }
        if let Some(app) = MAIN_APP_HANDLE.get() {
            let state = app.state::<AppState>();
            state.hub.set_main_in_background(effective_bg);
            state.team_poller.set_main_in_background(effective_bg);
            let app_clone = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = app_clone.emit_to("main", "jjdr:main-bg-changed", effective_bg);
            });
        }
    }

    fn notify_system_event_async(
        reason: &'static str,
        detail: &'static str,
        trigger_resume_recovery: bool,
    ) {
        if let Some(app) = MAIN_APP_HANDLE.get() {
            let app_clone = app.clone();
            tauri::async_runtime::spawn(async move {
                let state = app_clone.state::<AppState>();
                state.team_diagnostics.record(
                    "system",
                    "system",
                    "os",
                    0,
                    reason,
                    Some(detail.to_string()),
                );
                if trigger_resume_recovery {
                    state.team_poller.notify_system_resumed();
                    state
                        .auto_review
                        .expedite_pending_retries_on_system_wake(&app_clone);
                }
            });
        }
    }

    pub fn report_main_window_focused(focused: bool) -> bool {
        WINDOW_FOCUSED.store(focused, Ordering::Relaxed);
        let effective_bg = !focused
            || DISPLAY_OFF.load(Ordering::Relaxed)
            || SESSION_LOCKED.load(Ordering::Relaxed);
        LAST_EMITTED_BG.store(effective_bg, Ordering::Release);
        effective_bg
    }

    pub fn is_display_off_or_locked() -> bool {
        DISPLAY_OFF.load(Ordering::Relaxed) || SESSION_LOCKED.load(Ordering::Relaxed)
    }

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

        if msg == WM_POWERBROADCAST {
            if wparam == PBT_POWERSETTINGCHANGE && lparam != 0 {
                let pbs = &*(lparam as *const PowerBroadcastSetting);
                if pbs.power_setting == GUID_CONSOLE_DISPLAY_STATE && pbs.data_length >= 1 {
                    let state = pbs.data[0];
                    if state == 0 {
                        DISPLAY_OFF.store(true, Ordering::Relaxed);
                        sync_effective_background_state();
                    } else if state == 1 {
                        let was_off = DISPLAY_OFF.swap(false, Ordering::AcqRel);
                        sync_effective_background_state();
                        if was_off {
                            notify_system_event_async(
                                "display_on",
                                "모니터 켜짐 감지 — 폴러 및 대기 재시도 점검",
                                true,
                            );
                        }
                    }
                }
            } else if wparam == PBT_APMRESUMEAUTOMATIC || wparam == PBT_APMRESUMESUSPEND {
                DISPLAY_OFF.store(false, Ordering::Relaxed);
                sync_effective_background_state();
                notify_system_event_async(
                    "power_resumed",
                    "Windows 절전/대기 복귀 감지 — 폴러 및 대기 재시도 즉시 재개",
                    true,
                );
            }
        } else if msg == WM_WTSSESSION_CHANGE {
            if wparam == WTS_SESSION_LOCK {
                SESSION_LOCKED.store(true, Ordering::Relaxed);
                sync_effective_background_state();
                notify_system_event_async(
                    "session_locked",
                    "Windows 세션 잠금 감지",
                    false,
                );
            } else if wparam == WTS_SESSION_UNLOCK {
                SESSION_LOCKED.store(false, Ordering::Relaxed);
                sync_effective_background_state();
                notify_system_event_async(
                    "session_unlocked",
                    "Windows 잠금 해제 감지 — 폴러 및 대기 재시도 즉시 재개",
                    true,
                );
            }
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

    pub fn install_main_window_guards(app: &AppHandle, win: &WebviewWindow) {
        let _ = MAIN_APP_HANDLE.set(app.clone());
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
            let h_power = RegisterPowerSettingNotification(
                hwnd_ptr,
                &GUID_CONSOLE_DISPLAY_STATE,
                DEVICE_NOTIFY_WINDOW_HANDLE,
            );
            if !h_power.is_null() {
                POWER_NOTIFY_HANDLE.store(h_power as isize, Ordering::Release);
            }
            if WTSRegisterSessionNotification(hwnd_ptr, NOTIFY_FOR_THIS_SESSION) != 0 {
                WTS_REGISTERED.store(true, Ordering::Release);
            }
        }
    }

    pub fn uninstall_main_window_guards() {
        let h_power = POWER_NOTIFY_HANDLE.swap(0, Ordering::AcqRel);
        if h_power != 0 {
            unsafe {
                let _ = UnregisterPowerSettingNotification(h_power as Handle);
            }
        }
        if WTS_REGISTERED.swap(false, Ordering::AcqRel) {
            let hwnd_val = GUARDED_MAIN_HWND.load(Ordering::Acquire);
            if hwnd_val != 0 {
                unsafe {
                    let _ = WTSUnRegisterSessionNotification(hwnd_val as Hwnd);
                }
            }
        }
    }

    pub fn set_window_bounds_atomic(
        win: &WebviewWindow,
        x: i32,
        y: i32,
        phys_w: i32,
        phys_h: i32,
    ) -> Result<(), String> {
        let hwnd = win.hwnd().map_err(|e| e.to_string())?;
        let ok = unsafe {
            SetWindowPos(
                hwnd.0,
                std::ptr::null_mut(),
                x,
                y,
                phys_w.max(100),
                phys_h.max(100),
                SWP_NOZORDER | SWP_NOACTIVATE,
            )
        };
        if ok == 0 {
            Err("SetWindowPos failed".to_string())
        } else {
            Ok(())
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

pub fn install_main_window_guards(app: &AppHandle, win: &WebviewWindow) {
    #[cfg(windows)]
    win_bounds::install_main_window_guards(app, win);
    #[cfg(not(windows))]
    let _ = (app, win);
}

pub fn uninstall_main_window_guards() {
    #[cfg(windows)]
    win_bounds::uninstall_main_window_guards();
}

pub fn report_main_window_focused(focused: bool) -> bool {
    #[cfg(windows)]
    {
        win_bounds::report_main_window_focused(focused)
    }
    #[cfg(not(windows))]
    {
        !focused
    }
}

pub fn is_display_off_or_locked() -> bool {
    #[cfg(windows)]
    {
        win_bounds::is_display_off_or_locked()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub fn set_window_bounds_atomic(
    win: &WebviewWindow,
    x: i32,
    y: i32,
    phys_w: i32,
    phys_h: i32,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        win_bounds::set_window_bounds_atomic(win, x, y, phys_w, phys_h)
    }
    #[cfg(not(windows))]
    {
        let _ = (win, x, y, phys_w, phys_h);
        Err("atomic SetWindowPos only supported on Windows".to_string())
    }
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
