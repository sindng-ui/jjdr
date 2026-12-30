use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tokio::sync::{mpsc, watch, Notify, RwLock};

use super::auto_approve::{
    is_auto_review_terminal, is_terminal_codex_daybreak_blocked,
    is_terminal_permission_approval_pending_for_scope, AutoApproveScope, AutoApproveState,
    AutoApproveStatus,
};
use super::client::HerdrClient;
use super::codex_screen::{analyze_codex_screen_clean, is_codex_terminal, CodexScreenState};
use super::event_envelope::{
    extract_created_or_full_terminal, extract_event_address, extract_event_kind,
    is_braille_spinner_only_title_change, is_same_status, parse_terminal_lifecycle_state,
    should_suppress_incremental_noop, unwrap_herdr_event,
};
use super::preview::spawn_preview_worker;
pub use super::state_gc::{
    evict_expired_finished_in_maps, evict_expired_from_sync_maps,
    evict_expired_from_sync_maps_with_grace, is_finished_terminal_expired,
    reap_expired_herdr_terminals, resolve_non_live_finished_ms, should_sync_on_bg_wake,
    BgWakeController, FinishedTimestampTracker, RecentLiveTracker, BG_SYNC_INTERVAL_SECS,
    BG_WAKE_MIN_COOLDOWN_MS, FINISHED_TERMINAL_RETENTION_MS, FG_SYNC_INTERVAL_SECS,
    RECENT_LIVE_SYNC_GRACE_MS,
};
use super::state_gc::{handle_incoming_non_live, should_ignore_stale_non_live_in_sync};
#[cfg(not(test))]
pub use super::supervisor::spawn_herdr_supervisor;
use super::types::{StateBatchPayload, Status, Terminal, TerminalPreview};
use crate::gemini::fingerprint::{
    compute_raw_activity_hash_clean, compute_stable_screen_fingerprint_clean,
};
use crate::gemini::screen::analyze_gemini_screen_detailed_clean;
use crate::gemini::state::{GeminiStateEngine, HOOK_AUTHORITY_WINDOW_MS};
use crate::gemini::title::parse_gemini_title;
use crate::gemini::{is_gemini_terminal, GeminiSessionDiagnostic, GeminiStatusSource};
use crate::store::projects::PersistenceStore;

pub const STATE_BATCH_EVENT: &str = "jjdr:state-batch";
pub const DOC_CHANGED_EVENT: &str = "jjdr:doc-changed";

pub struct TerminalStateHub {
    pub terminals: RwLock<HashMap<String, Terminal>>,
    pub previews: RwLock<HashMap<String, TerminalPreview>>,
    gemini_state: RwLock<GeminiStateEngine>,
    codex_state: RwLock<CodexScreenState>,
    pub seq: RwLock<u64>,
    pub(super) dirty_terminals: RwLock<HashSet<String>>,
    pub(super) removed_terminals: RwLock<HashSet<String>>,
    pub(super) dirty_previews: RwLock<HashSet<String>>,
    pub(super) full_sync_pending: RwLock<bool>,
    urgent_preview_tx: mpsc::UnboundedSender<String>,
    normal_preview_tx: mpsc::UnboundedSender<String>,
    pending_urgent_previews: Arc<std::sync::Mutex<HashSet<String>>>,
    pending_normal_previews: std::sync::Mutex<HashSet<String>>,
    pending_delayed_previews: Arc<std::sync::Mutex<HashSet<String>>>,
    force_recheck_previews: std::sync::Mutex<HashSet<String>>,
    finished_ts_tracker: std::sync::Mutex<FinishedTimestampTracker>,
    recent_live_tracker: std::sync::Mutex<RecentLiveTracker>,
    sync_terminals_lock: tokio::sync::Mutex<()>,
    sync_cycle_counter: AtomicU64,
    preview_rxs: tokio::sync::Mutex<
        Option<(
            mpsc::UnboundedReceiver<String>,
            mpsc::UnboundedReceiver<String>,
        )>,
    >,
    pub(super) dirty_notify: Notify,
    pub(super) auto_approve_notify: Notify,
    pub(super) reconnect_notify: Notify,
    reconnect_seq_tx: watch::Sender<u64>,
    pub(super) bg_wake: BgWakeController,
    pub auto_approve: AutoApproveState,
}

