use std::collections::BTreeMap;

use crate::store::team_settings::{
    ReviewRoundModelRule, TeamOrchestrationSettings, MAX_REREVIEW_MODEL_TIERS,
    MAX_REREVIEW_TIER_ROUND, MIN_REREVIEW_TIER_ROUND,
};
use crate::team::reject::{normalize_agent_base_bin, normalize_model_flag_value};

/// Resolved AI CLI + model ID selected for a specific review round.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedWorkerSpec {
    pub agent_id: String,
    pub model: String,
    /// `Some(min_round)` when a re-review tier rule matched; `None` when using primary AI/model.
    pub matched_tier_min_round: Option<u32>,
}

/// Normalize, clamp (`2..=20`), deduplicate by `min_round` (later entry wins), sort ascending,
/// and cap to `MAX_REREVIEW_MODEL_TIERS` entries.
pub fn normalize_rereview_model_tiers(
    rules: &[ReviewRoundModelRule],
) -> Vec<ReviewRoundModelRule> {
    let mut by_round: BTreeMap<u32, ReviewRoundModelRule> = BTreeMap::new();
    for rule in rules {
        let min_round = rule
            .min_round
            .clamp(MIN_REREVIEW_TIER_ROUND, MAX_REREVIEW_TIER_ROUND);
        let agent = rule.agent.trim().to_string();
        let model = normalize_model_flag_value(&rule.model);
        if agent.is_empty() && model.is_empty() {
            continue;
        }
        by_round.insert(
            min_round,
            ReviewRoundModelRule {
                min_round,
                agent,
                model,
            },
        );
    }
    by_round
        .into_values()
        .take(MAX_REREVIEW_MODEL_TIERS)
        .collect()
}

