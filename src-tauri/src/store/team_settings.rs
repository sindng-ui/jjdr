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

pub const DEFAULT_REVIEW_COMMENT_FIX_PROMPT: &str =
    "PR #{{pr_number}} ({{pr_url}})에 @{{reviewer}}님이 리뷰 코멘트를 등록했습니다. GitHub PR 리뷰 코멘트(gh pr view {{pr_number}} --comments / gh api)를 확인하고 지적된 항목을 검토해 코드 수정 및 테스트를 진행해줘.";

pub const DEFAULT_POLL_INTERVAL_SECS: u32 = 60;
pub const MIN_POLL_INTERVAL_SECS: u32 = 30;
pub const MAX_POLL_INTERVAL_SECS: u32 = 600;
pub const DEFAULT_GLOBAL_MAX_WORKERS: u32 = 3;
pub const MAX_GLOBAL_AUTO_REVIEW_WORKERS: u32 = 6;
pub const DEFAULT_PER_PROJECT_MAX_WORKERS: u32 = 3;
pub const MAX_PER_PROJECT_AUTO_REVIEW_WORKERS: u32 = 6;

/// Three-tier model quality level chosen per reviewer when requesting a PR review.
/// Default is `Medium`. When `High` or `Medium` fails (quota/429/CLI error), the reviewer PC
/// automatically falls back once to `Low`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ReviewModelTier {
    High,
    #[default]
    Medium,
    Low,
}

impl ReviewModelTier {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::High => "high",
            Self::Medium => "medium",
            Self::Low => "low",
        }
    }

    pub fn label_ko(self) -> &'static str {
        match self {
            Self::High => "고급",
            Self::Medium => "중급",
            Self::Low => "하급",
        }
    }
}

/// Effective PC direction role for GitHub auto-review orchestration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TeamReviewRole {
    Both,
    OutgoingOnly,
    ReceivingOnly,
}

/// Independent `(agent, model, cli_options)` configuration for one auto-review model tier.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReviewModelTierConfig {
    /// Optional AI CLI override (empty = inherit project `default_agent`).
    #[serde(default)]
    pub agent: String,
    /// Optional model ID override (empty = CLI default model).
    #[serde(default)]
    pub model: String,
    /// Optional user-editable CLI flags/options (`None` = built-in default flags for the CLI).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_options: Option<Vec<String>>,
}

impl ReviewModelTierConfig {
    pub fn is_empty(&self) -> bool {
        self.agent.trim().is_empty() && self.model.trim().is_empty()
    }
}

/// Returns true when a configured agent string refers to the `codex` CLI binary.
pub fn is_codex_agent_bin(raw: &str) -> bool {
    let first = raw.trim().split_whitespace().next().unwrap_or("");
    let name = first
        .replace('\\', "/")
        .rsplit('/')
        .next()
        .unwrap_or(first)
        .to_ascii_lowercase();
    let stripped = name
        .trim_end_matches(".exe")
        .trim_end_matches(".cmd")
        .trim_end_matches(".bat");
    stripped == "codex"
}

/// Sanitize Codex CLI option entries by replacing any `--dangerously-*` token with
/// `--approve-for-me` (deduplicated) while preserving `--no-daemon` and `--no-alt-screen`.
/// When `strict_codex` is false (e.g. inherited project agent `""`), only the Codex-specific
/// `--dangerously-bypass-approvals-and-sandbox` token is rewritten so Claude/Agy
/// `--dangerously-skip-permissions` is never touched.
pub fn sanitize_codex_cli_option_tokens(
    options: Vec<String>,
    strict_codex: bool,
) -> Vec<String> {
    let mut out = Vec::with_capacity(options.len() + 2);
    let mut seen_approve = false;
    let mut seen_no_daemon = false;
    let mut seen_no_alt_screen = false;

    for entry in options {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut rebuilt: Vec<String> = Vec::new();
        for tok in trimmed.split_whitespace() {
            let low = tok.to_ascii_lowercase();
            let should_replace = if strict_codex {
                low.starts_with("--dangerously-")
            } else {
                low == "--dangerously-bypass-approvals-and-sandbox"
            };
            if should_replace {
                if !seen_approve {
                    rebuilt.push("--approve-for-me".to_string());
                    seen_approve = true;
                }
                continue;
            }
            if low == "--approve-for-me" {
                if seen_approve {
                    continue;
                }
                seen_approve = true;
            } else if low == "--no-daemon" {
                if seen_no_daemon {
                    continue;
                }
                seen_no_daemon = true;
            } else if low == "--no-alt-screen" {
                if seen_no_alt_screen {
                    continue;
                }
                seen_no_alt_screen = true;
            }
            rebuilt.push(tok.to_string());
        }
        if !rebuilt.is_empty() {
            out.push(rebuilt.join(" "));
        }
    }

    if strict_codex {
        if !seen_no_daemon {
            out.insert(0, "--no-daemon".to_string());
        }
        if !seen_no_alt_screen {
            let insert_idx = out
                .iter()
                .position(|e| e == "--no-daemon")
                .map(|i| i + 1)
                .unwrap_or_else(|| 1.min(out.len()));
            out.insert(insert_idx, "--no-alt-screen".to_string());
        }
    }
    out
}

