use std::collections::VecDeque;
use std::sync::Mutex;

use chrono::Utc;
use serde::{Deserialize, Serialize};

/// Bounded ring-buffer cap for recent auto-review diagnostic events (< 10KB RAM).
pub const MAX_TEAM_DIAGNOSTIC_EVENTS: usize = 40;
/// Deduplication window (ms) so 60s polling ticks never flood the buffer with identical skip rows.
const DEDUP_WINDOW_MS: i64 = 5 * 60 * 1000;

/// Lightweight diagnostic event explaining why an incoming PR was skipped, re-requested,
/// cancelled, verified, or failed during automated team reviews.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TeamDiagnosticEvent {
    pub ts_ms: i64,
    /// `"poller" | "orchestrator" | "monitor" | "author"`
    pub source: String,
    /// `"skipped" | "rerequested" | "cancelled" | "completed" | "failed" | "zombie_recovered"`
    pub kind: String,
    pub repo_url: String,
    pub pr_number: u64,
    pub reason: String,
    #[serde(default)]
    pub detail: Option<String>,
}

/// Lock-light bounded in-memory ring buffer shared across `GithubReviewPoller` and
/// `AutoReviewOrchestrator` for zero-overhead on-demand diagnostics in Team Settings.
#[derive(Default)]
pub struct TeamDiagnosticLog {
    events: Mutex<VecDeque<TeamDiagnosticEvent>>,
}

impl TeamDiagnosticLog {
    pub fn new() -> Self {
        Self {
            events: Mutex::new(VecDeque::with_capacity(MAX_TEAM_DIAGNOSTIC_EVENTS)),
        }
    }

    pub fn record(
        &self,
        source: &str,
        kind: &str,
        repo_url: &str,
        pr_number: u64,
        reason: &str,
        detail: Option<String>,
    ) {
        self.record_at(
            Utc::now().timestamp_millis(),
            source,
            kind,
            repo_url,
            pr_number,
            reason,
            detail,
        );
    }

    pub fn record_at(
        &self,
        ts_ms: i64,
        source: &str,
        kind: &str,
        repo_url: &str,
        pr_number: u64,
        reason: &str,
        detail: Option<String>,
    ) {
        let Ok(mut guard) = self.events.lock() else {
            return;
        };

        // Coalesce identical recent skip/status entries so 60s polling stays noise-free
        if let Some(pos) = guard.iter().position(|e| {
            e.source == source
                && e.kind == kind
                && e.pr_number == pr_number
                && e.repo_url.eq_ignore_ascii_case(repo_url)
                && e.reason == reason
                && ts_ms.saturating_sub(e.ts_ms) <= DEDUP_WINDOW_MS
        }) {
            if let Some(mut existing) = guard.remove(pos) {
                existing.ts_ms = ts_ms;
                if detail.is_some() {
                    existing.detail = detail;
                }
                guard.push_front(existing);
                return;
            }
        }

        guard.push_front(TeamDiagnosticEvent {
            ts_ms,
            source: source.to_string(),
            kind: kind.to_string(),
            repo_url: repo_url.to_string(),
            pr_number,
            reason: reason.to_string(),
            detail: detail.map(|d| d.chars().take(240).collect()),
        });
        while guard.len() > MAX_TEAM_DIAGNOSTIC_EVENTS {
            guard.pop_back();
        }
    }

    pub fn list(&self) -> Vec<TeamDiagnosticEvent> {
        self.events
            .lock()
            .map(|g| g.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn clear(&self) {
        if let Ok(mut guard) = self.events.lock() {
            guard.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deduplicates_repeated_poll_skips_and_bounds_ring_buffer() {
        let log = TeamDiagnosticLog::new();
        log.record_at(1_000, "poller", "skipped", "gh/org/repo", 10, "already_reviewed", Some("sha1".into()));
        log.record_at(61_000, "poller", "skipped", "gh/org/repo", 10, "already_reviewed", Some("sha1".into()));
        assert_eq!(log.list().len(), 1);
        assert_eq!(log.list()[0].ts_ms, 61_000);

        for i in 0..(MAX_TEAM_DIAGNOSTIC_EVENTS + 15) {
            log.record_at(
                100_000 + i as i64 * 10,
                "orchestrator",
                "skipped",
                "gh/org/repo",
                (100 + i) as u64,
                "layer2",
                None,
            );
        }
        let items = log.list();
        assert_eq!(items.len(), MAX_TEAM_DIAGNOSTIC_EVENTS);
        // Most recent event is at index 0
        assert_eq!(items[0].pr_number, (100 + MAX_TEAM_DIAGNOSTIC_EVENTS + 14) as u64);

        log.clear();
        assert!(log.list().is_empty());
    }
}
