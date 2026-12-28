use super::custom::FlowSkillChainMode;
use super::prompts::{
    build_short_dispatch_instruction_for_stage, build_short_dispatch_instruction_with_doc,
    build_stage_prompt, build_sync_stage_doc_dispatch_instruction, FlowPromptKind, PromptContext,
};
use super::FlowPresetId;

#[test]
fn ci_only_policy_injects_no_local_build_guardrail_and_hides_verify_cmd() {
    let ctx = PromptContext {
        goal: "Fix race condition".into(),
        branch: "fix/race".into(),
        default_branch: "main".into(),
        build_policy: Some("ci_only".into()),
        verify_command: Some("make all".into()),
        flow_context_docs: vec!["important/performance_guidelines.md".into()],
        plan_skill: None,
        review_skill: None,
        preset: FlowPresetId::Full,
        feedback: None,
        is_draft_pr: false,
        ..Default::default()
    };
    let prompt = build_stage_prompt(FlowPromptKind::Build, &ctx);
    assert!(prompt.contains("CI for full builds"));
    assert!(prompt.contains("Do NOT run full local build commands"));
    assert!(!prompt.contains("make all"));
    assert!(prompt.contains("important/performance_guidelines.md"));
}

#[test]
fn local_policy_includes_verify_command_and_draft_pr_flag() {
    let ctx = PromptContext {
        goal: "Add search".into(),
        branch: "feat/search".into(),
        default_branch: "main".into(),
        build_policy: Some("local".into()),
        verify_command: Some("npm test".into()),
        flow_context_docs: vec![],
        plan_skill: None,
        review_skill: None,
        preset: FlowPresetId::Full,
        feedback: None,
        is_draft_pr: true,
        ..Default::default()
    };
    let build_p = build_stage_prompt(FlowPromptKind::Build, &ctx);
    assert!(build_p.contains("npm test"));
    assert!(!build_p.contains("Do NOT run full local build"));

    let pr_p = build_stage_prompt(FlowPromptKind::PrCreate, &ctx);
    assert!(pr_p.contains("--draft"));
}

#[test]
fn plan_and_review_prompts_respect_repo_skills_and_enforce_artifact_write() {
    let ctx = PromptContext {
        goal: "Refactor scheduler".into(),
        branch: "feat/sched".into(),
        default_branch: "main".into(),
        ..Default::default()
    };
    let plan_p = build_stage_prompt(FlowPromptKind::Plan, &ctx);
    assert!(plan_p.contains("Project Skills & Conventions"));
    assert!(plan_p.contains(".agents/skills/"));
    assert!(plan_p.contains(".jjdr-flow/01-plan.md"));
    assert!(plan_p.contains("MANDATORY ARTIFACT RULE"));
    assert!(plan_p.contains(".git/info/exclude"));

    let rev_p = build_stage_prompt(FlowPromptKind::SelfReview, &ctx);
    assert!(rev_p.contains("Project Skills & Conventions"));
    assert!(rev_p.contains(".jjdr-flow/02-self-review.md"));
    assert!(rev_p.contains("MANDATORY ARTIFACT RULE"));
}

#[test]
fn explicit_plan_and_review_skills_are_injected_with_artifact_path() {
    let ctx = PromptContext {
        goal: "Add OAuth".into(),
        branch: "feat/oauth".into(),
        default_branch: "main".into(),
        plan_skill: Some("/company-plan".into()),
        review_skill: Some("/final-check".into()),
        ..Default::default()
    };
    let plan_p = build_stage_prompt(FlowPromptKind::Plan, &ctx);
    assert!(plan_p.contains("Project Skill / Workflow (Configured)"));
    assert!(plan_p.contains("`/company-plan`"));
    assert!(plan_p.contains(".jjdr-flow/01-plan.md"));
    assert!(plan_p.contains("MANDATORY ARTIFACT RULE"));

    let rev_p = build_stage_prompt(FlowPromptKind::SelfReview, &ctx);
    assert!(rev_p.contains("Project Skill / Workflow (Configured)"));
    assert!(rev_p.contains("`/final-check`"));
    assert!(rev_p.contains(".jjdr-flow/02-self-review.md"));
    assert!(rev_p.contains("MANDATORY ARTIFACT RULE"));
}

#[test]
fn short_dispatch_with_doc_and_sync_stage_doc_prompts_are_explicit_and_skill_free() {
    let base = build_short_dispatch_instruction_with_doc(
        "plan",
        None,
        FlowSkillChainMode::Prompt,
        Some("01-plan.md"),
    );
    assert!(base.contains(".jjdr-flow/prompt-latest.md"));
    assert!(base.contains(".jjdr-flow/01-plan.md"));

    let slash = build_short_dispatch_instruction_with_doc(
        "plan",
        Some("company-plan"),
        FlowSkillChainMode::DirectSlash,
        Some("01-plan.md"),
    );
    assert!(slash.starts_with("/company-plan "));
    assert!(slash.contains(".jjdr-flow/01-plan.md"));

    // Legacy helper without doc stays backward-compatible
    let legacy = build_short_dispatch_instruction_for_stage(
        "build",
        None,
        FlowSkillChainMode::Prompt,
    );
    assert!(legacy.contains(".jjdr-flow/prompt-latest.md (build)"));

    // SyncStageDoc dispatch must NEVER inject a slash skill token
    let sync_instr = build_sync_stage_doc_dispatch_instruction("01-plan.md");
    assert!(!sync_instr.starts_with('/'));
    assert!(sync_instr.contains(".jjdr-flow/01-plan.md"));

    let sync_prompt = build_stage_prompt(
        FlowPromptKind::SyncStageDoc,
        &PromptContext {
            goal: "Add OAuth".into(),
            branch: "feat/oauth".into(),
            default_branch: "main".into(),
            plan_skill: Some("/company-plan".into()),
            target_doc_filename: Some("01-plan.md".into()),
            target_stage_label: Some("Plan".into()),
            target_allow_code_edits: false,
            ..Default::default()
        },
    );
    assert!(sync_prompt.contains(".jjdr-flow/01-plan.md"));
    assert!(sync_prompt.contains("Do NOT redo full codebase analysis"));
    assert!(sync_prompt.contains("DO NOT edit application source code"));
}
