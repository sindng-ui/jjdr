use std::collections::HashMap;

use super::prompts::{build_stage_prompt, FlowPromptKind, PromptContext};
use super::registry::{
    is_allowed_stage_doc, is_exportable_stage_doc, next_stage_in_pipeline, preset_spec,
    sanitize_pipeline, stage_spec, FlowDocRole, FlowStageKind, FLOW_STAGE_SPECS,
    STAGE_NOTE_CREATING_PR, STAGE_NOTE_DRAFTING_PR,
};
use super::{
    FlowPresetId, FlowSessionMode, FlowStageId, FlowStageStatus, FlowState,
    ALLOWED_FLOW_DOC_FILES, FLOW_PROMPT_FILE,
};

#[test]
fn registry_stage_specs_match_allowed_docs_and_canonical_order() {
    assert_eq!(FLOW_STAGE_SPECS.len(), FlowStageId::ALL.len());
    for (idx, (spec, stage)) in FLOW_STAGE_SPECS
        .iter()
        .zip(FlowStageId::ALL.iter())
        .enumerate()
    {
        assert_eq!(spec.id, *stage);
        assert_eq!(stage.index(), idx);
        assert_eq!(stage.label(), spec.label);
        assert_eq!(stage.doc_filename(), spec.doc_filename);
        if let Some(doc) = spec.doc_filename {
            assert!(ALLOWED_FLOW_DOC_FILES.contains(&doc));
            assert!(is_allowed_stage_doc(doc));
            assert!(is_exportable_stage_doc(doc));
        }
    }

    assert!(is_allowed_stage_doc(FLOW_PROMPT_FILE));
    assert!(!is_exportable_stage_doc(FLOW_PROMPT_FILE));
    assert!(!is_allowed_stage_doc("../secret.md"));
    assert!(!is_allowed_stage_doc("unknown.md"));

    assert_eq!(stage_spec(&FlowStageId::Plan).kind, FlowStageKind::DocGate);
    assert_eq!(
        stage_spec(&FlowStageId::Build).kind,
        FlowStageKind::ActionGate
    );
    assert_eq!(
        stage_spec(&FlowStageId::Pr).doc_role,
        FlowDocRole::OptionalDraft
    );
    assert_eq!(
        stage_spec(&FlowStageId::CodeReview).kind,
        FlowStageKind::Workspace
    );
    assert_eq!(
        preset_spec(FlowPresetId::Hotfix).skipped_stages,
        &[FlowStageId::SelfReview]
    );
}

#[test]
fn custom_pipeline_controls_transitions_skips_and_preserves_legacy_default() {
    // Legacy JSON without `pipeline` field deserializes cleanly with default 6-stage pipeline
    let legacy_json = r#"{
        "version": 1,
        "id": "legacy-no-pipeline",
        "project_id": "p1",
        "branch": "feat/legacy",
        "goal": "Legacy flow",
        "current_stage": "plan",
        "stages": {},
        "created_ms": 1000,
        "updated_ms": 1000
    }"#;
    let parsed: FlowState = serde_json::from_str(legacy_json).expect("legacy json parses");
    assert!(parsed.pipeline.is_none());
    assert_eq!(parsed.effective_pipeline(), FlowStageId::ALL.to_vec());

    // Custom 4-stage pipeline skips SelfReview & CodeReview completely without touching them
    let mut custom = FlowState::new("p1".into(), "feat/fast".into(), "Fast track".into(), 1000);
    custom.pipeline = Some(vec![
        FlowStageId::Plan,
        FlowStageId::Build,
        FlowStageId::Pr,
        FlowStageId::Cleanup,
    ]);
    assert_eq!(
        next_stage_in_pipeline(&custom.effective_pipeline(), &FlowStageId::Build),
        Some(FlowStageId::Pr)
    );

    // Jumping Plan -> Pr marks Build as Skipped while leaving non-pipeline SelfReview untouched
    custom.transition_to(
        FlowStageId::Pr,
        FlowStageStatus::Done,
        Some(FlowSessionMode::SameSession),
        2000,
    );
    assert_eq!(custom.stages[&FlowStageId::Plan].status, FlowStageStatus::Done);
    assert_eq!(
        custom.stages[&FlowStageId::Build].status,
        FlowStageStatus::Skipped
    );
    assert_eq!(
        custom.stages[&FlowStageId::SelfReview].status,
        FlowStageStatus::Pending
    );
    assert_eq!(custom.stages[&FlowStageId::Pr].status, FlowStageStatus::Active);

    // Deduplication and empty-pipeline fallback in sanitize_pipeline
    assert_eq!(
        sanitize_pipeline(&[FlowStageId::Plan, FlowStageId::Plan, FlowStageId::Build]),
        vec![FlowStageId::Plan, FlowStageId::Build]
    );
    assert_eq!(sanitize_pipeline(&[]), FlowStageId::ALL.to_vec());
}