/// Resolve the effective `(agent_id, model)` for an auto-review worker at `review_round`.
///
/// - Round 1 always uses the primary AI CLI (`team.primary_agent` or `project_default_agent`)
///   and `team.primary_model`.
/// - Round 2+ checks `team.rereview_model_tiers` and picks the highest `min_round <= review_round`.
/// - Cross-vendor model leak guard: if a tier switches AI CLI (e.g. `claude` -> `gemini`) while
///   leaving `model` empty, the primary model from another vendor is NOT carried over.
pub fn resolve_worker_spec_for_round(
    team: &TeamOrchestrationSettings,
    project_default_agent: &str,
    review_round: u32,
) -> ResolvedWorkerSpec {
    let primary_agent = if !team.primary_agent.trim().is_empty() {
        team.primary_agent.trim().to_string()
    } else if !project_default_agent.trim().is_empty() {
        project_default_agent.trim().to_string()
    } else {
        "claude".to_string()
    };
    let primary_model = normalize_model_flag_value(&team.primary_model);

    if review_round <= 1 {
        return ResolvedWorkerSpec {
            agent_id: primary_agent,
            model: primary_model,
            matched_tier_min_round: None,
        };
    }

    let tiers = normalize_rereview_model_tiers(&team.rereview_model_tiers);
    let matched = tiers
        .into_iter()
        .filter(|t| t.min_round <= review_round)
        .max_by_key(|t| t.min_round);

    let Some(tier) = matched else {
        return ResolvedWorkerSpec {
            agent_id: primary_agent,
            model: primary_model,
            matched_tier_min_round: None,
        };
    };

    let primary_base = normalize_agent_base_bin(&primary_agent);
    let effective_agent = if !tier.agent.is_empty() {
        tier.agent.clone()
    } else {
        primary_agent.clone()
    };
    let effective_base = normalize_agent_base_bin(&effective_agent);

    let effective_model = if !tier.model.is_empty() {
        tier.model
    } else if effective_base == primary_base {
        primary_model
    } else {
        // Switched to a different AI CLI with no explicit model -> let the new CLI use its own default
        String::new()
    };

    ResolvedWorkerSpec {
        agent_id: effective_agent,
        model: effective_model,
        matched_tier_min_round: Some(tier.min_round),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_team() -> TeamOrchestrationSettings {
        TeamOrchestrationSettings {
            primary_agent: "claude".into(),
            primary_model: "claude-opus-4-5".into(),
            rereview_model_tiers: vec![
                ReviewRoundModelRule {
                    min_round: 4,
                    agent: "gemini".into(),
                    model: "gemini-2.5-flash".into(),
                },
                ReviewRoundModelRule {
                    min_round: 2,
                    agent: String::new(),
                    model: "--model claude-sonnet-4-5".into(),
                },
            ],
            ..TeamOrchestrationSettings::default()
        }
    }

    #[test]
    fn routes_round_1_to_primary_and_rereview_rounds_to_highest_matching_tier() {
        let team = mk_team();

        // Round 1 -> primary
        let r1 = resolve_worker_spec_for_round(&team, "codex", 1);
        assert_eq!(r1.agent_id, "claude");
        assert_eq!(r1.model, "claude-opus-4-5");
        assert_eq!(r1.matched_tier_min_round, None);

        // Rounds 2 & 3 -> tier min_round=2 (inherits primary agent, overrides sanitized model)
        let r2 = resolve_worker_spec_for_round(&team, "codex", 2);
        assert_eq!(r2.agent_id, "claude");
        assert_eq!(r2.model, "claude-sonnet-4-5");
        assert_eq!(r2.matched_tier_min_round, Some(2));

        let r3 = resolve_worker_spec_for_round(&team, "codex", 3);
        assert_eq!(r3.agent_id, "claude");
        assert_eq!(r3.model, "claude-sonnet-4-5");
        assert_eq!(r3.matched_tier_min_round, Some(2));

        // Rounds 4 & 7 -> tier min_round=4 (switches both agent & model)
        let r4 = resolve_worker_spec_for_round(&team, "codex", 4);
        assert_eq!(r4.agent_id, "gemini");
        assert_eq!(r4.model, "gemini-2.5-flash");
        assert_eq!(r4.matched_tier_min_round, Some(4));

        let r7 = resolve_worker_spec_for_round(&team, "codex", 7);
        assert_eq!(r7.agent_id, "gemini");
        assert_eq!(r7.model, "gemini-2.5-flash");
        assert_eq!(r7.matched_tier_min_round, Some(4));
    }

    #[test]
    fn falls_back_to_primary_for_rounds_below_first_tier_and_prevents_cross_vendor_model_leak() {
        let mut team = TeamOrchestrationSettings::default();
        team.primary_agent = "claude".into();
        team.primary_model = "claude-opus-4-5".into();
        team.rereview_model_tiers = vec![ReviewRoundModelRule {
            min_round: 3,
            agent: "gemini".into(),
            model: String::new(),
        }];

        // Round 2 is below first tier (min_round=3) -> stays on primary
        let r2 = resolve_worker_spec_for_round(&team, "codex", 2);
        assert_eq!(r2.agent_id, "claude");
        assert_eq!(r2.model, "claude-opus-4-5");
        assert_eq!(r2.matched_tier_min_round, None);

        // Round 3 switches to gemini with empty model -> MUST NOT leak `claude-opus-4-5`!
        let r3 = resolve_worker_spec_for_round(&team, "codex", 3);
        assert_eq!(r3.agent_id, "gemini");
        assert_eq!(r3.model, "");
        assert_eq!(r3.matched_tier_min_round, Some(3));
    }

    #[test]
    fn normalizes_clamps_deduplicates_and_ignores_blank_rules() {
        let normalized = normalize_rereview_model_tiers(&[
            ReviewRoundModelRule {
                min_round: 1, // clamped to 2
                agent: "".into(),
                model: "first".into(),
            },
            ReviewRoundModelRule {
                min_round: 2, // overrides duplicate round 2
                agent: "".into(),
                model: "second".into(),
            },
            ReviewRoundModelRule {
                min_round: 3, // completely blank -> ignored
                agent: "  ".into(),
                model: "  ".into(),
            },
            ReviewRoundModelRule {
                min_round: 99, // clamped to 20
                agent: "codex".into(),
                model: "o3-mini".into(),
            },
        ]);
        assert_eq!(normalized.len(), 2);
        assert_eq!(normalized[0].min_round, 2);
        assert_eq!(normalized[0].model, "second");
        assert_eq!(normalized[1].min_round, 20);
        assert_eq!(normalized[1].agent, "codex");
    }
}
