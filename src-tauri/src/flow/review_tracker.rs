use serde::{Deserialize, Serialize};

pub const MAX_FLOW_REVIEW_EVENTS: usize = 50;
const MAX_EVENT_REVIEWERS: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlowReviewEventKind {
    Requested,
    FeedbackReceived,
    FixDispatched,
    Approved,
    Merged,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FlowReviewEvent {
    pub id: String,
    pub kind: FlowReviewEventKind,
    pub round: u32,
    pub ts_ms: u64,
    #[serde(default)]
    pub reviewers: Vec<String>,
    #[serde(default)]
    pub summary: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FlowReviewTracker {
    #[serde(default)]
    pub current_round: u32,
    #[serde(default)]
    pub request_count: u32,
    #[serde(default)]
    pub feedback_count: u32,
    #[serde(default)]
    pub fix_count: u32,
    #[serde(default)]
    pub events: Vec<FlowReviewEvent>,
}

fn normalize_reviewers(raw: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for item in raw {
        let trimmed = item.trim().trim_start_matches('@').trim();
        if trimmed.is_empty() {
            continue;
        }
        if !out.iter().any(|existing| existing.eq_ignore_ascii_case(trimmed)) {
            out.push(trimmed.to_string());
            if out.len() >= MAX_EVENT_REVIEWERS {
                break;
            }
        }
    }
    out
}

impl FlowReviewTracker {
    /// Idempotently records a code-review lifecycle event with FIFO cap (`MAX_FLOW_REVIEW_EVENTS`).
    /// Returns `true` when the tracker mutated and should be persisted.
    pub fn record_event(
        &mut self,
        id: String,
        kind: FlowReviewEventKind,
        reviewers: Vec<String>,
        summary: String,
        ts_ms: u64,
    ) -> bool {
        let dedupe_id = id.trim().to_string();
        if !dedupe_id.is_empty() && self.events.iter().any(|e| e.id == dedupe_id) {
            return false;
        }

        let norm_reviewers = normalize_reviewers(reviewers);
        let clean_summary = summary.trim().to_string();

        match kind {
            FlowReviewEventKind::Requested => {
                self.current_round = self.current_round.saturating_add(1);
                self.request_count = self.request_count.saturating_add(1);
            }
            FlowReviewEventKind::FeedbackReceived => {
                if self.current_round == 0 {
                    self.current_round = 1;
                }
                self.feedback_count = self.feedback_count.saturating_add(1);
            }
            FlowReviewEventKind::FixDispatched => {
                if self.current_round == 0 {
                    self.current_round = 1;
                }
                self.fix_count = self.fix_count.saturating_add(1);
            }
            FlowReviewEventKind::Approved | FlowReviewEventKind::Merged => {}
        }

        let event_id = if dedupe_id.is_empty() {
            format!("{:?}:{}", kind, ts_ms)
        } else {
            dedupe_id
        };

        self.events.push(FlowReviewEvent {
            id: event_id,
            kind,
            round: self.current_round.max(1),
            ts_ms,
            reviewers: norm_reviewers,
            summary: clean_summary,
        });

        if self.events.len() > MAX_FLOW_REVIEW_EVENTS {
            let drop_count = self.events.len() - MAX_FLOW_REVIEW_EVENTS;
            self.events.drain(0..drop_count);
        }
        true
    }

    pub fn last_requested_ts_ms(&self) -> u64 {
        self.events
            .iter()
            .rev()
            .find(|e| e.kind == FlowReviewEventKind::Requested)
            .map(|e| e.ts_ms)
            .unwrap_or(0)
    }
}
