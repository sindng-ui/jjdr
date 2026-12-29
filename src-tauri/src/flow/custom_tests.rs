use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use super::cleanup::export_pr_bundle_to_project;
use super::custom::{
    default_custom_doc_filename, is_valid_custom_doc_filename, is_valid_custom_stage_id,
    sanitize_custom_stages, sanitize_project_pipeline, CustomStageMode, FlowCustomStageSpec,
    FlowSkillChainMode, MAX_CUSTOM_FLOW_STAGES,
};
use super::prompts::{
    build_short_dispatch_instruction_for_stage, build_stage_prompt, FlowPromptKind, PromptContext,
};
use super::registry::{is_allowed_stage_doc, is_exportable_stage_doc, resolve_stage_meta};
use super::skills::discover_repo_skills;
use super::storage::{
    archive_flow_if_exists, export_flow_doc_to_project, init_flow_with_config, list_archives,
    read_archive_doc, save_flow_doc,
};
use super::{
    FlowPresetId, FlowSessionMode, FlowStageId, FlowStageKind, FlowStageStatus, FlowState,
    FLOW_PROMPT_FILE,
};

struct TempGuard(PathBuf);
impl TempGuard {
    fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "jjdr-flow-custom-{}-{}",
            tag,
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }
}
impl Drop for TempGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn mk_design_spec() -> FlowCustomStageSpec {
    FlowCustomStageSpec {
        id: "c_design".into(),
        label: "아키텍처 설계".into(),
        short_label: Some("설계".into()),
        mode: CustomStageMode::DocGate,
        doc_file: Some("c-design.md".into()),
        skill: Some("/company-design".into()),
        prompt_hint: Some("API 계약과 모듈 경계를 정리하세요.".into()),
        allow_code_edits: false,
        skip_in_hotfix: true,
    }
}

fn mk_qa_spec(skip_in_hotfix: bool) -> FlowCustomStageSpec {
    FlowCustomStageSpec {
        id: "c_qa".into(),
        label: "단위·통합 테스트".into(),
        short_label: Some("QA".into()),
        mode: CustomStageMode::ActionGate,
        doc_file: None,
        skill: Some("/company-test".into()),
        prompt_hint: Some("핵심 회귀 테스트를 추가하고 검증하세요.".into()),
        allow_code_edits: true,
        skip_in_hotfix,
    }
}

#[test]
fn custom_stage_id_and_doc_filename_whitelist_blocks_traversal_and_reserved_ids() {
    assert!(is_valid_custom_stage_id("c_design"));
    assert!(is_valid_custom_stage_id("c_qa-2"));
    assert!(!is_valid_custom_stage_id("plan"));
    assert!(!is_valid_custom_stage_id("pr_fix"));
    assert!(!is_valid_custom_stage_id("merge"));
    assert!(!is_valid_custom_stage_id("..bad"));
    assert!(!is_valid_custom_stage_id("UPPER"));
    assert!(!is_valid_custom_stage_id("a"));

    assert!(is_valid_custom_doc_filename("c-design.md"));
    assert!(is_valid_custom_doc_filename("c-qa_check-2.md"));
    assert!(is_allowed_stage_doc("c-design.md"));
    assert!(is_exportable_stage_doc("c-design.md"));

    assert!(!is_valid_custom_doc_filename("../c-design.md"));
    assert!(!is_valid_custom_doc_filename("c-../secret.md"));
    assert!(!is_valid_custom_doc_filename("c-Bad.md"));
    assert!(!is_valid_custom_doc_filename("01-plan.md"));
    assert!(!is_valid_custom_doc_filename("c-.md"));
    assert!(!is_allowed_stage_doc("../c-design.md"));
    assert!(!is_exportable_stage_doc(FLOW_PROMPT_FILE));
    assert_eq!(default_custom_doc_filename("c_design_v2"), "c-design-v2.md");

    // Sanitizer enforces MAX_CUSTOM_FLOW_STAGES and deduplicates IDs/docs
    let many: Vec<FlowCustomStageSpec> = (0..12)
        .map(|i| FlowCustomStageSpec {
            id: "c_dup".into(),
            label: format!("단계 {}", i + 1),
            short_label: None,
            mode: CustomStageMode::DocGate,
            doc_file: Some("../evil.md".into()),
            skill: None,
            prompt_hint: None,
            allow_code_edits: false,
            skip_in_hotfix: true,
        })
        .collect();
    let sanitized = sanitize_custom_stages(&many);
    assert_eq!(sanitized.len(), MAX_CUSTOM_FLOW_STAGES);
    for spec in &sanitized {
        let doc = spec.doc_file.as_deref().expect("doc_file assigned");
        assert!(is_valid_custom_doc_filename(doc));
    }
}

