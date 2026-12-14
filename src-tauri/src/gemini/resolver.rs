use std::collections::{HashMap, HashSet, VecDeque};

use crate::gemini::title::parse_gemini_title;
use crate::gemini::{
    is_gemini_terminal, GeminiSessionDiagnostic, GeminiStatusOverride, GeminiStatusSource,
    GeminiTransitionEntry,
};
use crate::git::worktree::normalize_path;
use crate::herdr::types::Terminal;

const MAX_TRANSITION_HISTORY: usize = 12;

/// Resolve which live terminal owns an incoming Gemini event using strict priority:
/// 1) `HC_TERMINAL_ID` (exact address or session name)
/// 2) `JJDR_GEMINI_ADDR` (`jjdr.gemini_tag` injected by jjdr on launch)
/// 3) Normalized CWD / worktree path (restricted to live Gemini terminals)
pub fn resolve_target_address(
    terminals: &HashMap<String, Terminal>,
    terminal_id: &str,
    jjdr_addr: &str,
    cwd: &str,
) -> Option<String> {
    let tid = terminal_id.trim();
    if !tid.is_empty() {
        if let Some(t) = terminals.get(tid) {
            if t.state == "live" {
                return Some(t.address.clone());
            }
        }
        if let Some(t) = terminals
            .values()
            .find(|t| t.state == "live" && (t.address == tid || t.name.as_deref() == Some(tid)))
        {
            return Some(t.address.clone());
        }
    }

    let tag = jjdr_addr.trim();
    if !tag.is_empty() {
        if let Some(t) = terminals.values().find(|t| {
            t.state == "live"
                && (t.address == tag
                    || t.labels.get("jjdr.gemini_tag").map(|v| v.as_str()) == Some(tag))
        }) {
            return Some(t.address.clone());
        }
    }

    let norm_cwd = normalize_path(cwd);
    if !norm_cwd.is_empty() {
        let mut candidates: Vec<&Terminal> = terminals
            .values()
            .filter(|t| {
                t.state == "live"
                    && is_gemini_terminal(t)
                    && (normalize_path(&t.cwd) == norm_cwd
                        || t.labels
                            .get("jjdr.worktree")
                            .map(|w| normalize_path(w) == norm_cwd)
                            .unwrap_or(false))
            })
            .collect();
        // Deterministic tie-break: actively working session first, then most recently created
        candidates.sort_by(|a, b| {
            let a_working = a.status.as_ref().map(|s| s.state.as_str()) == Some("working");
            let b_working = b.status.as_ref().map(|s| s.state.as_str()) == Some("working");
            b_working
                .cmp(&a_working)
                .then_with(|| b.created_ms.cmp(&a.created_ms))
        });
        if let Some(best) = candidates.first() {
            return Some(best.address.clone());
        }
    }

    None
}

/// Bounded per-terminal ring buffer recording recent Gemini state transitions
/// for Settings diagnostics (max 12 entries per live session, < 1 KB overhead).
#[derive(Debug, Default)]
pub struct TransitionRingLog {
    entries: HashMap<String, VecDeque<GeminiTransitionEntry>>,
}

impl TransitionRingLog {
    #[allow(clippy::too_many_arguments)]
    pub fn record(
        &mut self,
        addr: &str,
        ts_ms: u64,
        source: &str,
        event: &str,
        from_state: &str,
        to_state: &str,
        turn: u64,
        note: &str,
    ) {
        let log = self
            .entries
            .entry(addr.to_string())
            .or_insert_with(|| VecDeque::with_capacity(MAX_TRANSITION_HISTORY));
        if log.len() >= MAX_TRANSITION_HISTORY {
            log.pop_front();
        }
        log.push_back(GeminiTransitionEntry {
            ts_ms,
            source: source.to_string(),
            event: event.to_string(),
            from_state: from_state.to_string(),
            to_state: to_state.to_string(),
            turn,
            note: note.to_string(),
        });
    }

    pub fn remove(&mut self, addr: &str) {
        self.entries.remove(addr);
    }

    pub fn retain_addresses(&mut self, keep: &HashSet<String>) {
        self.entries.retain(|k, _| keep.contains(k));
    }

    pub fn snapshot(&self, addr: &str) -> Vec<GeminiTransitionEntry> {
        self.entries
            .get(addr)
            .map(|q| q.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn last_note(&self, addr: &str) -> Option<&str> {
        self.entries
            .get(addr)
            .and_then(|q| q.back())
            .map(|e| e.note.as_str())
    }
}

/// Build sorted diagnostic summaries for all live Gemini terminals.
#[allow(clippy::too_many_arguments)]
pub fn build_session_diagnostics(
    terminals: &HashMap<String, Terminal>,
    overrides: &HashMap<String, GeminiStatusOverride>,
    hook_sessions: &HashSet<String>,
    acked_screen_hashes: &HashMap<String, u64>,
    pending_ack_lock: &HashSet<String>,
    pending_done_addrs: &HashSet<String>,
    transitions: &TransitionRingLog,
) -> Vec<GeminiSessionDiagnostic> {
    let mut out: Vec<GeminiSessionDiagnostic> = terminals
        .values()
        .filter(|t| t.state == "live" && (is_gemini_terminal(t) || overrides.contains_key(&t.address)))
        .map(|t| {
            let ov = overrides.get(&t.address);
            let mode = if hook_sessions.contains(&t.address) {
                "hook"
            } else if ov.map(|o| o.source) == Some(GeminiStatusSource::Screen) {
                "screen"
            } else {
                "untracked"
            };
            let state = t
                .status
                .as_ref()
                .map(|s| s.state.clone())
                .unwrap_or_else(|| "idle".to_string());
            let title_signal = parse_gemini_title(&t.title).as_str().to_string();
            let pending_done_verify = pending_done_addrs.contains(&t.address);
            GeminiSessionDiagnostic {
                address: t.address.clone(),
                mode: mode.to_string(),
                state,
                turn: t.turn,
                last_event_name: ov
                    .map(|o| o.last_event_name.clone())
                    .unwrap_or_else(|| "-".to_string()),
                last_event_ms: ov.map(|o| o.status_ms),
                acked_locked: acked_screen_hashes.contains_key(&t.address)
                    || pending_ack_lock.contains(&t.address),
                title_signal,
                pending_done_verify,
                recent_transitions: transitions.snapshot(&t.address),
            }
        })
        .collect();
    out.sort_by(|a, b| a.address.cmp(&b.address));
    out
}