#[test]
fn apply_prompt_dispatch_manual_doc_save_and_cleanup_done_are_deterministic() {
    let mut flow = FlowState::new("p1".into(), "feat/domain".into(), "Refactor".into(), 1000);

    // Manual doc save on gate stage (Plan) promotes Active -> AwaitingApproval
    flow.apply_manual_doc_save(FlowStageId::Plan, "01-plan.md", 1500, true, 1600);
    assert_eq!(
        flow.stages[&FlowStageId::Plan].status,
        FlowStageStatus::AwaitingApproval
    );
    assert_eq!(flow.stages[&FlowStageId::Plan].doc_revision, 1);

    // Revise prompt flips current stage back to Active
    assert!(flow.apply_prompt_dispatch(FlowPromptKind::PlanRevise, None, None, None, 1700));
    assert_eq!(
        flow.stages[&FlowStageId::Plan].status,
        FlowStageStatus::Active
    );

    // PrCreate sets creating_pr note on Stage Pr
    assert!(flow.apply_prompt_dispatch(
        FlowPromptKind::PrCreate,
        Some(FlowStageId::Pr),
        Some(FlowStageStatus::Done),
        Some(FlowSessionMode::SameSession),
        2000
    ));
    assert_eq!(flow.current_stage, FlowStageId::Pr);
    assert_eq!(
        flow.stages[&FlowStageId::Pr].note.as_deref(),
        Some(STAGE_NOTE_CREATING_PR)
    );

    // PrDraft sets drafting_pr note
    assert!(flow.apply_prompt_dispatch(FlowPromptKind::PrDraft, None, None, None, 2100));
    assert_eq!(
        flow.stages[&FlowStageId::Pr].note.as_deref(),
        Some(STAGE_NOTE_DRAFTING_PR)
    );

    // Manual save on non-gate workspace stage (Cleanup) must NOT flip Active -> AwaitingApproval
    assert!(flow.apply_prompt_dispatch(FlowPromptKind::PrSummary, None, None, None, 2200));
    assert_eq!(flow.current_stage, FlowStageId::Cleanup);
    flow.apply_manual_doc_save(FlowStageId::Cleanup, "05-summary.md", 2300, true, 2400);
    assert_eq!(
        flow.stages[&FlowStageId::Cleanup].status,
        FlowStageStatus::Active
    );

    // mark_cleanup_done completes Cleanup cleanly
    flow.mark_cleanup_done(2500);
    assert_eq!(
        flow.stages[&FlowStageId::Cleanup].status,
        FlowStageStatus::Done
    );
    assert_eq!(flow.stages[&FlowStageId::Cleanup].completed_ms, Some(2500));
}

#[test]
fn prompt_context_stage_skills_overrides_legacy_fields_and_falls_back_cleanly() {
    let mut skills = HashMap::new();
    skills.insert("plan".to_string(), "/custom-stage-plan".to_string());

    let ctx = PromptContext {
        goal: "Test skill routing".into(),
        branch: "feat/skills".into(),
        default_branch: "main".into(),
        plan_skill: Some("/legacy-plan".into()),
        review_skill: Some("/legacy-review".into()),
        stage_skills: skills,
        ..Default::default()
    };

    assert_eq!(
        ctx.resolve_stage_skill(&FlowStageId::Plan),
        Some("/custom-stage-plan")
    );
    assert_eq!(
        ctx.resolve_stage_skill(&FlowStageId::SelfReview),
        Some("/legacy-review")
    );
    assert_eq!(ctx.resolve_stage_skill(&FlowStageId::Build), None);

    let plan_prompt = build_stage_prompt(FlowPromptKind::Plan, &ctx);
    assert!(plan_prompt.contains("`/custom-stage-plan`"));
    assert!(!plan_prompt.contains("Stage 1:"));

    let review_prompt = build_stage_prompt(FlowPromptKind::SelfReview, &ctx);
    assert!(review_prompt.contains("`/legacy-review`"));
    assert!(!review_prompt.contains("Stage 3:"));
}

#[test]
fn manual_doc_save_respects_optional_draft_non_gate_guard_and_custom_pipeline_pr_sync() {
    let mut flow = FlowState::new("p1".into(), "feat/pr-guard".into(), "Guard".into(), 1000);
    flow.apply_prompt_dispatch(FlowPromptKind::PrCreate, Some(FlowStageId::Pr), None, None, 1500);
    assert_eq!(flow.stages[&FlowStageId::Pr].status, FlowStageStatus::Active);

    // Saving 03-pr-draft.md during `creating_pr` must NOT flip Active -> AwaitingApproval
    flow.apply_manual_doc_save(FlowStageId::Pr, "03-pr-draft.md", 1600, true, 1650);
    assert_eq!(flow.stages[&FlowStageId::Pr].status, FlowStageStatus::Active);

    // During `drafting_pr` (without pr_number), saving 03-pr-draft.md DOES promote to AwaitingApproval
    flow.apply_prompt_dispatch(FlowPromptKind::PrDraft, None, None, None, 1700);
    flow.apply_manual_doc_save(FlowStageId::Pr, "03-pr-draft.md", 1800, true, 1850);
    assert_eq!(
        flow.stages[&FlowStageId::Pr].status,
        FlowStageStatus::AwaitingApproval
    );

    // Custom 4-stage pipeline (without CodeReview): PR detection advances Pr -> Cleanup directly
    let mut custom = FlowState::new("p1".into(), "feat/no-cr".into(), "Fast PR".into(), 1000);
    custom.pipeline = Some(vec![
        FlowStageId::Plan,
        FlowStageId::Build,
        FlowStageId::Pr,
        FlowStageId::Cleanup,
    ]);
    custom.transition_to(FlowStageId::Pr, FlowStageStatus::Done, None, 2000);
    assert!(custom.sync_pr_and_merge(
        Some(99),
        Some("https://github.com/o/r/pull/99".into()),
        false,
        false,
        false,
        2500
    ));
    assert_eq!(custom.current_stage, FlowStageId::Cleanup);
    assert_eq!(custom.stages[&FlowStageId::Pr].status, FlowStageStatus::Done);
    assert_eq!(
        custom.stages[&FlowStageId::Cleanup].status,
        FlowStageStatus::Active
    );

    // Feedback signal must NOT bounce back to excluded CodeReview stage
    assert!(!custom.sync_pr_and_merge(Some(99), None, true, false, false, 3000));
    assert_eq!(custom.current_stage, FlowStageId::Cleanup);
}