#[test]
fn custom_pipeline_anchors_and_full_lifecycle_transitions_work_smoothly() {
    let custom_stages = vec![mk_design_spec(), mk_qa_spec(true)];
    let raw_pipeline = vec![
        "plan".into(),
        "c_design".into(),
        "build".into(),
        "c_qa".into(),
        "self_review".into(),
        "pr".into(),
        "code_review".into(),
        "cleanup".into(),
    ];
    let pipeline = sanitize_project_pipeline(&raw_pipeline, &custom_stages);
    assert_eq!(pipeline.first(), Some(&FlowStageId::Plan));
    assert_eq!(pipeline.last(), Some(&FlowStageId::Cleanup));
    assert_eq!(pipeline.len(), 8);

    let mut flow = FlowState::new_with_config(
        "proj-1".into(),
        "feat/custom-chain".into(),
        "Implement OAuth flow".into(),
        &custom_stages,
        &raw_pipeline,
        1_000,
    );
    assert_eq!(flow.effective_pipeline().len(), 8);
    assert_eq!(
        flow.stage_doc_filename(&FlowStageId::Custom("c_design".into()))
            .as_deref(),
        Some("c-design.md")
    );
    assert_eq!(
        resolve_stage_meta(&FlowStageId::Custom("c_design".into()), &flow.custom_stages).kind,
        FlowStageKind::DocGate
    );
    assert_eq!(
        resolve_stage_meta(&FlowStageId::Custom("c_qa".into()), &flow.custom_stages).kind,
        FlowStageKind::ActionGate
    );

    // Transition Plan -> c_design (DocGate) via prompt dispatch
    assert!(flow.apply_prompt_dispatch(
        FlowPromptKind::CustomStage,
        Some(FlowStageId::Custom("c_design".into())),
        Some(FlowStageStatus::Done),
        Some(FlowSessionMode::SameSession),
        2_000,
    ));
    assert_eq!(flow.current_stage, FlowStageId::Custom("c_design".into()));
    assert_eq!(
        flow.stages[&FlowStageId::Custom("c_design".into())].status,
        FlowStageStatus::Active
    );

    // Doc check promotes c_design Active -> AwaitingApproval
    assert!(flow.apply_stage_doc_check(
        FlowStageId::Custom("c_design".into()),
        true,
        Some(2_500),
        3_000,
        false,
        false,
    ));
    assert_eq!(
        flow.stages[&FlowStageId::Custom("c_design".into())].status,
        FlowStageStatus::AwaitingApproval
    );

    // Revise flips c_design back to Active
    assert!(flow.apply_prompt_dispatch(
        FlowPromptKind::CustomStageRevise,
        None,
        None,
        None,
        3_500,
    ));
    assert_eq!(
        flow.stages[&FlowStageId::Custom("c_design".into())].status,
        FlowStageStatus::Active
    );

    // Manual doc save promotes back to AwaitingApproval
    flow.apply_manual_doc_save(
        FlowStageId::Custom("c_design".into()),
        "c-design.md",
        4_000,
        true,
        4_100,
    );
    assert_eq!(
        flow.stages[&FlowStageId::Custom("c_design".into())].status,
        FlowStageStatus::AwaitingApproval
    );

    // Advance into c_qa (ActionGate) and complete on AI idle check
    flow.transition_to(
        FlowStageId::Custom("c_qa".into()),
        FlowStageStatus::Done,
        None,
        5_000,
    );
    assert!(flow.apply_stage_doc_check(
        FlowStageId::Custom("c_qa".into()),
        false,
        None,
        5_500,
        true,
        false,
    ));
    assert_eq!(
        flow.stages[&FlowStageId::Custom("c_qa".into())].status,
        FlowStageStatus::AwaitingApproval
    );

    // Roundtrip serde JSON with custom stages preserves everything
    let json = serde_json::to_string(&flow).expect("serialize custom flow");
    let parsed: FlowState = serde_json::from_str(&json).expect("deserialize custom flow");
    assert_eq!(parsed.custom_stages.len(), 2);
    assert_eq!(parsed.effective_pipeline(), flow.effective_pipeline());
}

