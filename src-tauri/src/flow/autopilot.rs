use serde::{Deserialize, Serialize};

use super::{FlowStageId, FlowState};

pub const MAX_AUTOPILOT_SELF_REVIEW_FIXES: u32 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlowAutopilotStatus {
    #[default]
    Off,
    Running,
    Paused,
    Completed,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct FlowAutopilotState {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub status: FlowAutopilotStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pause_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pause_detail: Option<String>,
    #[serde(default)]
    pub auto_resumable: bool,
    #[serde(default)]
    pub self_review_fix_attempts: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_requested_pr: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_transition_ms: Option<u64>,
}

impl FlowAutopilotState {
    pub fn is_default(&self) -> bool {
        !self.enabled
            && self.status == FlowAutopilotStatus::Off
            && self.pause_reason.is_none()
            && self.pause_detail.is_none()
            && !self.auto_resumable
            && self.self_review_fix_attempts == 0
            && self.review_requested_pr.is_none()
            && self.last_transition_ms.is_none()
    }

    pub fn is_active(&self) -> bool {
        self.enabled && self.status == FlowAutopilotStatus::Running
    }
}

impl FlowState {
    pub fn set_autopilot_enabled(&mut self, enabled: bool, ts_ms: u64) {
        self.autopilot.enabled = enabled;
        self.autopilot.pause_reason = None;
        self.autopilot.pause_detail = None;
        self.autopilot.auto_resumable = false;
        self.autopilot.last_transition_ms = Some(ts_ms);
        if enabled {
            let already_done_for_pr = self.current_stage == FlowStageId::CodeReview
                && self.pr_number.is_some()
                && self.autopilot.review_requested_pr == self.pr_number;
            if already_done_for_pr {
                self.autopilot.status = FlowAutopilotStatus::Completed;
            } else {
                self.autopilot.status = FlowAutopilotStatus::Running;
                self.autopilot.self_review_fix_attempts = 0;
            }
        } else {
            self.autopilot.status = FlowAutopilotStatus::Off;
        }
        self.updated_ms = ts_ms;
    }

    pub fn pause_autopilot(
        &mut self,
        reason: String,
        detail: Option<String>,
        auto_resumable: bool,
        ts_ms: u64,
    ) {
        if !self.autopilot.enabled {
            return;
        }
        let clean_reason = reason.trim().to_string();
        self.autopilot.status = FlowAutopilotStatus::Paused;
        self.autopilot.pause_reason = if clean_reason.is_empty() {
            Some("human_decision".into())
        } else {
            Some(clean_reason)
        };
        self.autopilot.pause_detail = detail
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        self.autopilot.auto_resumable = auto_resumable;
        self.autopilot.last_transition_ms = Some(ts_ms);
        self.updated_ms = ts_ms;
    }

    pub fn resume_autopilot(&mut self, reset_fix_attempts: bool, ts_ms: u64) {
        self.autopilot.enabled = true;
        self.autopilot.status = FlowAutopilotStatus::Running;
        self.autopilot.pause_reason = None;
        self.autopilot.pause_detail = None;
        self.autopilot.auto_resumable = false;
        if reset_fix_attempts {
            self.autopilot.self_review_fix_attempts = 0;
        }
        self.autopilot.last_transition_ms = Some(ts_ms);
        self.updated_ms = ts_ms;
    }

    pub fn complete_autopilot(&mut self, pr_number: Option<u32>, ts_ms: u64) {
        if !self.autopilot.enabled {
            return;
        }
        self.autopilot.status = FlowAutopilotStatus::Completed;
        self.autopilot.pause_reason = None;
        self.autopilot.pause_detail = None;
        self.autopilot.auto_resumable = false;
        if let Some(num) = pr_number {
            self.autopilot.review_requested_pr = Some(num);
        }
        self.autopilot.last_transition_ms = Some(ts_ms);
        self.updated_ms = ts_ms;
    }

    pub fn record_autopilot_self_review_fix(&mut self, ts_ms: u64) -> u32 {
        self.autopilot.self_review_fix_attempts =
            self.autopilot.self_review_fix_attempts.saturating_add(1);
        self.autopilot.last_transition_ms = Some(ts_ms);
        self.updated_ms = ts_ms;
        self.autopilot.self_review_fix_attempts
    }

    pub fn auto_resume_autopilot_if_resumable(&mut self, ts_ms: u64) -> bool {
        if self.autopilot.enabled
            && self.autopilot.status == FlowAutopilotStatus::Paused
            && self.autopilot.auto_resumable
        {
            self.autopilot.status = FlowAutopilotStatus::Running;
            self.autopilot.pause_reason = None;
            self.autopilot.pause_detail = None;
            self.autopilot.auto_resumable = false;
            self.autopilot.last_transition_ms = Some(ts_ms);
            self.updated_ms = ts_ms;
            return true;
        }
        false
    }

    pub(crate) fn on_stage_entered(&mut self, prev: &FlowStageId, target: &FlowStageId) {
        if *target == FlowStageId::SelfReview && prev != target {
            self.autopilot.self_review_fix_attempts = 0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_autopilot_is_skipped_in_json_and_legacy_json_deserializes_off() {
        let state = FlowState::new("p1".into(), "feat/a".into(), "Goal".into(), 1000);
        assert!(state.autopilot.is_default());
        assert!(!state.autopilot.enabled);
        assert_eq!(state.autopilot.status, FlowAutopilotStatus::Off);

        let serialized = serde_json::to_string(&state).unwrap();
        assert!(
            !serialized.contains("\"autopilot\""),
            "default autopilot must be omitted to keep legacy flow.json clean"
        );

        let roundtrip: FlowState = serde_json::from_str(&serialized).unwrap();
        assert!(roundtrip.autopilot.is_default());
    }

    #[test]
    fn pause_and_auto_resume_on_ai_running_work_as_expected() {
        let mut state = FlowState::new("p1".into(), "feat/b".into(), "Goal".into(), 1000);
        state.set_autopilot_enabled(true, 1100);
        assert!(state.autopilot.is_active());

        state.pause_autopilot(
            "human_decision".into(),
            Some("AI 질문 대기".into()),
            true,
            1200,
        );
        assert_eq!(state.autopilot.status, FlowAutopilotStatus::Paused);
        assert!(state.autopilot.auto_resumable);
        assert_eq!(
            state.autopilot.pause_reason.as_deref(),
            Some("human_decision")
        );

        // AI resumes running -> auto-resume restores Running
        assert!(state.auto_resume_autopilot_if_resumable(1300));
        assert_eq!(state.autopilot.status, FlowAutopilotStatus::Running);
        assert!(state.autopilot.pause_reason.is_none());
        assert!(!state.autopilot.auto_resumable);

        // Non-auto-resumable pause (e.g. user manual pause or max fixes) must NOT auto-resume
        state.pause_autopilot("user_paused".into(), None, false, 1400);
        assert!(!state.auto_resume_autopilot_if_resumable(1500));
        assert_eq!(state.autopilot.status, FlowAutopilotStatus::Paused);
    }

    #[test]
    fn self_review_fix_attempts_and_complete_preserve_pr_idempotency() {
        let mut state = FlowState::new("p1".into(), "feat/c".into(), "Goal".into(), 1000);
        state.set_autopilot_enabled(true, 1100);
        assert_eq!(state.record_autopilot_self_review_fix(1200), 1);
        assert_eq!(state.record_autopilot_self_review_fix(1300), 2);
        assert_eq!(
            state.autopilot.self_review_fix_attempts,
            MAX_AUTOPILOT_SELF_REVIEW_FIXES
        );

        state.pr_number = Some(42);
        state.current_stage = FlowStageId::CodeReview;
        state.complete_autopilot(Some(42), 1400);
        assert_eq!(state.autopilot.status, FlowAutopilotStatus::Completed);
        assert_eq!(state.autopilot.review_requested_pr, Some(42));

        // Toggling off and back on after already completing for PR #42 keeps Completed
        state.set_autopilot_enabled(false, 1500);
        assert_eq!(state.autopilot.status, FlowAutopilotStatus::Off);
        assert_eq!(state.autopilot.review_requested_pr, Some(42));
        state.set_autopilot_enabled(true, 1600);
        assert_eq!(state.autopilot.status, FlowAutopilotStatus::Completed);
    }

    #[test]
    fn complete_without_pr_number_never_fabricates_review_requested_pr() {
        let mut state = FlowState::new("p1".into(), "feat/d".into(), "Goal".into(), 1000);
        state.set_autopilot_enabled(true, 1100);
        state.pr_number = Some(42);
        state.current_stage = FlowStageId::Cleanup;

        // Completing without requesting a review passes None -> must NOT copy self.pr_number
        state.complete_autopilot(None, 1500);
        assert_eq!(state.autopilot.status, FlowAutopilotStatus::Completed);
        assert_eq!(state.autopilot.review_requested_pr, None);

        // Moving back to CodeReview and toggling OFF -> ON must run (not falsely stay Completed)
        state.current_stage = FlowStageId::CodeReview;
        state.set_autopilot_enabled(false, 1600);
        state.set_autopilot_enabled(true, 1700);
        assert_eq!(state.autopilot.status, FlowAutopilotStatus::Running);
    }
}
