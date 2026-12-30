use crate::flow::prompts::FlowPromptKind;

/// Appends stage-aware Autopilot guidance when Flow Autopilot is active.
/// Returns an empty string when Autopilot is OFF so legacy prompts remain byte-identical.
pub fn format_autopilot_guidance(
    autopilot: bool,
    kind: FlowPromptKind,
    doc_filename: Option<&str>,
) -> String {
    if !autopilot {
        return String::new();
    }

    let is_supported = matches!(
        kind,
        FlowPromptKind::Plan
            | FlowPromptKind::Build
            | FlowPromptKind::SelfReview
            | FlowPromptKind::SelfReviewFix
            | FlowPromptKind::PrCreate
            | FlowPromptKind::CustomStage
    );
    if !is_supported {
        return String::new();
    }

    let doc_rule = match kind {
        FlowPromptKind::SelfReviewFix => {
            "- After applying fixes, you MUST update `.jjdr-flow/02-self-review.md` (`## Fixes Applied` and `## Verdict: CLEAN` once code-level Critical/Warning items are resolved) before ending your turn.\n"
                .to_string()
        }
        FlowPromptKind::Plan | FlowPromptKind::SelfReview | FlowPromptKind::CustomStage => {
            if let Some(doc) = doc_filename.map(str::trim).filter(|s| !s.is_empty()) {
                format!(
                    "- If you must stop for a genuine human decision, do NOT write `.jjdr-flow/{doc}` yet so JJDR detects the pause cleanly; otherwise write `.jjdr-flow/{doc}` completely before ending your turn.\n",
                    doc = doc
                )
            } else {
                String::new()
            }
        }
        _ => String::new(),
    };

    format!(
        "\n## JJDR Flow Autopilot (Active)\n\
- **Stage Boundary Guard**: Execute ONLY this current stage and end your turn cleanly. Do NOT start subsequent pipeline stages yourself — JJDR Autopilot will automatically dispatch the next stage.\n\
- **No Formal Confirmation Questions**: When this stage is complete, do NOT end your turn with a confirmation question (such as \"Should I proceed?\", \"Shall I implement?\", \"진행할까요?\", or \"확인해 주세요?\"). End with a concise declarative completion summary.\n\
- **Genuine Human Decision Only**: ONLY pause and ask the user if you are genuinely blocked by missing requirements, missing credentials/external access, or a high-risk architectural choice that cannot be resolved safely from the codebase.\n\
{doc_rule}",
        doc_rule = doc_rule
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autopilot_off_returns_empty_string() {
        assert!(format_autopilot_guidance(false, FlowPromptKind::Plan, Some("01-plan.md")).is_empty());
        assert!(format_autopilot_guidance(false, FlowPromptKind::Build, None).is_empty());
    }

    #[test]
    fn autopilot_on_includes_boundary_and_no_formal_question_rules() {
        let plan_block = format_autopilot_guidance(true, FlowPromptKind::Plan, Some("01-plan.md"));
        assert!(plan_block.contains("JJDR Flow Autopilot (Active)"));
        assert!(plan_block.contains("Stage Boundary Guard"));
        assert!(plan_block.contains("No Formal Confirmation Questions"));
        assert!(plan_block.contains("do NOT write `.jjdr-flow/01-plan.md`"));

        let fix_block = format_autopilot_guidance(
            true,
            FlowPromptKind::SelfReviewFix,
            Some("02-self-review.md"),
        );
        assert!(fix_block.contains("## Verdict: CLEAN"));

        // Non-autopilot manual kinds stay untouched
        assert!(format_autopilot_guidance(true, FlowPromptKind::PrSummary, None).is_empty());
        assert!(format_autopilot_guidance(true, FlowPromptKind::CodeReviewFix, None).is_empty());
    }
}
