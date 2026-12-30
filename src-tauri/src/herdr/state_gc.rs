use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::json;
use tokio::sync::Notify;

use super::client::HerdrClient;
use super::codex_screen::CodexScreenState;
use super::types::{Terminal, TerminalPreview};
use crate::gemini::state::GeminiStateEngine;

pub const FINISHED_TERMINAL_RETENTION_MS: u64 = 5 * 60 * 1000;
pub const FG_SYNC_INTERVAL_SECS: u64 = 8;
pub const BG_SYNC_INTERVAL_SECS: u64 = 30;
pub const BG_WAKE_MIN_COOLDOWN_MS: u64 = 3_000;
pub const PREVIEW_READ_LINES: u32 = 120;
pub const MAX_TRACKED_SYNTH_FINISHED: usize = 256;
pub const RECENT_LIVE_SYNC_GRACE_MS: u64 = 2_000;
pub const MAX_TRACKED_RECENT_LIVE: usize = 256;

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

/// Resolve a non-live terminal's `finished_ms` timestamp, preserving any previously observed
/// completion timestamp or synthesizing `now_ms` when `herdr-core` omits `finished_ms`.
pub fn resolve_non_live_finished_ms(
    incoming_finished_ms: Option<u64>,
    existing_finished_ms: Option<u64>,
    now_ms: u64,
) -> u64 {
    incoming_finished_ms.or(existing_finished_ms).unwrap_or(now_ms)
}

/// Returns true when a non-live terminal has exceeded `FINISHED_TERMINAL_RETENTION_MS` (5 min).
pub fn is_finished_terminal_expired(
    state: &str,
    finished_ms: Option<u64>,
    now_ms: u64,
) -> bool {
    state != "live"
        && finished_ms
            .map(|ms| now_ms.saturating_sub(ms) >= FINISHED_TERMINAL_RETENTION_MS)
            .unwrap_or(false)
}

/// Bounded tracker remembering synthesized completion timestamps for non-live terminals whose
/// `herdr-core` record omits `finished_ms`. Prevents expired terminals from resurrecting for
/// another 5 minutes when `terminal.rm` is throttled (cap 4/sync) or transiently fails.
#[derive(Default)]
pub struct FinishedTimestampTracker {
    entries: HashMap<String, u64>,
}

impl FinishedTimestampTracker {
    pub fn observe_non_live(
        &mut self,
        addr: &str,
        incoming_finished_ms: Option<u64>,
        existing_finished_ms: Option<u64>,
        now_ms: u64,
    ) -> u64 {
        if let Some(ms) = incoming_finished_ms {
            self.entries.remove(addr);
            return ms;
        }
        let resolved = existing_finished_ms
            .or_else(|| self.entries.get(addr).copied())
            .unwrap_or(now_ms);
        if !self.entries.contains_key(addr) && self.entries.len() >= MAX_TRACKED_SYNTH_FINISHED {
            if let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, &ts)| ts)
                .map(|(k, _)| k.clone())
            {
                self.entries.remove(&oldest_key);
            }
        }
        self.entries.insert(addr.to_string(), resolved);
        resolved
    }

    pub fn mark_live(&mut self, addr: &str) {
        self.entries.remove(addr);
    }

    pub fn retain_seen(&mut self, seen: &HashSet<String>) {
        self.entries.retain(|a, _| seen.contains(a));
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.entries.len()
    }
}

/// Bounded tracker recording local timestamps when `events.subscribe` reports a
/// terminal `created` or `restarted` as live, preventing an in-flight `terminal.list`
/// RPC started before creation from falsely demoting the newly-live terminal to `"finished"`.
#[derive(Default)]
pub struct RecentLiveTracker {
    entries: HashMap<String, u64>,
}

impl RecentLiveTracker {
    pub fn mark_live_event(&mut self, addr: &str, now_ms: u64) {
        if !self.entries.contains_key(addr) && self.entries.len() >= MAX_TRACKED_RECENT_LIVE {
            if let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, &ts)| ts)
                .map(|(k, _)| k.clone())
            {
                self.entries.remove(&oldest_key);
            }
        }
        self.entries.insert(addr.to_string(), now_ms);
    }

    pub fn is_protected(&self, addr: &str, created_ms: u64, sync_started_ms: u64) -> bool {
        if sync_started_ms == 0 {
            return false;
        }
        let cutoff = sync_started_ms.saturating_sub(RECENT_LIVE_SYNC_GRACE_MS);
        self.entries.get(addr).copied().unwrap_or(0) >= cutoff || created_ms >= cutoff
    }

    pub fn remove(&mut self, addr: &str) {
        self.entries.remove(addr);
    }

    pub fn retain_addresses(&mut self, keep: &HashSet<String>) {
        self.entries.retain(|a, _| keep.contains(a));
    }

    pub fn prune_older_than(&mut self, cutoff_ms: u64) {
        self.entries.retain(|_, ts| *ts >= cutoff_ms);
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.entries.len()
    }
}