#[test]
fn hotfix_preset_respects_skip_in_hotfix_flag_and_apply_project_config_preserves_active_stage() {
    let custom_stages = vec![mk_design_spec(), mk_qa_spec(false)];
    let raw_pipeline = vec![
        "plan".into(),
        "c_design".into(),
        "build".into(),
        "c_qa".into(),
        "self_review".into(),
        "pr".into(),
        "code_review".into(),
        "cleanup".into(),
    ];
    let mut flow = FlowState::new_with_config(
        "p1".into(),
        "fix/urgent".into(),
        "Fix bug".into(),
        &custom_stages,
        &raw_pipeline,
        1_000,
    );
    flow.apply_preset(FlowPresetId::Hotfix, 1_500);
    // c_design (skip_in_hotfix=true) and self_review are Skipped; c_qa (skip_in_hotfix=false) stays Pending
    assert_eq!(
        flow.stages[&FlowStageId::Custom("c_design".into())].status,
        FlowStageStatus::Skipped
    );
    assert_eq!(
        flow.stages[&FlowStageId::SelfReview].status,
        FlowStageStatus::Skipped
    );
    assert_eq!(
        flow.stages[&FlowStageId::Custom("c_qa".into())].status,
        FlowStageStatus::Pending
    );

    // Move onto c_qa, then remove all custom stages in project config -> active c_qa stays protected
    flow.transition_to(
        FlowStageId::Custom("c_qa".into()),
        FlowStageStatus::Done,
        None,
        2_000,
    );
    flow.apply_project_flow_config(&[], &[], 2_500);
    assert_eq!(flow.current_stage, FlowStageId::Custom("c_qa".into()));
    assert!(flow.custom_stage_spec(&FlowStageId::Custom("c_qa".into())).is_some());
}

#[test]
fn prompts_support_all_stages_skill_first_boundary_guard_and_dispatch_modes() {
    let mut skills = HashMap::new();
    skills.insert("plan".into(), "/corp-plan".into());
    skills.insert("build".into(), "/corp-build".into());
    skills.insert("self_review".into(), "/corp-review".into());
    skills.insert("pr".into(), "/corp-pr".into());
    skills.insert("cleanup".into(), "/corp-summary".into());
    skills.insert("c_design".into(), "/corp-design".into());

    let ctx = PromptContext {
        goal: "Ship custom pipeline".into(),
        branch: "feat/skills".into(),
        default_branch: "main".into(),
        build_policy: Some("ci_only".into()),
        stage_skills: skills,
        skill_chain_mode: FlowSkillChainMode::DirectSlash,
        custom_stage: Some(mk_design_spec()),
        available_prior_docs: vec!["01-plan.md".into()],
        ..Default::default()
    };

    let plan_p = build_stage_prompt(FlowPromptKind::Plan, &ctx);
    assert!(plan_p.contains("`/corp-plan`"));
    assert!(plan_p.contains("Stage Boundary Guard"));
    assert!(plan_p.contains(".jjdr-flow/01-plan.md"));

    let build_p = build_stage_prompt(FlowPromptKind::Build, &ctx);
    assert!(build_p.contains("`/corp-build`"));
    assert!(build_p.contains("Stage Boundary Guard"));
    assert!(build_p.contains("Do NOT run full local build"));

    let pr_p = build_stage_prompt(FlowPromptKind::PrCreate, &ctx);
    assert!(pr_p.contains("`/corp-pr`"));
    assert!(pr_p.contains("Stage Boundary Guard"));

    let summary_p = build_stage_prompt(FlowPromptKind::PrSummary, &ctx);
    assert!(summary_p.contains("`/corp-summary`"));
    assert!(summary_p.contains(".jjdr-flow/05-summary.md"));

    let custom_p = build_stage_prompt(FlowPromptKind::CustomStage, &ctx);
    assert!(custom_p.contains("아키텍처 설계"));
    assert!(custom_p.contains("`/corp-design`"));
    assert!(custom_p.contains(".jjdr-flow/c-design.md"));
    assert!(custom_p.contains(".jjdr-flow/01-plan.md"));
    assert!(custom_p.contains("Stage Boundary Guard"));

    // Dispatch instruction modes (concise pure-ASCII 1-line payloads for ConPTY PasteBurst safety)
    assert_eq!(
        build_short_dispatch_instruction_for_stage(
            "c_design",
            Some("/corp-design"),
            FlowSkillChainMode::DirectSlash
        ),
        "/corp-design Read .jjdr-flow/prompt-latest.md (c_design) and follow it."
    );
    assert_eq!(
        build_short_dispatch_instruction_for_stage(
            "c_design",
            Some("corp-design"),
            FlowSkillChainMode::DirectSlash
        ),
        "/corp-design Read .jjdr-flow/prompt-latest.md (c_design) and follow it."
    );
    let prompt_mode_dispatch = build_short_dispatch_instruction_for_stage(
        "c_design",
        Some("/corp-design"),
        FlowSkillChainMode::Prompt,
    );
    assert!(prompt_mode_dispatch.contains("Use skill /corp-design"));
    assert!(prompt_mode_dispatch.is_ascii());
    assert_eq!(
        build_short_dispatch_instruction_for_stage("plan", None, FlowSkillChainMode::DirectSlash),
        "Read .jjdr-flow/prompt-latest.md (plan) and follow it."
    );
}

