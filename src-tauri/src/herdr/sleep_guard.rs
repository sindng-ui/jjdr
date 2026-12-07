use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

#[cfg(all(windows, not(test)))]
const ES_CONTINUOUS: u32 = 0x8000_0000;
#[cfg(all(windows, not(test)))]
const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;

#[cfg(all(windows, not(test)))]
#[link(name = "kernel32")]
extern "system" {
    fn SetThreadExecutionState(es_flags: u32) -> u32;
}

/// Prevents Windows from entering automatic idle sleep while Auto-Approve is ON,
/// keeping the monitor free to turn off (`ES_SYSTEM_REQUIRED` without `ES_DISPLAY_REQUIRED`).
/// Spawns a lightweight dedicated OS thread lazily only on first `true` activation so
/// `SetThreadExecutionState` remains bound to a single stable thread until disabled or dropped.
pub struct SystemSleepGuard {
    active: AtomicBool,
    #[cfg(all(windows, not(test)))]
    tx: Mutex<Option<std::sync::mpsc::Sender<bool>>>,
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
        self.active.store(prevent, Ordering::Relaxed);

        #[cfg(all(windows, not(test)))]
        {
            let mut guard = self.tx.lock().unwrap_or_else(|e| e.into_inner());
            if !prevent && guard.is_none() {
                return;
            }
            if guard.is_none() {
                let (tx, rx) = std::sync::mpsc::channel::<bool>();
                if std::thread::Builder::new()
                    .name("jjdr-sleep-guard".to_string())
                    .spawn(move || {
                        while let Ok(keep_awake) = rx.recv() {
                            let flags = if keep_awake {
                                ES_CONTINUOUS | ES_SYSTEM_REQUIRED
                            } else {
                                ES_CONTINUOUS
                            };
                            unsafe {
                                let _ = SetThreadExecutionState(flags);
                            }
                        }
                        unsafe {
                            let _ = SetThreadExecutionState(ES_CONTINUOUS);
                        }
                    })
                    .is_ok()
                {
                    *guard = Some(tx);
                }
            }
            if let Some(ref sender) = *guard {
                let _ = sender.send(prevent);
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
                    let _ = sender.send(false);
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