/// Returns true when an incoming non-live entry from an in-flight `terminal.list` RPC
/// should be ignored because the terminal was just reported `"live"` via `events.subscribe`
/// (`created`/`restarted`) within `RECENT_LIVE_SYNC_GRACE_MS` of `sync_started_ms`.
pub fn should_ignore_stale_non_live_in_sync(
    addr: &str,
    incoming_state: &str,
    existing: Option<&Terminal>,
    sync_started_ms: u64,
    recent_live: Option<&RecentLiveTracker>,
) -> bool {
    if incoming_state == "live" {
        return false;
    }
    let Some(prev) = existing else {
        return false;
    };
    if prev.state != "live" {
        return false;
    }
    recent_live.is_some_and(|tr| tr.is_protected(addr, prev.created_ms, sync_started_ms))
}

/// Mark previously-live terminals absent from `live_set` as finished, then collect and evict
/// all expired finished terminals from primary sync maps (queuing up to 4 for `terminal.rm`).
/// Terminals created or restarted after `sync_started_ms - RECENT_LIVE_SYNC_GRACE_MS` are
/// preserved as `"live"` so an overlapping `terminal.list` snapshot never hides a fresh tab.
#[allow(clippy::too_many_arguments)]
pub fn evict_expired_from_sync_maps_with_grace(
    map: &mut HashMap<String, Terminal>,
    dirty: &mut HashSet<String>,
    engine: &mut GeminiStateEngine,
    live_set: &HashSet<String>,
    herdr_rm_addrs: &mut Vec<String>,
    now: u64,
    sync_started_ms: u64,
    recent_live: Option<&RecentLiveTracker>,
) -> Vec<String> {
    for (addr, prev) in map.iter_mut() {
        if prev.state == "live" && !live_set.contains(addr) {
            let protected = match recent_live {
                Some(tr) => tr.is_protected(addr, prev.created_ms, sync_started_ms),
                None => {
                    sync_started_ms > 0
                        && prev.created_ms >= sync_started_ms.saturating_sub(RECENT_LIVE_SYNC_GRACE_MS)
                }
            };
            if protected {
                continue;
            }
            prev.state = "finished".to_string();
            if prev.finished_ms.is_none() {
                prev.finished_ms = Some(now);
            }
            dirty.insert(addr.clone());
        }
    }
    let expired: Vec<String> = map
        .iter()
        .filter(|(_, t)| is_finished_terminal_expired(&t.state, t.finished_ms, now))
        .map(|(a, _)| a.clone())
        .collect();
    for addr in &expired {
        map.remove(addr);
        dirty.remove(addr);
        engine.remove_terminal(addr);
        if herdr_rm_addrs.len() < 4 {
            herdr_rm_addrs.push(addr.clone());
        }
    }
    expired
}

/// Backward-compatible wrapper without sync-start grace protection.
#[allow(clippy::too_many_arguments)]
pub fn evict_expired_from_sync_maps(
    map: &mut HashMap<String, Terminal>,
    dirty: &mut HashSet<String>,
    engine: &mut GeminiStateEngine,
    live_set: &HashSet<String>,
    herdr_rm_addrs: &mut Vec<String>,
    now: u64,
) -> Vec<String> {
    evict_expired_from_sync_maps_with_grace(
        map,
        dirty,
        engine,
        live_set,
        herdr_rm_addrs,
        now,
        0,
        None,
    )
}

