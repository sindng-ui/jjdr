use std::collections::{HashMap, HashSet};

use crate::gemini::bridge::build_override;
use crate::gemini::fingerprint::compute_stable_screen_fingerprint;
use crate::gemini::resolver::{resolve_target_address, TransitionRingLog};
use crate::gemini::screen::analyze_gemini_screen_detailed;
use crate::gemini::{
    is_gemini_terminal, GeminiSessionDiagnostic, GeminiStatusOverride, GeminiStatusSource,
};
use crate::herdr::types::{Status, Terminal};

pub const HOOK_AUTHORITY_WINDOW_MS: u64 = 15_000;
/// Grace window after stamping CLEARED during which right-pane close/focus redraws
/// re-anchor the locked content fingerprint instead of triggering phantom `working -> done` loops.
pub const ACK_REANCHOR_WINDOW_MS: u64 = 4_000;
/// Minimum elapsed interval across 2 consecutive Screen Fallback observations required before
/// an unprompted `user_acked` session can transition back to `working` (external terminal path).
pub const SCREEN_WORKING_CONFIRM_MS: u64 = 1_500;
/// Brief guard against racing native `done` snapshots right after user CLEARED stamp.
pub const NATIVE_ACK_GRACE_MS: u64 = 1_500;

/// Backwards-compatible alias delegating to the noise-resistant content fingerprint.
pub fn compute_screen_tail_hash(raw_text: &str) -> u64 {
    compute_stable_screen_fingerprint(raw_text)
}

/// Pure, testable state engine for Gemini CLI status overrides, terminal matching,
/// user-approval recovery, acknowledgement locking, and Layer-2 screen fallback arbitration.
#[derive(Debug, Default)]
pub struct GeminiStateEngine {
    overrides: HashMap<String, GeminiStatusOverride>,
    hook_sessions: HashSet<String>,
    worked_since_done: HashSet<String>,
    last_screen_hashes: HashMap<String, u64>,
    acked_screen_hashes: HashMap<String, u64>,
    acked_at_ms: HashMap<String, u64>,
    pending_ack_lock: HashSet<String>,
    user_input_since_ack: HashSet<String>,
    pending_screen_working: HashMap<String, u64>,
    transitions: TransitionRingLog,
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
        self.acked_at_ms.remove(addr);
        self.pending_ack_lock.remove(addr);
        self.user_input_since_ack.remove(addr);
        self.pending_screen_working.remove(addr);
        self.transitions.remove(addr);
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
    /// provides a newer native status timestamp (except racing `done` right after user ack).
    pub fn overlay_terminal(&self, term: &mut Terminal) {
        let Some(ov) = self.overrides.get(&term.address) else {
            return;
        };
        if term.state != "live" {
            return;
        }
        if let Some(native_ms) = term.status_ms {
            if native_ms > ov.status_ms && term.status.is_some() {
                let native_is_done = term.status.as_ref().map(|s| s.state.as_str()) == Some("done");
                let in_ack_grace = ov.last_event_name == "user_acked"
                    && native_ms.saturating_sub(ov.status_ms) < NATIVE_ACK_GRACE_MS;
                if !(native_is_done && in_ack_grace) {
                    return;
                }
            }
        }
        term.status = Some(ov.status.clone());
        term.status_ms = Some(ov.status_ms);
        if ov.synthetic_turn > term.turn {
            term.turn = ov.synthetic_turn;
        }
    }

