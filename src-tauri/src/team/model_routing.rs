use crate::store::team_settings::{ReviewModelTier, TeamOrchestrationSettings};
use crate::team::reject::{normalize_agent_base_bin, normalize_model_flag_value};

/// Resolved AI CLI + model ID selected for a specific review model tier.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedWorkerSpec {
    pub agent_id: String,
    pub model: String,
    pub tier: ReviewModelTier,
}

/// Resolve the effective `(agent_id, model)` for an auto-review worker using the requested tier
/// (`High` / `Medium` / `Low`).
///
/// - Each tier is fully independent so cross-vendor model IDs can never leak between tiers.
/// - When `tier.agent` is empty, inherits `project_default_agent` (or `"claude"` if also empty).
/// - `tier.model` is sanitized via `normalize_model_flag_value` (empty = CLI default model).
pub fn resolve_worker_spec_for_tier(
    team: &TeamOrchestrationSettings,
    project_default_agent: &str,
    tier: ReviewModelTier,
) -> ResolvedWorkerSpec {
    let cfg = team.tier_config(tier);
    let agent_id = if !cfg.agent.trim().is_empty() {
        cfg.agent.trim().to_string()
    } else if !project_default_agent.trim().is_empty() {
        project_default_agent.trim().to_string()
    } else {
        "claude".to_string()
    };
    let model = normalize_model_flag_value(&cfg.model);

    ResolvedWorkerSpec {
        agent_id,
        model,
        tier,
    }
}

/// Resolve the 1-time `Low` fallback worker spec when a `High` or `Medium` review cannot proceed
/// (quota/429 or CLI failure without review output).
///
/// Returns `None` when:
/// - `current_tier` is already `Low` (never fallback from `Low` to `Low`), OR
/// - the resolved `Low` spec is identical to `(current_agent, current_model)` (same CLI base bin
///   and same sanitized model ID), preventing pointless duplicate retries on the exact same model.
///
/// Crucially, supports same-CLI model downgrades (e.g. `gemini / gemini-3.1-pro` ->
/// `gemini / gemini-2.5-flash`) even when `model_tier_low.agent` is left blank to inherit the
/// project default AI CLI.
pub fn resolve_fallback_worker_spec(
    team: &TeamOrchestrationSettings,
    project_default_agent: &str,
    current_tier: ReviewModelTier,
    current_agent: &str,
    current_model: &str,
) -> Option<ResolvedWorkerSpec> {
    if current_tier == ReviewModelTier::Low {
        return None;
    }

    let low_spec = resolve_worker_spec_for_tier(team, project_default_agent, ReviewModelTier::Low);

    let cur_base = normalize_agent_base_bin(current_agent);
    let low_base = normalize_agent_base_bin(&low_spec.agent_id);
    let cur_model = normalize_model_flag_value(current_model).to_ascii_lowercase();
    let low_model = low_spec.model.to_ascii_lowercase();

    if cur_base == low_base && cur_model == low_model {
        return None;
    }

    Some(low_spec)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::team_settings::ReviewModelTierConfig;

    fn mk_team() -> TeamOrchestrationSettings {
        TeamOrchestrationSettings {
            model_tier_high: ReviewModelTierConfig {
                agent: "claude".into(),
                model: "--model claude-opus-4-5".into(),
                cli_options: None,
            },
            model_tier_medium: ReviewModelTierConfig {
                agent: String::new(), // inherit project default
                model: "gemini-3.1-pro-preview".into(),
                cli_options: None,
            },
            model_tier_low: ReviewModelTierConfig {
                agent: String::new(), // inherit project default
                model: "gemini-2.5-flash".into(),
                cli_options: None,
            },
            ..TeamOrchestrationSettings::default()
        }
    }

    #[test]
    fn resolves_each_tier_independently_with_sanitized_models() {
        let team = mk_team();

        let high = resolve_worker_spec_for_tier(&team, "gemini", ReviewModelTier::High);
        assert_eq!(high.agent_id, "claude");
        assert_eq!(high.model, "claude-opus-4-5");
        assert_eq!(high.tier, ReviewModelTier::High);

        let mid = resolve_worker_spec_for_tier(&team, "gemini", ReviewModelTier::Medium);
        assert_eq!(mid.agent_id, "gemini");
        assert_eq!(mid.model, "gemini-3.1-pro-preview");
        assert_eq!(mid.tier, ReviewModelTier::Medium);

        let low = resolve_worker_spec_for_tier(&team, "gemini", ReviewModelTier::Low);
        assert_eq!(low.agent_id, "gemini");
        assert_eq!(low.model, "gemini-2.5-flash");
        assert_eq!(low.tier, ReviewModelTier::Low);
    }

    #[test]
    fn supports_same_cli_model_downgrade_fallback_even_with_inherited_agent() {
        let team = mk_team();

        // Medium inherits `gemini` + `gemini-3.1-pro-preview`, Low inherits `gemini` + `gemini-2.5-flash`
        let fb = resolve_fallback_worker_spec(
            &team,
            "gemini",
            ReviewModelTier::Medium,
            "gemini",
            "gemini-3.1-pro-preview",
        )
        .expect("same-CLI downgrade fallback should trigger");
        assert_eq!(fb.agent_id, "gemini");
        assert_eq!(fb.model, "gemini-2.5-flash");
        assert_eq!(fb.tier, ReviewModelTier::Low);
    }

    #[test]
    fn blocks_fallback_when_already_low_or_identical_to_low_spec() {
        let team = mk_team();

        // Already Low -> no fallback
        assert!(resolve_fallback_worker_spec(
            &team,
            "gemini",
            ReviewModelTier::Low,
            "gemini",
            "gemini-2.5-flash",
        )
        .is_none());

        // High configured identically to Low -> no pointless duplicate retry
        let mut same = TeamOrchestrationSettings::default();
        same.model_tier_high = ReviewModelTierConfig {
            agent: "gemini".into(),
            model: "gemini-2.5-flash".into(),
            cli_options: None,
        };
        same.model_tier_low = ReviewModelTierConfig {
            agent: "gemini.cmd".into(),
            model: "GEMINI-2.5-FLASH".into(),
            cli_options: None,
        };
        assert!(resolve_fallback_worker_spec(
            &same,
            "claude",
            ReviewModelTier::High,
            "gemini",
            "gemini-2.5-flash",
        )
        .is_none());
    }
}