/// Resolve a non-live terminal's `finished_ms` via `tracker` and evict it immediately if expired.
/// Returns `true` if expired (caller should skip re-insertion).
#[allow(clippy::too_many_arguments)]
pub fn handle_incoming_non_live(
    t: &mut Terminal,
    addr: &str,
    map: &mut HashMap<String, Terminal>,
    dirty: &mut HashSet<String>,
    engine: &mut GeminiStateEngine,
    tracker: Option<&mut FinishedTimestampTracker>,
    herdr_rm_addrs: &mut Vec<String>,
    already_evicted: &mut Vec<String>,
    now: u64,
) -> bool {
    let prev_fin = map.get(addr).and_then(|p| p.finished_ms);
    let fin_ms = match tracker {
        Some(tr) => tr.observe_non_live(addr, t.finished_ms, prev_fin, now),
        None => resolve_non_live_finished_ms(t.finished_ms, prev_fin, now),
    };
    t.finished_ms = Some(fin_ms);
    if !is_finished_terminal_expired(&t.state, t.finished_ms, now) {
        return false;
    }
    if herdr_rm_addrs.len() < 4 {
        herdr_rm_addrs.push(addr.to_string());
    }
    if map.remove(addr).is_some() {
        dirty.remove(addr);
        engine.remove_terminal(addr);
        already_evicted.push(addr.to_string());
    }
    true
}