    pub fn resolve_target_address(
        terminals: &HashMap<String, Terminal>,
        terminal_id: &str,
        jjdr_addr: &str,
        cwd: &str,
    ) -> Option<String> {
        resolve_target_address(terminals, terminal_id, jjdr_addr, cwd)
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
        if let Some(prev) = prev_ov {
            if ts < prev.status_ms {
                return None;
            }
        }

        if source == GeminiStatusSource::Hook {
            self.hook_sessions.insert(addr.clone());
        }

        let from_state = term
            .status
            .as_ref()
            .map(|s| s.state.clone())
            .unwrap_or_else(|| "idle".to_string());
        let prev_is_user_acked = prev_ov
            .map(|o| matches!(o.last_event_name.as_str(), "user_acked" | "user_interrupted"))
            .unwrap_or(false);
        let worked_in_turn = self.worked_since_done.contains(&addr);

        if status.state == "done" && prev_is_user_acked && !worked_in_turn {
            return None;
        }

        if status.state == "working" {
            self.worked_since_done.insert(addr.clone());
            self.acked_screen_hashes.remove(&addr);
            self.acked_at_ms.remove(&addr);
            self.pending_ack_lock.remove(&addr);
            self.user_input_since_ack.remove(&addr);
            self.pending_screen_working.remove(&addr);
        } else if status.state == "done" || status.state == "idle" {
            self.worked_since_done.remove(&addr);
            self.pending_screen_working.remove(&addr);
        }

        let prev_turn = prev_ov
            .map(|o| o.synthetic_turn)
            .unwrap_or(0)
            .max(term.turn);
        let is_duplicate_done = bump_turn
            && status.state == "done"
            && (prev_ov.map(|o| o.status.state.as_str()) == Some("done")
                || (prev_ov.is_some() && !worked_in_turn));
        let next_turn = if bump_turn && !is_duplicate_done {
            prev_turn + 1
        } else {
            prev_turn
        };
        let to_state = status.state.clone();
        let should_preview = matches!(to_state.as_str(), "blocked" | "done" | "error");

        let ov = build_override(status, ts, next_turn, source, event_name);
        self.overrides.insert(addr.clone(), ov);
        self.overlay_terminal(term);

        let src_label = match source {
            GeminiStatusSource::Hook => "hook",
            GeminiStatusSource::Screen => "screen",
        };
        let note = if is_duplicate_done { "dedup-turn" } else { "" };
        self.transitions
            .record(&addr, ts, src_label, event_name, &from_state, &to_state, next_turn, note);

        Some((addr, should_preview))
    }

    /// Record explicit prompt submission inside jjdr, lifting any post-ack re-anchor cooldown
    /// so genuine new work is detected immediately even in Screen-Only mode.
    pub fn apply_user_prompt_submitted(
        &mut self,
        terminals: &HashMap<String, Terminal>,
        addr: &str,
        ts: u64,
    ) -> bool {
        let Some(term) = terminals.get(addr) else {
            return false;
        };
        if term.state != "live" || !is_gemini_terminal(term) {
            return false;
        }
        let cur = term
            .status
            .as_ref()
            .map(|s| s.state.clone())
            .unwrap_or_else(|| "idle".to_string());
        self.user_input_since_ack.insert(addr.to_string());
        self.pending_ack_lock.remove(addr);
        self.acked_at_ms.remove(addr);
        self.pending_screen_working.remove(addr);
        self.transitions
            .record(addr, ts, "user", "user_prompt", &cur, &cur, term.turn, "unlock-ack");
        true
    }

    /// Immediately release a Gemini `blocked` state back into `working` on user approval.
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
        if term.status.as_ref().map(|s| s.state.as_str()) != Some("blocked") {
            return false;
        }

        let prev_ov = self.overrides.get(addr);
        let prev_turn = prev_ov.map(|o| o.synthetic_turn).unwrap_or(0).max(term.turn);
        let source = prev_ov.map(|o| o.source).unwrap_or(GeminiStatusSource::Screen);

