use std::collections::{HashMap, HashSet};

use crate::gemini::bridge::build_override;
use crate::gemini::screen::analyze_gemini_screen;
use crate::gemini::{
    is_gemini_terminal, GeminiSessionDiagnostic, GeminiStatusOverride, GeminiStatusSource,
};
use crate::git::worktree::normalize_path;
use crate::herdr::protocol::strip_ansi;
use crate::herdr::types::{Status, Terminal};

pub const HOOK_AUTHORITY_WINDOW_MS: u64 = 15_000;

/// Compute a fast deterministic FNV-1a 64-bit hash over the bottom 12 non-empty
/// ANSI-stripped lines of a terminal screen, ignoring volatile timer/spinner noise.
pub fn compute_screen_tail_hash(raw_text: &str) -> u64 {
    let cleaned = strip_ansi(raw_text);
    let non_empty: Vec<&str> = cleaned
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect();
    let tail_start = non_empty.len().saturating_sub(12);
    let mut hash: u64 = 0xcbf29ce484222325;
    for line in &non_empty[tail_start..] {
        for b in line.as_bytes() {
            hash ^= u64::from(*b);
            hash = hash.wrapping_mul(0x100000001b3);
        }
        hash ^= 0x0a;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Pure, testable state engine for Gemini CLI status overrides, terminal matching,
/// user-approval recovery, acknowledgement locking, and Layer-2 screen fallback arbitration.
#[derive(Debug, Default)]
pub struct GeminiStateEngine {
    overrides: HashMap<String, GeminiStatusOverride>,
    /// Terminals that have received at least one genuine Layer-1 Hook event.
    hook_sessions: HashSet<String>,
    /// Terminals that transitioned through `working` since their last `done`/`user_acked`.
    worked_since_done: HashSet<String>,
    /// Last seen screen tail hash per terminal (captured during `apply_screen_fallback`).
    last_screen_hashes: HashMap<String, u64>,
    /// Locked screen tail hash captured when the user stamped CLEARED / acknowledged a card.
    acked_screen_hashes: HashMap<String, u64>,
    /// Deferred ack-lock when `apply_user_ack` runs before `apply_screen_fallback` saw a screen.
    pending_ack_lock: HashSet<String>,
}

impl GeminiStateEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn remove_terminal(&mut self, addr: &str) {
        self.overrides.remove(addr);
        self.hook_sessions.remove(addr);
        self.worked_since_done.remove(addr);
        self.last_screen_hashes.remove(addr);
        self.acked_screen_hashes.remove(addr);
        self.pending_ack_lock.remove(addr);
    }

    pub fn has_hook_authority(&self, addr: &str) -> bool {
        self.hook_sessions.contains(addr)
    }

    pub fn has_recent_hook(&self, addr: &str, now_ms: u64, window_ms: u64) -> bool {
        self.overrides
            .get(addr)
            .map(|o| {
                o.source == GeminiStatusSource::Hook && now_ms.saturating_sub(o.status_ms) < window_ms
            })
            .unwrap_or(false)
    }

    /// Overlay synthesized Gemini status onto a `Terminal`, yielding whenever `herdr-core`
    /// itself provides a newer native status timestamp.
    pub fn overlay_terminal(&self, term: &mut Terminal) {
        let Some(ov) = self.overrides.get(&term.address) else {
            return;
        };
        if term.state != "live" {
            return;
        }
        if let Some(native_ms) = term.status_ms {
            if native_ms > ov.status_ms && term.status.is_some() {
                return;
            }
        }
        term.status = Some(ov.status.clone());
        term.status_ms = Some(ov.status_ms);
        if ov.synthetic_turn > term.turn {
            term.turn = ov.synthetic_turn;
        }
    }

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

    /// Apply a Gemini lifecycle event onto the matching terminal.
    /// Returns `Some((matched_address, should_request_preview))`.
    #[allow(clippy::too_many_arguments)]
    pub fn apply_event(
        &mut self,
        terminals: &mut HashMap<String, Terminal>,
        terminal_id: &str,
        jjdr_addr: &str,
        cwd: &str,
        status: Status,
        bump_turn: bool,
        ts: u64,
        source: GeminiStatusSource,
        event_name: &str,
    ) -> Option<(String, bool)> {
        let addr = Self::resolve_target_address(terminals, terminal_id, jjdr_addr, cwd)?;
        let term = terminals.get_mut(&addr)?;
        if term.state != "live" || !is_gemini_terminal(term) {
            return None;
        }

        let prev_ov = self.overrides.get(&addr);
        // Despair guard #1: Reject out-of-order stale events older than the latest recorded state
        if let Some(prev) = prev_ov {
            if ts < prev.status_ms {
                return None;
            }
        }

        if source == GeminiStatusSource::Hook {
            self.hook_sessions.insert(addr.clone());
        }

        let prev_is_user_acked = prev_ov
            .map(|o| o.last_event_name == "user_acked")
            .unwrap_or(false);
        let worked_in_turn = self.worked_since_done.contains(&addr);

        // Guard #2b: If the user already acknowledged/stamped CLEARED and no new `working`
        // phase occurred since then, ignore delayed/duplicate `done` events so the card never resurrects!
        if status.state == "done" && prev_is_user_acked && !worked_in_turn {
            return None;
        }

        if status.state == "working" {
            self.worked_since_done.insert(addr.clone());
            self.acked_screen_hashes.remove(&addr);
            self.pending_ack_lock.remove(&addr);
        } else if status.state == "done" || status.state == "idle" {
            self.worked_since_done.remove(&addr);
        }

        let prev_turn = prev_ov
            .map(|o| o.synthetic_turn)
            .unwrap_or(0)
            .max(term.turn);
        // Despair guard #2: Only bump `turn` on genuine first completion or after a `working` phase,
        // so duplicate `AfterAgent` hooks never double-bump `turn` and resurrect an already-cleared card!
        let is_duplicate_done = bump_turn
            && status.state == "done"
            && (prev_ov.map(|o| o.status.state.as_str()) == Some("done")
                || (prev_ov.is_some() && !worked_in_turn));
        let next_turn = if bump_turn && !is_duplicate_done {
            prev_turn + 1
        } else {
            prev_turn
        };
        let should_preview = matches!(status.state.as_str(), "blocked" | "done" | "error");

        let ov = build_override(status, ts, next_turn, source, event_name);
        self.overrides.insert(addr.clone(), ov);
        self.overlay_terminal(term);
        Some((addr, should_preview))
    }

    /// Immediately release a Gemini `blocked` (permission/question) state back into `working`
    /// when the user clicks Approve or presses Enter in the attached terminal.
    /// Critical because we intentionally omit per-tool hooks (`BeforeTool`/`AfterTool`) for
    /// corporate AV/EDR performance.
    pub fn apply_user_approval(
        &mut self,
        terminals: &mut HashMap<String, Terminal>,
        addr: &str,
        ts: u64,
    ) -> bool {
        let Some(term) = terminals.get_mut(addr) else {
            return false;
        };
        if term.state != "live" || !is_gemini_terminal(term) {
            return false;
        }
        let is_blocked = term
            .status
            .as_ref()
            .map(|s| s.state == "blocked")
            .unwrap_or(false);
        if !is_blocked {
            return false;
        }

        let prev_ov = self.overrides.get(addr);
        let prev_turn = prev_ov.map(|o| o.synthetic_turn).unwrap_or(0).max(term.turn);
        let source = prev_ov.map(|o| o.source).unwrap_or(GeminiStatusSource::Screen);

        self.worked_since_done.insert(addr.to_string());
        self.acked_screen_hashes.remove(addr);
        self.pending_ack_lock.remove(addr);

        let status = Status {
            state: "working".to_string(),
            app: Some("gemini".to_string()),
            kind: None,
            msg: Some("Resuming after approval...".to_string()),
            progress: None,
            title: None,
        };
        let ov = build_override(status, ts, prev_turn, source, "user_approved");
        self.overrides.insert(addr.to_string(), ov);
        self.overlay_terminal(term);
        true
    }

    /// Immediately transition a Gemini `done` / `error` / non-working `blocked` session to `idle`
    /// when the user stamps CLEARED in Zen Mode (or acknowledges a Ready card), AND lock the
    /// current screen tail hash so Screen Fallback never re-opens the same completed screen.
    pub fn apply_user_ack(
        &mut self,
        terminals: &mut HashMap<String, Terminal>,
        addr: &str,
        ts: u64,
    ) -> bool {
        let Some(term) = terminals.get_mut(addr) else {
            return false;
        };
        if term.state != "live" || !is_gemini_terminal(term) {
            return false;
        }
        let cur = term.status.as_ref().map(|s| s.state.as_str());
        if cur == Some("working") {
            return false;
        }

        let prev_ov = self.overrides.get(addr);
        let prev_turn = prev_ov.map(|o| o.synthetic_turn).unwrap_or(0).max(term.turn);
        let source = prev_ov.map(|o| o.source).unwrap_or(GeminiStatusSource::Screen);

        self.worked_since_done.remove(addr);
        if let Some(&hash) = self.last_screen_hashes.get(addr) {
            self.acked_screen_hashes.insert(addr.to_string(), hash);
            self.pending_ack_lock.remove(addr);
        } else {
            self.pending_ack_lock.insert(addr.to_string());
        }

        let status = Status {
            state: "idle".to_string(),
            app: Some("gemini".to_string()),
            kind: None,
            msg: Some("Acknowledged".to_string()),
            progress: None,
            title: None,
        };
        let ov = build_override(status, ts, prev_turn, source, "user_acked");
        self.overrides.insert(addr.to_string(), ov);
        self.overlay_terminal(term);
        true
    }

    /// Immediately transition a Gemini `working` or `blocked` session back to `idle`
    /// when the user explicitly interrupts (`Ctrl+C` / Stop button) or cancels a prompt (`Esc`).
    /// Does NOT increment `turn` so cancelled runs never falsely appear as "Ready" cards.
    pub fn apply_user_interrupt(
        &mut self,
        terminals: &mut HashMap<String, Terminal>,
        addr: &str,
        ts: u64,
        only_if_blocked: bool,
    ) -> bool {
        let Some(term) = terminals.get_mut(addr) else {
            return false;
        };
        if term.state != "live" || !is_gemini_terminal(term) {
            return false;
        }
        let cur = term.status.as_ref().map(|s| s.state.as_str());
        let eligible = if only_if_blocked {
            cur == Some("blocked")
        } else {
            matches!(cur, Some("working" | "blocked"))
        };
        if !eligible {
            return false;
        }

        let prev_ov = self.overrides.get(addr);
        let prev_turn = prev_ov.map(|o| o.synthetic_turn).unwrap_or(0).max(term.turn);
        let source = prev_ov.map(|o| o.source).unwrap_or(GeminiStatusSource::Screen);

        self.worked_since_done.remove(addr);

        let status = Status {
            state: "idle".to_string(),
            app: Some("gemini".to_string()),
            kind: None,
            msg: Some(if only_if_blocked {
                "Cancelled".to_string()
            } else {
                "Interrupted".to_string()
            }),
            progress: None,
            title: None,
        };
        let ov = build_override(status, ts, prev_turn, source, "user_interrupted");
        self.overrides.insert(addr.to_string(), ov);
        self.overlay_terminal(term);
        true
    }

    /// Passive Layer-2 screen parser fallback invoked when `terminal.read` completes.
    /// Respects permanent Hook authority for sessions that use Layer-1 hooks (EXCEPT `blocked -> working`
    /// external approval recovery) and blocks re-triggering on already-acknowledged screens.
    pub fn apply_screen_fallback(
        &mut self,
        terminals: &mut HashMap<String, Terminal>,
        addr: &str,
        raw_text: &str,
        ts: u64,
    ) -> Option<(String, bool)> {
        let prev_state = match terminals.get(addr) {
            Some(t) if t.state == "live" && is_gemini_terminal(t) => {
                t.status.as_ref().map(|s| s.state.clone())
            }
            _ => return None,
        };

        let tail_hash = compute_screen_tail_hash(raw_text);
        self.last_screen_hashes.insert(addr.to_string(), tail_hash);

        if self.pending_ack_lock.remove(addr) {
            self.acked_screen_hashes.insert(addr.to_string(), tail_hash);
            return None;
        }

        if self.acked_screen_hashes.get(addr) == Some(&tail_hash) {
            return None;
        }

        let (status, bump_turn) = analyze_gemini_screen(raw_text, prev_state.as_deref())?;

        let recovering_from_blocked =
            prev_state.as_deref() == Some("blocked") && status.state == "working";

        // Permanent Hook Authority: once a live session uses Layer-1 Hooks, Screen Fallback
        // must NEVER override working -> done/blocked/error or resurrect idle -> working/done
        // after 15s (only `blocked` -> `working` external approval recovery is permitted).
        if !recovering_from_blocked
            && (self.has_hook_authority(addr)
                || self.has_recent_hook(addr, ts, HOOK_AUTHORITY_WINDOW_MS))
        {
            return None;
        }

        // If user explicitly stamped CLEARED on this terminal, never re-trigger `done` or `error`
        // until a genuine new `working` phase has occurred first.
        let prev_is_user_acked = self
            .overrides
            .get(addr)
            .map(|o| o.last_event_name == "user_acked")
            .unwrap_or(false);
        if prev_is_user_acked && matches!(status.state.as_str(), "done" | "error") {
            return None;
        }

        let same_state = prev_state.as_deref() == Some(status.state.as_str()) && !bump_turn;
        if same_state {
            return None;
        }

        self.apply_event(
            terminals,
            addr,
            "",
            "",
            status,
            bump_turn,
            ts,
            GeminiStatusSource::Screen,
            "screen_fallback",
        )
    }

    /// Return diagnostic status entries for all live Gemini terminals (Hook vs Screen mode).
    pub fn diagnostics_for_terminals(
        &self,
        terminals: &HashMap<String, Terminal>,
    ) -> Vec<GeminiSessionDiagnostic> {
        let mut out: Vec<GeminiSessionDiagnostic> = terminals
            .values()
            .filter(|t| t.state == "live" && is_gemini_terminal(t))
            .map(|t| {
                let ov = self.overrides.get(&t.address);
                let mode = if self.hook_sessions.contains(&t.address) {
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
                GeminiSessionDiagnostic {
                    address: t.address.clone(),
                    mode: mode.to_string(),
                    state,
                    turn: t.turn,
                    last_event_name: ov
                        .map(|o| o.last_event_name.clone())
                        .unwrap_or_else(|| "-".to_string()),
                    last_event_ms: ov.map(|o| o.status_ms),
                    acked_locked: self.acked_screen_hashes.contains_key(&t.address)
                        || self.pending_ack_lock.contains(&t.address),
                }
            })
            .collect();
        out.sort_by(|a, b| a.address.cmp(&b.address));
        out
    }
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;
