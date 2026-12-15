use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use crate::herdr::state_gc::fnv1a_64;

/// Trigger a forced screen rescan & diagnostic notice when a `Reviewing` auto-review session
/// produces zero preview changes for 10 consecutive minutes without reaching `done` or `blocked`.
pub const STUCK_PREVIEW_IDLE_SECS: u64 = 10 * 60;
/// Minimum cooldown between repeated stall nudges/records for the same job.
pub const STUCK_REPORT_COOLDOWN_SECS: u64 = 10 * 60;
/// Strict bounded capacity matching other `AutoReviewOrchestrator` auxiliary maps.
pub const MAX_STUCK_TRACKED_JOBS: usize = 128;

#[derive(Debug, Clone, Copy)]
struct StuckTrackEntry {
    last_sig: u64,
    last_change: Instant,
    last_reported: Option<Instant>,
}

/// Computes a fast deterministic 64-bit signature of a terminal's preview lines and status state
/// so stalled auto-review sessions can be spotted with O(preview bytes) and zero heap allocations.
pub fn compute_review_activity_sig(status_state: &str, preview_lines: &[String]) -> u64 {
    let mut hash: u64 = fnv1a_64(status_state.as_bytes());
    for line in preview_lines {
        hash ^= fnv1a_64(line.as_bytes()).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        hash = hash.rotate_left(7);
    }
    hash
}

/// Bounded per-job preview stall tracker used by `AutoReviewOrchestrator::poll_active_jobs`.
#[derive(Debug, Default)]
pub struct StuckPreviewTracker {
    entries: HashMap<String, StuckTrackEntry>,
}

impl StuckPreviewTracker {
    pub fn new() -> Self {
        Self {
            entries: HashMap::new(),
        }
    }

    /// Records the latest `(status_state, preview_lines)` signature for an active `Reviewing` job.
    /// Returns `Some(stalled_secs)` at most once per `STUCK_REPORT_COOLDOWN_SECS` when the job
    /// remains unchanged for at least `STUCK_PREVIEW_IDLE_SECS` while eligible (not `done`/`blocked`).
    pub fn observe(
        &mut self,
        request_id: &str,
        activity_sig: u64,
        eligible: bool,
        now: Instant,
    ) -> Option<u64> {
        if !eligible {
            self.entries.remove(request_id);
            return None;
        }
        if self.entries.len() >= MAX_STUCK_TRACKED_JOBS && !self.entries.contains_key(request_id) {
            self.entries.clear();
        }
        let entry = self
            .entries
            .entry(request_id.to_string())
            .or_insert(StuckTrackEntry {
                last_sig: activity_sig,
                last_change: now,
                last_reported: None,
            });
        if entry.last_sig != activity_sig {
            entry.last_sig = activity_sig;
            entry.last_change = now;
            entry.last_reported = None;
            return None;
        }
        let idle = now.saturating_duration_since(entry.last_change);
        if idle < Duration::from_secs(STUCK_PREVIEW_IDLE_SECS) {
            return None;
        }
        if let Some(prev_rep) = entry.last_reported {
            if now.saturating_duration_since(prev_rep) < Duration::from_secs(STUCK_REPORT_COOLDOWN_SECS)
            {
                return None;
            }
        }
        entry.last_reported = Some(now);
        Some(idle.as_secs())
    }

    pub fn remove(&mut self, request_id: &str) {
        self.entries.remove(request_id);
    }

    pub fn retain_active(&mut self, active_ids: &HashSet<String>) {
        self.entries.retain(|k, _| active_ids.contains(k));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_stalled_preview_after_10_minutes_and_resets_on_activity() {
        let mut tracker = StuckPreviewTracker::new();
        let t0 = Instant::now();
        let sig1 = compute_review_activity_sig("working", &["Reading diff...".into()]);
        let sig2 = compute_review_activity_sig("working", &["Writing review...".into()]);

        assert_eq!(tracker.observe("req-1", sig1, true, t0), None);
        assert_eq!(
            tracker.observe("req-1", sig1, true, t0 + Duration::from_secs(599)),
            None
        );
        assert_eq!(
            tracker.observe("req-1", sig1, true, t0 + Duration::from_secs(600)),
            Some(600)
        );
        // Cooldown prevents repeating within 10 minutes
        assert_eq!(
            tracker.observe("req-1", sig1, true, t0 + Duration::from_secs(900)),
            None
        );
        assert_eq!(
            tracker.observe("req-1", sig1, true, t0 + Duration::from_secs(1200)),
            Some(1200)
        );
        // New output resets stall timer
        assert_eq!(
            tracker.observe("req-1", sig2, true, t0 + Duration::from_secs(1210)),
            None
        );
        assert_eq!(
            tracker.observe("req-1", sig2, true, t0 + Duration::from_secs(1500)),
            None
        );
        // Non-eligible (`done` / `blocked`) removes tracking
        assert_eq!(
            tracker.observe("req-1", sig2, false, t0 + Duration::from_secs(2000)),
            None
        );
    }
}