impl TerminalStateHub {
    pub fn new() -> Arc<Self> {
        let (urgent_preview_tx, urgent_preview_rx) = mpsc::unbounded_channel::<String>();
        let (normal_preview_tx, normal_preview_rx) = mpsc::unbounded_channel::<String>();
        let (reconnect_seq_tx, _rx) = watch::channel(0u64);
        Arc::new(Self {
            terminals: RwLock::new(HashMap::new()),
            previews: RwLock::new(HashMap::new()),
            gemini_state: RwLock::new(GeminiStateEngine::new()),
            codex_state: RwLock::new(CodexScreenState::default()),
            seq: RwLock::new(0),
            dirty_terminals: RwLock::new(HashSet::new()),
            removed_terminals: RwLock::new(HashSet::new()),
            dirty_previews: RwLock::new(HashSet::new()),
            full_sync_pending: RwLock::new(true),
            urgent_preview_tx,
            normal_preview_tx,
            pending_urgent_previews: Arc::new(std::sync::Mutex::new(HashSet::new())),
            pending_normal_previews: std::sync::Mutex::new(HashSet::new()),
            pending_delayed_previews: Arc::new(std::sync::Mutex::new(HashSet::new())),
            force_recheck_previews: std::sync::Mutex::new(HashSet::new()),
            finished_ts_tracker: std::sync::Mutex::new(FinishedTimestampTracker::default()),
            recent_live_tracker: std::sync::Mutex::new(RecentLiveTracker::default()),
            sync_terminals_lock: tokio::sync::Mutex::new(()),
            sync_cycle_counter: AtomicU64::new(0),
            preview_rxs: tokio::sync::Mutex::new(Some((urgent_preview_rx, normal_preview_rx))),
            dirty_notify: Notify::new(),
            auto_approve_notify: Notify::new(),
            reconnect_notify: Notify::new(),
            reconnect_seq_tx,
            bg_wake: BgWakeController::new(),
            auto_approve: AutoApproveState::new(),
        })
    }

    pub fn set_auto_approve_enabled(&self, enabled: bool) -> AutoApproveStatus {
        let st = self.auto_approve.set_enabled(enabled);
        if enabled { self.auto_approve_notify.notify_one(); self.notify_dirty(); }
        st
    }

    pub fn set_codex_daybreak_auto_continue(&self, enabled: bool) -> AutoApproveStatus {
        let st = self.auto_approve.set_codex_daybreak_auto_continue(enabled);
        if enabled { self.auto_approve_notify.notify_one(); self.notify_dirty(); }
        st
    }

    pub fn set_auto_approve_scope(&self, scope: AutoApproveScope) -> AutoApproveStatus {
        let st = self.auto_approve.set_scope(scope);
        if st.enabled { self.auto_approve_notify.notify_one(); self.notify_dirty(); }
        st
    }

    pub fn set_auto_review_keep_awake(&self, active: bool) { self.auto_approve.set_review_keep_awake(active); }
    pub fn release_auto_approve_on_exit(&self) { self.auto_approve.release_on_exit(); }
    pub fn auto_approve_status(&self) -> AutoApproveStatus { self.auto_approve.status() }
    pub fn is_auto_approve_enabled(&self) -> bool { self.auto_approve.is_enabled() }
    pub fn is_any_auto_approve_enabled(&self) -> bool { self.auto_approve.is_any_automation_enabled() }

    pub async fn has_pending_auto_approve_candidates(&self) -> bool {
        let perm_on = self.auto_approve.is_enabled();
        let daybreak_on = self.auto_approve.is_codex_daybreak_auto_continue_enabled();
        if !perm_on && !daybreak_on { return false; }
        let scope = self.auto_approve.scope();
        let map = self.terminals.read().await;
        map.values().any(|t| {
            (perm_on && is_terminal_permission_approval_pending_for_scope(t, scope))
                || (daybreak_on && is_terminal_codex_daybreak_blocked(t))
        })
    }

    pub fn mark_preview_force_recheck(&self, addr: &str) {
        if let Ok(mut guard) = self.force_recheck_previews.lock() { guard.insert(addr.to_string()); }
    }

    pub fn take_preview_force_recheck(&self, addr: &str) -> bool {
        self.force_recheck_previews.lock().map(|mut g| g.remove(addr)).unwrap_or(false)
    }

    pub fn set_main_in_background(&self, in_bg: bool) { self.bg_wake.set_in_background(in_bg); }
    pub fn is_main_in_background(&self) -> bool { self.bg_wake.is_in_background() }

    pub async fn apply_codex_screen_fallback_clean(&self, addr: &str, clean_text: &str) {
        let now = now_ms();
        let is_eligible = {
            let map = self.terminals.read().await;
            map.get(addr).map(|t| t.state == "live" && is_codex_terminal(t)).unwrap_or(false)
        };
        if !is_eligible || self.codex_state.read().await.is_suppressed(addr, now) { return; }
        let analysis = analyze_codex_screen_clean(clean_text);
        let changed = {
            let mut map = self.terminals.write().await;
            let Some(term) = map.get_mut(addr) else { return; };
            if term.state != "live" || !is_codex_terminal(term) { return; }
            let mut codex = self.codex_state.write().await;
            let did_change = codex.apply_analysis(addr, analysis, now);
            if did_change { codex.overlay_terminal(term); }
            did_change
        };
        if changed {
            self.dirty_terminals.write().await.insert(addr.to_string());
            self.notify_dirty();
        }
    }

