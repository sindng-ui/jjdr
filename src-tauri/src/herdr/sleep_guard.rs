use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

#[cfg(all(windows, not(test)))]
mod win_power {
    use std::ffi::c_void;

    pub const ES_CONTINUOUS: u32 = 0x8000_0000;
    pub const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;

    const POWER_REQUEST_CONTEXT_VERSION: u32 = 0;
    const POWER_REQUEST_CONTEXT_SIMPLE_STRING: u32 = 0x0000_0001;
    // POWER_REQUEST_TYPE enum values (winnt.h)
    const POWER_REQUEST_SYSTEM_REQUIRED: i32 = 1;
    const POWER_REQUEST_EXECUTION_REQUIRED: i32 = 3;

    #[repr(C)]
    struct ReasonContext {
        version: u32,
        flags: u32,
        simple_reason_string: *const u16,
    }

    type Handle = *mut c_void;
    const INVALID_HANDLE_VALUE: Handle = (-1isize) as Handle;

    #[link(name = "kernel32")]
    extern "system" {
        fn SetThreadExecutionState(es_flags: u32) -> u32;
        fn PowerCreateRequest(context: *const ReasonContext) -> Handle;
        fn PowerSetRequest(power_request: Handle, request_type: i32) -> i32;
        fn PowerClearRequest(power_request: Handle, request_type: i32) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    pub struct WinSleepSession {
        power_req: Option<Handle>,
        sys_set: bool,
        exec_set: bool,
        legacy_set: bool,
    }

    impl WinSleepSession {
        pub fn new() -> Self {
            let reason_utf16: Vec<u16> = "jjdr Auto-Approve active"
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            let ctx = ReasonContext {
                version: POWER_REQUEST_CONTEXT_VERSION,
                flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
                simple_reason_string: reason_utf16.as_ptr(),
            };
            let handle = unsafe { PowerCreateRequest(&ctx) };
            let power_req = if handle.is_null() || handle == INVALID_HANDLE_VALUE {
                None
            } else {
                Some(handle)
            };
            Self {
                power_req,
                sys_set: false,
                exec_set: false,
                legacy_set: false,
            }
        }

        pub fn apply(&mut self, keep_awake: bool) -> bool {
            if keep_awake {
                let mut ok = false;
                if let Some(h) = self.power_req {
                    unsafe {
                        if !self.sys_set && PowerSetRequest(h, POWER_REQUEST_SYSTEM_REQUIRED) != 0 {
                            self.sys_set = true;
                        }
                        if !self.exec_set
                            && PowerSetRequest(h, POWER_REQUEST_EXECUTION_REQUIRED) != 0
                        {
                            self.exec_set = true;
                        }
                    }
                    ok = self.sys_set || self.exec_set;
                }
                // Also assert legacy SetThreadExecutionState (without ES_DISPLAY_REQUIRED so monitor turns off)
                let legacy_ok =
                    unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) != 0 };
                if legacy_ok {
                    self.legacy_set = true;
                }
                ok || legacy_ok
            } else {
                if let Some(h) = self.power_req {
                    unsafe {
                        if self.exec_set {
                            let _ = PowerClearRequest(h, POWER_REQUEST_EXECUTION_REQUIRED);
                            self.exec_set = false;
                        }
                        if self.sys_set {
                            let _ = PowerClearRequest(h, POWER_REQUEST_SYSTEM_REQUIRED);
                            self.sys_set = false;
                        }
                    }
                }
                if self.legacy_set {
                    unsafe {
                        let _ = SetThreadExecutionState(ES_CONTINUOUS);
                    }
                    self.legacy_set = false;
                }
                false
            }
        }
    }

    impl Drop for WinSleepSession {
        fn drop(&mut self) {
            self.apply(false);
            if let Some(h) = self.power_req.take() {
                unsafe {
                    let _ = CloseHandle(h);
                }
            }
        }
    }
}

/// Prevents Windows from entering automatic idle sleep (including Modern Standby S0ix)
/// while Auto-Approve is ON, keeping the monitor free to turn off (never sets `ES_DISPLAY_REQUIRED`).
/// Spawns a lightweight dedicated OS thread lazily only on first `true` activation so
/// PowerRequest / `SetThreadExecutionState` stays bound to a single stable thread until disabled or dropped.
pub struct SystemSleepGuard {
    active: AtomicBool,
    #[cfg(all(windows, not(test)))]
    tx: Mutex<Option<std::sync::mpsc::Sender<(bool, Option<std::sync::mpsc::SyncSender<bool>>)>>>,
    #[cfg(not(all(windows, not(test))))]
    _unused: Mutex<()>,
}

impl Default for SystemSleepGuard {
    fn default() -> Self {
        Self::new()
    }
}

impl SystemSleepGuard {
    pub fn new() -> Self {
        Self {
            active: AtomicBool::new(false),
            #[cfg(all(windows, not(test)))]
            tx: Mutex::new(None),
            #[cfg(not(all(windows, not(test))))]
            _unused: Mutex::new(()),
        }
    }

    pub fn is_preventing_sleep(&self) -> bool {
        self.active.load(Ordering::Relaxed)
    }

    pub fn set_prevent_sleep(&self, prevent: bool) {
        #[cfg(not(all(windows, not(test))))]
        {
            self.active.store(prevent, Ordering::Relaxed);
        }

        #[cfg(all(windows, not(test)))]
        {
            let mut guard = self.tx.lock().unwrap_or_else(|e| e.into_inner());
            if !prevent && guard.is_none() {
                self.active.store(false, Ordering::Relaxed);
                return;
            }
            if guard.is_none() {
                let (tx, rx) =
                    std::sync::mpsc::channel::<(bool, Option<std::sync::mpsc::SyncSender<bool>>)>();
                if std::thread::Builder::new()
                    .name("jjdr-sleep-guard".to_string())
                    .spawn(move || {
                        let mut session = win_power::WinSleepSession::new();
                        while let Ok((keep_awake, ack)) = rx.recv() {
                            let applied = session.apply(keep_awake);
                            if let Some(reply) = ack {
                                let _ = reply.send(applied);
                            }
                        }
                        drop(session);
                    })
                    .is_ok()
                {
                    *guard = Some(tx);
                } else {
                    self.active.store(false, Ordering::Relaxed);
                    return;
                }
            }
            if let Some(ref sender) = *guard {
                let (ack_tx, ack_rx) = std::sync::mpsc::sync_channel::<bool>(1);
                if sender.send((prevent, Some(ack_tx))).is_ok() {
                    let applied = ack_rx
                        .recv_timeout(std::time::Duration::from_millis(250))
                        .unwrap_or(prevent);
                    self.active.store(applied, Ordering::Relaxed);
                } else {
                    self.active.store(false, Ordering::Relaxed);
                }
            }
        }
    }
}

impl Drop for SystemSleepGuard {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Relaxed);
        #[cfg(all(windows, not(test)))]
        {
            if let Ok(mut guard) = self.tx.lock() {
                if let Some(sender) = guard.take() {
                    let _ = sender.send((false, None));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_to_inactive_and_toggles_idempotently() {
        let guard = SystemSleepGuard::new();
        assert!(!guard.is_preventing_sleep());

        guard.set_prevent_sleep(false);
        assert!(!guard.is_preventing_sleep());

        guard.set_prevent_sleep(true);
        assert!(guard.is_preventing_sleep());

        guard.set_prevent_sleep(true);
        assert!(guard.is_preventing_sleep());

        guard.set_prevent_sleep(false);
        assert!(!guard.is_preventing_sleep());
    }
}