#[test]
fn discover_repo_skills_scans_standard_directories_and_deduplicates() {
    let tmp = TempGuard::new("skills");
    let root = &tmp.0;

    let agy_skill = root.join(".agents/skills/final-check");
    fs::create_dir_all(&agy_skill).unwrap();
    fs::write(
        agy_skill.join("SKILL.md"),
        "---\nname: final-check\ndescription: Post-implementation audit\n---\n# Final Check\n",
    )
    .unwrap();

    let claude_skill = root.join(".claude/skills/corp-design");
    fs::create_dir_all(&claude_skill).unwrap();
    fs::write(
        claude_skill.join("SKILL.md"),
        "---\nname: corp-design\ndescription: Company RFC architecture design\n---\n",
    )
    .unwrap();

    let claude_cmd = root.join(".claude/commands/flow");
    fs::create_dir_all(&claude_cmd).unwrap();
    fs::write(
        claude_cmd.join("qa.md"),
        "# Run QA verification checklist\n",
    )
    .unwrap();

    let spaced_skill = root.join(".claude/skills/api-design");
    fs::create_dir_all(&spaced_skill).unwrap();
    fs::write(
        spaced_skill.join("SKILL.md"),
        "---\nname: \"API Design Review\"\ndescription: Check REST/gRPC API schemas\n---\n",
    )
    .unwrap();

    let found = discover_repo_skills(root);
    let tokens: Vec<&str> = found.iter().map(|s| s.invoke_token.as_str()).collect();
    assert!(tokens.contains(&"/final-check"));
    assert!(tokens.contains(&"/corp-design"));
    assert!(tokens.contains(&"/flow:qa"));
    assert!(tokens.contains(&"/api-design"));
    let api_skill = found
        .iter()
        .find(|s| s.invoke_token == "/api-design")
        .expect("spaced name falls back to dir slash token");
    assert_eq!(api_skill.name, "API Design Review");
    assert_eq!(
        found
            .iter()
            .find(|s| s.invoke_token == "/final-check")
            .map(|s| s.description.as_str()),
        Some("Post-implementation audit")
    );
}