    pub async fn notify_codex_user_input(&self, addr: &str) {
        let now = now_ms();
        let dirty = {
            let mut map = self.terminals.write().await;
            let is_codex = map.get(addr).map(is_codex_terminal).unwrap_or(false);
            let mut codex = self.codex_state.write().await;
            if !is_codex && !codex.has_override(addr) {
                return;
            }
            let cleared = codex.clear_on_user_input(addr, now);
            let mut released_blocked = false;
            if let Some(term) = map.get_mut(addr) {
                if term.state == "live"
                    && term
                        .status
                        .as_ref()
                        .map(|s| s.state.eq_ignore_ascii_case("blocked"))
                        .unwrap_or(false)
                {
                    term.status = Some(Status {
                        state: "working".to_string(),
                        app: Some("codex".to_string()),
                        kind: None,
                        msg: None,
                        progress: None,
                        title: None,
                    });
                    term.status_ms = Some(now);
                    released_blocked = true;
                }
            }
            cleared || released_blocked
        };
        if dirty {
            self.dirty_terminals.write().await.insert(addr.to_string());
            self.notify_dirty();
        }
    }

    pub fn notify_dirty(&self) {
        self.dirty_notify.notify_one();
        if self.auto_approve.is_any_automation_enabled() {
            self.auto_approve_notify.notify_one();
        }
    }

    pub async fn get_terminal_and_preview(
        &self,
        addr: &str,
    ) -> (Option<Terminal>, Option<TerminalPreview>) {
        let term = self.terminals.read().await.get(addr).cloned();
        let preview = self.previews.read().await.get(addr).cloned();
        (term, preview)
    }

    pub fn request_reconnect(&self) {
        self.reconnect_notify.notify_one();
    }

    pub fn subscribe_reconnect_seq(&self) -> watch::Receiver<u64> {
        self.reconnect_seq_tx.subscribe()
    }

    #[cfg_attr(test, allow(dead_code))]
    pub(super) fn mark_reconnect_attempt(&self) {
        self.reconnect_seq_tx.send_modify(|v| *v = v.wrapping_add(1));
    }

    /// Apply a Gemini CLI lifecycle event (Layer 1 UDP hook or Layer 2 screen fallback)
    /// onto the matching live terminal in `TerminalStateHub`.
    #[allow(clippy::too_many_arguments)]
    pub async fn apply_gemini_event(
        &self,
        terminal_id: &str,
        jjdr_addr: &str,
        cwd: &str,
        status: Status,
        bump_turn: bool,
        ts: u64,
        source: GeminiStatusSource,
        event_name: &str,
    ) -> Option<String> {
        let outcome = {
            let mut map = self.terminals.write().await;
            let mut engine = self.gemini_state.write().await;
            engine.apply_hook_event(
                &mut map, terminal_id, jjdr_addr, cwd, status, bump_turn, ts, source, event_name,
            )?
        };
        let addr = outcome.address;
        if outcome.mutated_terminal {
            self.dirty_terminals.write().await.insert(addr.clone());
            self.notify_dirty();
        }
        if let Some(delay_ms) = outcome.verify_done_after_ms {
            self.mark_preview_force_recheck(&addr);
            self.request_preview_urgent(addr.clone());
            self.schedule_delayed_preview(addr.clone(), delay_ms);
        } else if outcome.should_preview {
            self.request_preview_urgent(addr.clone());
            self.schedule_delayed_preview(addr.clone(), 700);
        }
        Some(addr)
    }

    /// Immediately release a Gemini `blocked` state into `working` when the user sends
    /// Approve (Enter) via card action or interactive terminal input.
    async fn mark_dirty_if(&self, addr: &str, changed: bool) {
        if changed {
            self.dirty_terminals.write().await.insert(addr.to_string());
            self.notify_dirty();
        }
    }

    pub async fn notify_gemini_user_approved(&self, addr: &str) {
        let changed = {
            let (mut map, mut engine) = (self.terminals.write().await, self.gemini_state.write().await);
            engine.apply_user_approval(&mut map, addr, now_ms())
        };
        self.mark_dirty_if(addr, changed).await;
    }