        self.worked_since_done.insert(addr.to_string());
        self.acked_screen_hashes.remove(addr);
        self.acked_at_ms.remove(addr);
        self.pending_ack_lock.remove(addr);
        self.user_input_since_ack.remove(addr);
        self.pending_screen_working.remove(addr);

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
        self.transitions
            .record(addr, ts, "user", "user_approved", "blocked", "working", prev_turn, "");
        true
    }

    /// Transition a non-working Gemini session to `idle` on Zen CLEARED stamp, lock its
    /// stable content fingerprint, and open a 4s re-anchor window for pane-close redraws.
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
        let cur = term
            .status
            .as_ref()
            .map(|s| s.state.clone())
            .unwrap_or_else(|| "idle".to_string());
        if cur == "working" {
            return false;
        }

        let prev_ov = self.overrides.get(addr);
        let prev_turn = prev_ov.map(|o| o.synthetic_turn).unwrap_or(0).max(term.turn);
        let source = prev_ov.map(|o| o.source).unwrap_or(GeminiStatusSource::Screen);

        self.worked_since_done.remove(addr);
        self.user_input_since_ack.remove(addr);
        self.pending_screen_working.remove(addr);
        self.acked_at_ms.insert(addr.to_string(), ts);
        self.pending_ack_lock.insert(addr.to_string());
        if let Some(&hash) = self.last_screen_hashes.get(addr) {
            self.acked_screen_hashes.insert(addr.to_string(), hash);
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
        self.transitions
            .record(addr, ts, "user", "user_acked", &cur, "idle", prev_turn, "reanchor-4s");
        true
    }

    /// Transition a `working` or `blocked` Gemini session back to `idle` on Ctrl+C / Esc.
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
        let from_state = cur.unwrap_or("idle").to_string();

        let prev_ov = self.overrides.get(addr);
        let prev_turn = prev_ov.map(|o| o.synthetic_turn).unwrap_or(0).max(term.turn);
        let source = prev_ov.map(|o| o.source).unwrap_or(GeminiStatusSource::Screen);

        self.worked_since_done.remove(addr);
        self.user_input_since_ack.remove(addr);
        self.pending_screen_working.remove(addr);
        self.acked_at_ms.insert(addr.to_string(), ts);
        self.pending_ack_lock.insert(addr.to_string());
        if let Some(&hash) = self.last_screen_hashes.get(addr) {
            self.acked_screen_hashes.insert(addr.to_string(), hash);
        }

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
        self.transitions
            .record(addr, ts, "user", "user_interrupted", &from_state, "idle", prev_turn, "");
        true
    }

    /// Passive Layer-2 screen parser fallback invoked when `terminal.read` completes.
    /// Enforces permanent Hook authority, 4s post-ack re-anchor stabilization, noise-resistant
    /// content fingerprint locking, and 2-tick `working` confirmation for unprompted sessions.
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

        let tail_hash = compute_stable_screen_fingerprint(raw_text);
        self.last_screen_hashes.insert(addr.to_string(), tail_hash);

        let prev_is_user_acked = self
            .overrides
            .get(addr)
            .map(|o| matches!(o.last_event_name.as_str(), "user_acked" | "user_interrupted"))
            .unwrap_or(false);
        let has_user_input = self.user_input_since_ack.contains(addr);

        if prev_is_user_acked && !has_user_input {
            let in_reanchor = self
                .acked_at_ms
                .get(addr)
                .map(|&ack_ts| ts.saturating_sub(ack_ts) < ACK_REANCHOR_WINDOW_MS)
                .unwrap_or(false);
            if self.pending_ack_lock.remove(addr) || in_reanchor {
                self.acked_screen_hashes.insert(addr.to_string(), tail_hash);
                self.pending_screen_working.remove(addr);
                return None;
            }
        }

        if !has_user_input && self.acked_screen_hashes.get(addr) == Some(&tail_hash) {
            self.pending_screen_working.remove(addr);
            return None;
        }

        let analysis = analyze_gemini_screen_detailed(raw_text, prev_state.as_deref());
        let Some((status, bump_turn)) = analysis.status else {
            self.pending_screen_working.remove(addr);
            return None;
        };

        let recovering_from_blocked =
            prev_state.as_deref() == Some("blocked") && status.state == "working";

        if !recovering_from_blocked
            && (self.has_hook_authority(addr)
                || self.has_recent_hook(addr, ts, HOOK_AUTHORITY_WINDOW_MS))
        {
            return None;
        }

        if prev_is_user_acked {
            if matches!(status.state.as_str(), "done" | "error") {
                return None;
            }
            if status.state == "working" && !has_user_input {
                if analysis.has_active_input && !analysis.has_live_cancel_hint {
                    self.pending_screen_working.remove(addr);
                    return None;
                }
                match self.pending_screen_working.get(addr).copied() {
                    None => {
                        self.pending_screen_working.insert(addr.to_string(), ts);
                        let cur_turn = terminals.get(addr).map(|t| t.turn).unwrap_or(0);
                        self.transitions.record(
                            addr,
                            ts,
                            "screen",
                            "working_pending",
                            "idle",
                            "idle",
                            cur_turn,
                            "await-2nd-tick",
                        );
                        return None;
                    }
                    Some(first_ts) if ts.saturating_sub(first_ts) < SCREEN_WORKING_CONFIRM_MS => {
                        return None;
                    }
                    Some(_) => {
                        self.pending_screen_working.remove(addr);
                    }
                }
            }
        } else if status.state != "working" {
            self.pending_screen_working.remove(addr);
        }

        if prev_state.as_deref() == Some(status.state.as_str()) && !bump_turn {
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
                    recent_transitions: self.transitions.snapshot(&t.address),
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

#[cfg(test)]
#[path = "state_loop_tests.rs"]
mod loop_tests;
