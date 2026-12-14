use crate::gemini::screen::GeminiScreenAnalysis;
use crate::gemini::title::GeminiTitleSignal;
use crate::herdr::types::Status;

/// Quiescence verification duration for a received `AfterAgent` hook before emitting `done`.
/// Filters out premature `AfterAgent` fires (auto-nudge empty responses, queued steering,
/// streaming tail, or foreground shells) while remaining imperceptible on genuine completions.
pub const AFTER_AGENT_QUIET_CONFIRM_MS: u64 = 2_500;
/// Extended quiescence window when a Gemini background process badge (`N Background process(es)`)
/// is visible in the footer: holds while output streams, yet avoids deadlocking permanent dev servers.
pub const AFTER_AGENT_BG_QUIET_CONFIRM_MS: u64 = 6_000;
/// Minimum wall-clock settle delay after `AfterAgent` receipt before committing `done`.
pub const AFTER_AGENT_MIN_WAIT_MS: u64 = 2_000;
/// If the terminal remains visibly busy (`title` busy or active screen/shell) for >= 15s after
/// `AfterAgent`, cancel the stale pending hook and wait for the real turn completion.
pub const AFTER_AGENT_BUSY_CANCEL_MS: u64 = 15_000;

/// Minimum silence since the last hook event before screen fallback may close a stuck `working` turn
/// when `term.title` is unavailable (`Unknown`).
pub const HOOK_DONE_FALLBACK_MIN_SILENCE_MS: u64 = 45_000;
/// Multi-sample quiescence duration for `HOOK_DONE_FALLBACK` when `term.title` is `Unknown`.
pub const HOOK_DONE_FALLBACK_CONFIRM_MS: u64 = 20_000;
/// Minimum consecutive identical `raw_activity_hash` observations for `HOOK_DONE_FALLBACK` (`Unknown` title).
pub const HOOK_DONE_FALLBACK_MIN_SAMPLES: u8 = 3;

/// Faster recovery silence threshold when `AfterAgent` dropped but `term.title` already confirms `◇ Ready`.
pub const HOOK_DONE_TITLE_READY_MIN_SILENCE_MS: u64 = 8_000;
/// Quiescence duration for `HOOK_DONE_FALLBACK` when `term.title == Ready`.
pub const HOOK_DONE_TITLE_READY_CONFIRM_MS: u64 = 4_000;

/// Multi-sample quiescence duration for Screen-Only `working -> done` when `term.title == Unknown`.
pub const SCREEN_DONE_CONFIRM_MS: u64 = 10_000;
/// Minimum consecutive identical `raw_activity_hash` observations for Screen-Only (`Unknown` title).
pub const SCREEN_DONE_MIN_SAMPLES: u8 = 3;
/// Quiescence duration for Screen-Only `working -> done` when `term.title == Ready`.
pub const SCREEN_DONE_TITLE_READY_CONFIRM_MS: u64 = 3_000;

/// Step floor when splitting multi-sample (`>= 3`) quiescence windows across intermediate polls.
pub const QUIET_RECHECK_STEP_MS: u64 = 3_000;
/// Minimum timestamp delta between two distinct quiescence observations (ignores same-ms duplicates).
const QUIET_MIN_SAMPLE_GAP_MS: u64 = 500;

/// Pending `AfterAgent` hook completion waiting for terminal-level quiescence verification.
#[derive(Debug, Clone)]
pub struct PendingAfterAgent {
    pub status: Status,
    pub bump_turn: bool,
    pub received_ms: u64,
    pub quiet: Option<QuietWindowTracker>,
}