    /// Immediately release a Gemini `working`/`blocked` state into `idle` on user interrupt (`Ctrl+C`/Stop)
    /// or standalone `Esc` rejection, without bumping `turn` (prevents false Ready cards).
    pub async fn notify_gemini_user_interrupted(&self, addr: &str, only_if_blocked: bool) {
        let changed = {
            let (mut map, mut engine) = (self.terminals.write().await, self.gemini_state.write().await);
            engine.apply_user_interrupt(&mut map, addr, now_ms(), only_if_blocked)
        };
        self.mark_dirty_if(addr, changed).await;
    }

    /// Immediately transition a Gemini `done` / `error` / non-working session to `idle`
    /// when the user stamps CLEARED in Zen Mode, and lock its screen hash against re-opening.
    pub async fn notify_gemini_user_acked(&self, addr: &str) {
        let changed = {
            let (mut map, mut engine) = (self.terminals.write().await, self.gemini_state.write().await);
            engine.apply_user_ack(&mut map, addr, now_ms())
        };
        self.mark_dirty_if(addr, changed).await;
    }

    /// Record that the user explicitly submitted a non-empty prompt inside jjdr,
    /// lifting any post-ack re-anchor cooldown for genuine new work detection.
    pub async fn notify_gemini_user_prompt_submitted(&self, addr: &str) {
        let ts = now_ms();
        let matched = {
            let map = self.terminals.read().await;
            let mut engine = self.gemini_state.write().await;
            engine.apply_user_prompt_submitted(&map, addr, ts)
        };
        if matched {
            self.mark_preview_force_recheck(addr);
            self.schedule_delayed_preview(addr.to_string(), 1500);
        }
    }

    /// Return diagnostic status entries for all live Gemini terminals.
    pub async fn gemini_session_diagnostics(&self) -> Vec<GeminiSessionDiagnostic> {
        let map = self.terminals.read().await;
        let engine = self.gemini_state.read().await;
        engine.diagnostics_for_terminals(&map)
    }

    /// Lock-friendly Layer-2 fallback invoked from `preview.rs` with pre-stripped clean text.
    /// Runs ANSI fingerprinting and screen analysis outside `terminals.write()`.
    pub async fn apply_gemini_screen_fallback_clean(&self, addr: &str, clean_text: &str) {
        let prev_state = {
            let map = self.terminals.read().await;
            match map.get(addr) {
                Some(t) if t.state == "live" => {
                    if is_gemini_terminal(t) || self.gemini_state.read().await.is_tracked_gemini(t)
                    {
                        t.status.as_ref().map(|s| s.state.clone())
                    } else {
                        return;
                    }
                }
                _ => return,
            }
        };
        let tail_hash = compute_stable_screen_fingerprint_clean(clean_text);
        let raw_hash = compute_raw_activity_hash_clean(clean_text);
        let analysis = analyze_gemini_screen_detailed_clean(clean_text, prev_state.as_deref());
        let now = now_ms();
        let outcome = {
            let mut map = self.terminals.write().await;
            let mut engine = self.gemini_state.write().await;
            engine.apply_screen_fallback_preparsed_with_activity(
                &mut map, addr, tail_hash, raw_hash, analysis, now,
            )
        };
        if let Some((matched_addr, should_preview)) = outcome.transition {
            self.dirty_terminals.write().await.insert(matched_addr.clone());
            self.notify_dirty();
            if should_preview { self.request_preview_urgent(matched_addr); }
        } else if let Some(delay_ms) = outcome.recheck_after_ms {
            self.mark_preview_force_recheck(addr);
            self.schedule_delayed_preview(addr.to_string(), delay_ms);
        }
    }

    pub async fn take_preview_rxs(
        &self,
    ) -> Option<(
        mpsc::UnboundedReceiver<String>,
        mpsc::UnboundedReceiver<String>,
    )> {
        self.preview_rxs.lock().await.take()
    }

    pub async fn update_preview_if_changed(&self, addr: String, lines: Vec<String>) {
        let changed = {
            let prev_map = self.previews.read().await;
            prev_map.get(&addr).map(|p| &p.lines) != Some(&lines)
        };
        if changed {
            let preview = TerminalPreview {
                address: addr.clone(),
                lines,
                updated_ms: now_ms(),
            };
            self.previews.write().await.insert(addr.clone(), preview);
            self.dirty_previews.write().await.insert(addr);
            self.notify_dirty();
        }
    }

    pub fn start_preview_worker(self: &Arc<Self>, client: Arc<HerdrClient>) {
        spawn_preview_worker(self.clone(), client);
    }

    pub async fn counts(&self) -> (usize, usize) {
        let t = self.terminals.read().await.len();
        let p = self.previews.read().await.len();
        (t, p)
    }

