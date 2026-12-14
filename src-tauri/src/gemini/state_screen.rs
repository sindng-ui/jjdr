use std::collections::HashMap;

use crate::gemini::done_gate::{
    advance_quiet_window, evaluate_pending_after_agent, AfterAgentCheck, QuietStepDecision,
    AFTER_AGENT_BG_QUIET_CONFIRM_MS, HOOK_DONE_FALLBACK_CONFIRM_MS, HOOK_DONE_FALLBACK_MIN_SAMPLES,
    HOOK_DONE_FALLBACK_MIN_SILENCE_MS, HOOK_DONE_TITLE_READY_CONFIRM_MS,
    HOOK_DONE_TITLE_READY_MIN_SILENCE_MS, SCREEN_DONE_CONFIRM_MS, SCREEN_DONE_MIN_SAMPLES,
    SCREEN_DONE_TITLE_READY_CONFIRM_MS,
};
use crate::gemini::fingerprint::{compute_raw_activity_hash, compute_stable_screen_fingerprint};
use crate::gemini::screen::{analyze_gemini_screen_detailed, GeminiScreenAnalysis};
use crate::gemini::state::{
    GeminiStateEngine, ScreenFallbackOutcome, ACK_REANCHOR_WINDOW_MS, DONE_TO_WORKING_CONFIRM_MS,
    DONE_TO_WORKING_GRACE_MS, FAST_TURN_MIN_ELAPSED_MS, HOOK_AUTHORITY_WINDOW_MS,
    SCREEN_WORKING_CONFIRM_MS,
};
use crate::gemini::title::{parse_gemini_title, GeminiTitleSignal};
use crate::gemini::GeminiStatusSource;
use crate::herdr::types::{Status, Terminal};

