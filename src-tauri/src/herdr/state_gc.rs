use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};

use tokio::sync::Notify;

use super::codex_screen::CodexScreenState;
use super::types::{Terminal, TerminalPreview};
use crate::gemini::state::GeminiStateEngine;

pub const FINISHED_TERMINAL_RETENTION_MS: u64 = 5 * 60 * 1000;
pub const FG_SYNC_INTERVAL_SECS: u64 = 8;
pub const BG_SYNC_INTERVAL_SECS: u64 = 30;
pub const BG_WAKE_MIN_COOLDOWN_MS: u64 = 3_000;
pub const PREVIEW_READ_LINES: u32 = 120;

/// Returns true only when BG power-save is enabled and enough time has elapsed since
/// the previous sync, preventing Alt-Tab rapid focus bounces from hammering `terminal.list`.
pub fn should_sync_on_bg_wake(
    bg_power_save_enabled: bool,
    last_sync_ms: u64,
    now_ms: u64,
) -> bool {
    bg_power_save_enabled && now_ms.saturating_sub(last_sync_ms) >= BG_WAKE_MIN_COOLDOWN_MS
}

/// Coordinates foreground/background polling cadence with instant wakeup on focus restore.
pub struct BgWakeController {
    in_background: AtomicBool,
    wake_notify: Notify,
}

impl Default for BgWakeController {
    fn default() -> Self {
        Self::new()
    }
}

impl BgWakeController {
    pub fn new() -> Self {
        Self {
            in_background: AtomicBool::new(false),
            wake_notify: Notify::new(),
        }
    }

    pub fn set_in_background(&self, in_bg: bool) {
        let prev = self.in_background.swap(in_bg, Ordering::Relaxed);
        if prev && !in_bg {
            self.wake_notify.notify_one();
        }
    }

    pub fn is_in_background(&self) -> bool {
        self.in_background.load(Ordering::Relaxed)
    }

    pub fn sync_interval_secs(&self) -> u64 {
        if self.is_in_background() {
            BG_SYNC_INTERVAL_SECS
        } else {
            FG_SYNC_INTERVAL_SECS
        }
    }

    pub fn wake_notifier(&self) -> &Notify {
        &self.wake_notify
    }
}

/// Returns true when the raw screen signature `(len, fnv1a_64)` matches the previous snapshot
/// and screen parsing (`apply_gemini_screen_fallback` + preview extraction) can be skipped.
pub fn should_skip_unchanged_screen(
    prev_sig: Option<(usize, u64)>,
    current_sig: (usize, u64),
) -> bool {
    prev_sig == Some(current_sig)
}

