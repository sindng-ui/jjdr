use std::collections::{HashMap, HashSet};

use crate::gemini::bridge::build_override;
use crate::gemini::fingerprint::{compute_raw_activity_hash, compute_stable_screen_fingerprint};
use crate::gemini::resolver::{build_session_diagnostics, resolve_target_address, TransitionRingLog};
use crate::gemini::screen::{analyze_gemini_screen_detailed, GeminiScreenAnalysis};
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
/// Safety-net confirmation window for hook-authorized sessions stuck in `working` when `AfterAgent`
/// hook drops/times out: requires 2 consecutive identical raw-activity idle-prompt observations >= 15s apart.
pub const HOOK_DONE_FALLBACK_CONFIRM_MS: u64 = 15_000;
/// Minimum silence since the last hook event before screen fallback may close a stuck `working` turn.
pub const HOOK_DONE_FALLBACK_MIN_SILENCE_MS: u64 = 45_000;
/// Minimum screen-quiescence interval before Screen-Only mode promotes `working -> done` (prevents tool-transition glitches).
pub const SCREEN_DONE_CONFIRM_MS: u64 = 5_000;
/// Grace window right after `done` during which 1-frame stale spinner redraws are ignored before self-healing.
pub const DONE_TO_WORKING_GRACE_MS: u64 = 2_000;
/// 2-tick confirmation window for self-healing a prematurely `done` session back to `working`.
pub const DONE_TO_WORKING_CONFIRM_MS: u64 = 1_500;
/// Minimum elapsed time after user prompt submission before a changed idle screen may infer a fast turn completed.
pub const FAST_TURN_MIN_ELAPSED_MS: u64 = 1_200;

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
    pub(super) pending_hook_done: HashMap<String, (u64, u64)>,
    pub(super) pending_screen_done: HashMap<String, (u64, u64)>,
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
        self.pending_hook_done.retain(|k, _| keep.contains(k));
        self.pending_screen_done.retain(|k, _| keep.contains(k));
        self.pending_done_to_working.retain(|k, _| keep.contains(k));
        self.transitions.retain_addresses(keep);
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
        let has_user_input = self.user_input_since_ack.contains_key(&addr);

        if status.state == "done" && prev_is_user_acked && !worked_in_turn && !has_user_input {
            return None;
        }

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
        let raw_activity_hash = compute_raw_activity_hash(raw_text);
        let analysis = analyze_gemini_screen_detailed(raw_text, prev_state.as_deref());
        self.apply_screen_fallback_preparsed_with_activity(
            terminals,
            addr,
            tail_hash,
            raw_activity_hash,
            analysis,
            ts,
        )
        .transition
    }

    /// Lock-friendly variant taking pre-computed `tail_hash` and `GeminiScreenAnalysis`
    /// calculated outside `terminals.write()`.
    pub fn apply_screen_fallback_preparsed(
        &mut self,
        terminals: &mut HashMap<String, Terminal>,
        addr: &str,
        tail_hash: u64,
        analysis: GeminiScreenAnalysis,
        ts: u64,
    ) -> Option<(String, bool)> {
        self.apply_screen_fallback_preparsed_with_recheck(terminals, addr, tail_hash, analysis, ts)
            .transition
    }

    /// Lock-friendly variant that also reports when 2-tick hysteresis requires a forced
    /// follow-up preview recheck even if the raw terminal text hash does not change.
    pub fn apply_screen_fallback_preparsed_with_recheck(
        &mut self,
        terminals: &mut HashMap<String, Terminal>,
        addr: &str,
        tail_hash: u64,
        analysis: GeminiScreenAnalysis,
        ts: u64,
    ) -> ScreenFallbackOutcome {
        self.apply_screen_fallback_preparsed_with_activity(
            terminals,
            addr,
            tail_hash,
            tail_hash,
            analysis,
            ts,
        )
    }

    /// Full lock-friendly variant accepting both `tail_hash` (noise-resistant for post-ack lock)
    /// and `raw_activity_hash` (spinner/timer/output sensitive for live work vs done confirmation).
    pub fn apply_screen_fallback_preparsed_with_activity(
        &mut self,
        terminals: &mut HashMap<String, Terminal>,
        addr: &str,
        tail_hash: u64,
        raw_activity_hash: u64,
        analysis: GeminiScreenAnalysis,
        ts: u64,
    ) -> ScreenFallbackOutcome {
        let none = ScreenFallbackOutcome {
            transition: None,
            recheck_after_ms: None,
        };
        let (prev_state, prev_kind) = match terminals.get(addr) {
            Some(t) if t.state == "live" && is_gemini_terminal(t) => (
                t.status.as_ref().map(|s| s.state.clone()),
                t.status.as_ref().and_then(|s| s.kind.clone()),
            ),
            _ => return none,
        };

        let prev_raw_hash = self
            .last_raw_activity_hashes
            .insert(addr.to_string(), raw_activity_hash);
        let raw_changed = prev_raw_hash.map(|h| h != raw_activity_hash).unwrap_or(false);
        self.last_screen_hashes.insert(addr.to_string(), tail_hash);

        let prev_is_user_acked = self
            .overrides
            .get(addr)
            .map(|o| matches!(o.last_event_name.as_str(), "user_acked" | "user_interrupted"))
            .unwrap_or(false);
        let user_input_ts = self.user_input_since_ack.get(addr).copied();
        let has_user_input = user_input_ts.is_some();

        if prev_is_user_acked && !has_user_input {
            let in_reanchor = self
                .acked_at_ms
                .get(addr)
                .map(|&ack_ts| ts.saturating_sub(ack_ts) < ACK_REANCHOR_WINDOW_MS)
                .unwrap_or(false);
            if self.pending_ack_lock.remove(addr) || in_reanchor {
                self.acked_screen_hashes.insert(addr.to_string(), tail_hash);
                self.pending_screen_working.remove(addr);
                self.pending_hook_done.remove(addr);
                self.pending_screen_done.remove(addr);
                return none;
            }
        }

        if !has_user_input && self.acked_screen_hashes.get(addr) == Some(&tail_hash) {
            self.pending_screen_working.remove(addr);
            self.pending_hook_done.remove(addr);
            self.pending_screen_done.remove(addr);
            return none;
        }

        // Fast-turn safety net (Screen-Only): if the user submitted a prompt after acking,
        // the screen fingerprint changed, and Gemini already returned to an idle input bar
        // before a poll caught the spinner, infer that the turn completed cleanly.
        let fast_turn_done = if analysis.status.is_none()
            && has_user_input
            && prev_is_user_acked
            && analysis.has_active_input
            && !analysis.has_live_cancel_hint
            && !self.has_hook_authority(addr)
            && !self.has_recent_hook(addr, ts, HOOK_AUTHORITY_WINDOW_MS)
            && self.acked_screen_hashes.get(addr).is_some_and(|&h| h != tail_hash)
            && user_input_ts
                .map(|in_ts| ts.saturating_sub(in_ts) >= FAST_TURN_MIN_ELAPSED_MS)
                .unwrap_or(false)
        {
            Some((
                Status {
                    state: "done".to_string(),
                    app: Some("gemini".to_string()),
                    kind: None,
                    msg: Some("Turn complete".to_string()),
                    progress: None,
                    title: None,
                },
                true,
            ))
        } else {
            None
        };

        let is_fast_turn_done = fast_turn_done.is_some();
        let Some((status, bump_turn)) = analysis.status.or(fast_turn_done) else {
            self.pending_screen_working.remove(addr);
            self.pending_hook_done.remove(addr);
            self.pending_screen_done.remove(addr);
            self.pending_done_to_working.remove(addr);
            return none;
        };

        let recovering_from_blocked =
            prev_state.as_deref() == Some("blocked") && status.state == "working";
        // Security Warning / Folder Trust / Policy Update / Loop Detection dialogs often do NOT emit
        // a Gemini `Notification` hook (or emit a generic `question` notification) even in hook-authorized
        // sessions. Allow screen-detected `blocked(permission)` entry and `question -> permission` upgrade.
        let upgrading_blocked_kind = prev_state.as_deref() == Some("blocked")
            && status.state == "blocked"
            && prev_kind.as_deref() != Some("permission")
            && status.kind.as_deref() == Some("permission");
        let entering_blocked =
            (status.state == "blocked" && prev_state.as_deref() != Some("blocked"))
                || upgrading_blocked_kind;

        // Self-healing recovery: if an unacknowledged `done` session (e.g. premature AfterAgent,
        // native done, or fallback) is clearly still actively working on screen (live cancel hint
        // or changing active working signal), recover back to `working` after a short 2s grace +
        // 1.5s 2-tick confirmation so the running spinner never stays stuck on false Ready.
        let mut used_done_working_recovery = false;
        let can_recover_done_to_working = prev_state.as_deref() == Some("done")
            && !prev_is_user_acked
            && status.state == "working"
            && (analysis.has_live_cancel_hint || (analysis.has_active_working_signal && raw_changed));
        if can_recover_done_to_working {
            let done_since_ms = self
                .overrides
                .get(addr)
                .map(|o| o.status_ms)
                .or_else(|| terminals.get(addr).and_then(|t| t.status_ms))
                .unwrap_or(0);
            let since_done = ts.saturating_sub(done_since_ms);
            if since_done < DONE_TO_WORKING_GRACE_MS && !raw_changed {
                return ScreenFallbackOutcome {
                    transition: None,
                    recheck_after_ms: Some(
                        DONE_TO_WORKING_GRACE_MS
                            .saturating_sub(since_done)
                            .saturating_add(200),
                    ),
                };
            }
            match self.pending_done_to_working.get(addr).copied() {
                None => {
                    self.pending_done_to_working
                        .insert(addr.to_string(), (ts, raw_activity_hash));
                    return ScreenFallbackOutcome {
                        transition: None,
                        recheck_after_ms: Some(DONE_TO_WORKING_CONFIRM_MS + 200),
                    };
                }
                Some((first_ts, _))
                    if ts.saturating_sub(first_ts) < DONE_TO_WORKING_CONFIRM_MS =>
                {
                    let remaining = DONE_TO_WORKING_CONFIRM_MS
                        .saturating_sub(ts.saturating_sub(first_ts))
                        .saturating_add(200);
                    return ScreenFallbackOutcome {
                        transition: None,
                        recheck_after_ms: Some(remaining),
                    };
                }
                Some(_) => {
                    self.pending_done_to_working.remove(addr);
                    used_done_working_recovery = true;
                }
            }
        } else {
            self.pending_done_to_working.remove(addr);
        }

        // Safety net for hook-authorized sessions where `AfterAgent` hook dropped or timed out:
        // if the terminal is still `working` and the screen stably shows an identical raw-activity
        // idle input bar (no live cancel hint) across 2 observations >= 15s apart after >= 45s of
        // hook silence, promote cleanly to `done` so the session never stays stuck in `working`.
        let hook_controlled =
            self.has_hook_authority(addr) || self.has_recent_hook(addr, ts, HOOK_AUTHORITY_WINDOW_MS);
        let mut used_hook_done_fallback = false;
        if !recovering_from_blocked
            && !entering_blocked
            && !used_done_working_recovery
            && hook_controlled
        {
            self.pending_screen_done.remove(addr);
            let can_try_hook_done = prev_state.as_deref() == Some("working")
                && status.state == "done"
                && analysis.has_active_input
                && !analysis.has_live_cancel_hint;
            if !can_try_hook_done {
                self.pending_hook_done.remove(addr);
                return none;
            }
            let last_hook_ms = self.overrides.get(addr).map(|o| o.status_ms).unwrap_or(0);
            if ts.saturating_sub(last_hook_ms) < HOOK_DONE_FALLBACK_MIN_SILENCE_MS {
                let remaining = HOOK_DONE_FALLBACK_MIN_SILENCE_MS
                    .saturating_sub(ts.saturating_sub(last_hook_ms))
                    .saturating_add(200);
                return ScreenFallbackOutcome {
                    transition: None,
                    recheck_after_ms: Some(remaining),
                };
            }
            match self.pending_hook_done.get(addr).copied() {
                None => {
                    self.pending_hook_done
                        .insert(addr.to_string(), (ts, raw_activity_hash));
                    return ScreenFallbackOutcome {
                        transition: None,
                        recheck_after_ms: Some(HOOK_DONE_FALLBACK_CONFIRM_MS + 200),
                    };
                }
                Some((_, prev_hash)) if prev_hash != raw_activity_hash => {
                    // Screen content, spinner, or timer is still changing -> Gemini is actively working!
                    self.pending_hook_done
                        .insert(addr.to_string(), (ts, raw_activity_hash));
                    let cur_turn = terminals.get(addr).map(|t| t.turn).unwrap_or(0);
                    self.transitions.record(
                        addr,
                        ts,
                        "screen",
                        "screen_done_reset",
                        "working",
                        "working",
                        cur_turn,
                        "screen-changed",
                    );
                    return ScreenFallbackOutcome {
                        transition: None,
                        recheck_after_ms: Some(HOOK_DONE_FALLBACK_CONFIRM_MS + 200),
                    };
                }
                Some((first_ts, _)) if ts.saturating_sub(first_ts) < HOOK_DONE_FALLBACK_CONFIRM_MS => {
                    let remaining = HOOK_DONE_FALLBACK_CONFIRM_MS
                        .saturating_sub(ts.saturating_sub(first_ts))
                        .saturating_add(200);
                    return ScreenFallbackOutcome {
                        transition: None,
                        recheck_after_ms: Some(remaining),
                    };
                }
                Some(_) => {
                    self.pending_hook_done.remove(addr);
                    used_hook_done_fallback = true;
                }
            }
        } else if !used_done_working_recovery {
            self.pending_hook_done.remove(addr);
            // Screen-Only mode: require 2-tick identical raw-activity quiescence (>= 5s) before
            // promoting `working -> done` so tool-transition pauses never trigger false Ready.
            if prev_state.as_deref() == Some("working")
                && status.state == "done"
                && !is_fast_turn_done
            {
                match self.pending_screen_done.get(addr).copied() {
                    None => {
                        self.pending_screen_done
                            .insert(addr.to_string(), (ts, raw_activity_hash));
                        return ScreenFallbackOutcome {
                            transition: None,
                            recheck_after_ms: Some(SCREEN_DONE_CONFIRM_MS + 200),
                        };
                    }
                    Some((_, prev_hash)) if prev_hash != raw_activity_hash => {
                        self.pending_screen_done
                            .insert(addr.to_string(), (ts, raw_activity_hash));
                        let cur_turn = terminals.get(addr).map(|t| t.turn).unwrap_or(0);
                        self.transitions.record(
                            addr,
                            ts,
                            "screen",
                            "screen_done_reset",
                            "working",
                            "working",
                            cur_turn,
                            "screen-changed",
                        );
                        return ScreenFallbackOutcome {
                            transition: None,
                            recheck_after_ms: Some(SCREEN_DONE_CONFIRM_MS + 200),
                        };
                    }
                    Some((first_ts, _)) if ts.saturating_sub(first_ts) < SCREEN_DONE_CONFIRM_MS => {
                        let remaining = SCREEN_DONE_CONFIRM_MS
                            .saturating_sub(ts.saturating_sub(first_ts))
                            .saturating_add(200);
                        return ScreenFallbackOutcome {
                            transition: None,
                            recheck_after_ms: Some(remaining),
                        };
                    }
                    Some(_) => {
                        self.pending_screen_done.remove(addr);
                    }
                }
            } else {
                self.pending_screen_done.remove(addr);
            }
        }

        if prev_is_user_acked {
            if matches!(status.state.as_str(), "done" | "error") && !has_user_input {
                return none;
            }
            if status.state == "working" && !has_user_input {
                if analysis.has_active_input && !analysis.has_live_cancel_hint {
                    self.pending_screen_working.remove(addr);
                    return none;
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
                        return ScreenFallbackOutcome {
                            transition: None,
                            recheck_after_ms: Some(SCREEN_WORKING_CONFIRM_MS + 200),
                        };
                    }
                    Some(first_ts) if ts.saturating_sub(first_ts) < SCREEN_WORKING_CONFIRM_MS => {
                        let remaining = SCREEN_WORKING_CONFIRM_MS
                            .saturating_sub(ts.saturating_sub(first_ts))
                            .saturating_add(200);
                        return ScreenFallbackOutcome {
                            transition: None,
                            recheck_after_ms: Some(remaining),
                        };
                    }
                    Some(_) => {
                        self.pending_screen_working.remove(addr);
                    }
                }
            }
        } else if status.state != "working" {
            self.pending_screen_working.remove(addr);
        }

        if prev_state.as_deref() == Some(status.state.as_str())
            && !bump_turn
            && !upgrading_blocked_kind
        {
            return none;
        }

        ScreenFallbackOutcome {
            transition: self.apply_event(
                terminals,
                addr,
                "",
                "",
                status,
                bump_turn,
                ts,
                GeminiStatusSource::Screen,
                if used_done_working_recovery {
                    "screen_working_recovery"
                } else if used_hook_done_fallback {
                    "screen_done_fallback"
                } else {
                    "screen_fallback"
                },
            ),
            recheck_after_ms: None,
        }
    }

    /// Return diagnostic status entries for all live Gemini terminals (Hook vs Screen mode).
    pub fn diagnostics_for_terminals(
        &self,
        terminals: &HashMap<String, Terminal>,
    ) -> Vec<GeminiSessionDiagnostic> {
        build_session_diagnostics(
            terminals,
            &self.overrides,
            &self.hook_sessions,
            &self.acked_screen_hashes,
            &self.pending_ack_lock,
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
