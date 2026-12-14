use crate::gemini::bridge::build_override;
use crate::gemini::state::GeminiStateEngine;
use crate::gemini::title::{parse_gemini_title, GeminiTitleSignal};
use crate::gemini::GeminiStatusSource;
use crate::herdr::types::{Status, Terminal};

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
        let is_working_protected = !is_user_ack_locked
            && ov.status.state == "working"
            && ov.last_event_name != "native_resumed";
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
                } else if is_working_protected {
                    // While a Gemini session is actively `working` (via Hook, Screen, or user approval),
                    // never let herdr-core's heuristic native `done`/`idle` prematurely complete the turn
                    // or bump `turn`. Only urgent `blocked`/`error` may pass through.
                    if matches!(native_state, "blocked" | "error") {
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
        if is_user_ack_locked || is_working_protected {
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
        if term.state != "live" || !self.is_tracked_gemini(term) {
            self.overlay_terminal(term);
            return;
        }
        let addr = term.address.clone();
        let title_sig = parse_gemini_title(&term.title);
        let has_user_input = self.user_input_since_ack.contains_key(&addr);

        if title_sig.is_busy() {
            self.pending_hook_done.remove(&addr);
            self.pending_screen_done.remove(&addr);
        }
        if title_sig == GeminiTitleSignal::Working {
            if self.pending_after_agent.remove(&addr).is_some() {
                let cur_turn = self
                    .overrides
                    .get(&addr)
                    .map(|o| o.synthetic_turn)
                    .unwrap_or(0)
                    .max(term.turn);
                self.transitions.record(
                    &addr,
                    ts,
                    "title",
                    "after_agent_cancelled",
                    "working",
                    "working",
                    cur_turn,
                    "title-working",
                );
            }
            let prev_ov = self.overrides.get(&addr);
            let prev_is_user_acked = prev_ov
                .map(|o| matches!(o.last_event_name.as_str(), "user_acked" | "user_interrupted"))
                .unwrap_or(false);
            let prev_state = prev_ov.map(|o| o.status.state.as_str());
            let should_self_heal_done = !prev_is_user_acked && prev_state == Some("done");
            let should_enter_working =
                has_user_input && (prev_is_user_acked || prev_state.is_none() || prev_state == Some("idle"));
            if should_self_heal_done || should_enter_working {
                let next_turn = prev_ov
                    .map(|o| o.synthetic_turn)
                    .unwrap_or(0)
                    .max(term.turn);
                let source = prev_ov
                    .map(|o| o.source)
                    .unwrap_or(GeminiStatusSource::Screen);
                let from_state = prev_state.unwrap_or("idle").to_string();
                let event_name = if should_self_heal_done {
                    "title_working_recovery"
                } else {
                    "title_working"
                };
                self.worked_since_done.insert(addr.clone());
                self.acked_screen_hashes.remove(&addr);
                self.acked_at_ms.remove(&addr);
                self.pending_ack_lock.remove(&addr);
                self.user_input_since_ack.remove(&addr);
                self.pending_screen_working.remove(&addr);
                self.pending_done_to_working.remove(&addr);
                let next_ov = build_override(
                    Status {
                        state: "working".to_string(),
                        app: Some("gemini".to_string()),
                        kind: None,
                        msg: Some("Working...".to_string()),
                        progress: None,
                        title: None,
                    },
                    ts,
                    next_turn,
                    source,
                    event_name,
                );
                self.overrides.insert(addr.clone(), next_ov);
                self.transitions.record(
                    &addr,
                    ts,
                    "title",
                    event_name,
                    &from_state,
                    "working",
                    next_turn,
                    "osc0-title",
                );
                self.overlay_terminal(term);
                return;
            }
        }

        let (is_user_ack_locked, ov_state, ov_status_ms, ov_synthetic_turn, ov_source, ov_event) = {
            let Some(ov) = self.overrides.get(&term.address) else {
                return;
            };
            (
                matches!(ov.last_event_name.as_str(), "user_acked" | "user_interrupted"),
                ov.status.state.clone(),
                ov.status_ms,
                ov.synthetic_turn,
                ov.source,
                ov.last_event_name.clone(),
            )
        };
        if !is_user_ack_locked {
            let native_state = term
                .status
                .as_ref()
                .map(|s| s.state.as_str())
                .unwrap_or("");
            let native_is_newer = term
                .status_ms
                .map(|ms| ms > ov_status_ms)
                .unwrap_or(false)
                && term.status.is_some();
            if ov_state == "done" {
                if native_is_newer && matches!(native_state, "working" | "blocked" | "error") {
                    let addr = term.address.clone();
                    let native_ms = term.status_ms.unwrap_or(ts);
                    let next_turn = term.turn.max(ov_synthetic_turn);
                    if native_state == "working" {
                        self.worked_since_done.insert(addr.clone());
                    }
                    self.pending_hook_done.remove(&addr);
                    self.pending_screen_done.remove(&addr);
                    if let Some(st) = term.status.clone() {
                        let next_ov = build_override(
                            st,
                            native_ms,
                            next_turn,
                            ov_source,
                            "native_resumed",
                        );
                        self.overrides.insert(addr, next_ov);
                    }
                    term.turn = next_turn;
                    return;
                }
            } else if ov_state == "working" && ov_event != "native_resumed" {
                let blocked_ghost =
                    (native_is_newer && matches!(native_state, "done" | "idle"))
                        || term.turn > ov_synthetic_turn;
                if blocked_ghost {
                    let note = format!("blocked:{}/T{}", native_state, term.turn);
                    let already_logged = self
                        .transitions
                        .last_note(&term.address)
                        .map(|last| last == note)
                        .unwrap_or(false);
                    if !already_logged {
                        self.transitions.record(
                            &term.address,
                            ts,
                            "native",
                            "native_working_protected",
                            "working",
                            "working",
                            ov_synthetic_turn,
                            &note,
                        );
                    }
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
            .map(|ms| ms > ov_status_ms)
            .unwrap_or(false)
            && term.status.is_some();
        let has_user_input = self.user_input_since_ack.contains_key(&term.address);

        if native_is_newer
            && has_user_input
            && matches!(native_state, "working" | "blocked" | "error")
        {
            let addr = term.address.clone();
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
                    build_override(st, native_ms, native_turn, ov_source, "native_resumed");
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
            || term.turn > ov_synthetic_turn;
        if ghost_detected {
            let note = format!("ghost:{}/T{}", native_state, term.turn);
            let already_logged = self
                .transitions
                .last_note(&term.address)
                .map(|last| last == note)
                .unwrap_or(false);
            if !already_logged {
                self.transitions.record(
                    &term.address,
                    ts,
                    "native",
                    "native_suppressed",
                    "idle",
                    "idle",
                    ov_synthetic_turn,
                    &note,
                );
            }
        }

        self.overlay_terminal(term);
    }
}