/// Fast non-cryptographic 64-bit FNV-1a hash for skipping unchanged raw screen payloads.
pub fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Evicts terminals that remained in `finished` state past `FINISHED_TERMINAL_RETENTION_MS`,
/// cleaning matching previews, Gemini state, Codex screen overrides, dirty marks, and recording `removed_terminals`.
#[allow(clippy::too_many_arguments)]
pub fn evict_expired_finished_in_maps(
    map: &mut HashMap<String, Terminal>,
    previews: &mut HashMap<String, TerminalPreview>,
    engine: &mut GeminiStateEngine,
    codex: &mut CodexScreenState,
    dirty: &mut HashSet<String>,
    removed: &mut HashSet<String>,
    now: u64,
) -> usize {
    let expired_addrs: Vec<String> = map
        .iter()
        .filter(|(_, t)| {
            t.state != "live"
                && t.finished_ms
                    .map(|fms| now.saturating_sub(fms) >= FINISHED_TERMINAL_RETENTION_MS)
                    .unwrap_or(false)
        })
        .map(|(addr, _)| addr.clone())
        .collect();
    let count = expired_addrs.len();
    for addr in &expired_addrs {
        map.remove(addr);
        previews.remove(addr);
        engine.remove_terminal(addr);
        codex.remove_terminal(addr);
        dirty.remove(addr);
        removed.insert(addr.clone());
    }
    count
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Duration;

    #[test]
    fn fnv1a_hash_is_deterministic_and_sensitive_to_edits() {
        let a = fnv1a_64(b"hello world");
        let b = fnv1a_64(b"hello world");
        let c = fnv1a_64(b"hello worle");
        assert_eq!(a, b);
        assert_ne!(a, c);
    }

    #[test]
    fn skips_unchanged_screen_signatures() {
        let raw = b"same terminal buffer\n";
        let sig = (raw.len(), fnv1a_64(raw));
        assert!(!should_skip_unchanged_screen(None, sig));
        assert!(should_skip_unchanged_screen(Some(sig), sig));

        let changed = b"different buffer\n";
        let sig2 = (changed.len(), fnv1a_64(changed));
        assert!(!should_skip_unchanged_screen(Some(sig), sig2));
    }

    #[test]
    fn evicts_finished_terminals_only_after_retention_window() {
        let now = 10_000_000;
        let mut terms = HashMap::new();
        let mut prevs = HashMap::new();
        let mut engine = GeminiStateEngine::new();
        let mut codex = CodexScreenState::default();
        let mut dirty = HashSet::new();
        let mut removed = HashSet::new();

        codex.apply_screen(
            "expired-fin",
            "Would you like to run the following command?\nYes, proceed (y)",
            now - FINISHED_TERMINAL_RETENTION_MS,
        );

        terms.insert(
            "live-1".into(),
            Terminal {
                address: "live-1".into(),
                state: "live".into(),
                ..Default::default()
            },
        );
        terms.insert(
            "recent-fin".into(),
            Terminal {
                address: "recent-fin".into(),
                state: "finished".into(),
                finished_ms: Some(now - 60_000),
                ..Default::default()
            },
        );
        terms.insert(
            "expired-fin".into(),
            Terminal {
                address: "expired-fin".into(),
                state: "finished".into(),
                finished_ms: Some(now - FINISHED_TERMINAL_RETENTION_MS),
                ..Default::default()
            },
        );
        prevs.insert(
            "expired-fin".into(),
            TerminalPreview {
                address: "expired-fin".into(),
                lines: vec!["old".into()],
                updated_ms: now - FINISHED_TERMINAL_RETENTION_MS,
            },
        );
        dirty.insert("expired-fin".into());

        let evicted = evict_expired_finished_in_maps(
            &mut terms,
            &mut prevs,
            &mut engine,
            &mut codex,
            &mut dirty,
            &mut removed,
            now,
        );

        assert_eq!(evicted, 1);
        assert!(terms.contains_key("live-1"));
        assert!(terms.contains_key("recent-fin"));
        assert!(!terms.contains_key("expired-fin"));
        assert!(!prevs.contains_key("expired-fin"));
        assert!(removed.contains("expired-fin"));
        assert!(!dirty.contains("expired-fin"));
        // Verify CodexScreenState override was also evicted for expired-fin
        let mut probe = Terminal {
            address: "expired-fin".into(),
            state: "live".into(),
            ..Default::default()
        };
        codex.overlay_terminal(&mut probe);
        assert!(probe.status.is_none());
    }

    #[tokio::test]
    async fn background_controller_scales_intervals_and_wakes_immediately_on_focus() {
        let bg = Arc::new(BgWakeController::new());
        assert!(!bg.is_in_background());
        assert_eq!(bg.sync_interval_secs(), FG_SYNC_INTERVAL_SECS);
        assert!(BG_SYNC_INTERVAL_SECS >= FG_SYNC_INTERVAL_SECS * 3);

        bg.set_in_background(true);
        assert!(bg.is_in_background());
        assert_eq!(bg.sync_interval_secs(), BG_SYNC_INTERVAL_SECS);

        let bg_wait = bg.clone();
        let wait_task = tokio::spawn(async move {
            bg_wait.wake_notifier().notified().await;
        });
        tokio::task::yield_now().await;

        bg.set_in_background(false);
        assert!(!bg.is_in_background());
        assert_eq!(bg.sync_interval_secs(), FG_SYNC_INTERVAL_SECS);
        tokio::time::timeout(Duration::from_millis(200), wait_task)
            .await
            .expect("wake notifier timed out")
            .expect("wait task panicked");
    }

    #[test]
    fn bg_wake_sync_respects_power_save_flag_and_min_cooldown() {
        let base = 1_000_000;
        assert!(!should_sync_on_bg_wake(false, base, base + 60_000));
        assert!(!should_sync_on_bg_wake(true, base, base + BG_WAKE_MIN_COOLDOWN_MS - 1));
        assert!(should_sync_on_bg_wake(true, base, base + BG_WAKE_MIN_COOLDOWN_MS));
        assert!(should_sync_on_bg_wake(true, 0, base));
    }
}