/// Normalize a single 3-tier model config in-place (enforcing Codex `--approve-for-me` + `--no-daemon` + `--no-alt-screen`).
pub fn sanitize_tier_config(cfg: &mut ReviewModelTierConfig) {
    let is_codex = is_codex_agent_bin(&cfg.agent);
    let is_inherited = cfg.agent.trim().is_empty();
    if let Some(opts) = cfg.cli_options.take() {
        if is_codex {
            cfg.cli_options = Some(sanitize_codex_cli_option_tokens(opts, true));
        } else if is_inherited {
            cfg.cli_options = Some(sanitize_codex_cli_option_tokens(opts, false));
        } else {
            cfg.cli_options = Some(opts);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(from = "TeamOrchestrationSettingsRaw")]
pub struct TeamOrchestrationSettings {
    #[serde(default)]
    pub enabled: bool,
    /// Optional manual override for GitHub / corporate GHE host (e.g. `github.sec.samsung.net`; auto-detected when empty).
    #[serde(default)]
    pub github_host_override: String,
    /// Optional manual override for GitHub / corporate GHE login ID (auto-detected via `gh api user` when empty).
    #[serde(default)]
    pub github_id_override: String,
    /// Local Receiving OFF toggle (stops tracking & starting new incoming auto-reviews while keeping Outgoing Requests & Reviews tab active).
    #[serde(default)]
    pub auto_review_paused: bool,
    /// Whether this PC tracks my own authored/requested PRs (Outgoing) and triggers comment alerts.
    /// Set to `false` on a dedicated auto-review PC ("Receiving Only") to eliminate duplicate popups
    /// and cut GitHub API usage (`author:@me` search + authored PR subresource polling).
    #[serde(default = "default_track_outgoing_prs")]
    pub track_outgoing_prs: bool,

    /// GitHub ETag polling interval in seconds (default 60s, clamped 30..=300s).
    #[serde(default = "default_poll_interval_secs")]
    pub poll_interval_secs: u32,
    /// Epoch ms timestamp when Auto-Review was enabled on this PC.
    /// Review requests created before this timestamp (or present in the initial baseline snapshot)
    /// are never auto-triggered so enabling Auto-Review never floods workers with older PRs.
    #[serde(default)]
    pub enabled_since_ms: Option<i64>,

    /// High-tier AI CLI & model (고급).
    #[serde(default)]
    pub model_tier_high: ReviewModelTierConfig,
    /// Medium-tier AI CLI & model (중급 · 기본값).
    #[serde(default)]
    pub model_tier_medium: ReviewModelTierConfig,
    /// Low-tier AI CLI & model (하급 · 자동 Fallback).
    #[serde(default)]
    pub model_tier_low: ReviewModelTierConfig,

    /// Global concurrent cap across all projects on this PC (1..=6, default 3).
    #[serde(default = "default_global_max_workers")]
    pub global_max_auto_review_workers: u32,
    /// Per-project concurrent cap (1..=6, default 3).
    #[serde(default = "default_per_project_max_workers")]
    pub per_project_max_workers: u32,
    /// Ephemeral worktree cleanup timing: "on_ack" (default: auto-ack after 10m) | "immediate" | "manual".
    #[serde(default = "default_ack_teardown_mode")]
    pub ack_teardown_mode: String,

    #[serde(default = "default_review_prompt")]
    pub review_prompt_template: String,
    /// Pre-defined prompt template for 2nd+ reviews (re-reviews) by my GitHub ID on the same PR.
    /// When explicitly cleared (empty/whitespace), falls back to `review_prompt_template`.
    #[serde(default = "default_rereview_prompt")]
    pub rereview_prompt_template: String,
    /// Pre-defined prompt template used by `[AI 코멘트 반영]` when addressing incoming review comments on my PR.
    #[serde(default = "default_comment_fix_prompt")]
    pub comment_fix_prompt_template: String,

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

    /// Explicit remote GitHub/GHE repo URLs or `owner/repo` entries watched even with 0 local projects.
    #[serde(default)]
    pub watched_repo_urls: Vec<String>,
    /// Allow automated PR reviews even when no local root project matches the PR's repository
    /// (always active in `review_only` mode or when 0 local projects are configured).
    #[serde(default)]
    pub allow_repoless_auto_review: bool,
    /// Workspace strategy for repo-less auto-reviews: `"shallow_clone"` (default) | `"gh_only"`.
    #[serde(default = "default_repoless_checkout_mode")]
    pub repoless_checkout_mode: String,
    /// Automatically omit massive (`>= 2,500` files) untouched directories/subtrees via worktree-isolated `sparse-checkout`.
    #[serde(default = "default_auto_sparse_skip_large_dirs")]
    pub auto_sparse_skip_large_dirs: bool,
    /// Explicit subtree/directory paths (relative to repo root) to always omit via worktree-isolated `sparse-checkout`.
    #[serde(default)]
    pub worktree_sparse_exclude_paths: Vec<String>,
}

/// Raw deserialization shadow struct that cleanly migrates legacy `primary_*` / `fallback_*`
/// settings into the 3-tier `model_tier_high` / `model_tier_medium` / `model_tier_low` schema.
#[derive(Debug, Deserialize)]
struct TeamOrchestrationSettingsRaw {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    github_host_override: String,
    #[serde(default)]
    github_id_override: String,
    #[serde(default)]
    auto_review_paused: bool,
    #[serde(default = "default_track_outgoing_prs")]
    track_outgoing_prs: bool,
    #[serde(default = "default_poll_interval_secs")]
    poll_interval_secs: u32,
    #[serde(default)]
    enabled_since_ms: Option<i64>,

    #[serde(default)]
    model_tier_high: Option<ReviewModelTierConfig>,
    #[serde(default)]
    model_tier_medium: Option<ReviewModelTierConfig>,
    #[serde(default)]
    model_tier_low: Option<ReviewModelTierConfig>,

    // Legacy v1 fields retained solely for seamless one-way migration on load
    #[serde(default)]
    primary_agent: String,
    #[serde(default)]
    primary_model: String,
    #[serde(default)]
    fallback_agent: String,
    #[serde(default)]
    fallback_model: String,

    #[serde(default = "default_global_max_workers")]
    global_max_auto_review_workers: u32,
    #[serde(default = "default_per_project_max_workers")]
    per_project_max_workers: u32,
    #[serde(default = "default_ack_teardown_mode")]
    ack_teardown_mode: String,

    #[serde(default = "default_review_prompt")]
    review_prompt_template: String,
    #[serde(default = "default_rereview_prompt")]
    rereview_prompt_template: String,
    #[serde(default = "default_comment_fix_prompt")]
    comment_fix_prompt_template: String,

    #[serde(default = "default_excluded_labels")]
    reject_excluded_labels: Vec<String>,
    #[serde(default)]
    reject_excluded_branches: Vec<String>,
    #[serde(default)]
    reject_disabled_project_ids: Vec<String>,
    #[serde(default)]
    reject_allowed_authors: Vec<String>,
    #[serde(default)]
    reject_blocked_authors: Vec<String>,
    #[serde(default = "default_max_queue_size")]
    reject_max_queue_size: u32,
    #[serde(default)]
    watched_repo_urls: Vec<String>,
    #[serde(default)]
    allow_repoless_auto_review: bool,
    #[serde(default = "default_repoless_checkout_mode")]
    repoless_checkout_mode: String,
    #[serde(default = "default_auto_sparse_skip_large_dirs")]
    auto_sparse_skip_large_dirs: bool,
    #[serde(default)]
    worktree_sparse_exclude_paths: Vec<String>,
}

impl From<TeamOrchestrationSettingsRaw> for TeamOrchestrationSettings {
    fn from(raw: TeamOrchestrationSettingsRaw) -> Self {
        let legacy_primary = ReviewModelTierConfig {
            agent: raw.primary_agent,
            model: raw.primary_model,
            cli_options: None,
        };
        let legacy_fallback = ReviewModelTierConfig {
            agent: raw.fallback_agent,
            model: raw.fallback_model,
            cli_options: None,
        };

        let has_explicit_new = raw.model_tier_high.is_some()
            || raw.model_tier_medium.is_some()
            || raw.model_tier_low.is_some();

        let model_tier_high = raw.model_tier_high.unwrap_or_else(|| {
            if !has_explicit_new && !legacy_primary.is_empty() {
                legacy_primary.clone()
            } else {
                ReviewModelTierConfig::default()
            }
        });
        let model_tier_medium = raw.model_tier_medium.unwrap_or_else(|| {
            if !has_explicit_new && !legacy_primary.is_empty() {
                legacy_primary.clone()
            } else {
                ReviewModelTierConfig::default()
            }
        });
        let model_tier_low = raw.model_tier_low.unwrap_or_else(|| {
            if !has_explicit_new && !legacy_fallback.is_empty() {
                legacy_fallback
            } else {
                ReviewModelTierConfig::default()
            }
        });

        let mut settings = Self {
            enabled: raw.enabled,
            github_host_override: raw.github_host_override,
            github_id_override: raw.github_id_override,
            auto_review_paused: raw.auto_review_paused,
            track_outgoing_prs: raw.track_outgoing_prs,
            poll_interval_secs: raw.poll_interval_secs,
            enabled_since_ms: raw.enabled_since_ms,
            model_tier_high,
            model_tier_medium,
            model_tier_low,
            global_max_auto_review_workers: raw
                .global_max_auto_review_workers
                .clamp(1, MAX_GLOBAL_AUTO_REVIEW_WORKERS),
            per_project_max_workers: raw
                .per_project_max_workers
                .clamp(1, MAX_PER_PROJECT_AUTO_REVIEW_WORKERS),
            ack_teardown_mode: normalize_ack_teardown_mode(&raw.ack_teardown_mode),
            review_prompt_template: raw.review_prompt_template,
            rereview_prompt_template: raw.rereview_prompt_template,
            comment_fix_prompt_template: raw.comment_fix_prompt_template,
            reject_excluded_labels: raw.reject_excluded_labels,
            reject_excluded_branches: raw.reject_excluded_branches,
            reject_disabled_project_ids: raw.reject_disabled_project_ids,
            reject_allowed_authors: raw.reject_allowed_authors,
            reject_blocked_authors: raw.reject_blocked_authors,
            reject_max_queue_size: raw.reject_max_queue_size,
            watched_repo_urls: raw.watched_repo_urls,
            allow_repoless_auto_review: raw.allow_repoless_auto_review,
            repoless_checkout_mode: normalize_repoless_checkout_mode(&raw.repoless_checkout_mode),
            auto_sparse_skip_large_dirs: raw.auto_sparse_skip_large_dirs,
            worktree_sparse_exclude_paths:
                crate::git::sparse_checkout::normalize_sparse_exclude_list(
                    &raw.worktree_sparse_exclude_paths,
                ),
        };
        settings.sanitize_all_model_tiers();
        settings
    }
}

fn default_track_outgoing_prs() -> bool {
    true
}
fn default_poll_interval_secs() -> u32 {
    DEFAULT_POLL_INTERVAL_SECS
}
fn default_global_max_workers() -> u32 {
    DEFAULT_GLOBAL_MAX_WORKERS
}
fn default_per_project_max_workers() -> u32 {
    DEFAULT_PER_PROJECT_MAX_WORKERS
}
fn default_ack_teardown_mode() -> String {
    "on_ack".to_string()
}
pub fn normalize_ack_teardown_mode(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("immediate") {
        "immediate".to_string()
    } else if trimmed.eq_ignore_ascii_case("manual") {
        "manual".to_string()
    } else {
        "on_ack".to_string()
    }
}
fn default_review_prompt() -> String {
    DEFAULT_AUTO_REVIEW_PROMPT.to_string()
}
fn default_rereview_prompt() -> String {
    DEFAULT_AUTO_REREVIEW_PROMPT.to_string()
}
fn default_comment_fix_prompt() -> String {
    DEFAULT_REVIEW_COMMENT_FIX_PROMPT.to_string()
}
fn default_excluded_labels() -> Vec<String> {
    vec!["wip".to_string(), "no-ai-review".to_string()]
}
fn default_max_queue_size() -> u32 {
    5
}
fn default_repoless_checkout_mode() -> String {
    "shallow_clone".to_string()
}
fn default_auto_sparse_skip_large_dirs() -> bool {
    true
}
pub fn normalize_repoless_checkout_mode(raw: &str) -> String {
    if raw.trim().eq_ignore_ascii_case("gh_only") {
        "gh_only".to_string()
    } else {
        "shallow_clone".to_string()
    }
}

impl Default for TeamOrchestrationSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            github_host_override: String::new(),
            github_id_override: String::new(),
            auto_review_paused: false,
            track_outgoing_prs: default_track_outgoing_prs(),
            poll_interval_secs: default_poll_interval_secs(),
            enabled_since_ms: None,
            model_tier_high: ReviewModelTierConfig::default(),
            model_tier_medium: ReviewModelTierConfig::default(),
            model_tier_low: ReviewModelTierConfig::default(),
            global_max_auto_review_workers: default_global_max_workers(),
            per_project_max_workers: default_per_project_max_workers(),
            ack_teardown_mode: default_ack_teardown_mode(),
            review_prompt_template: default_review_prompt(),
            rereview_prompt_template: default_rereview_prompt(),
            comment_fix_prompt_template: default_comment_fix_prompt(),
            reject_excluded_labels: default_excluded_labels(),
            reject_excluded_branches: Vec::new(),
            reject_disabled_project_ids: Vec::new(),
            reject_allowed_authors: Vec::new(),
            reject_blocked_authors: Vec::new(),
            reject_max_queue_size: default_max_queue_size(),
            watched_repo_urls: Vec::new(),
            allow_repoless_auto_review: false,
            repoless_checkout_mode: default_repoless_checkout_mode(),
            auto_sparse_skip_large_dirs: default_auto_sparse_skip_large_dirs(),
            worktree_sparse_exclude_paths: Vec::new(),
        }
    }
}