#[test]
fn sync_pr_and_merge_enters_post_pr_and_post_review_custom_stages_as_pending() {
    let release_spec = FlowCustomStageSpec {
        id: "c_release".into(),
        label: "릴리즈 노트".into(),
        short_label: Some("릴리즈".into()),
        mode: CustomStageMode::DocGate,
        doc_file: Some("c-release.md".into()),
        skill: None,
        prompt_hint: None,
        allow_code_edits: false,
        skip_in_hotfix: true,
    };

    // Case A: code_review -> c_release -> cleanup; merge enters c_release as Pending (not Active)
    let mut with_cr = FlowState::new_with_config(
        "p1".into(),
        "feat/rel".into(),
        "Ship feature".into(),
        &[release_spec.clone()],
        &[
            "plan".into(),
            "build".into(),
            "pr".into(),
            "code_review".into(),
            "c_release".into(),
            "cleanup".into(),
        ],
        1_000,
    );
    with_cr.transition_to(FlowStageId::CodeReview, FlowStageStatus::Done, None, 2_000);
    with_cr.pr_number = Some(42);
    assert!(with_cr.sync_pr_and_merge(
        Some(42),
        Some("https://github.com/org/repo/pull/42".into()),
        false,
        true,
        true,
        3_000,
    ));
    assert_eq!(
        with_cr.current_stage,
        FlowStageId::Custom("c_release".into())
    );
    assert_eq!(
        with_cr.stages[&FlowStageId::Custom("c_release".into())].status,
        FlowStageStatus::Pending
    );

    // Case B: code_review disabled (plan -> build -> pr -> c_release -> cleanup)
    let mut without_cr = FlowState::new_with_config(
        "p1".into(),
        "feat/rel-nocr".into(),
        "Ship without code review".into(),
        &[release_spec],
        &[
            "plan".into(),
            "build".into(),
            "pr".into(),
            "c_release".into(),
            "cleanup".into(),
        ],
        1_000,
    );
    without_cr.transition_to(FlowStageId::Pr, FlowStageStatus::Done, None, 2_000);
    // PR creation advances pr -> c_release(Pending)
    assert!(without_cr.sync_pr_and_merge(
        Some(77),
        Some("https://github.com/org/repo/pull/77".into()),
        false,
        false,
        false,
        2_500,
    ));
    assert_eq!(
        without_cr.current_stage,
        FlowStageId::Custom("c_release".into())
    );
    assert_eq!(
        without_cr.stages[&FlowStageId::Custom("c_release".into())].status,
        FlowStageStatus::Pending
    );

    // Direct merge from Pr (without code_review) also lands on c_release(Pending), not cleanup
    let mut merge_from_pr = FlowState::new_with_config(
        "p1".into(),
        "feat/direct-merge".into(),
        "Direct merge".into(),
        &[FlowCustomStageSpec {
            id: "c_release".into(),
            label: "릴리즈 노트".into(),
            short_label: None,
            mode: CustomStageMode::DocGate,
            doc_file: Some("c-release.md".into()),
            skill: None,
            prompt_hint: None,
            allow_code_edits: false,
            skip_in_hotfix: true,
        }],
        &[
            "plan".into(),
            "build".into(),
            "pr".into(),
            "c_release".into(),
            "cleanup".into(),
        ],
        1_000,
    );
    merge_from_pr.transition_to(FlowStageId::Pr, FlowStageStatus::Done, None, 2_000);
    assert!(merge_from_pr.sync_pr_and_merge(
        Some(88),
        Some("https://github.com/org/repo/pull/88".into()),
        false,
        true,
        true,
        3_000,
    ));
    assert_eq!(
        merge_from_pr.current_stage,
        FlowStageId::Custom("c_release".into())
    );
    assert_eq!(
        merge_from_pr.stages[&FlowStageId::Custom("c_release".into())].status,
        FlowStageStatus::Pending
    );
}

#[test]
fn custom_stage_docs_export_bundle_and_archive_end_to_end() {
    let tmp = TempGuard::new("bundle");
    let repo = tmp.0.join("repo");
    let wt = tmp.0.join("wt");
    let local_dir = tmp.0.join("appdata");
    fs::create_dir_all(&repo).unwrap();
    fs::create_dir_all(&wt).unwrap();
    fs::create_dir_all(&local_dir).unwrap();

    let custom_stages = vec![mk_design_spec()];
    let pipeline = vec![
        "plan".into(),
        "c_design".into(),
        "build".into(),
        "self_review".into(),
        "pr".into(),
        "code_review".into(),
        "cleanup".into(),
    ];
    let state = init_flow_with_config(
        &repo,
        &wt,
        "p-custom",
        "feat/design-doc",
        "Add design stage",
        &custom_stages,
        &pipeline,
    )
    .unwrap();
    save_flow_doc(&wt, "01-plan.md", "# Plan\n").unwrap();
    save_flow_doc(&wt, "c-design.md", "# Architecture Design\n- API\n").unwrap();

    let exported = export_flow_doc_to_project(&wt, "c-design.md", "feat/design-doc").unwrap();
    assert!(PathBuf::from(&exported).is_file());

    let bundle = export_pr_bundle_to_project(
        &repo,
        &wt,
        &state,
        "PR-55_design",
        &["01-plan.md".into(), "c-design.md".into()],
        true,
        2_000,
    )
    .unwrap();
    assert!(bundle.exported_files.contains(&"c-design.md".to_string()));
    let readme = fs::read_to_string(PathBuf::from(&bundle.target_dir).join("README.md")).unwrap();
    assert!(readme.contains("아키텍처 설계"));

    let archived = archive_flow_if_exists(&local_dir, "p-custom", "CorpApp", &wt, None, None)
        .unwrap()
        .expect("archived");
    assert_eq!(archived.custom_stages.len(), 1);
    assert!(archived.doc_files.contains(&"c-design.md".to_string()));

    let listed = list_archives(&local_dir, Some("p-custom"));
    assert_eq!(listed.len(), 1);
    let content = read_archive_doc(&local_dir, &listed[0].archive_dir, "c-design.md").unwrap();
    assert!(content.contains("Architecture Design"));
}
