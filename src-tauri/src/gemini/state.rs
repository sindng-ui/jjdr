use std::collections::{HashMap, HashSet};

use crate::gemini::bridge::build_override;
pub use crate::gemini::done_gate::{
    AFTER_AGENT_BG_QUIET_CONFIRM_MS, AFTER_AGENT_BUSY_CANCEL_MS, AFTER_AGENT_MIN_WAIT_MS,
    AFTER_AGENT_QUIET_CONFIRM_MS, HOOK_DONE_FALLBACK_CONFIRM_MS, HOOK_DONE_FALLBACK_MIN_SAMPLES,
    HOOK_DONE_FALLBACK_MIN_SILENCE_MS, HOOK_DONE_TITLE_READY_CONFIRM_MS,
    HOOK_DONE_TITLE_READY_MIN_SILENCE_MS, SCREEN_DONE_CONFIRM_MS, SCREEN_DONE_MIN_SAMPLES,
    SCREEN_DONE_TITLE_READY_CONFIRM_MS,
};
use crate::gemini::done_gate::{PendingAfterAgent, QuietWindowTracker};
use crate::gemini::fingerprint::compute_stable_screen_fingerprint;
use crate::gemini::resolver::{build_session_diagnostics, resolve_target_address, TransitionRingLog};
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
/// Grace window right after `done` during which 1-frame stale spinner redraws are ignored before self-healing.
pub const DONE_TO_WORKING_GRACE_MS: u64 = 2_000;
/// 2-tick confirmation window for self-healing a prematurely `done` session back to `working`.
pub const DONE_TO_WORKING_CONFIRM_MS: u64 = 1_500;
/// Minimum elapsed time after user prompt submission before a changed idle screen may infer a fast turn completed.
pub const FAST_TURN_MIN_ELAPSED_MS: u64 = 1_200;

/// Outcome of `apply_hook_event`: distinguishes immediate transitions from deferred `AfterAgent`
/// quiescence verification so the hub can trigger immediate + delayed preview checks without
/// prematurely broadcasting `done` to the UI.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApplyEventOutcome {
    pub address: String,
    pub should_preview: bool,
    pub verify_done_after_ms: Option<u64>,
    pub mutated_terminal: bool,
}

/// Backwards-compatible alias delegating to the noise-resistant content fingerprint.
pub fn compute_screen_tail_hash(raw_text: &str) -> u64 {
    compute_stable_screen_fingerprint(raw_text)
}

/// Outcome of Layer-2 screen fallback arbitration, including an optional follow-up
/// recheck delay when 2-tick hysteresis recorded its 1st confirmation observation.
#[derive(Debug, Clone)]
pub struct ScreenFallbackOutcome {
    pub transition: Option<(String, bool)>,
    pub recheck_after_ms: Option<u64>,
}