impl TeamOrchestrationSettings {
    pub fn effective_poll_interval_secs(&self) -> u32 {
        self.poll_interval_secs
            .clamp(MIN_POLL_INTERVAL_SECS, MAX_POLL_INTERVAL_SECS)
    }

    pub fn normalize_worker_caps(&mut self) {
        self.global_max_auto_review_workers = self
            .global_max_auto_review_workers
            .clamp(1, MAX_GLOBAL_AUTO_REVIEW_WORKERS);
        self.per_project_max_workers = self
            .per_project_max_workers
            .clamp(1, MAX_PER_PROJECT_AUTO_REVIEW_WORKERS);
    }

    /// Enforce Codex `--approve-for-me` + `--no-daemon` + `--no-alt-screen` across all 3 review model tiers.
    pub fn sanitize_all_model_tiers(&mut self) {
        sanitize_tier_config(&mut self.model_tier_high);
        sanitize_tier_config(&mut self.model_tier_medium);
        sanitize_tier_config(&mut self.model_tier_low);
    }

    pub fn tier_config(&self, tier: ReviewModelTier) -> &ReviewModelTierConfig {
        match tier {
            ReviewModelTier::High => &self.model_tier_high,
            ReviewModelTier::Medium => &self.model_tier_medium,
            ReviewModelTier::Low => &self.model_tier_low,
        }
    }