/// Multi-sample quiescence tracker shared by `pending_after_agent`, `pending_hook_done`,
/// and `pending_screen_done`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QuietWindowTracker {
    pub first_ts_ms: u64,
    pub last_ts_ms: u64,
    pub raw_activity_hash: u64,
    pub stable_samples: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuietStepDecision {
    Pending {
        recheck_after_ms: u64,
        reset_reason: Option<&'static str>,
    },
    Confirmed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AfterAgentCheck {
    Hold {
        recheck_after_ms: u64,
        note: Option<&'static str>,
    },
    CancelBusy,
    Commit,
}

fn step_delay(required_ms: u64, required_samples: u8) -> u64 {
    if required_samples <= 2 {
        required_ms
    } else {
        let intervals = u64::from(required_samples.saturating_sub(1)).max(1);
        (required_ms / intervals).clamp(QUIET_RECHECK_STEP_MS.min(required_ms), 7_500)
    }
}

/// Advance a multi-sample quiescence window for a terminal's `raw_activity_hash`.
/// Resets immediately whenever the screen hash changes; confirms only once both
/// `required_ms` elapsed AND `required_samples` distinct identical observations arrived.
pub fn advance_quiet_window(
    slot: &mut Option<QuietWindowTracker>,
    ts: u64,
    raw_activity_hash: u64,
    required_ms: u64,
    required_samples: u8,
) -> QuietStepDecision {
    let min_samples = required_samples.max(2);
    match *slot {
        None => {
            *slot = Some(QuietWindowTracker {
                first_ts_ms: ts,
                last_ts_ms: ts,
                raw_activity_hash,
                stable_samples: 1,
            });
            QuietStepDecision::Pending {
                recheck_after_ms: step_delay(required_ms, min_samples).saturating_add(200),
                reset_reason: None,
            }
        }
        Some(prev) if prev.raw_activity_hash != raw_activity_hash => {
            *slot = Some(QuietWindowTracker {
                first_ts_ms: ts,
                last_ts_ms: ts,
                raw_activity_hash,
                stable_samples: 1,
            });
            QuietStepDecision::Pending {
                recheck_after_ms: step_delay(required_ms, min_samples).saturating_add(200),
                reset_reason: Some("screen-changed"),
            }
        }
        Some(mut prev) => {
            if ts.saturating_sub(prev.last_ts_ms) >= QUIET_MIN_SAMPLE_GAP_MS {
                prev.stable_samples = prev.stable_samples.saturating_add(1);
                prev.last_ts_ms = ts;
            }
            let elapsed = ts.saturating_sub(prev.first_ts_ms);
            if elapsed >= required_ms && prev.stable_samples >= min_samples {
                *slot = None;
                return QuietStepDecision::Confirmed;
            }
            *slot = Some(prev);
            let remaining = required_ms.saturating_sub(elapsed);
            let next_step = if prev.stable_samples < min_samples {
                let remaining_samples = u64::from(min_samples.saturating_sub(prev.stable_samples));
                let ideal = if remaining > 0 {
                    (remaining / remaining_samples).max(1_000)
                } else {
                    1_000
                };
                ideal.min(step_delay(required_ms, min_samples))
            } else {
                remaining.max(500)
            };
            QuietStepDecision::Pending {
                recheck_after_ms: next_step.saturating_add(200),
                reset_reason: None,
            }
        }
    }
}

/// Evaluate whether a queued `AfterAgent` hook may commit `done`, must keep holding in `working`,
/// or should be cancelled because the terminal has stayed genuinely busy.
pub fn evaluate_pending_after_agent(
    pending: &mut PendingAfterAgent,
    ts: u64,
    raw_activity_hash: u64,
    title_sig: GeminiTitleSignal,
    analysis: &GeminiScreenAnalysis,
) -> AfterAgentCheck {
    if title_sig.is_busy() {
        pending.quiet = None;
        if ts.saturating_sub(pending.received_ms) >= AFTER_AGENT_BUSY_CANCEL_MS {
            return AfterAgentCheck::CancelBusy;
        }
        return AfterAgentCheck::Hold {
            recheck_after_ms: AFTER_AGENT_QUIET_CONFIRM_MS.saturating_add(200),
            note: Some("hold-title-busy"),
        };
    }

    if analysis.has_live_cancel_hint
        || analysis.has_active_working_signal
        || analysis.has_active_foreground_shell
    {
        pending.quiet = None;
        if ts.saturating_sub(pending.received_ms) >= AFTER_AGENT_BUSY_CANCEL_MS {
            return AfterAgentCheck::CancelBusy;
        }
        return AfterAgentCheck::Hold {
            recheck_after_ms: AFTER_AGENT_QUIET_CONFIRM_MS.saturating_add(200),
            note: Some("hold-screen-active"),
        };
    }

    let (req_ms, req_samples) = if analysis.has_background_processes {
        (AFTER_AGENT_BG_QUIET_CONFIRM_MS, 3)
    } else {
        (AFTER_AGENT_QUIET_CONFIRM_MS, 2)
    };

    match advance_quiet_window(
        &mut pending.quiet,
        ts,
        raw_activity_hash,
        req_ms,
        req_samples,
    ) {
        QuietStepDecision::Pending {
            recheck_after_ms,
            reset_reason,
        } => AfterAgentCheck::Hold {
            recheck_after_ms,
            note: reset_reason.map(|_| "hold-output-moving"),
        },
        QuietStepDecision::Confirmed => {
            let since_rx = ts.saturating_sub(pending.received_ms);
            if since_rx < AFTER_AGENT_MIN_WAIT_MS {
                pending.quiet = Some(QuietWindowTracker {
                    first_ts_ms: ts.saturating_sub(req_ms),
                    last_ts_ms: ts,
                    raw_activity_hash,
                    stable_samples: req_samples,
                });
                return AfterAgentCheck::Hold {
                    recheck_after_ms: AFTER_AGENT_MIN_WAIT_MS
                        .saturating_sub(since_rx)
                        .saturating_add(200),
                    note: None,
                };
            }
            AfterAgentCheck::Commit
        }
    }
}
