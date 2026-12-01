use serde::{Deserialize, Serialize};

pub const DEFAULT_AUTO_REVIEW_PROMPT: &str = "\
You are performing an automated code review for PR #{{pr_number}} ({{pr_url}}).
Title: {{pr_title}}
Branch: {{head_branch}} -> {{base_branch}} (commit {{head_sha}}, author @{{author}})

Instructions:
1. `pr-review` 스킬 기반으로 PR #{{pr_number}} ({{pr_url}})를 리뷰해줘.
2. 전체 마크다운 리뷰 리포트를 `{{review_report_path}}` 경로에도 저장해줘 (jjdr 내장 Markdown Viewer 확인용).";

pub const DEFAULT_POLL_INTERVAL_SECS: u32 = 60;
pub const MIN_POLL_INTERVAL_SECS: u32 = 30;
pub const MAX_POLL_INTERVAL_SECS: u32 = 300;
pub const DEFAULT_INITIAL_LOOKBACK_HOURS: u32 = 24;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TeamOrchestrationSettings {
    #[serde(default)]
    pub enabled: bool,
    /// Optional manual override for GitHub / corporate GHE login ID (auto-detected via `gh api user` when empty).
    #[serde(default)]
    pub github_id_override: String,
    /// Local pause toggle (stops starting new incoming auto-reviews while keeping Reviews tab accessible).
    #[serde(default)]
    pub auto_review_paused: bool,

    /// GitHub ETag polling interval in seconds (default 60s, clamped 30..=300s).
    #[serde(default = "default_poll_interval_secs")]
    pub poll_interval_secs: u32,
    /// Only auto-trigger incoming PR review requests updated within this lookback window (hours, default 24h)
    /// so enabling auto-review never floods workers with weeks-old pending PRs.
    #[serde(default = "default_initial_lookback_hours")]
    pub initial_lookback_hours: u32,

    /// Primary AI CLI for ephemeral auto-review workers (empty = inherit project default_agent).
    #[serde(default)]
    pub primary_agent: String,
    #[serde(default)]
    pub primary_model: String,
    /// Fallback AI CLI used once if the primary AI hits rate-limit / quota exhaustion.
    #[serde(default)]
    pub fallback_agent: String,
    #[serde(default)]
    pub fallback_model: String,

    /// Global concurrent cap across all projects on this PC (1..=5, default 3).
    #[serde(default = "default_global_max_workers")]
    pub global_max_auto_review_workers: u32,
    /// Per-project concurrent cap (1..=3, default 3).
    #[serde(default = "default_per_project_max_workers")]
    pub per_project_max_workers: u32,
    /// Ephemeral worktree cleanup timing: "on_ack" (default) | "immediate".
    #[serde(default = "default_ack_teardown_mode")]
    pub ack_teardown_mode: String,

    #[serde(default = "default_review_prompt")]
    pub review_prompt_template: String,

    // Layer-2 local reject rules
    #[serde(default = "default_excluded_labels")]
    pub reject_excluded_labels: Vec<String>,
    #[serde(default)]
    pub reject_excluded_branches: Vec<String>,
    #[serde(default)]
    pub reject_disabled_project_ids: Vec<String>,
    #[serde(default)]
    pub reject_allowed_authors: Vec<String>,
    #[serde(default)]
    pub reject_blocked_authors: Vec<String>,
    #[serde(default = "default_max_queue_size")]
    pub reject_max_queue_size: u32,
}

fn default_poll_interval_secs() -> u32 {
    DEFAULT_POLL_INTERVAL_SECS
}
fn default_initial_lookback_hours() -> u32 {
    DEFAULT_INITIAL_LOOKBACK_HOURS
}
fn default_global_max_workers() -> u32 {
    3
}
fn default_per_project_max_workers() -> u32 {
    3
}
fn default_ack_teardown_mode() -> String {
    "on_ack".to_string()
}
fn default_review_prompt() -> String {
    DEFAULT_AUTO_REVIEW_PROMPT.to_string()
}
fn default_excluded_labels() -> Vec<String> {
    vec!["wip".to_string(), "no-ai-review".to_string()]
}
fn default_max_queue_size() -> u32 {
    5
}

impl Default for TeamOrchestrationSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            github_id_override: String::new(),
            auto_review_paused: false,
            poll_interval_secs: default_poll_interval_secs(),
            initial_lookback_hours: default_initial_lookback_hours(),
            primary_agent: String::new(),
            primary_model: String::new(),
            fallback_agent: String::new(),
            fallback_model: String::new(),
            global_max_auto_review_workers: default_global_max_workers(),
            per_project_max_workers: default_per_project_max_workers(),
            ack_teardown_mode: default_ack_teardown_mode(),
            review_prompt_template: default_review_prompt(),
            reject_excluded_labels: default_excluded_labels(),
            reject_excluded_branches: Vec::new(),
            reject_disabled_project_ids: Vec::new(),
            reject_allowed_authors: Vec::new(),
            reject_blocked_authors: Vec::new(),
            reject_max_queue_size: default_max_queue_size(),
        }
    }
}

impl TeamOrchestrationSettings {
    pub fn effective_poll_interval_secs(&self) -> u32 {
        self.poll_interval_secs
            .clamp(MIN_POLL_INTERVAL_SECS, MAX_POLL_INTERVAL_SECS)
    }

    pub fn effective_lookback_hours(&self) -> u32 {
        self.initial_lookback_hours.clamp(1, 168)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::projects::AppSettings;

    #[test]
    fn legacy_settings_json_with_or_without_relay_fields_deserializes_cleanly() {
        let legacy = r#"{
            "theme": "aurora",
            "radar_density": "balanced",
            "stuck_minutes": 5,
            "notify_on_blocked": false,
            "notify_on_done": false,
            "show_merge_overlap": true,
            "prompt_presets": [],
            "team": {
                "enabled": true,
                "relay_url": "http://10.0.0.10:8787",
                "team_key": "secret",
                "bypass_proxy": true,
                "display_name": "Alice"
            }
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("parse legacy settings");
        assert!(parsed.team.enabled);
        assert_eq!(parsed.team.poll_interval_secs, 60);
        assert_eq!(parsed.team.initial_lookback_hours, 24);
        assert_eq!(parsed.team.global_max_auto_review_workers, 3);
        assert_eq!(parsed.team.per_project_max_workers, 3);
        assert_eq!(parsed.team.ack_teardown_mode, "on_ack");
        assert_eq!(parsed.team.reject_max_queue_size, 5);
        assert!(parsed.team.reject_excluded_labels.contains(&"wip".to_string()));
        assert!(parsed.team.review_prompt_template.contains("{{review_report_path}}"));
    }

    #[test]
    fn clamps_poll_interval_and_lookback_safely() {
        let mut s = TeamOrchestrationSettings::default();
        s.poll_interval_secs = 5;
        assert_eq!(s.effective_poll_interval_secs(), 30);
        s.poll_interval_secs = 9999;
        assert_eq!(s.effective_poll_interval_secs(), 300);
        s.initial_lookback_hours = 0;
        assert_eq!(s.effective_lookback_hours(), 1);
    }
}
