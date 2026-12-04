use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, watch, Notify, RwLock};
use tracing::{info, warn};

use super::client::{HerdrClient, HerdrError};
use super::codex_screen::{is_codex_terminal, CodexScreenState};
use super::preview::spawn_preview_worker;
use super::protocol::{Frame, FrameKind};
pub use super::state_gc::{
    evict_expired_finished_in_maps, should_sync_on_bg_wake, BgWakeController,
    BG_SYNC_INTERVAL_SECS, BG_WAKE_MIN_COOLDOWN_MS, FINISHED_TERMINAL_RETENTION_MS,
    FG_SYNC_INTERVAL_SECS,
};
use super::types::{StateBatchPayload, Status, SubscribeResult, Terminal, TerminalPreview};
use crate::gemini::state::{GeminiStateEngine, HOOK_AUTHORITY_WINDOW_MS};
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
    dirty_terminals: RwLock<HashSet<String>>,
    removed_terminals: RwLock<HashSet<String>>,
    dirty_previews: RwLock<HashSet<String>>,
    full_sync_pending: RwLock<bool>,
    urgent_preview_tx: mpsc::UnboundedSender<String>,
    normal_preview_tx: mpsc::UnboundedSender<String>,
    preview_rxs: tokio::sync::Mutex<
        Option<(
            mpsc::UnboundedReceiver<String>,
            mpsc::UnboundedReceiver<String>,
        )>,
    >,
    dirty_notify: Notify,
    reconnect_notify: Notify,
    reconnect_seq_tx: watch::Sender<u64>,
    bg_wake: BgWakeController,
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
            preview_rxs: tokio::sync::Mutex::new(Some((urgent_preview_rx, normal_preview_rx))),
            dirty_notify: Notify::new(),
            reconnect_notify: Notify::new(),
            reconnect_seq_tx,
            bg_wake: BgWakeController::new(),
        })
    }

    pub fn set_main_in_background(&self, in_bg: bool) {
        self.bg_wake.set_in_background(in_bg);
    }

    pub fn is_main_in_background(&self) -> bool {
        self.bg_wake.is_in_background()
    }

    pub async fn apply_codex_screen_fallback(&self, addr: &str, raw_text: &str) {
        let mut map = self.terminals.write().await;
        let Some(term) = map.get_mut(addr) else {
            return;
        };
        if term.state != "live" || !is_codex_terminal(term) {
            return;
        }
        let now = now_ms();
        let changed = {
            let mut codex = self.codex_state.write().await;
            let did_change = codex.apply_screen(addr, raw_text, now);
            if did_change {
                codex.overlay_terminal(term);
            }
            did_change
        };
        drop(map);
        if changed {
            self.dirty_terminals.write().await.insert(addr.to_string());
            self.notify_dirty();
        }
    }

    pub async fn notify_codex_user_input(&self, addr: &str) {
        let now = now_ms();
        let cleared = self.codex_state.write().await.clear_on_user_input(addr, now);
        if cleared {
            self.dirty_terminals.write().await.insert(addr.to_string());
            self.notify_dirty();
        }
    }

    pub fn notify_dirty(&self) {
        self.dirty_notify.notify_one();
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
    fn mark_reconnect_attempt(&self) {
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
        let mut map = self.terminals.write().await;
        let mut engine = self.gemini_state.write().await;
        let (addr, should_preview) = engine.apply_event(
            &mut map,
            terminal_id,
            jjdr_addr,
            cwd,
            status,
            bump_turn,
            ts,
            source,
            event_name,
        )?;
        drop(engine);
        drop(map);

        self.dirty_terminals.write().await.insert(addr.clone());
        self.notify_dirty();
        if should_preview {
            self.request_preview_urgent(addr.clone());
        }
        Some(addr)
    }

    /// Immediately release a Gemini `blocked` state into `working` when the user sends
    /// Approve (Enter) via card action or interactive terminal input.
    pub async fn notify_gemini_user_approved(&self, addr: &str) {
        let ts = now_ms();
        let changed = {
            let mut map = self.terminals.write().await;
            let mut engine = self.gemini_state.write().await;
            engine.apply_user_approval(&mut map, addr, ts)
        };
        if changed {
            self.dirty_terminals.write().await.insert(addr.to_string());
            self.notify_dirty();
        }
    }

    /// Immediately release a Gemini `working`/`blocked` state into `idle` on user interrupt (`Ctrl+C`/Stop)
    /// or standalone `Esc` rejection, without bumping `turn` (prevents false Ready cards).
    pub async fn notify_gemini_user_interrupted(&self, addr: &str, only_if_blocked: bool) {
        let ts = now_ms();
        let changed = {
            let mut map = self.terminals.write().await;
            let mut engine = self.gemini_state.write().await;
            engine.apply_user_interrupt(&mut map, addr, ts, only_if_blocked)
        };
        if changed {
            self.dirty_terminals.write().await.insert(addr.to_string());
            self.notify_dirty();
        }
    }

    /// Immediately transition a Gemini `done` / `error` / non-working session to `idle`
    /// when the user stamps CLEARED in Zen Mode, and lock its screen hash against re-opening.
    pub async fn notify_gemini_user_acked(&self, addr: &str) {
        let ts = now_ms();
        let changed = {
            let mut map = self.terminals.write().await;
            let mut engine = self.gemini_state.write().await;
            engine.apply_user_ack(&mut map, addr, ts)
        };
        if changed {
            self.dirty_terminals.write().await.insert(addr.to_string());
            self.notify_dirty();
        }
    }

    /// Record that the user explicitly submitted a non-empty prompt inside jjdr,
    /// lifting any post-ack re-anchor cooldown for genuine new work detection.
    pub async fn notify_gemini_user_prompt_submitted(&self, addr: &str) {
        let ts = now_ms();
        let map = self.terminals.read().await;
        let mut engine = self.gemini_state.write().await;
        engine.apply_user_prompt_submitted(&map, addr, ts);
    }

    /// Return diagnostic status entries for all live Gemini terminals.
    pub async fn gemini_session_diagnostics(&self) -> Vec<GeminiSessionDiagnostic> {
        let map = self.terminals.read().await;
        let engine = self.gemini_state.read().await;
        engine.diagnostics_for_terminals(&map)
    }

    /// Passive Layer-2 fallback invoked from `preview.rs` when `terminal.read` completes.
    /// Skips work entirely for non-Gemini sessions or whenever a recent Layer-1 hook event exists
    /// (except when recovering out of `blocked` into `working`).
    pub async fn apply_gemini_screen_fallback(&self, addr: &str, raw_text: &str) {
        let now = now_ms();
        let outcome = {
            let mut map = self.terminals.write().await;
            let mut engine = self.gemini_state.write().await;
            engine.apply_screen_fallback(&mut map, addr, raw_text, now)
        };
        if let Some((matched_addr, should_preview)) = outcome {
            self.dirty_terminals
                .write()
                .await
                .insert(matched_addr.clone());
            self.notify_dirty();
            if should_preview {
                self.request_preview_urgent(matched_addr);
            }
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
    pub fn request_preview(&self, address: String) {
        let _ = self.normal_preview_tx.send(address);
    }

    /// High-priority preview request for live status/turn/blocked/done transitions.
    pub fn request_preview_urgent(&self, address: String) {
        let _ = self.urgent_preview_tx.send(address);
    }

    /// Force an immediate `terminal.list` sync (used right after launching or periodically for turn/status freshness).
    pub async fn sync_terminals_now(&self, client: &HerdrClient) {
        if let Ok(val) = client.call("terminal.list", json!({})).await {
            if let Some(terms_val) = val.get("terminals") {
                if let Ok(terms) = serde_json::from_value::<Vec<Terminal>>(terms_val.clone()) {
                    let mut map = self.terminals.write().await;
                    let mut dirty = self.dirty_terminals.write().await;
                    let mut engine = self.gemini_state.write().await;
                    let now = now_ms();
                    let mut live_set = HashSet::new();
                    for mut t in terms {
                        let addr = t.address.clone();
                        let is_live = t.state == "live";
                        live_set.insert(addr.clone());
                        engine.observe_native_terminal(&mut t, now);
                        self.codex_state.read().await.overlay_terminal(&mut t);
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
                        let has_preview = self.previews.read().await.contains_key(&addr);
                        let is_working =
                            t.status.as_ref().map(|s| s.state.as_str()) == Some("working");
                        let is_blocked =
                            t.status.as_ref().map(|s| s.state.as_str()) == Some("blocked");
                        let is_idle_or_none = t
                            .status
                            .as_ref()
                            .map(|s| s.state.is_empty() || s.state == "idle")
                            .unwrap_or(true);
                        let needs_gemini_screen_check = is_live
                            && is_gemini_terminal(&t)
                            && (is_blocked
                                || is_idle_or_none
                                || (!engine.has_hook_authority(&addr)
                                    && !engine.has_recent_hook(&addr, now, HOOK_AUTHORITY_WINDOW_MS)));
                        let needs_codex_screen_check = is_live
                            && is_codex_terminal(&t)
                            && (is_working || is_blocked || is_idle_or_none);
                        map.insert(addr.clone(), t);
                        if changed {
                            dirty.insert(addr.clone());
                        }
                        // Only request preview when terminal changed, is actively working, lacks a preview,
                        // or is a live Gemini/Codex session needing Layer-2 screen fallback
                        if is_live
                            && (changed
                                || is_working
                                || !has_preview
                                || needs_gemini_screen_check
                                || needs_codex_screen_check)
                        {
                            self.request_preview(addr);
                        }
                    }
                    // Mark previously-live terminals that disappeared from live list as finished
                    for (addr, prev) in map.iter_mut() {
                        if prev.state == "live" && !live_set.contains(addr) {
                            prev.state = "finished".to_string();
                            if prev.finished_ms.is_none() {
                                prev.finished_ms = Some(now);
                            }
                            dirty.insert(addr.clone());
                        }
                    }
                    // Evict terminals that have been `finished` longer than retention window
                    let evicted = {
                        let mut prev_map = self.previews.write().await;
                        let mut removed = self.removed_terminals.write().await;
                        evict_expired_finished_in_maps(
                            &mut map,
                            &mut prev_map,
                            &mut engine,
                            &mut dirty,
                            &mut removed,
                            now,
                        )
                    };
                    if evicted > 0 || !dirty.is_empty() {
                        self.notify_dirty();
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
        for mut t in terminals {
            let addr = t.address.clone();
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
        *self.seq.write().await = seq;
        *self.full_sync_pending.write().await = true;
        self.notify_dirty();
    }

    #[cfg(not(test))]
    pub async fn apply_event(&self, raw: &Value, app: &AppHandle, store: &PersistenceStore) {
        let seq = raw.get("seq").and_then(|v| v.as_u64());
        if let Some(s) = seq {
            let mut cur = self.seq.write().await;
            if s <= *cur {
                return;
            }
            *cur = s;
        }

        let kind = raw
            .get("event")
            .or_else(|| raw.get("kind"))
            .or_else(|| raw.get("type"))
            .and_then(|v| v.as_str())
            .unwrap_or("");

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
                if let Some(doc_name) = raw.get("name").and_then(|v| v.as_str()) {
                    store.invalidate_doc_version(doc_name).await;
                } else {
                    store.clear_doc_versions().await;
                }
                let _ = app.emit_to("main", DOC_CHANGED_EVENT, raw.clone());
                return;
            }
            "removed" => {
                if let Some(addr) = extract_address(raw) {
                    self.terminals.write().await.remove(&addr);
                    self.previews.write().await.remove(&addr);
                    self.gemini_state.write().await.remove_terminal(&addr);
                    self.removed_terminals.write().await.insert(addr);
                    self.notify_dirty();
                }
                return;
            }
            _ => {}
        }

        if let Some(term_val) = raw.get("terminal").filter(|v| v.is_object()) {
            if let Ok(mut term) = serde_json::from_value::<Terminal>(term_val.clone()) {
                let addr = term.address.clone();
                let now = now_ms();
                {
                    let mut engine = self.gemini_state.write().await;
                    engine.observe_native_terminal(&mut term, now);
                }
                let mut map = self.terminals.write().await;
                let unchanged = map
                    .get(&addr)
                    .map(|prev| {
                        prev.state == term.state
                            && prev.turn == term.turn
                            && prev.status_ms == term.status_ms
                            && prev.title == term.title
                            && prev.status.as_ref().map(|s| (&s.state, &s.msg, &s.kind))
                                == term.status.as_ref().map(|s| (&s.state, &s.msg, &s.kind))
                    })
                    .unwrap_or(false);
                let trigger_preview = !unchanged
                    && matches!(
                        kind,
                        "created" | "status" | "turn" | "finished" | "restarted"
                    );
                map.insert(addr.clone(), term);
                drop(map);
                if !unchanged {
                    self.dirty_terminals.write().await.insert(addr.clone());
                    self.notify_dirty();
                }
                if trigger_preview {
                    self.request_preview_urgent(addr);
                }
                return;
            }
        }

        if let Some(addr) = extract_address(raw) {
            let mut map = self.terminals.write().await;
            if let Some(term) = map.get_mut(&addr) {
                let before_sig = (
                    term.state.clone(),
                    term.turn,
                    term.status_ms,
                    term.title.clone(),
                    term.status
                        .as_ref()
                        .map(|s| (s.state.clone(), s.msg.clone(), s.kind.clone())),
                );
                let now = now_ms();
                let mut trigger_preview = false;
                let mut got_status = false;
                if let Some(status_val) = raw.get("status") {
                    if status_val.is_null() {
                        term.status = None;
                    } else if let Ok(st) = serde_json::from_value(status_val.clone()) {
                        term.status = Some(st);
                        got_status = true;
                        trigger_preview = true;
                    }
                }
                if let Some(ms) = raw.get("status_ms").and_then(|v| v.as_u64()) {
                    term.status_ms = Some(ms);
                } else if got_status {
                    term.status_ms = Some(now);
                }
                if let Some(turn) = raw.get("turn").and_then(|v| v.as_u64()) {
                    term.turn = turn;
                    trigger_preview = true;
                }
                if let Some(title) = raw.get("title").and_then(|v| v.as_str()) {
                    term.title = title.to_string();
                }
                if let Some(labels) = raw.get("labels").and_then(|v| v.as_object()) {
                    term.labels = labels
                        .iter()
                        .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                        .collect();
                }
                if let Some(state) = raw.get("state").and_then(|v| v.as_str()) {
                    term.state = state.to_string();
                    if state == "finished" {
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
                let after_sig = (
                    term.state.clone(),
                    term.turn,
                    term.status_ms,
                    term.title.clone(),
                    term.status
                        .as_ref()
                        .map(|s| (s.state.clone(), s.msg.clone(), s.kind.clone())),
                );
                let suppressed_noop = before_sig == after_sig && matches!(kind, "status" | "turn");
                drop(map);
                if !suppressed_noop {
                    self.dirty_terminals.write().await.insert(addr.clone());
                    self.notify_dirty();
                    if trigger_preview {
                        self.request_preview_urgent(addr);
                    }
                }
            }
        }
    }

    #[cfg(not(test))]
    async fn flush_batch(
        &self,
        app: &AppHandle,
        client: &HerdrClient,
        last_connected: &mut Option<bool>,
    ) {
        let health = client.health().await;
        let health_changed = *last_connected != Some(health.connected);
        *last_connected = Some(health.connected);

        let full_sync = {
            let mut f = self.full_sync_pending.write().await;
            let prev = *f;
            *f = false;
            prev
        };

        let dirty_addrs: Vec<String> = {
            let mut d = self.dirty_terminals.write().await;
            d.drain().collect()
        };
        let removed: Vec<String> = {
            let mut r = self.removed_terminals.write().await;
            r.drain().collect()
        };
        let dirty_prevs: Vec<String> = {
            let mut p = self.dirty_previews.write().await;
            p.drain().collect()
        };

        if !full_sync
            && !health_changed
            && dirty_addrs.is_empty()
            && removed.is_empty()
            && dirty_prevs.is_empty()
        {
            return;
        }

        let terminals = if full_sync {
            self.terminals.read().await.values().cloned().collect()
        } else {
            let map = self.terminals.read().await;
            dirty_addrs
                .iter()
                .filter_map(|a| map.get(a).cloned())
                .collect()
        };

        let previews = if full_sync {
            self.previews.read().await.values().cloned().collect()
        } else {
            let map = self.previews.read().await;
            dirty_prevs
                .iter()
                .filter_map(|a| map.get(a).cloned())
                .collect()
        };

        let payload = StateBatchPayload {
            full_sync,
            terminals,
            removed_addresses: removed,
            previews,
            health,
            seq: *self.seq.read().await,
        };

        // Emit strictly to the main window so secondary overlay webviews never deserialize state batches
        let _ = app.emit_to("main", STATE_BATCH_EVENT, payload);
    }
}

/// Spawn the background connection + `events.subscribe` + 30ms coalescing emitter loop.
#[cfg(not(test))]
pub fn spawn_herdr_supervisor(
    app: AppHandle,
    client: Arc<HerdrClient>,
    hub: Arc<TerminalStateHub>,
    store: Arc<PersistenceStore>,
) {
    hub.start_preview_worker(client.clone());

    let app_emit = app.clone();
    let client_emit = client.clone();
    let hub_emit = hub.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_connected: Option<bool> = None;
        // Perform one immediate initial flush, then sleep silently until state changes.
        hub_emit.notify_dirty();
        loop {
            hub_emit.dirty_notify.notified().await;
            tokio::time::sleep(Duration::from_millis(30)).await;
            hub_emit
                .flush_batch(&app_emit, &client_emit, &mut last_connected)
                .await;
        }
    });

    // Periodic lightweight sync (8s foreground, 30s background power-save; cooldown-guarded focus restore sync)
    let hub_prev = hub.clone();
    let client_prev = client.clone();
    let store_prev = store.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_sync_ms: u64 = 0;
        loop {
            let bg_power_save = store_prev.get_settings().await.bg_power_save_enabled;
            let interval_secs = if bg_power_save && hub_prev.is_main_in_background() {
                BG_SYNC_INTERVAL_SECS
            } else {
                FG_SYNC_INTERVAL_SECS
            };
            let woke_by_focus = tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(interval_secs)) => false,
                _ = hub_prev.bg_wake.wake_notifier().notified() => true,
            };
            if woke_by_focus && !should_sync_on_bg_wake(bg_power_save, last_sync_ms, now_ms()) {
                continue;
            }
            if !client_prev.is_connected().await {
                continue;
            }
            last_sync_ms = now_ms();
            hub_prev.sync_terminals_now(&client_prev).await;
        }
    });

    let hub_sup = hub.clone();
    tauri::async_runtime::spawn(async move {
        let mut backoff_ms: u64 = 500;
        loop {
            let mut permanent_err = false;
            match client.connect().await {
                Ok(_hello) => {
                    backoff_ms = 500;
                    store.clear_doc_versions().await;
                    hub_sup.mark_reconnect_attempt();
                    if let Err(err) = run_subscribe_session(&app, &client, &hub_sup, &store).await {
                        warn!("herdr subscribe session ended: {}", err);
                    }
                    client
                        .set_disconnected_error(
                            "Connection to herdr-core lost; reconnecting...".into(),
                            None,
                        )
                        .await;
                    store.clear_doc_versions().await;
                    *hub_sup.full_sync_pending.write().await = true;
                }
                Err(err) => {
                    warn!("herdr connect attempt failed: {}", err);
                    permanent_err = matches!(err, HerdrError::HcNotFound)
                        || matches!(&err, HerdrError::Protocol(msg) if msg.contains("os error 5") || msg.contains("elevated"));
                    *hub_sup.full_sync_pending.write().await = true;
                    hub_sup.mark_reconnect_attempt();
                }
            }
            let sleep_ms = if permanent_err { 60_000 } else { backoff_ms };
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(sleep_ms)) => {
                    backoff_ms = if permanent_err { 60_000 } else { (backoff_ms * 2).min(8000) };
                }
                _ = hub_sup.reconnect_notify.notified() => {
                    backoff_ms = 500;
                }
            }
        }
    });
}