impl GeminiStateEngine {
    /// Passive Layer-2 screen parser fallback invoked when `terminal.read` completes.
    /// Enforces permanent Hook authority, OSC 0 title veto, 4s post-ack re-anchor stabilization,
    /// noise-resistant content fingerprint locking, and multi-sample quiescence verification.
    pub fn apply_screen_fallback(
        &mut self,
        terminals: &mut HashMap<String, Terminal>,
        addr: &str,
        raw_text: &str,
        ts: u64,
    ) -> Option<(String, bool)> {
        let prev_state = match terminals.get(addr) {
            Some(t) if t.state == "live" && self.is_tracked_gemini(t) => {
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

    /// Lock-friendly variant that also reports when multi-tick hysteresis requires a forced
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
        let (prev_state, prev_kind, title_sig) = match terminals.get(addr) {
            Some(t) if t.state == "live" && self.is_tracked_gemini(t) => (
                t.status.as_ref().map(|s| s.state.clone()),
                t.status.as_ref().and_then(|s| s.kind.clone()),
                parse_gemini_title(&t.title),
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

        // Priority 1: Pending `AfterAgent` hook quiescence gate.
        if self.pending_after_agent.contains_key(addr) {
            let real_perm_preempt = analysis
                .status
                .as_ref()
                .is_some_and(|(s, _)| {
                    s.state == "blocked" && s.kind.as_deref() == Some("permission")
                })
                && !analysis.has_live_cancel_hint
                && !analysis.has_active_foreground_shell
                && title_sig != GeminiTitleSignal::Working;
            if real_perm_preempt {
                self.pending_after_agent.remove(addr);
            } else if let Some(mut pending) = self.pending_after_agent.remove(addr) {
                let cur_turn = terminals.get(addr).map(|t| t.turn).unwrap_or(0);
                match evaluate_pending_after_agent(
                    &mut pending,
                    ts,
                    raw_activity_hash,
                    title_sig,
                    &analysis,
                ) {
                    AfterAgentCheck::CancelBusy => {
                        self.transitions.record(
                            addr,
                            ts,
                            "screen",
                            "after_agent_cancelled",
                            "working",
                            "working",
                            cur_turn,
                            "still-busy",
                        );
                        return none;
                    }
                    AfterAgentCheck::Hold {
                        recheck_after_ms,
                        note,
                    } => {
                        self.pending_after_agent.insert(addr.to_string(), pending);
                        if let Some(n) = note {
                            if self.transitions.last_note(addr) != Some(n) {
                                self.transitions.record(
                                    addr,
                                    ts,
                                    "screen",
                                    "after_agent_held",
                                    "working",
                                    "working",
                                    cur_turn,
                                    n,
                                );
                            }
                        }
                        return ScreenFallbackOutcome {
                            transition: None,
                            recheck_after_ms: Some(recheck_after_ms),
                        };
                    }
                    AfterAgentCheck::Commit => {
                        let transition = self.apply_event(
                            terminals,
                            addr,
                            "",
                            "",
                            pending.status,
                            pending.bump_turn,
                            ts,
                            GeminiStatusSource::Hook,
                            "AfterAgent",
                        );
                        return ScreenFallbackOutcome {
                            transition,
                            recheck_after_ms: None,
                        };
                    }
                }
            }
        }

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

        // Fast-turn safety net (Screen-Only): routed through `pending_screen_done` quiescence so
        // prompt echo right after Enter never triggers premature completion.
        let fast_turn_done = if analysis.status.is_none()
            && has_user_input
            && prev_is_user_acked
            && analysis.has_active_input
            && !analysis.has_live_cancel_hint
            && !analysis.has_active_working_signal
            && !analysis.has_active_foreground_shell
            && !title_sig.is_busy()
            && !self.has_hook_authority(addr)
            && !self.has_recent_hook(addr, ts, HOOK_AUTHORITY_WINDOW_MS)
            && self
                .acked_screen_hashes
                .get(addr)
                .is_some_and(|&h| h != tail_hash)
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

        if status.state == "blocked" && title_sig == GeminiTitleSignal::Working {
            return none;
        }

        let recovering_from_blocked =
            prev_state.as_deref() == Some("blocked") && status.state == "working";
        let upgrading_blocked_kind = prev_state.as_deref() == Some("blocked")
            && status.state == "blocked"
            && prev_kind.as_deref() != Some("permission")
            && status.kind.as_deref() == Some("permission");
        let entering_blocked =
            (status.state == "blocked" && prev_state.as_deref() != Some("blocked"))
                || upgrading_blocked_kind;

        // Self-healing recovery: if an unacknowledged `done` session is still actively working,
        // recover back to `working` after a short 2s grace + 1.5s 2-tick confirmation.
        let mut used_done_working_recovery = false;
        let can_recover_done_to_working = prev_state.as_deref() == Some("done")
            && !prev_is_user_acked
            && status.state == "working"
            && (title_sig == GeminiTitleSignal::Working
                || analysis.has_live_cancel_hint
                || analysis.has_active_foreground_shell
                || (analysis.has_active_working_signal && raw_changed));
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

        // Unified quiescence gate for `HOOK_DONE_FALLBACK` and `SCREEN_DONE` (including `fast_turn_done`).
        let hard_busy_veto = title_sig.is_busy()
            || analysis.has_live_cancel_hint
            || analysis.has_active_working_signal
            || analysis.has_active_foreground_shell;
        let hook_controlled = self.has_hook_authority(addr)
            || self.has_recent_hook(addr, ts, HOOK_AUTHORITY_WINDOW_MS);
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
                && !hard_busy_veto;
            if !can_try_hook_done {
                self.pending_hook_done.remove(addr);
                return none;
            }
            let last_hook_ms = self.overrides.get(addr).map(|o| o.status_ms).unwrap_or(0);
            let min_silence = if title_sig == GeminiTitleSignal::Ready {
                HOOK_DONE_TITLE_READY_MIN_SILENCE_MS
            } else {
                HOOK_DONE_FALLBACK_MIN_SILENCE_MS
            };
            let since_hook = ts.saturating_sub(last_hook_ms);
            if since_hook < min_silence {
                return ScreenFallbackOutcome {
                    transition: None,
                    recheck_after_ms: Some(
                        min_silence.saturating_sub(since_hook).saturating_add(200),
                    ),
                };
            }
            let (req_ms, req_samples) = if title_sig == GeminiTitleSignal::Ready {
                if analysis.has_background_processes {
                    (AFTER_AGENT_BG_QUIET_CONFIRM_MS, 3)
                } else {
                    (HOOK_DONE_TITLE_READY_CONFIRM_MS, 2)
                }
            } else {
                (HOOK_DONE_FALLBACK_CONFIRM_MS, HOOK_DONE_FALLBACK_MIN_SAMPLES)
            };
            let mut slot = self.pending_hook_done.remove(addr);
            match advance_quiet_window(&mut slot, ts, raw_activity_hash, req_ms, req_samples) {
                QuietStepDecision::Pending {
                    recheck_after_ms,
                    reset_reason,
                } => {
                    if let Some(tracker) = slot {
                        self.pending_hook_done.insert(addr.to_string(), tracker);
                    }
                    if let Some(reason) = reset_reason {
                        let cur_turn = terminals.get(addr).map(|t| t.turn).unwrap_or(0);
                        self.transitions.record(
                            addr,
                            ts,
                            "screen",
                            "screen_done_reset",
                            "working",
                            "working",
                            cur_turn,
                            reason,
                        );
                    }
                    return ScreenFallbackOutcome {
                        transition: None,
                        recheck_after_ms: Some(recheck_after_ms),
                    };
                }
                QuietStepDecision::Confirmed => {
                    used_hook_done_fallback = true;
                }
            }
        } else if !used_done_working_recovery {
            self.pending_hook_done.remove(addr);
            if (prev_state.as_deref() == Some("working") || is_fast_turn_done)
                && status.state == "done"
            {
                if hard_busy_veto {
                    self.pending_screen_done.remove(addr);
                    return none;
                }
                let (req_ms, req_samples) = if title_sig == GeminiTitleSignal::Ready {
                    if analysis.has_background_processes {
                        (AFTER_AGENT_BG_QUIET_CONFIRM_MS, 3)
                    } else {
                        (SCREEN_DONE_TITLE_READY_CONFIRM_MS, 2)
                    }
                } else {
                    (SCREEN_DONE_CONFIRM_MS, SCREEN_DONE_MIN_SAMPLES)
                };
                let mut slot = self.pending_screen_done.remove(addr);
                match advance_quiet_window(&mut slot, ts, raw_activity_hash, req_ms, req_samples) {
                    QuietStepDecision::Pending {
                        recheck_after_ms,
                        reset_reason,
                    } => {
                        if let Some(tracker) = slot {
                            self.pending_screen_done.insert(addr.to_string(), tracker);
                        }
                        if let Some(reason) = reset_reason {
                            let cur_turn = terminals.get(addr).map(|t| t.turn).unwrap_or(0);
                            self.transitions.record(
                                addr,
                                ts,
                                "screen",
                                "screen_done_reset",
                                "working",
                                "working",
                                cur_turn,
                                reason,
                            );
                        }
                        return ScreenFallbackOutcome {
                            transition: None,
                            recheck_after_ms: Some(recheck_after_ms),
                        };
                    }
                    QuietStepDecision::Confirmed => {}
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
}