/// Pure, testable state engine for Gemini CLI status overrides, terminal matching,
/// user-approval recovery, acknowledgement locking, and Layer-2 screen fallback arbitration.
#[derive(Debug, Default)]
pub struct GeminiStateEngine {
    pub(super) overrides: HashMap<String, GeminiStatusOverride>,
    pub(super) hook_sessions: HashSet<String>,
    pub(super) worked_since_done: HashSet<String>,
    pub(super) last_screen_hashes: HashMap<String, u64>,
    pub(super) last_raw_activity_hashes: HashMap<String, u64>,
    pub(super) acked_screen_hashes: HashMap<String, u64>,
    pub(super) acked_at_ms: HashMap<String, u64>,
    pub(super) pending_ack_lock: HashSet<String>,
    pub(super) user_input_since_ack: HashMap<String, u64>,
    pub(super) pending_screen_working: HashMap<String, u64>,
    pub(super) pending_after_agent: HashMap<String, PendingAfterAgent>,
    pub(super) pending_hook_done: HashMap<String, QuietWindowTracker>,
    pub(super) pending_screen_done: HashMap<String, QuietWindowTracker>,
    pub(super) pending_done_to_working: HashMap<String, (u64, u64)>,
    pub(super) transitions: TransitionRingLog,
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
        self.last_raw_activity_hashes.remove(addr);
        self.acked_screen_hashes.remove(addr);
        self.acked_at_ms.remove(addr);
        self.pending_ack_lock.remove(addr);
        self.user_input_since_ack.remove(addr);
        self.pending_screen_working.remove(addr);
        self.pending_after_agent.remove(addr);
        self.pending_hook_done.remove(addr);
        self.pending_screen_done.remove(addr);
        self.pending_done_to_working.remove(addr);
        self.transitions.remove(addr);
    }

    pub fn retain_addresses(&mut self, keep: &HashSet<String>) {
        self.overrides.retain(|k, _| keep.contains(k));
        self.hook_sessions.retain(|k| keep.contains(k));
        self.worked_since_done.retain(|k| keep.contains(k));
        self.last_screen_hashes.retain(|k, _| keep.contains(k));
        self.last_raw_activity_hashes.retain(|k, _| keep.contains(k));
        self.acked_screen_hashes.retain(|k, _| keep.contains(k));
        self.acked_at_ms.retain(|k, _| keep.contains(k));
        self.pending_ack_lock.retain(|k| keep.contains(k));
        self.user_input_since_ack.retain(|k, _| keep.contains(k));
        self.pending_screen_working.retain(|k, _| keep.contains(k));
        self.pending_after_agent.retain(|k, _| keep.contains(k));
        self.pending_hook_done.retain(|k, _| keep.contains(k));
        self.pending_screen_done.retain(|k, _| keep.contains(k));
        self.pending_done_to_working.retain(|k, _| keep.contains(k));
        self.transitions.retain_addresses(keep);
    }

    pub fn has_pending_done(&self, addr: &str) -> bool {
        self.pending_after_agent.contains_key(addr)
            || self.pending_hook_done.contains_key(addr)
            || self.pending_screen_done.contains_key(addr)
    }

    pub fn is_tracked_gemini(&self, term: &Terminal) -> bool {
        is_gemini_terminal(term) || self.overrides.contains_key(&term.address)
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

    pub fn resolve_target_address(
        terminals: &HashMap<String, Terminal>,
        terminal_id: &str,
        jjdr_addr: &str,
        cwd: &str,
    ) -> Option<String> {
        resolve_target_address(terminals, terminal_id, jjdr_addr, cwd)
    }

    /// Production entry point for incoming Gemini CLI UDP hook events.
    /// Gates `AfterAgent` completions behind terminal quiescence verification so premature
    /// `AfterAgent` fires never flash `done` ("확인/완료") while the terminal is still working.
    #[allow(clippy::too_many_arguments)]
    pub fn apply_hook_event(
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
    ) -> Option<ApplyEventOutcome> {
        if source == GeminiStatusSource::Hook && event_name == "AfterAgent" && status.state == "done"
        {
            let addr = Self::resolve_target_address(terminals, terminal_id, jjdr_addr, cwd)?;
            let term = terminals.get(&addr)?;
            if term.state != "live" || !self.is_tracked_gemini(term) {
                return None;
            }
            let prev_ov = self.overrides.get(&addr);
            if prev_ov.is_some_and(|prev| ts < prev.status_ms) {
                return None;
            }
            self.hook_sessions.insert(addr.clone());

            let prev_is_user_acked = prev_ov
                .map(|o| matches!(o.last_event_name.as_str(), "user_acked" | "user_interrupted"))
                .unwrap_or(false);
            let worked_in_turn = self.worked_since_done.contains(&addr);
            let has_user_input = self.user_input_since_ack.contains_key(&addr);
            if (prev_is_user_acked && !worked_in_turn && !has_user_input)
                || prev_ov.map(|o| o.status.state.as_str()) == Some("done")
                || (prev_ov.is_some() && !worked_in_turn && !has_user_input)
            {
                return None;
            }

            let from_state = term
                .status
                .as_ref()
                .map(|s| s.state.clone())
                .unwrap_or_else(|| "idle".to_string());
            let cur_turn = prev_ov.map(|o| o.synthetic_turn).unwrap_or(0).max(term.turn);
            self.pending_after_agent.insert(
                addr.clone(),
                PendingAfterAgent {
                    status,
                    bump_turn,
                    received_ms: ts,
                    quiet: None,
                },
            );
            self.transitions.record(
                &addr,
                ts,
                "hook",
                "after_agent_queued",
                &from_state,
                &from_state,
                cur_turn,
                "verify-quiet",
            );
            return Some(ApplyEventOutcome {
                address: addr,
                should_preview: true,
                verify_done_after_ms: Some(AFTER_AGENT_QUIET_CONFIRM_MS.saturating_add(200)),
                mutated_terminal: false,
            });
        }

        let (address, should_preview) = self.apply_event(
            terminals,
            terminal_id,
            jjdr_addr,
            cwd,
            status,
            bump_turn,
            ts,
            source,
            event_name,
        )?;
        Some(ApplyEventOutcome {
            address,
            should_preview,
            verify_done_after_ms: None,
            mutated_terminal: true,
        })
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
        let is_tracked = terminals
            .get(&addr)
            .map(|t| t.state == "live" && self.is_tracked_gemini(t))
            .unwrap_or(false);
        if !is_tracked {
            return None;
        }
        let term = terminals.get_mut(&addr)?;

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
        let has_user_input = self.user_input_since_ack.contains_key(&addr);

        if status.state == "done" && prev_is_user_acked && !worked_in_turn && !has_user_input {
            return None;
        }

        self.pending_after_agent.remove(&addr);
        if status.state == "working" {
            self.worked_since_done.insert(addr.clone());
            self.acked_screen_hashes.remove(&addr);
            self.acked_at_ms.remove(&addr);
            self.pending_ack_lock.remove(&addr);
            self.user_input_since_ack.remove(&addr);
            self.pending_screen_working.remove(&addr);
            self.pending_hook_done.remove(&addr);
            self.pending_screen_done.remove(&addr);
            self.pending_done_to_working.remove(&addr);
        } else if status.state == "done" || status.state == "idle" {
            self.worked_since_done.remove(&addr);
            self.pending_screen_working.remove(&addr);
            self.pending_hook_done.remove(&addr);
            self.pending_screen_done.remove(&addr);
            self.pending_done_to_working.remove(&addr);
            if status.state == "done" {
                self.user_input_since_ack.remove(&addr);
                self.acked_screen_hashes.remove(&addr);
                self.acked_at_ms.remove(&addr);
                self.pending_ack_lock.remove(&addr);
            }
        }

        let prev_turn = prev_ov
            .map(|o| o.synthetic_turn)
            .unwrap_or(0)
            .max(term.turn);
        let is_duplicate_done = bump_turn
            && status.state == "done"
            && (prev_ov.map(|o| o.status.state.as_str()) == Some("done")
                || (prev_ov.is_some() && !worked_in_turn && !has_user_input));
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
        self.user_input_since_ack.insert(addr.to_string(), ts);
        self.pending_ack_lock.remove(addr);
        self.acked_at_ms.remove(addr);
        self.pending_screen_working.remove(addr);
        self.pending_after_agent.remove(addr);
        self.pending_hook_done.remove(addr);
        self.pending_screen_done.remove(addr);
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
        self.pending_after_agent.remove(addr);
        self.pending_hook_done.remove(addr);
        self.pending_screen_done.remove(addr);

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
        self.pending_after_agent.remove(addr);
        self.pending_hook_done.remove(addr);
        self.pending_screen_done.remove(addr);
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
        self.pending_after_agent.remove(addr);
        self.pending_hook_done.remove(addr);
        self.pending_screen_done.remove(addr);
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

    /// Return diagnostic status entries for all live Gemini terminals (Hook vs Screen mode).
    pub fn diagnostics_for_terminals(
        &self,
        terminals: &HashMap<String, Terminal>,
    ) -> Vec<GeminiSessionDiagnostic> {
        let mut pending_done_addrs = HashSet::new();
        pending_done_addrs.extend(self.pending_after_agent.keys().cloned());
        pending_done_addrs.extend(self.pending_hook_done.keys().cloned());
        pending_done_addrs.extend(self.pending_screen_done.keys().cloned());
        build_session_diagnostics(
            terminals,
            &self.overrides,
            &self.hook_sessions,
            &self.acked_screen_hashes,
            &self.pending_ack_lock,
            &pending_done_addrs,
            &self.transitions,
        )
    }
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "state_loop_tests.rs"]
mod loop_tests;

#[cfg(test)]
#[path = "done_gate_tests.rs"]
mod done_gate_tests;