/// Reclaim expired `keep: true` finished terminals from `herdr-core` with a strict per-call timeout.
pub async fn reap_expired_herdr_terminals(client: &HerdrClient, addrs: Vec<String>) {
    for addr in addrs {
        let _ = tokio::time::timeout(
            Duration::from_millis(800),
            client.call("terminal.rm", json!({ "terminal": addr })),
        )
        .await;
    }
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

    #[test]
    fn resolves_missing_finished_ms_and_detects_expired_non_live_terminals() {
        let now = 10_000_000u64;
        assert_eq!(resolve_non_live_finished_ms(Some(500), Some(100), now), 500);
        assert_eq!(resolve_non_live_finished_ms(None, Some(100), now), 100);
        assert_eq!(resolve_non_live_finished_ms(None, None, now), now);

        assert!(!is_finished_terminal_expired("live", Some(0), now));
        assert!(!is_finished_terminal_expired(
            "finished",
            Some(now - FINISHED_TERMINAL_RETENTION_MS + 1),
            now
        ));
        assert!(is_finished_terminal_expired(
            "finished",
            Some(now - FINISHED_TERMINAL_RETENTION_MS),
            now
        ));
        assert!(!is_finished_terminal_expired("finished", None, now));
    }

    #[test]
    fn finished_timestamp_tracker_prevents_resurrection_and_enforces_cap() {
        let mut tracker = FinishedTimestampTracker::default();
        let t0 = 1_000_000u64;

        // First observation without finished_ms synthesizes t0
        let first = tracker.observe_non_live("term-ghost", None, None, t0);
        assert_eq!(first, t0);

        // After 5m, terminal was removed from primary map (existing=None) while terminal.rm
        // is still pending; next sync MUST remember t0 instead of re-synthesizing now.
        let t_expired = t0 + FINISHED_TERMINAL_RETENTION_MS + 8_000;
        let second = tracker.observe_non_live("term-ghost", None, None, t_expired);
        assert_eq!(second, t0);
        assert!(is_finished_terminal_expired("finished", Some(second), t_expired));

        // Once herdr-core drops the terminal from terminal.list, retain_seen frees memory
        tracker.retain_seen(&HashSet::new());
        assert_eq!(tracker.len(), 0);

        // Enforces MAX_TRACKED_SYNTH_FINISHED bounded cap
        for i in 0..(MAX_TRACKED_SYNTH_FINISHED + 32) {
            tracker.observe_non_live(&format!("term-{}", i), None, None, t0 + i as u64);
        }
        assert_eq!(tracker.len(), MAX_TRACKED_SYNTH_FINISHED);
        // Oldest entries (0..32) were evicted while newest remain
        assert_eq!(
            tracker.observe_non_live(&format!("term-{}", MAX_TRACKED_SYNTH_FINISHED + 31), None, None, t0 + 999_999),
            t0 + (MAX_TRACKED_SYNTH_FINISHED + 31) as u64
        );
    }

    #[test]
    fn recent_live_tracker_protects_newly_created_or_restarted_terminals_from_stale_sync_and_enforces_cap() {
        let mut tracker = RecentLiveTracker::default();
        let sync_started_ms = 5_000_000u64;
        let now = sync_started_ms + 40;

        // Freshly created during in-flight terminal.list (created_ms >= sync_started_ms)
        tracker.mark_live_event("t-fresh", sync_started_ms + 15);
        // Restarted terminal with old created_ms but recent live event
        tracker.mark_live_event("t-restarted", sync_started_ms - 500);

        let mut map = HashMap::new();
        map.insert(
            "t-fresh".into(),
            Terminal {
                address: "t-fresh".into(),
                state: "live".into(),
                created_ms: sync_started_ms + 10,
                ..Default::default()
            },
        );
        map.insert(
            "t-restarted".into(),
            Terminal {
                address: "t-restarted".into(),
                state: "live".into(),
                created_ms: sync_started_ms - 600_000,
                ..Default::default()
            },
        );
        map.insert(
            "t-stale-dead".into(),
            Terminal {
                address: "t-stale-dead".into(),
                state: "live".into(),
                created_ms: sync_started_ms - 60_000,
                ..Default::default()
            },
        );

        let mut dirty = HashSet::new();
        let mut engine = GeminiStateEngine::new();
        let live_set = HashSet::new();
        let mut herdr_rm = Vec::new();

        let expired = evict_expired_from_sync_maps_with_grace(
            &mut map,
            &mut dirty,
            &mut engine,
            &live_set,
            &mut herdr_rm,
            now,
            sync_started_ms,
            Some(&tracker),
        );
        assert!(expired.is_empty());
        assert_eq!(map.get("t-fresh").unwrap().state, "live");
        assert_eq!(map.get("t-restarted").unwrap().state, "live");
        assert_eq!(map.get("t-stale-dead").unwrap().state, "finished");
        assert!(dirty.contains("t-stale-dead"));
        assert!(!dirty.contains("t-fresh"));
        assert!(!dirty.contains("t-restarted"));

        // Once next sync runs after the grace window, missing terminals demote cleanly
        let next_sync_ms = sync_started_ms + RECENT_LIVE_SYNC_GRACE_MS + 6_000;
        let _ = evict_expired_from_sync_maps_with_grace(
            &mut map,
            &mut dirty,
            &mut engine,
            &live_set,
            &mut herdr_rm,
            next_sync_ms + 10,
            next_sync_ms,
            Some(&tracker),
        );
        assert_eq!(map.get("t-fresh").unwrap().state, "finished");
        assert_eq!(map.get("t-restarted").unwrap().state, "finished");

        // Enforce MAX_TRACKED_RECENT_LIVE bounded cap
        let mut capped = RecentLiveTracker::default();
        for i in 0..(MAX_TRACKED_RECENT_LIVE + 20) {
            capped.mark_live_event(&format!("t-cap-{}", i), 10_000 + i as u64);
        }
        assert_eq!(capped.len(), MAX_TRACKED_RECENT_LIVE);
    }

    #[test]
    fn stale_non_live_in_sync_is_ignored_when_recently_restarted() {
        let mut tracker = RecentLiveTracker::default();
        let sync_started_ms = 5_000_000u64;
        tracker.mark_live_event("t-restarted", sync_started_ms - 500);

        let live_prev = Terminal {
            address: "t-restarted".into(),
            state: "live".into(),
            created_ms: sync_started_ms - 600_000,
            ..Default::default()
        };
        let finished_prev = Terminal {
            address: "t-restarted".into(),
            state: "finished".into(),
            created_ms: sync_started_ms - 600_000,
            ..Default::default()
        };

        // Within grace window: stale "finished" from in-flight terminal.list must be ignored
        assert!(should_ignore_stale_non_live_in_sync(
            "t-restarted",
            "finished",
            Some(&live_prev),
            sync_started_ms,
            Some(&tracker),
        ));
        // Incoming "live" or already-finished existing entry is never ignored
        assert!(!should_ignore_stale_non_live_in_sync(
            "t-restarted",
            "live",
            Some(&live_prev),
            sync_started_ms,
            Some(&tracker),
        ));
        assert!(!should_ignore_stale_non_live_in_sync(
            "t-restarted",
            "finished",
            Some(&finished_prev),
            sync_started_ms,
            Some(&tracker),
        ));
        // After grace window expires: non-live update is accepted normally
        assert!(!should_ignore_stale_non_live_in_sync(
            "t-restarted",
            "finished",
            Some(&live_prev),
            sync_started_ms + RECENT_LIVE_SYNC_GRACE_MS + 1_000,
            Some(&tracker),
        ));
    }
}