    pub fn review_role(&self) -> TeamReviewRole {
        if !self.track_outgoing_prs && !self.auto_review_paused {
            TeamReviewRole::ReceivingOnly
        } else if self.auto_review_paused {
            TeamReviewRole::OutgoingOnly
        } else {
            TeamReviewRole::Both
        }
    }

    pub fn is_receiving_only(&self) -> bool {
        self.review_role() == TeamReviewRole::ReceivingOnly
    }
}

/// Update `enabled_since_ms` when Team Auto-Review is newly enabled or transitions from
/// Receiving OFF (`auto_review_paused = true`) to Receiving ON (`auto_review_paused = false`),
/// ensuring only PRs requested after turning Receiving ON are picked up.
/// Returns `true` when Auto-Review was newly enabled.
pub fn apply_receiving_cutoff_transition(
    prev: &TeamOrchestrationSettings,
    next: &mut TeamOrchestrationSettings,
    now_ms: i64,
) -> bool {
    let newly_enabled = !prev.enabled && next.enabled;
    let newly_resumed = next.enabled && prev.auto_review_paused && !next.auto_review_paused;
    if newly_enabled || newly_resumed {
        next.enabled_since_ms = Some(now_ms);
    } else if !next.enabled {
        next.enabled_since_ms = None;
    } else {
        // Monotonic guard: stale frontend settings snapshots must never rewind `enabled_since_ms`
        // backward (which would reset `AutoReviewBaselineStore` and replay pre-enable PRs).
        next.enabled_since_ms = match (prev.enabled_since_ms, next.enabled_since_ms) {
            (Some(p), Some(n)) => Some(p.max(n)),
            (Some(p), None) => Some(p),
            (None, Some(n)) => Some(n),
            (None, None) => Some(now_ms),
        };
    }
    newly_enabled
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::projects::AppSettings;

    #[test]
    fn legacy_settings_json_migrates_primary_and_fallback_to_3tier_cleanly() {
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
                "primary_agent": "claude",
                "primary_model": "claude-opus-4-5",
                "fallback_agent": "gemini",
                "fallback_model": "gemini-2.5-flash",
                "rereview_model_tiers": [{ "min_round": 2, "model": "sonnet" }],
                "relay_url": "http://10.0.0.10:8787"
            }
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("parse legacy settings");
        assert!(parsed.team.enabled);
        assert_eq!(parsed.team.model_tier_high.agent, "claude");
        assert_eq!(parsed.team.model_tier_high.model, "claude-opus-4-5");
        assert_eq!(parsed.team.model_tier_medium.agent, "claude");
        assert_eq!(parsed.team.model_tier_medium.model, "claude-opus-4-5");
        assert_eq!(parsed.team.model_tier_low.agent, "gemini");
        assert_eq!(parsed.team.model_tier_low.model, "gemini-2.5-flash");
        assert_eq!(parsed.team.poll_interval_secs, 60);
        assert!(!parsed.team.allow_repoless_auto_review);
        assert_eq!(parsed.team.repoless_checkout_mode, "shallow_clone");
        assert!(parsed.team.watched_repo_urls.is_empty());
        assert!(parsed.team.review_prompt_template.contains("{{review_report_path}}"));
        assert!(parsed.team.rereview_prompt_template.contains("{{review_round}}"));
    }

    #[test]
    fn explicit_3tier_settings_do_not_get_overwritten_by_legacy_fields() {
        let json = r#"{
            "enabled": true,
            "primary_agent": "legacy-ignored",
            "model_tier_high": { "agent": "claude", "model": "claude-opus-4-5" },
            "model_tier_medium": { "agent": "", "model": "" },
            "model_tier_low": { "agent": "gemini", "model": "gemini-2.5-flash" }
        }"#;
        let parsed: TeamOrchestrationSettings =
            serde_json::from_str(json).expect("parse 3-tier settings");
        assert_eq!(parsed.model_tier_high.agent, "claude");
        assert_eq!(parsed.model_tier_high.model, "claude-opus-4-5");
        assert_eq!(parsed.model_tier_medium.agent, "");
        assert_eq!(parsed.model_tier_medium.model, "");
        assert_eq!(parsed.model_tier_low.agent, "gemini");
        assert_eq!(parsed.model_tier_low.model, "gemini-2.5-flash");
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
        assert_eq!(
            parsed.comment_fix_prompt_template,
            DEFAULT_REVIEW_COMMENT_FIX_PROMPT
        );
    }

    #[test]
    fn deserializes_custom_comment_fix_prompt_template() {
        let json = r#"{
            "enabled": true,
            "comment_fix_prompt_template": "PR #{{pr_number}} @{{reviewer}} 코멘트 수정해줘"
        }"#;
        let parsed: TeamOrchestrationSettings =
            serde_json::from_str(json).expect("parse custom comment fix prompt");
        assert_eq!(
            parsed.comment_fix_prompt_template,
            "PR #{{pr_number}} @{{reviewer}} 코멘트 수정해줘"
        );
    }

    #[test]
    fn clamps_poll_interval_safely() {
        let mut s = TeamOrchestrationSettings::default();
        s.poll_interval_secs = 5;
        assert_eq!(s.effective_poll_interval_secs(), 30);
        s.poll_interval_secs = 9999;
        assert_eq!(s.effective_poll_interval_secs(), 600);
    }

    #[test]
    fn clamps_worker_concurrency_caps_between_1_and_6() {
        let def = TeamOrchestrationSettings::default();
        assert_eq!(def.global_max_auto_review_workers, 3);
        assert_eq!(def.per_project_max_workers, 3);

        let high: TeamOrchestrationSettings = serde_json::from_str(
            r#"{"global_max_auto_review_workers": 6, "per_project_max_workers": 6}"#,
        )
        .expect("parse max 6 caps");
        assert_eq!(high.global_max_auto_review_workers, 6);
        assert_eq!(high.per_project_max_workers, 6);

        let clamped: TeamOrchestrationSettings = serde_json::from_str(
            r#"{"global_max_auto_review_workers": 99, "per_project_max_workers": 0}"#,
        )
        .expect("parse out-of-range caps");
        assert_eq!(clamped.global_max_auto_review_workers, 6);
        assert_eq!(clamped.per_project_max_workers, 1);

        let mut manual = TeamOrchestrationSettings::default();
        manual.global_max_auto_review_workers = 0;
        manual.per_project_max_workers = 12;
        manual.normalize_worker_caps();
        assert_eq!(manual.global_max_auto_review_workers, 1);
        assert_eq!(manual.per_project_max_workers, 6);
    }

    #[test]
    fn receiving_off_to_on_advances_cutoff_to_resume_time() {
        let mut prev = TeamOrchestrationSettings::default();
        prev.enabled = true;
        prev.auto_review_paused = true;
        prev.enabled_since_ms = Some(1_000);

        // Staying Receiving OFF preserves existing cutoff
        let mut still_off = prev.clone();
        assert!(!apply_receiving_cutoff_transition(&prev, &mut still_off, 5_000));
        assert_eq!(still_off.enabled_since_ms, Some(1_000));

        // Transitioning Receiving OFF -> ON resets cutoff to now so stale PRs during OFF are skipped
        let mut resumed = prev.clone();
        resumed.auto_review_paused = false;
        assert!(!apply_receiving_cutoff_transition(&prev, &mut resumed, 9_000));
        assert_eq!(resumed.enabled_since_ms, Some(9_000));

        // Turning Receiving ON -> OFF preserves cutoff
        let mut turned_off = resumed.clone();
        turned_off.auto_review_paused = true;
        assert!(!apply_receiving_cutoff_transition(&resumed, &mut turned_off, 12_000));
        assert_eq!(turned_off.enabled_since_ms, Some(9_000));

        // Stale frontend settings snapshot carrying an older `enabled_since_ms` (or None)
        // must NEVER rewind the authoritative backend cutoff backward.
        let mut stale_save = resumed.clone();
        stale_save.enabled_since_ms = Some(1_000);
        assert!(!apply_receiving_cutoff_transition(&resumed, &mut stale_save, 15_000));
        assert_eq!(stale_save.enabled_since_ms, Some(9_000));

        let mut stale_none = resumed.clone();
        stale_none.enabled_since_ms = None;
        assert!(!apply_receiving_cutoff_transition(&resumed, &mut stale_none, 15_000));
        assert_eq!(stale_none.enabled_since_ms, Some(9_000));
    }

    #[test]
    fn normalizes_ack_teardown_mode_safely() {
        assert_eq!(normalize_ack_teardown_mode("on_ack"), "on_ack");
        assert_eq!(normalize_ack_teardown_mode("immediate"), "immediate");
        assert_eq!(normalize_ack_teardown_mode("manual"), "manual");
        assert_eq!(normalize_ack_teardown_mode("MANUAL"), "manual");
        assert_eq!(normalize_ack_teardown_mode("unknown"), "on_ack");
        assert_eq!(normalize_ack_teardown_mode(""), "on_ack");
    }

    #[test]
    fn resolves_3way_review_role_and_preserves_legacy_track_outgoing_default() {
        let legacy: TeamOrchestrationSettings =
            serde_json::from_str(r#"{"enabled": true}"#).expect("parse legacy json");
        assert!(legacy.track_outgoing_prs);
        assert!(!legacy.auto_review_paused);
        assert_eq!(legacy.review_role(), TeamReviewRole::Both);
        assert!(!legacy.is_receiving_only());

        let receiving_only: TeamOrchestrationSettings = serde_json::from_str(
            r#"{"enabled": true, "track_outgoing_prs": false, "auto_review_paused": false}"#,
        )
        .expect("parse receiving_only json");
        assert!(!receiving_only.track_outgoing_prs);
        assert_eq!(receiving_only.review_role(), TeamReviewRole::ReceivingOnly);
        assert!(receiving_only.is_receiving_only());

        let mut outgoing_only = legacy.clone();
        outgoing_only.auto_review_paused = true;
        assert_eq!(outgoing_only.review_role(), TeamReviewRole::OutgoingOnly);

        // Both -> ReceivingOnly keeps monotonic cutoff without resetting
        let mut both_with_cutoff = legacy;
        both_with_cutoff.enabled_since_ms = Some(5_000);
        let mut next_recv = both_with_cutoff.clone();
        next_recv.track_outgoing_prs = false;
        apply_receiving_cutoff_transition(&both_with_cutoff, &mut next_recv, 9_000);
        assert_eq!(next_recv.enabled_since_ms, Some(5_000));

        // OutgoingOnly -> ReceivingOnly advances cutoff so pre-existing PRs do not flood
        outgoing_only.enabled_since_ms = Some(5_000);
        let mut from_out_to_recv = outgoing_only.clone();
        from_out_to_recv.auto_review_paused = false;
        from_out_to_recv.track_outgoing_prs = false;
        apply_receiving_cutoff_transition(&outgoing_only, &mut from_out_to_recv, 12_000);
        assert_eq!(from_out_to_recv.enabled_since_ms, Some(12_000));
    }

    #[test]
    fn migrates_codex_dangerously_flags_across_all_three_tiers_without_touching_claude() {
        let json = r#"{
            "enabled": true,
            "model_tier_high": {
                "agent": "codex",
                "model": "gpt-5.4",
                "cli_options": ["--no-daemon", "--dangerously-bypass-approvals-and-sandbox"]
            },
            "model_tier_medium": {
                "agent": "codex.cmd",
                "model": "gpt-5.3-codex",
                "cli_options": ["--dangerously-auto-approve", "--verbose"]
            },
            "model_tier_low": {
                "agent": "claude",
                "model": "claude-haiku-4-5",
                "cli_options": ["--dangerously-skip-permissions"]
            }
        }"#;
        let parsed: TeamOrchestrationSettings =
            serde_json::from_str(json).expect("parse 3-tier codex migration");
        assert_eq!(
            parsed.model_tier_high.cli_options,
            Some(vec![
                "--no-daemon".into(),
                "--no-alt-screen".into(),
                "--approve-for-me".into()
            ])
        );
        assert_eq!(
            parsed.model_tier_medium.cli_options,
            Some(vec![
                "--no-daemon".into(),
                "--no-alt-screen".into(),
                "--approve-for-me".into(),
                "--verbose".into()
            ])
        );
        assert_eq!(
            parsed.model_tier_low.cli_options,
            Some(vec!["--dangerously-skip-permissions".into()])
        );
    }
}
