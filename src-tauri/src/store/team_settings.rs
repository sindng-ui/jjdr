use serde::{Deserialize, Serialize};

pub const DEFAULT_AUTO_REVIEW_PROMPT: &str = "\
You are performing an automated code review for PR #{{pr_number}} ({{pr_url}}).
Title: {{pr_title}}
Branch: {{head_branch}} -> {{base_branch}} (commit {{head_sha}}, author @{{author}})

Instructions:
1. `pr-review` 스킬 기반으로 PR #{{pr_number}} ({{pr_url}})를 리뷰해줘.
2. 전체 마크다운 리뷰 리포트를 `{{review_report_path}}` 경로에도 저장해줘 (jjdr 내장 Markdown Viewer 확인용).";

pub const DEFAULT_AUTO_REREVIEW_PROMPT: &str = "\
You are performing a follow-up re-review (round #{{review_round}}) for PR #{{pr_number}} ({{pr_url}}).
Title: {{pr_title}}
Branch: {{head_branch}} -> {{base_branch}} (commit {{head_sha}}, previous reviewed commit {{previous_reviewed_sha}}, author @{{author}})

Instructions:
1. 내가 이전에 남긴 리뷰 코멘트가 이번 커밋({{head_sha}})에서 제대로 반영되었는지 확인하고, 새로 변경된 코드 위주로 PR #{{pr_number}} ({{pr_url}})를 재-리뷰해줘.
2. 이전 지적사항 반영 여부와 신규 이슈를 정리한 전체 마크다운 리뷰 리포트를 `{{review_report_path}}` 경로에도 저장해줘 (jjdr 내장 Markdown Viewer 확인용).";

pub const DEFAULT_POLL_INTERVAL_SECS: u32 = 60;
pub const MIN_POLL_INTERVAL_SECS: u32 = 30;
pub const MAX_POLL_INTERVAL_SECS: u32 = 300;
pub const MIN_REREVIEW_TIER_ROUND: u32 = 2;
pub const MAX_REREVIEW_TIER_ROUND: u32 = 20;
pub const MAX_REREVIEW_MODEL_TIERS: usize = 5;

