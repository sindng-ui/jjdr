use crate::gemini::bridge::build_override;
use crate::gemini::is_gemini_terminal;
use crate::gemini::state::GeminiStateEngine;
use crate::herdr::types::Terminal;

impl GeminiStateEngine {
    /// Overlay synthesized Gemini status onto a `Terminal`, yielding whenever `herdr-core`
    /// provides a newer native status timestamp — EXCEPT while the session is locked by
    /// `user_acked` / `user_interrupted`, where phantom native `working -> done (turn++)`
    /// churn must be suppressed and `turn` pinned until genuine new user work begins.
    pub fn overlay_terminal(&self, term: &mut Terminal) {
        let Some(ov) = self.overrides.get(&term.address) else {
            return;
        };
        if term.state != "live" {
            return;
        }
        let is_user_ack_locked =
            matches!(ov.last_event_name.as_str(), "user_acked" | "user_interrupted");
        let is_unacked_done = !is_user_ack_locked && ov.status.state == "done";
        let has_user_input = self.user_input_since_ack.contains_key(&term.address);

        if let Some(native_ms) = term.status_ms {
            if native_ms > ov.status_ms && term.status.is_some() {
                let native_state = term.status.as_ref().map(|s| s.state.as_str()).unwrap_or("");
                if is_user_ack_locked {
                    let allow_after_prompt =
                        has_user_input && matches!(native_state, "working" | "blocked" | "error");
                    if allow_after_prompt {
                        if ov.synthetic_turn > term.turn {
                            term.turn = ov.synthetic_turn;
                        }
                        return;
                    }
                } else if is_unacked_done {
                    // Never allow a newer native `idle`/empty status from herdr-core to wipe out
                    // an unacknowledged `done` completion or drop `synthetic_turn` back to 0.
                    if matches!(native_state, "working" | "blocked" | "error" | "done") {
                        if ov.synthetic_turn > term.turn {
                            term.turn = ov.synthetic_turn;
                        }
                        return;
                    }
                } else {
                    if ov.synthetic_turn > term.turn {
                        term.turn = ov.synthetic_turn;
                    }
                    return;
                }
            }
        }

        term.status = Some(ov.status.clone());
        term.status_ms = Some(ov.status_ms);
        if is_user_ack_locked {
            term.turn = ov.synthetic_turn;
        } else if ov.synthetic_turn > term.turn {
            term.turn = ov.synthetic_turn;
        }
    }

    /// Observe an incoming `herdr-core` terminal snapshot/event and apply `overlay_terminal`.
    /// - When a prompted session receives a genuine native `working`/`blocked`/`error`, clears the
    ///   post-ack lock and syncs the override so subsequent native `done` completes cleanly.
    /// - When an unprompted `user_acked` session receives phantom native `working`/`done`/turn churn,
    ///   suppresses it cleanly and records a deduplicated diagnostic entry.
    pub fn observe_native_terminal(&mut self, term: &mut Terminal, ts: u64) {
        if term.state != "live" || !is_gemini_terminal(term) {
            self.overlay_terminal(term);
            return;
        }
        let addr = term.address.clone();
        let Some(ov) = self.overrides.get(&addr).cloned() else {
            return;
        };
        let is_user_ack_locked =
            matches!(ov.last_event_name.as_str(), "user_acked" | "user_interrupted");
        if !is_user_ack_locked {
            if ov.status.state == "done" {
                let native_state = term
                    .status
                    .as_ref()
                    .map(|s| s.state.as_str())
                    .unwrap_or("");
                let native_is_newer = term
                    .status_ms
                    .map(|ms| ms > ov.status_ms)
                    .unwrap_or(false)
                    && term.status.is_some();
                if native_is_newer && matches!(native_state, "working" | "blocked" | "error") {
                    let native_ms = term.status_ms.unwrap_or(ts);
                    let next_turn = term.turn.max(ov.synthetic_turn);
                    if native_state == "working" {
                        self.worked_since_done.insert(addr.clone());
                    }
                    self.pending_hook_done.remove(&addr);
                    if let Some(st) = term.status.clone() {
                        let next_ov = build_override(
                            st,
                            native_ms,
                            next_turn,
                            ov.source,
                            "native_resumed",
                        );
                        self.overrides.insert(addr.clone(), next_ov);
                    }
                    term.turn = next_turn;
                    return;
                }
            }
            self.overlay_terminal(term);
            return;
        }

        let native_state = term
            .status
            .as_ref()
            .map(|s| s.state.as_str())
            .unwrap_or("");
        let native_is_newer = term
            .status_ms
            .map(|ms| ms > ov.status_ms)
            .unwrap_or(false)
            && term.status.is_some();
        let has_user_input = self.user_input_since_ack.contains_key(&addr);

        if native_is_newer
            && has_user_input
            && matches!(native_state, "working" | "blocked" | "error")
        {
            let next_state = native_state.to_string();
            let native_ms = term.status_ms.unwrap_or(ts);
            let native_turn = term.turn;
            if next_state == "working" {
                self.worked_since_done.insert(addr.clone());
            }
            self.acked_screen_hashes.remove(&addr);
            self.acked_at_ms.remove(&addr);
            self.pending_ack_lock.remove(&addr);
            self.user_input_since_ack.remove(&addr);
            self.pending_screen_working.remove(&addr);
            if let Some(st) = term.status.clone() {
                let next_ov =
                    build_override(st, native_ms, native_turn, ov.source, "native_resumed");
                self.overrides.insert(addr.clone(), next_ov);
            }
            self.transitions.record(
                &addr,
                ts,
                "native",
                "native_resumed",
                "idle",
                &next_state,
                native_turn,
                "after-prompt",
            );
            return;
        }

        let ghost_detected = (native_is_newer && matches!(native_state, "working" | "done"))
            || term.turn > ov.synthetic_turn;
        if ghost_detected {
            let note = format!("ghost:{}/T{}", native_state, term.turn);
            let already_logged = self
                .transitions
                .last_note(&addr)
                .map(|last| last == note)
                .unwrap_or(false);
            if !already_logged {
                self.transitions.record(
                    &addr,
                    ts,
                    "native",
                    "native_suppressed",
                    "idle",
                    "idle",
                    ov.synthetic_turn,
                    &note,
                );
            }
        }

        self.overlay_terminal(term);
    }
}