#[cfg(not(test))]
async fn run_subscribe_session(
    app: &AppHandle,
    client: &Arc<HerdrClient>,
    hub: &Arc<TerminalStateHub>,
    store: &Arc<PersistenceStore>,
) -> Result<(), String> {
    let res = client
        .call("events.subscribe", json!({}))
        .await
        .map_err(|e| e.to_string())?;

    let sub: SubscribeResult = serde_json::from_value(res).map_err(|e| e.to_string())?;
    let channel = sub
        .channel
        .ok_or_else(|| "events.subscribe returned no framed channel".to_string())?;

    let mut rx = client
        .register_channel(channel)
        .await
        .map_err(|e| e.to_string())?;

    info!(
        "Subscribed to herdr-core events on channel {} ({} live terminals)",
        channel,
        sub.terminals.len()
    );
    hub.apply_full_snapshot(sub.terminals, sub.seq).await;

    let mut line_buf = Vec::<u8>::new();
    let mut uncredited_bytes: u32 = 0;

    while let Some(frame) = rx.recv().await {
        match frame.kind {
            FrameKind::Data => {
                uncredited_bytes = uncredited_bytes.saturating_add(frame.payload.len() as u32);
                line_buf.extend_from_slice(&frame.payload);

                while let Some(pos) = line_buf.iter().position(|&b| b == b'\n') {
                    let line: Vec<u8> = line_buf.drain(..=pos).collect();
                    let trimmed = std::str::from_utf8(&line).unwrap_or("").trim();
                    if !trimmed.is_empty() {
                        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                            hub.apply_event(&val, app, store).await;
                        }
                    }
                }

                if uncredited_bytes >= 4096 {
                    let _ = client
                        .send_frame(Frame::credit(channel, uncredited_bytes))
                        .await;
                    uncredited_bytes = 0;
                }
            }
            FrameKind::Close => {
                info!("herdr-core closed events channel {}", channel);
                break;
            }
            _ => {}
        }
    }

    client.unregister_channel(channel).await;
    Ok(())
}

#[cfg(not(test))]
fn extract_address(val: &Value) -> Option<String> {
    val.get("address")
        .or_else(|| val.get("terminal"))
        .and_then(|v| v.as_str())
        .map(String::from)
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
