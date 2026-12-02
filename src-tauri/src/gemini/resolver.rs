use std::collections::{HashMap, VecDeque};

use crate::gemini::{is_gemini_terminal, GeminiTransitionEntry};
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
        // Deterministic tie-break: most recently created session first
        candidates.sort_by(|a, b| b.created_ms.cmp(&a.created_ms));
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

    pub fn snapshot(&self, addr: &str) -> Vec<GeminiTransitionEntry> {
        self.entries
            .get(addr)
            .map(|q| q.iter().cloned().collect())
            .unwrap_or_default()
    }
}