/// Round-based AI CLI / model override rule for re-reviews (2nd+ review rounds).
/// Example: `[min_round=2, model="sonnet"]`, `[min_round=4, agent="gemini", model="gemini-2.5-flash"]`
/// -> Round 1 uses primary AI/model, Rounds 2~3 use tier 1, Round 4+ uses tier 2.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReviewRoundModelRule {
    /// 1-based starting review round for this rule (clamped 2..=20).
    pub min_round: u32,
    /// Optional AI CLI override (empty = inherit primary_agent / project default_agent).
    #[serde(default)]
    pub agent: String,
    /// Optional model ID override (empty = inherit primary_model if same agent, else CLI default).
    #[serde(default)]
    pub model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TeamOrchestrationSettings {
    #[serde(default)]
    pub enabled: bool,
    /// Optional manual override for GitHub / corporate GHE host (e.g. `github.sec.samsung.net`; auto-detected when empty).
    #[serde(default)]
    pub github_host_override: String,
    /// Optional manual override for GitHub / corporate GHE login ID (auto-detected via `gh api user` when empty).
    #[serde(default)]
    pub github_id_override: String,
    /// Local pause toggle (stops starting new incoming auto-reviews while keeping Reviews tab accessible).
    #[serde(default)]
    pub auto_review_paused: bool,

    /// GitHub ETag polling interval in seconds (default 60s, clamped 30..=300s).
    #[serde(default = "default_poll_interval_secs")]
    pub poll_interval_secs: u32,
    /// Epoch ms timestamp when Auto-Review was enabled on this PC.
    /// Review requests created before this timestamp (or present in the initial baseline snapshot)
    /// are never auto-triggered so enabling Auto-Review never floods workers with older PRs.
    #[serde(default)]
    pub enabled_since_ms: Option<i64>,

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
    /// Optional tiered AI/model overrides for re-reviews (2nd+ rounds), ordered by `min_round`.
    #[serde(default)]
    pub rereview_model_tiers: Vec<ReviewRoundModelRule>,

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
    /// Pre-defined prompt template for 2nd+ reviews (re-reviews) by my GitHub ID on the same PR.
    /// When explicitly cleared (empty/whitespace), falls back to `review_prompt_template`.
    #[serde(default = "default_rereview_prompt")]
    pub rereview_prompt_template: String,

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
fn default_rereview_prompt() -> String {
    DEFAULT_AUTO_REREVIEW_PROMPT.to_string()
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
            github_host_override: String::new(),
            github_id_override: String::new(),
            auto_review_paused: false,
            poll_interval_secs: default_poll_interval_secs(),
            enabled_since_ms: None,
            primary_agent: String::new(),
            primary_model: String::new(),
            fallback_agent: String::new(),
            fallback_model: String::new(),
            rereview_model_tiers: Vec::new(),
            global_max_auto_review_workers: default_global_max_workers(),
            per_project_max_workers: default_per_project_max_workers(),
            ack_teardown_mode: default_ack_teardown_mode(),
            review_prompt_template: default_review_prompt(),
            rereview_prompt_template: default_rereview_prompt(),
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
        assert_eq!(parsed.team.github_host_override, "");
        assert_eq!(parsed.team.poll_interval_secs, 60);
        assert_eq!(parsed.team.enabled_since_ms, None);
        assert_eq!(parsed.team.global_max_auto_review_workers, 3);
        assert_eq!(parsed.team.per_project_max_workers, 3);
        assert_eq!(parsed.team.ack_teardown_mode, "on_ack");
        assert_eq!(parsed.team.reject_max_queue_size, 5);
        assert!(parsed.team.reject_excluded_labels.contains(&"wip".to_string()));
        assert!(parsed.team.review_prompt_template.contains("{{review_report_path}}"));
        assert!(parsed.team.rereview_prompt_template.contains("{{review_round}}"));
        assert!(parsed
            .team
            .rereview_prompt_template
            .contains("{{previous_reviewed_sha}}"));
        assert!(parsed.team.rereview_model_tiers.is_empty());
    }

    #[test]
    fn deserializes_rereview_model_tiers_cleanly() {
        let json = r#"{
            "enabled": true,
            "rereview_model_tiers": [
                { "min_round": 2, "model": "claude-sonnet-4-5" },
                { "min_round": 4, "agent": "gemini", "model": "gemini-2.5-flash" }
            ]
        }"#;
        let parsed: TeamOrchestrationSettings =
            serde_json::from_str(json).expect("parse rereview_model_tiers");
        assert_eq!(parsed.rereview_model_tiers.len(), 2);
        assert_eq!(parsed.rereview_model_tiers[0].min_round, 2);
        assert_eq!(parsed.rereview_model_tiers[0].agent, "");
        assert_eq!(parsed.rereview_model_tiers[0].model, "claude-sonnet-4-5");
        assert_eq!(parsed.rereview_model_tiers[1].min_round, 4);
        assert_eq!(parsed.rereview_model_tiers[1].agent, "gemini");
    }

    #[test]
    fn preserves_explicitly_empty_rereview_prompt_for_fallback() {
        let json = r#"{
            "enabled": true,
            "rereview_prompt_template": ""
        }"#;
        let parsed: TeamOrchestrationSettings =
            serde_json::from_str(json).expect("parse empty rereview prompt");
        assert_eq!(parsed.rereview_prompt_template, "");
        assert!(!parsed.review_prompt_template.is_empty());
    }

    #[test]
    fn clamps_poll_interval_safely() {
        let mut s = TeamOrchestrationSettings::default();
        s.poll_interval_secs = 5;
        assert_eq!(s.effective_poll_interval_secs(), 30);
        s.poll_interval_secs = 9999;
        assert_eq!(s.effective_poll_interval_secs(), 300);
    }
}