    pub async fn snapshot(&self, client: &HerdrClient) -> StateBatchPayload {
        let terminals = self.terminals.read().await.values().cloned().collect();
        let previews = self.previews.read().await.values().cloned().collect();
        let seq = *self.seq.read().await;
        StateBatchPayload {
            full_sync: true,
            terminals,
            removed_addresses: Vec::new(),
            previews,
            health: client.health().await,
            seq,
        }
    }

    /// Background/polling preview request (lower priority than real-time status transitions).
    /// Deduplicates already-queued addresses so transient `herdr-core` stalls never grow the channel unboundedly.
    pub fn request_preview(&self, address: String) {
        if let Ok(mut pending) = self.pending_normal_previews.lock() {
            if !pending.insert(address.clone()) {
                return;
            }
        }
        let _ = self.normal_preview_tx.send(address);
    }

    /// High-priority preview request for live status/turn/blocked/done transitions.
    pub fn request_preview_urgent(&self, address: String) {
        if let Ok(mut pending) = self.pending_urgent_previews.lock() {
            if !pending.insert(address.clone()) {
                return;
            }
        }
        let _ = self.urgent_preview_tx.send(address);
    }

    /// Schedule a deduplicated one-shot follow-up urgent preview after a short settle delay.
    pub fn schedule_delayed_preview(&self, address: String, delay_ms: u64) {
        if let Ok(mut pending) = self.pending_delayed_previews.lock() {
            if !pending.insert(address.clone()) {
                return;
            }
        }
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let tx = self.urgent_preview_tx.clone();
            let delayed = self.pending_delayed_previews.clone();
            let urgent = self.pending_urgent_previews.clone();
            handle.spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                if let Ok(mut pending) = delayed.lock() {
                    pending.remove(&address);
                }
                if let Ok(mut u) = urgent.lock() {
                    if !u.insert(address.clone()) {
                        return;
                    }
                }
                let _ = tx.send(address);
            });
        } else if let Ok(mut pending) = self.pending_delayed_previews.lock() {
            pending.remove(&address);
        }
    }

    pub fn mark_preview_dequeued(&self, address: &str, is_urgent: bool) {
        let lock = if is_urgent {
            &self.pending_urgent_previews
        } else {
            &self.pending_normal_previews
        };
        if let Ok(mut pending) = lock.lock() {
            pending.remove(address);
        }
    }

    /// Force an immediate `terminal.list` sync (used right after launching or periodically for turn/status freshness).
    pub async fn sync_terminals_now(&self, client: &HerdrClient) {
        let _sync_guard = self.sync_terminals_lock.lock().await;
        let sync_started_ms = now_ms();
        if let Ok(mut val) = client.call("terminal.list", json!({})).await {
            if let Some(terms_val) = val.get_mut("terminals").map(Value::take) {
                if let Ok(terms) = serde_json::from_value::<Vec<Terminal>>(terms_val) {
                    let sync_tick = self.sync_cycle_counter.fetch_add(1, Ordering::Relaxed);
                    let mut preview_targets: Vec<String> = Vec::new();
                    let mut herdr_rm_addrs: Vec<String> = Vec::new();
                    let (mut should_notify, expired_addrs) = {
                        let mut map = self.terminals.write().await;
                        let mut dirty = self.dirty_terminals.write().await;
                        let mut engine = self.gemini_state.write().await;
                        let now = now_ms();
                        let mut live_set = HashSet::new();
                        let mut seen_in_list = HashSet::with_capacity(terms.len());
                        let mut already_evicted: Vec<String> = Vec::new();
                        // Acquire read guards once outside the loop (eliminates O(N) async lock churn)
                        let codex_guard = self.codex_state.read().await;
                        let previews_guard = self.previews.read().await;
                        let mut recent_live = self.recent_live_tracker.lock().ok();
                        {
                            let mut fin_tracker = self.finished_ts_tracker.lock().ok();
                            for mut t in terms {
                                let addr = t.address.clone();
                                seen_in_list.insert(addr.clone());
                                let is_live = t.state == "live";
                                if !is_live {
                                    if should_ignore_stale_non_live_in_sync(&addr, &t.state, map.get(&addr), sync_started_ms, recent_live.as_deref()) {
                                        live_set.insert(addr);
                                        continue;
                                    }
                                    if handle_incoming_non_live(
                                        &mut t, &addr, &mut map, &mut dirty, &mut engine,
                                        fin_tracker.as_deref_mut(), &mut herdr_rm_addrs, &mut already_evicted, now,
                                    ) {
                                        continue;
                                    }
                                } else if let Some(tr) = fin_tracker.as_deref_mut() {
                                    tr.mark_live(&addr);
                                }
                                live_set.insert(addr.clone());
                                engine.observe_native_terminal(&mut t, now);
                                codex_guard.overlay_terminal(&mut t);
                                let changed = match map.get(&addr) {
                                    Some(prev) => {
                                        prev.state != t.state
                                            || prev.turn != t.turn
                                            || prev.status_ms != t.status_ms
                                            || prev.title != t.title
                                            || prev.status.as_ref().map(|s| (&s.state, &s.kind, &s.msg))
                                                != t.status.as_ref().map(|s| (&s.state, &s.kind, &s.msg))
                                    }
                                    None => true,
                                };
                                let has_preview = previews_guard.contains_key(&addr);
                                let is_working =
                                    t.status.as_ref().map(|s| s.state.as_str()) == Some("working");
                                let is_blocked =
                                    t.status.as_ref().map(|s| s.state.as_str()) == Some("blocked");
                                let is_idle_or_none = t
                                    .status
                                    .as_ref()
                                    .map(|s| s.state.is_empty() || s.state == "idle")
                                    .unwrap_or(true);
                                let is_done = t.status.as_ref().map(|s| s.state.as_str()) == Some("done");
                                let recent_done = is_done
                                    && t.status_ms.map(|ms| now.saturating_sub(ms) < 180_000).unwrap_or(false);
                                let idle_backoff_due = !has_preview || (sync_tick % 4 == 0);
                                let needs_gemini_screen_check = is_live
                                    && engine.is_tracked_gemini(&t)
                                    && (is_blocked
                                        || recent_done
                                        || engine.has_pending_done(&addr)
                                        || ((is_idle_or_none || is_done) && (!engine.has_hook_authority(&addr) || idle_backoff_due))
                                        || (!engine.has_hook_authority(&addr) && !engine.has_recent_hook(&addr, now, HOOK_AUTHORITY_WINDOW_MS)));
                                let needs_codex_screen_check = is_live
                                    && is_codex_terminal(&t)
                                    && (is_working
                                        || is_blocked
                                        || (is_idle_or_none && (!has_preview || sync_tick % 3 == 0)));
                                let needs_auto_review_screen_check = is_live
                                    && is_auto_review_terminal(&t)
                                    && (!has_preview || sync_tick % 3 == 0);
                                map.insert(addr.clone(), t);
                                if changed {
                                    dirty.insert(addr.clone());
                                }
                                if is_live
                                    && (changed
                                        || is_working
                                        || !has_preview
                                        || needs_gemini_screen_check
                                        || needs_codex_screen_check
                                        || needs_auto_review_screen_check)
                                {
                                    preview_targets.push(addr);
                                }
                            }
                            if let Some(tr) = fin_tracker.as_deref_mut() { tr.retain_seen(&seen_in_list); }
                        }
                        drop(previews_guard);
                        drop(codex_guard);
                        let mut expired = evict_expired_from_sync_maps_with_grace(
                            &mut map, &mut dirty, &mut engine, &live_set, &mut herdr_rm_addrs, now,
                            sync_started_ms, recent_live.as_deref(),
                        );
                        if let Some(rl) = recent_live.as_deref_mut() {
                            rl.prune_older_than(sync_started_ms.saturating_sub(RECENT_LIVE_SYNC_GRACE_MS * 4));
                        }
                        expired.extend(already_evicted);
                        (!dirty.is_empty(), expired)
                    };
                    if !expired_addrs.is_empty() {
                        { let mut p = self.previews.write().await; for a in &expired_addrs { p.remove(a); } }
                        { let mut c = self.codex_state.write().await; for a in &expired_addrs { c.remove_terminal(a); } }
                        if let Ok(mut fr) = self.force_recheck_previews.lock() { for a in &expired_addrs { fr.remove(a); } }
                        if let Ok(mut rl) = self.recent_live_tracker.lock() { for a in &expired_addrs { rl.remove(a); } }
                        self.removed_terminals.write().await.extend(expired_addrs);
                        should_notify = true;
                    }
                    for addr in preview_targets {
                        self.request_preview(addr);
                    }
                    if should_notify {
                        self.notify_dirty();
                    }
                    if !herdr_rm_addrs.is_empty() {
                        reap_expired_herdr_terminals(client, herdr_rm_addrs).await;
                    }
                }
            }
        }
    }

    pub async fn apply_full_snapshot(&self, terminals: Vec<Terminal>, seq: u64) {
        let mut map = self.terminals.write().await;
        let mut engine = self.gemini_state.write().await;
        let now = now_ms();
        map.clear();
        let mut keep_addrs = HashSet::with_capacity(terminals.len());
        for mut t in terminals {
            let addr = t.address.clone();
            keep_addrs.insert(addr.clone());
            engine.observe_native_terminal(&mut t, now);
            let should_preview = t.state == "live"
                && (is_gemini_terminal(&t)
                    || matches!(
                        t.status.as_ref().map(|s| s.state.as_str()),
                        Some("blocked" | "done" | "error" | "idle")
                    ));
            map.insert(addr.clone(), t);
            if should_preview {
                self.request_preview(addr);
            }
        }
        engine.retain_addresses(&keep_addrs);
        drop(engine);
        drop(map);
        self.previews.write().await.retain(|a, _| keep_addrs.contains(a));
        self.codex_state.write().await.retain_addresses(&keep_addrs);
        if let Ok(mut fr) = self.force_recheck_previews.lock() { fr.retain(|a| keep_addrs.contains(a)); }
        if let Ok(mut tr) = self.finished_ts_tracker.lock() { tr.retain_seen(&keep_addrs); }
        if let Ok(mut rl) = self.recent_live_tracker.lock() { rl.retain_addresses(&keep_addrs); }
        *self.seq.write().await = seq;
        *self.full_sync_pending.write().await = true;
        self.notify_dirty();
    }

    #[cfg(not(test))]
    pub async fn apply_event(
        &self,
        raw: &Value,
        app: &tauri::AppHandle,
        store: &PersistenceStore,
    ) {
        let unwrapped = unwrap_herdr_event(raw);
        let raw = &unwrapped;
        let seq = raw.get("seq").and_then(|v| v.as_u64());
        if let Some(s) = seq {
            let mut cur = self.seq.write().await;
            if s <= *cur {
                return;
            }
            *cur = s;
        }

        let kind = extract_event_kind(raw);

        match kind {
            "heartbeat" | "" => return,
            "missed" => {
                if let Some(terms_val) = raw.get("terminals") {
                    if let Ok(terms) = serde_json::from_value::<Vec<Terminal>>(terms_val.clone()) {
                        let next_seq = seq.unwrap_or(0);
                        self.apply_full_snapshot(terms, next_seq).await;
                    }
                }
                return;
            }
            "doc" => {
                let ev_ver = raw.get("version").and_then(|v| v.as_u64());
                let ext = match raw.get("name").and_then(|v| v.as_str()) {
                    Some(n) => store.invalidate_doc_version_if_newer(n, ev_ver).await,
                    None => { store.clear_doc_versions().await; true }
                };
                if ext { let _ = tauri::Emitter::emit_to(app, "main", DOC_CHANGED_EVENT, raw.clone()); }
                return;
            }
            "removed" => {
                if let Some(addr) = extract_event_address(raw) {
                    self.terminals.write().await.remove(&addr);
                    self.previews.write().await.remove(&addr);
                    self.gemini_state.write().await.remove_terminal(&addr);
                    self.codex_state.write().await.remove_terminal(&addr);
                    if let Ok(mut fr) = self.force_recheck_previews.lock() { fr.remove(&addr); }
                    if let Ok(mut rl) = self.recent_live_tracker.lock() { rl.remove(&addr); }
                    self.removed_terminals.write().await.insert(addr);
                    self.notify_dirty();
                }
                return;
            }
            _ => {}
        }

        if let Some(mut term) = extract_created_or_full_terminal(kind, raw) {
            let addr = term.address.clone();
            let now = now_ms();
            if term.state == "live" {
                if let Ok(mut rl) = self.recent_live_tracker.lock() { rl.mark_live_event(&addr, now); }
            }
            {
                let mut engine = self.gemini_state.write().await;
                engine.observe_native_terminal(&mut term, now);
            }
            let mut map = self.terminals.write().await;
            let is_gemini = is_gemini_terminal(&term);
            let unchanged = map
                .get(&addr)
                .map(|prev| {
                    let title_same = prev.title == term.title
                        || (!is_gemini
                            && is_braille_spinner_only_title_change(&prev.title, &term.title));
                    prev.state == term.state
                        && prev.turn == term.turn
                        && prev.status_ms == term.status_ms
                        && title_same
                        && prev.status.as_ref().map(|s| (&s.state, &s.msg, &s.kind))
                            == term.status.as_ref().map(|s| (&s.state, &s.msg, &s.kind))
                })
                .unwrap_or(false);
            let next_title_sig = parse_gemini_title(&term.title);
            let title_recheck = is_gemini
                && next_title_sig.is_known()
                && map.get(&addr).is_some_and(|p| parse_gemini_title(&p.title) != next_title_sig);
            let trigger_preview = title_recheck
                || (!unchanged
                    && matches!(kind, "created" | "status" | "turn" | "finished" | "restarted"));
            map.insert(addr.clone(), term);
            drop(map);
            if !unchanged {
                self.dirty_terminals.write().await.insert(addr.clone());
                self.notify_dirty();
            }
            if title_recheck {
                self.mark_preview_force_recheck(&addr);
            }
            if trigger_preview {
                self.request_preview_urgent(addr.clone());
                if matches!(kind, "status" | "turn" | "finished") {
                    self.schedule_delayed_preview(addr, 700);
                }
            }
            return;
        }

        if let Some(addr) = extract_event_address(raw) {
            let mut map = self.terminals.write().await;
            if let Some(term) = map.get_mut(&addr) {
                let before_core = (
                    term.state.clone(),
                    term.turn,
                    term.status_ms,
                    term.status.clone(),
                );
                let before_title = term.title.clone();
                let now = now_ms();
                let mut trigger_preview = false;
                let mut title_recheck = false;
                let mut got_status = false;
                let mut status_changed = false;
                let mut braille_spinner_only = false;
                if let Some(status_val) = raw.get("status") {
                    if status_val.is_null() {
                        status_changed = term.status.is_some();
                        term.status = None;
                    } else if let Ok(st) = serde_json::from_value::<Status>(status_val.clone()) {
                        status_changed = !is_same_status(term.status.as_ref(), Some(&st));
                        term.status = Some(st);
                        got_status = true;
                        if status_changed {
                            trigger_preview = true;
                        }
                    }
                }
                if let Some(ms) = raw.get("status_ms").and_then(|v| v.as_u64()) {
                    if status_changed || term.status_ms.is_none() {
                        term.status_ms = Some(ms);
                    }
                } else if got_status && status_changed {
                    term.status_ms = Some(now);
                }
                if let Some(turn) = raw.get("turn").and_then(|v| v.as_u64()) {
                    term.turn = turn;
                    trigger_preview = true;
                }
                if let Some(title) = raw.get("title").and_then(|v| v.as_str()) {
                    let is_gemini = is_gemini_terminal(term);
                    let prev_sig = parse_gemini_title(&term.title);
                    let next_sig = parse_gemini_title(title);
                    if !is_gemini && is_braille_spinner_only_title_change(&term.title, title) {
                        braille_spinner_only = true;
                    }
                    term.title = title.to_string();
                    if next_sig != prev_sig && next_sig.is_known() && is_gemini {
                        trigger_preview = true;
                        title_recheck = true;
                    }
                }
                if let Some(labels) = raw.get("labels").and_then(|v| v.as_object()) {
                    term.labels = labels
                        .iter()
                        .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                        .collect();
                }
                if let Some(state) = parse_terminal_lifecycle_state(kind, raw) {
                    term.state = state.to_string();
                    if state == "live" {
                        if let Ok(mut rl) = self.recent_live_tracker.lock() { rl.mark_live_event(&addr, now); }
                    } else if state == "finished" {
                        trigger_preview = true;
                    }
                }
                if let Some(cols) = raw.get("cols").and_then(|v| v.as_u64()) {
                    term.cols = cols as u16;
                }
                if let Some(rows) = raw.get("rows").and_then(|v| v.as_u64()) {
                    term.rows = rows as u16;
                }
                if let Some(keep) = raw.get("keep").and_then(|v| v.as_bool()) {
                    term.keep = keep;
                }
                if kind == "finished" {
                    term.state = "finished".to_string();
                    term.exit_code = raw.get("exit_code").and_then(|v| v.as_i64()).map(|v| v as i32);
                    term.finished_ms = raw
                        .get("finished_ms")
                        .and_then(|v| v.as_u64())
                        .or_else(|| Some(now));
                    trigger_preview = true;
                }
                {
                    let mut engine = self.gemini_state.write().await;
                    engine.observe_native_terminal(term, now);
                }
                let core_unchanged = before_core.0 == term.state
                    && before_core.1 == term.turn
                    && before_core.2 == term.status_ms
                    && is_same_status(before_core.3.as_ref(), term.status.as_ref());
                let suppressed_noop = should_suppress_incremental_noop(
                    kind,
                    core_unchanged,
                    before_title == term.title,
                    braille_spinner_only,
                );
                drop(map);
                if !suppressed_noop {
                    self.dirty_terminals.write().await.insert(addr.clone());
                    self.notify_dirty();
                    if title_recheck { self.mark_preview_force_recheck(&addr); }
                    if trigger_preview {
                        self.request_preview_urgent(addr.clone());
                        if matches!(kind, "status" | "turn" | "finished") {
                            self.schedule_delayed_preview(addr, 700);
                        }
                    }
                }
            }
        }
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
