use super::custom::FlowSkillChainMode;
use super::prompts::{
    build_dispatch_instruction_for_prompt_kind, build_short_dispatch_instruction_for_stage,
    build_short_dispatch_instruction_with_doc, build_stage_prompt,
    build_sync_stage_doc_dispatch_instruction, FlowPromptKind, PromptContext,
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
fn local_policy_includes_verify_command_and_pr_create_forbids_draft_flag() {
    let mut stage_skills = std::collections::HashMap::new();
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
    assert!(pr_p.contains("Ready for Review"));
    assert!(pr_p.contains("Do NOT pass `--draft` or `-d`"));
    assert!(!pr_p.contains("--base main --draft"));

    // Skill-configured PR create path must also forbid `--draft`
    stage_skills.insert("pr".into(), "/company-pr".into());
    let skill_ctx = PromptContext {
        stage_skills,
        ..ctx
    };
    let skill_pr_p = build_stage_prompt(FlowPromptKind::PrCreate, &skill_ctx);
    assert!(skill_pr_p.contains("`/company-pr`"));
    assert!(skill_pr_p.contains("Ready for Review"));
    assert!(skill_pr_p.contains("do NOT pass `--draft` or `-d`"));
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

#[test]
fn revise_and_fix_dispatch_instructions_are_distinct_from_initial_stage_and_skill_free() {
    let review_initial = build_dispatch_instruction_for_prompt_kind(
        FlowPromptKind::SelfReview,
        "self_review",
        Some("final-check"),
        FlowSkillChainMode::DirectSlash,
        Some("02-self-review.md"),
        0,
        false,
    );
    let review_fix = build_dispatch_instruction_for_prompt_kind(
        FlowPromptKind::SelfReviewFix,
        "self_review",
        Some("final-check"),
        FlowSkillChainMode::DirectSlash,
        Some("02-self-review.md"),
        1,
        false,
    );
    assert_ne!(review_initial, review_fix);
    assert!(!review_fix.starts_with('/'));
    assert!(review_fix.contains("NEW TASK (self_review_fix #rev2)"));
    assert!(review_fix.contains("Re-read .jjdr-flow/prompt-latest.md"));
    assert!(review_fix.contains(".jjdr-flow/02-self-review.md"));

    let plan_initial = build_dispatch_instruction_for_prompt_kind(
        FlowPromptKind::Plan,
        "plan",
        Some("company-plan"),
        FlowSkillChainMode::DirectSlash,
        Some("01-plan.md"),
        0,
        false,
    );
    let plan_revise = build_dispatch_instruction_for_prompt_kind(
        FlowPromptKind::PlanRevise,
        "plan",
        Some("company-plan"),
        FlowSkillChainMode::DirectSlash,
        Some("01-plan.md"),
        1,
        true,
    );
    assert_ne!(plan_initial, plan_revise);
    assert!(!plan_revise.starts_with('/'));
    assert!(plan_revise.contains("NEW TASK (plan_revise #rev2)"));

    let custom_initial = build_dispatch_instruction_for_prompt_kind(
        FlowPromptKind::CustomStage,
        "c_design",
        Some("company-design"),
        FlowSkillChainMode::DirectSlash,
        Some("c-design.md"),
        0,
        false,
    );
    let custom_revise = build_dispatch_instruction_for_prompt_kind(
        FlowPromptKind::CustomStageRevise,
        "c_design",
        Some("company-design"),
        FlowSkillChainMode::DirectSlash,
        Some("c-design.md"),
        1,
        true,
    );
    assert_ne!(custom_initial, custom_revise);
    assert!(!custom_revise.starts_with('/'));
    assert!(custom_revise.contains("NEW TASK (c_design_revise #rev2)"));
    assert!(custom_revise.contains(".jjdr-flow/c-design.md"));

    let pr_draft = build_dispatch_instruction_for_prompt_kind(
        FlowPromptKind::PrDraft,
        "pr",
        None,
        FlowSkillChainMode::Prompt,
        Some("03-pr-draft.md"),
        0,
        false,
    );
    let pr_create = build_dispatch_instruction_for_prompt_kind(
        FlowPromptKind::PrCreate,
        "pr",
        None,
        FlowSkillChainMode::Prompt,
        None,
        0,
        false,
    );
    assert_ne!(pr_draft, pr_create);
    assert!(pr_draft.contains("(pr_draft)"));
    assert!(pr_create.contains("(pr_create)"));

    let fix_body = build_stage_prompt(
        FlowPromptKind::SelfReviewFix,
        &PromptContext {
            branch: "feat/fix".into(),
            default_branch: "main".into(),
            ..Default::default()
        },
    );
    assert!(fix_body.contains("Code edits ARE now permitted"));
    assert!(fix_body.contains("## Fixes Applied"));
}

#[test]
fn plan_restart_with_existing_doc_revision_uses_distinct_instruction() {
    let initial = build_dispatch_instruction_for_prompt_kind(
        FlowPromptKind::Plan,
        "plan",
        Some("company-plan"),
        FlowSkillChainMode::DirectSlash,
        Some("01-plan.md"),
        0,
        false,
    );
    assert!(initial.starts_with("/company-plan "));

    let restart = build_dispatch_instruction_for_prompt_kind(
        FlowPromptKind::Plan,
        "plan",
        Some("company-plan"),
        FlowSkillChainMode::DirectSlash,
        Some("01-plan.md"),
        1,
        false,
    );
    assert_ne!(initial, restart);
    assert!(!restart.starts_with('/'));
    assert!(restart.contains("NEW TASK (plan_restart #rev2)"));
    assert!(restart.contains("Re-read .jjdr-flow/prompt-latest.md"));
    assert!(restart.contains(".jjdr-flow/01-plan.md"));
}

#[test]
fn all_dispatch_instructions_are_pure_ascii_and_free_of_em_dash() {
    let cases = [
        build_short_dispatch_instruction_with_doc(
            "pr 리뷰 반영",
            Some("/pr-fix"),
            FlowSkillChainMode::Prompt,
            Some("c-pr-fix.md"),
        ),
        build_short_dispatch_instruction_with_doc(
            "pr 리뷰 반영",
            Some("/pr-fix"),
            FlowSkillChainMode::Prompt,
            None,
        ),
        build_short_dispatch_instruction_with_doc(
            "pr 리뷰 반영",
            Some("/pr-fix"),
            FlowSkillChainMode::DirectSlash,
            Some("c-pr-fix.md"),
        ),
        build_dispatch_instruction_for_prompt_kind(
            FlowPromptKind::CustomStage,
            "코드리뷰 반영",
            Some("/pr-fix"),
            FlowSkillChainMode::Prompt,
            Some("c-pr-fix.md"),
            0,
            false,
        ),
        build_dispatch_instruction_for_prompt_kind(
            FlowPromptKind::CustomStageRevise,
            "코드리뷰 반영",
            Some("/pr-fix"),
            FlowSkillChainMode::Prompt,
            Some("c-pr-fix.md"),
            1,
            true,
        ),
    ];

    for instr in &cases {
        assert!(instr.is_ascii(), "expected pure ASCII dispatch: {:?}", instr);
        assert!(!instr.contains('—'), "must not contain em-dash: {:?}", instr);
        assert!(!instr.contains('`'), "must not contain backticks: {:?}", instr);
        assert!(instr.contains(".jjdr-flow/prompt-latest.md"));
    }
    assert!(cases[0].contains("Use skill /pr-fix - read .jjdr-flow/prompt-latest.md"));
    assert!(cases[0].len() < 110, "expected concise 1-line dispatch, got {} chars", cases[0].len());
}

#[test]
fn code_review_fix_prompt_and_dispatch_honor_skill_ci_policy_and_multi_round_revs() {
    let mut stage_skills = std::collections::HashMap::new();
    stage_skills.insert("code_review".into(), "/pr-fix".into());
    let ctx = PromptContext {
        goal: "Harden timeout".into(),
        branch: "fix/timeout".into(),
        default_branch: "main".into(),
        build_policy: Some("ci_only".into()),
        stage_skills,
        skill_chain_mode: FlowSkillChainMode::DirectSlash,
        pr_number: Some(42),
        pr_url: Some("https://github.com/org/repo/pull/42".into()),
        review_round: 2,
        reviewers: vec!["alice".into(), "@bob".into()],
        feedback: Some("Null check edge case only".into()),
        ..Default::default()
    };

    let prompt = build_stage_prompt(FlowPromptKind::CodeReviewFix, &ctx);
    assert!(prompt.contains("Round R2"));
    assert!(prompt.contains("PR #42"));
    assert!(prompt.contains("@alice, @bob"));
    assert!(prompt.contains("`/pr-fix`"));
    assert!(prompt.contains("Null check edge case only"));
    assert!(prompt.contains("Do NOT run full local build commands"));
    assert!(prompt.contains("do NOT merge the PR"));

    let r1_slash = build_dispatch_instruction_for_prompt_kind(
        FlowPromptKind::CodeReviewFix,
        "code_review",
        Some("/pr-fix"),
        FlowSkillChainMode::DirectSlash,
        None,
        0,
        false,
    );
    let r2_slash = build_dispatch_instruction_for_prompt_kind(
        FlowPromptKind::CodeReviewFix,
        "code_review",
        Some("/pr-fix"),
        FlowSkillChainMode::DirectSlash,
        None,
        1,
        true,
    );
    let r2_prompt = build_dispatch_instruction_for_prompt_kind(
        FlowPromptKind::CodeReviewFix,
        "code_review",
        Some("pr-fix"),
        FlowSkillChainMode::Prompt,
        None,
        1,
        false,
    );
    assert_ne!(r1_slash, r2_slash);
    assert!(r1_slash.starts_with("/pr-fix NEW TASK (code_review_fix #rev1):"));
    assert!(r2_slash.starts_with("/pr-fix NEW TASK (code_review_fix #rev2):"));
    assert!(r2_prompt.contains("Use skill pr-fix"));
    for instr in [&r1_slash, &r2_slash, &r2_prompt] {
        assert!(instr.is_ascii());
        assert!(!instr.contains('`'));
        assert!(!instr.contains('—'));
        assert!(instr.contains(".jjdr-flow/prompt-latest.md"));
    }
}
