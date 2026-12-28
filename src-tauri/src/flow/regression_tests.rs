use std::fs;
use std::path::PathBuf;

use super::cleanup::{export_pr_bundle_to_project, remove_flow_dir_if_exists};
use super::prompts::{build_stage_prompt, FlowPromptKind, PromptContext};
use super::review_tracker::{FlowReviewEventKind, FlowReviewTracker, MAX_FLOW_REVIEW_EVENTS};
use super::storage::{
    append_pr_log, archive_flow_if_exists, ensure_git_info_exclude, export_flow_doc_to_project,
    init_flow, list_archives, prune_flow_archives, read_archive_doc, save_flow_doc,
};
use super::{
    FlowPresetId, FlowSessionMode, FlowStageId, FlowStageStatus, FlowState, FLOW_PROMPT_FILE,
    MAX_FLOW_ARCHIVES_PER_PROJECT, MAX_FLOW_DOC_BYTES,
};

struct TempGuard(PathBuf);
impl TempGuard {
    fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "jjdr-flow-reg-{}-{}",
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

#[test]
fn apply_stage_doc_check_respects_3s_boot_grace_and_1500ms_ntfs_mtime_tolerance() {
    let mut state = FlowState::new("p1".into(), "feat/grace".into(), "Goal".into(), 10_000);
    assert_eq!(state.stages[&FlowStageId::Plan].started_ms, Some(10_000));

    // 1. Empty doc 1s after start: MUST NOT falsely flip waiting_for_answer
    assert!(!state.apply_stage_doc_check(FlowStageId::Plan, false, None, 11_000, true, false));
    assert!(!state.waiting_for_answer);
    assert_eq!(
        state.stages[&FlowStageId::Plan].status,
        FlowStageStatus::Active
    );

    // 1b. Passive read-only check (allow_mark_waiting=false) even after >3s MUST NOT flip waiting_for_answer
    assert!(!state.apply_stage_doc_check(FlowStageId::Plan, false, None, 15_000, false, false));
    assert!(!state.waiting_for_answer);

    // 1c. Check while AI is actively running (ai_running=true) MUST NOT flip waiting_for_answer
    assert!(!state.apply_stage_doc_check(FlowStageId::Plan, false, None, 15_500, true, true));
    assert!(!state.waiting_for_answer);

    // 2. Empty doc 3.5s after start on confirmed AI idle edge: now allowed to mark waiting_for_answer
    assert!(state.apply_stage_doc_check(FlowStageId::Plan, false, None, 13_500, true, false));
    assert!(state.waiting_for_answer);

    // 2b. When AI resumes running, stale waiting_for_answer clears immediately
    assert!(state.apply_stage_doc_check(FlowStageId::Plan, false, None, 13_800, false, true));
    assert!(!state.waiting_for_answer);
    assert!(state.apply_stage_doc_check(FlowStageId::Plan, false, None, 13_900, true, false));
    assert!(state.waiting_for_answer);

    // 3. Windows NTFS 1.5s mtime granularity: file mtime 1s earlier than started_ms still counts fresh
    assert!(state.apply_stage_doc_check(
        FlowStageId::Plan,
        true,
        Some(9_000),
        14_000,
        false,
        false
    ));
    assert!(!state.waiting_for_answer);
    assert_eq!(
        state.stages[&FlowStageId::Plan].status,
        FlowStageStatus::AwaitingApproval
    );
    assert_eq!(state.stages[&FlowStageId::Plan].doc_revision, 1);

    // 4. Subsequent newer mtime after awaiting_approval increments doc_revision
    assert!(state.apply_stage_doc_check(
        FlowStageId::Plan,
        true,
        Some(15_000),
        15_500,
        false,
        false
    ));
    assert_eq!(state.stages[&FlowStageId::Plan].doc_revision, 2);

    // 5. Build stage transitions Active -> AwaitingApproval only on confirmed idle edges (`allow_mark_waiting=true`),
    //    never on passive/read-only checks, and auto-reverts stale AwaitingApproval when AI resumes running.
    state.transition_to(FlowStageId::Build, FlowStageStatus::Done, None, 16_000);
    assert!(!state.apply_stage_doc_check(FlowStageId::Build, false, None, 16_500, false, true));
    assert!(!state.apply_stage_doc_check(FlowStageId::Build, false, None, 16_800, false, false));
    assert_eq!(state.stages[&FlowStageId::Build].status, FlowStageStatus::Active);
    assert!(state.apply_stage_doc_check(FlowStageId::Build, false, None, 17_000, true, false));
    assert_eq!(state.stages[&FlowStageId::Build].status, FlowStageStatus::AwaitingApproval);
    assert!(!state.apply_stage_doc_check(FlowStageId::Build, false, None, 17_500, true, false));
    assert!(state.apply_stage_doc_check(FlowStageId::Build, false, None, 18_000, false, true));
    assert_eq!(state.stages[&FlowStageId::Build].status, FlowStageStatus::Active);
    assert_eq!(state.stages[&FlowStageId::Build].completed_ms, None);
}

#[test]
fn preset_backward_compat_hotfix_skip_and_prompt_injection() {
    // Legacy JSON without `preset` deserializes cleanly as `Full`
    let legacy_json = r#"{
        "version": 1,
        "id": "legacy-1",
        "project_id": "p1",
        "branch": "feat/old",
        "goal": "Legacy goal",
        "current_stage": "plan",
        "stages": {},
        "created_ms": 1000,
        "updated_ms": 1000
    }"#;
    let mut parsed: FlowState = serde_json::from_str(legacy_json).expect("legacy json parses");
    assert_eq!(parsed.preset, FlowPresetId::Full);

    // Switching to Hotfix marks pending SelfReview as Skipped
    parsed.start_plan_with_goal("Urgent crash fix".into(), Some(FlowPresetId::Hotfix), 2000);
    assert_eq!(parsed.preset, FlowPresetId::Hotfix);
    assert_eq!(
        parsed.stages[&FlowStageId::SelfReview].status,
        FlowStageStatus::Skipped
    );

    // Switching back to RefactorDocs while still in Plan restores SelfReview to Pending
    parsed.start_plan_with_goal(
        "Refactor module".into(),
        Some(FlowPresetId::RefactorDocs),
        3000,
    );
    assert_eq!(parsed.preset, FlowPresetId::RefactorDocs);
    assert_eq!(
        parsed.stages[&FlowStageId::SelfReview].status,
        FlowStageStatus::Pending
    );

    // Hotfix preserves already-Done SelfReview
    parsed
        .stages
        .get_mut(&FlowStageId::SelfReview)
        .unwrap()
        .status = FlowStageStatus::Done;
    parsed.apply_preset(FlowPresetId::Hotfix, 4000);
    assert_eq!(
        parsed.stages[&FlowStageId::SelfReview].status,
        FlowStageStatus::Done
    );

    // Prompt builder injects preset-specific guidance
    let hotfix_plan = build_stage_prompt(
        FlowPromptKind::Plan,
        &PromptContext {
            goal: "Fix null crash".into(),
            branch: "fix/null".into(),
            default_branch: "main".into(),
            preset: FlowPresetId::Hotfix,
            ..Default::default()
        },
    );
    assert!(hotfix_plan.contains("Flow Preset: Hotfix"));

    let refactor_review = build_stage_prompt(
        FlowPromptKind::SelfReview,
        &PromptContext {
            goal: "Clean up helpers".into(),
            branch: "refactor/helpers".into(),
            default_branch: "main".into(),
            preset: FlowPresetId::RefactorDocs,
            ..Default::default()
        },
    );
    assert!(refactor_review.contains("Flow Preset: Refactor & Docs"));
}

#[test]
fn revise_and_backward_skip_preserve_existing_doc_metadata() {
    let mut state = FlowState::new("p1".into(), "feat/rev".into(), "Goal".into(), 1000);
    state.mark_stage_awaiting_approval(FlowStageId::Plan, Some(2000), true, 2000);
    state.waiting_for_answer = true;

    state.mark_current_revise(3000);
    assert_eq!(
        state.stages[&FlowStageId::Plan].status,
        FlowStageStatus::Active
    );
    assert!(!state.waiting_for_answer);
    assert_eq!(state.stages[&FlowStageId::Plan].doc_revision, 1);

    // Advance to Cleanup then jump back to Plan -> doc metadata must stay intact
    state.skip_to_stage(FlowStageId::Cleanup, 4000);
    assert_eq!(state.current_stage, FlowStageId::Cleanup);
    state.skip_to_stage(FlowStageId::Plan, 5000);
    assert_eq!(state.current_stage, FlowStageId::Plan);
    assert_eq!(
        state.stages[&FlowStageId::Plan].status,
        FlowStageStatus::Active
    );
    assert_eq!(state.stages[&FlowStageId::Plan].doc_updated_ms, Some(2000));
    assert_eq!(state.stages[&FlowStageId::Plan].doc_revision, 1);
}

#[test]
fn storage_enforces_size_cap_path_whitelist_pr_log_and_archive_fifo_pruning() {
    let tmp = TempGuard::new("storage");
    let wt = tmp.0.join("wt");
    let local_dir = tmp.0.join("appdata");
    fs::create_dir_all(&wt).unwrap();
    fs::create_dir_all(&local_dir).unwrap();

    init_flow(&wt, &wt, "proj-sec", "feat/sec", "Hardening").unwrap();

    // Reject path traversal & unknown filenames
    assert!(save_flow_doc(&wt, "../evil.md", "bad").is_err());
    assert!(save_flow_doc(&wt, "notes.txt", "bad").is_err());

    // Reject > 1 MiB document
    let oversized = "a".repeat(MAX_FLOW_DOC_BYTES + 1);
    assert!(save_flow_doc(&wt, "01-plan.md", &oversized).is_err());

    // Reject exporting internal prompt-latest.md
    save_flow_doc(&wt, FLOW_PROMPT_FILE, "secret prompt").unwrap();
    assert!(export_flow_doc_to_project(&wt, FLOW_PROMPT_FILE, "feat/sec").is_err());

    // append_pr_log accumulates and caps at MAX_FLOW_DOC_BYTES
    append_pr_log(&wt, "Round 1 fix").unwrap();
    append_pr_log(&wt, "Round 2 re-req").unwrap();
    let log_content = fs::read_to_string(wt.join(".jjdr-flow").join("04-pr-log.md")).unwrap();
    assert!(log_content.contains("Round 1 fix"));
    assert!(log_content.contains("Round 2 re-req"));

    // Path-escape rejection in read_archive_doc (actual file outside root must hit starts_with guard)
    let outside_allowed_name = tmp.0.join("01-plan.md");
    fs::write(&outside_allowed_name, "secret outside archive root").unwrap();
    let _ = archive_flow_if_exists(&local_dir, "proj-sec", "Sec", &wt, None, None).unwrap();
    let escape_err = read_archive_doc(&local_dir, tmp.0.to_str().unwrap(), "01-plan.md")
        .expect_err("must reject path escape");
    assert!(
        escape_err.contains("escapes archive root"),
        "expected path escape error, got: {}",
        escape_err
    );

    // FIFO archive pruning beyond MAX_FLOW_ARCHIVES_PER_PROJECT (keeps newest, drops oldest)
    let proj_archive_dir = local_dir.join("flow-archive").join("proj-sec");
    for idx in 0..(MAX_FLOW_ARCHIVES_PER_PROJECT + 3) {
        let dir = proj_archive_dir.join(format!("2026-12-25_item_{:04}", idx));
        fs::create_dir_all(&dir).unwrap();
        let meta = serde_json::json!({
            "archive_id": format!("a-{:04}", idx),
            "project_id": "proj-sec",
            "project_name": "Sec",
            "branch": format!("feat/{}", idx),
            "goal": "G",
            "created_ms": 1000 + idx as u64,
            "archived_ms": 10_000 + idx as u64,
            "archive_dir": dir.to_string_lossy(),
            "doc_files": [],
            "stages": {}
        });
        fs::write(
            dir.join("archive-meta.json"),
            serde_json::to_vec(&meta).unwrap(),
        )
        .unwrap();
    }
    let removed = prune_flow_archives(&local_dir).unwrap();
    assert!(removed >= 3);
    let remaining = list_archives(&local_dir, Some("proj-sec"));
    assert_eq!(remaining.len(), MAX_FLOW_ARCHIVES_PER_PROJECT);
    // Oldest entries (a-0000, a-0001, a-0002) must be evicted while newest remain
    assert!(!remaining.iter().any(|r| r.archive_id == "a-0000"));
    assert!(remaining
        .iter()
        .any(|r| r.archive_id == format!("a-{:04}", MAX_FLOW_ARCHIVES_PER_PROJECT + 2)));
}

#[test]
fn new_flow_starts_in_plan_with_all_six_stages() {
    let state = FlowState::new(
        "p1".into(),
        "feat/auth".into(),
        "Add OAuth refresh".into(),
        1000,
    );
    assert_eq!(state.current_stage, FlowStageId::Plan);
    assert_eq!(state.stages.len(), 6);
    assert!(state.stages.contains_key(&FlowStageId::CodeReview));
    assert!(state.stages.contains_key(&FlowStageId::Cleanup));
    assert_eq!(
        state.stages[&FlowStageId::Plan].status,
        FlowStageStatus::Active
    );
    assert_eq!(
        state.stages[&FlowStageId::Plan].doc_file.as_deref(),
        Some("01-plan.md")
    );
    assert_eq!(
        state.stages[&FlowStageId::Build].status,
        FlowStageStatus::Pending
    );
    assert_eq!(state.stages[&FlowStageId::Build].doc_file, None);
    assert_eq!(
        state.stages[&FlowStageId::CodeReview].doc_file.as_deref(),
        Some("04-pr-log.md")
    );
    assert_eq!(
        state.stages[&FlowStageId::Cleanup].doc_file.as_deref(),
        Some("05-summary.md")
    );
}

#[test]
fn transition_skips_intermediate_stages_cleanly() {
    let mut state = FlowState::new("p1".into(), "feat/fast".into(), "Quick fix".into(), 1000);
    state.transition_to(
        FlowStageId::Build,
        FlowStageStatus::Done,
        Some(FlowSessionMode::SameSession),
        2000,
    );
    assert_eq!(state.stages[&FlowStageId::Plan].status, FlowStageStatus::Done);
    assert_eq!(state.current_stage, FlowStageId::Build);

    state.transition_to(
        FlowStageId::Pr,
        FlowStageStatus::Done,
        Some(FlowSessionMode::SameSession),
        3000,
    );
    assert_eq!(state.stages[&FlowStageId::Build].status, FlowStageStatus::Done);
    assert_eq!(
        state.stages[&FlowStageId::SelfReview].status,
        FlowStageStatus::Skipped
    );
    assert_eq!(state.current_stage, FlowStageId::Pr);
    assert_eq!(state.stages[&FlowStageId::Pr].status, FlowStageStatus::Active);
}

#[test]
fn skip_to_stage_preserves_done_and_marks_uncompleted_skipped() {
    let mut state = FlowState::new("p1".into(), "feat/jump".into(), "Jump test".into(), 1000);
    state.transition_to(FlowStageId::Build, FlowStageStatus::Done, None, 2000);
    state.skip_to_stage(FlowStageId::Pr, 3000);

    assert_eq!(state.stages[&FlowStageId::Plan].status, FlowStageStatus::Done);
    assert_eq!(
        state.stages[&FlowStageId::Build].status,
        FlowStageStatus::Skipped
    );
    assert_eq!(
        state.stages[&FlowStageId::SelfReview].status,
        FlowStageStatus::Skipped
    );
    assert_eq!(state.current_stage, FlowStageId::Pr);
    assert_eq!(state.stages[&FlowStageId::Pr].status, FlowStageStatus::Active);

    // Idea B: jump_to_stage with Done marks uncompleted intermediate stages Done (syncing with terminal progress)
    let mut synced = FlowState::new("p1".into(), "feat/sync-done".into(), "Sync test".into(), 1000);
    synced.waiting_for_answer = true;
    synced.jump_to_stage(FlowStageId::SelfReview, FlowStageStatus::Done, 3000);
    assert_eq!(synced.stages[&FlowStageId::Plan].status, FlowStageStatus::Done);
    assert_eq!(synced.stages[&FlowStageId::Build].status, FlowStageStatus::Done);
    assert_eq!(synced.current_stage, FlowStageId::SelfReview);
    assert_eq!(
        synced.stages[&FlowStageId::SelfReview].status,
        FlowStageStatus::Active
    );
    assert!(!synced.waiting_for_answer);

    // SyncStageDoc prompt dispatch keeps stage Active and clears waiting_for_answer
    let mut recovering = FlowState::new("p1".into(), "feat/rec".into(), "Recover".into(), 1000);
    recovering.waiting_for_answer = true;
    assert!(recovering.apply_prompt_dispatch(FlowPromptKind::SyncStageDoc, None, None, None, 4000));
    assert!(!recovering.waiting_for_answer);
    assert_eq!(
        recovering.stages[&FlowStageId::Plan].status,
        FlowStageStatus::Active
    );
}

#[test]
fn sync_pr_and_merge_advances_pr_to_code_review_and_merge_to_cleanup() {
    let mut state = FlowState::new("p1".into(), "feat/pr".into(), "PR sync".into(), 1000);
    state.transition_to(FlowStageId::Pr, FlowStageStatus::Done, None, 2000);

    // While 1-click PR creation is running (`note = creating_pr`), saving 03-pr-draft.md
    // must NOT flip Stage 4 back to AwaitingApproval (would loop back to draft gate).
    state.stages.get_mut(&FlowStageId::Pr).unwrap().note = Some("creating_pr".into());
    assert!(state.apply_stage_doc_check(FlowStageId::Pr, true, Some(2200), 2300, false, false));
    assert_eq!(
        state.stages[&FlowStageId::Pr].status,
        FlowStageStatus::Active
    );

    // Once PR #42 is detected, Stage 4 (Pr) completes and auto-advances to Stage 5 (CodeReview).
    assert!(state.sync_pr_and_merge(
        Some(42),
        Some("https://github.com/o/r/pull/42".into()),
        true,
        false,
        false,
        3000
    ));
    assert_eq!(state.pr_number, Some(42));
    assert_eq!(state.stages[&FlowStageId::Pr].status, FlowStageStatus::Done);
    assert_eq!(state.stages[&FlowStageId::Pr].note, None);
    assert_eq!(state.current_stage, FlowStageId::CodeReview);
    assert_eq!(
        state.stages[&FlowStageId::CodeReview].status,
        FlowStageStatus::Active
    );
    assert_eq!(
        state.stages[&FlowStageId::CodeReview].doc_file.as_deref(),
        Some("04-pr-log.md")
    );

    // Idempotent second sync returns false
    assert!(!state.sync_pr_and_merge(
        Some(42),
        Some("https://github.com/o/r/pull/42".into()),
        true,
        false,
        false,
        3500
    ));

    // Appending 04-pr-log.md in CodeReview must NOT flip CodeReview to AwaitingApproval
    assert!(state.apply_stage_doc_check(
        FlowStageId::CodeReview,
        true,
        Some(3600),
        3700,
        false,
        false
    ));
    assert_eq!(
        state.stages[&FlowStageId::CodeReview].status,
        FlowStageStatus::Active
    );

    // All approved keeps CodeReview active (user merges on GitHub or manually advances to Cleanup)
    assert!(!state.sync_pr_and_merge(Some(42), None, false, true, false, 4000));
    assert_eq!(state.current_stage, FlowStageId::CodeReview);
    assert_eq!(
        state.stages[&FlowStageId::CodeReview].status,
        FlowStageStatus::Active
    );

    // Merged -> completes CodeReview, moves to Cleanup(AwaitingApproval), and records Merged event
    assert!(state.sync_pr_and_merge(Some(42), None, false, true, true, 5000));
    assert_eq!(
        state.stages[&FlowStageId::CodeReview].status,
        FlowStageStatus::Done
    );
    assert_eq!(state.current_stage, FlowStageId::Cleanup);
    assert_eq!(
        state.stages[&FlowStageId::Cleanup].status,
        FlowStageStatus::AwaitingApproval
    );
    assert!(state
        .review_tracker
        .events
        .iter()
        .any(|e| e.kind == FlowReviewEventKind::Merged));
}

#[test]
fn legacy_six_stage_and_five_stage_json_normalize_to_canonical_six_stages() {
    // 1. Legacy 6-stage flow.json with `pr_fix` & `merge` aliases deserializes to `code_review` & `cleanup`
    let legacy_pr_fix_json = r#"{
        "version": 1,
        "id": "legacy-pr-fix",
        "project_id": "p1",
        "branch": "feat/legacy-pr-fix",
        "goal": "Legacy 6-stage flow",
        "current_stage": "pr_fix",
        "pr_number": 7,
        "pr_url": "https://github.com/o/r/pull/7",
        "stages": {
            "plan": { "status": "done", "doc_file": "01-plan.md", "doc_revision": 1 },
            "build": { "status": "done", "doc_file": null, "doc_revision": 0 },
            "self_review": { "status": "done", "doc_file": "02-self-review.md", "doc_revision": 1 },
            "pr": { "status": "done", "started_ms": 1000, "completed_ms": 2000, "doc_file": "03-pr-draft.md", "doc_revision": 1 },
            "pr_fix": { "status": "active", "started_ms": 2000, "doc_file": "04-pr-log.md", "doc_revision": 2 },
            "merge": { "status": "pending", "doc_file": null, "doc_revision": 0 }
        },
        "created_ms": 1000,
        "updated_ms": 2500
    }"#;
    let mut parsed: FlowState =
        serde_json::from_str(legacy_pr_fix_json).expect("legacy pr_fix parses");
    parsed.ensure_all_stages();
    assert_eq!(parsed.current_stage, FlowStageId::CodeReview);
    assert_eq!(parsed.stages.len(), 6);
    assert_eq!(parsed.stages[&FlowStageId::Pr].status, FlowStageStatus::Done);
    let cr_rec = &parsed.stages[&FlowStageId::CodeReview];
    assert_eq!(cr_rec.status, FlowStageStatus::Active);
    assert_eq!(cr_rec.doc_file.as_deref(), Some("04-pr-log.md"));
    assert_eq!(cr_rec.doc_revision, 2);
    assert_eq!(
        parsed.stages[&FlowStageId::Cleanup].status,
        FlowStageStatus::Pending
    );

    // 2. Recent 5-stage flow.json with `current_stage: "pr"`, `pr_number: 7`, no `code_review`, and `merge`
    // auto-migrates PR creation -> Done and CodeReview -> Active while preserving 04-pr-log.md metadata.
    let five_stage_json = r#"{
        "version": 1,
        "id": "legacy-five-stage",
        "project_id": "p1",
        "branch": "feat/five-stage",
        "goal": "Recent 5-stage flow with PR",
        "current_stage": "pr",
        "pr_number": 9,
        "pr_url": "https://github.com/o/r/pull/9",
        "stages": {
            "plan": { "status": "done", "doc_file": "01-plan.md", "doc_revision": 1 },
            "build": { "status": "done", "doc_file": null, "doc_revision": 0 },
            "self_review": { "status": "done", "doc_file": "02-self-review.md", "doc_revision": 1 },
            "pr": { "status": "active", "started_ms": 1500, "doc_file": "04-pr-log.md", "doc_revision": 3, "doc_updated_ms": 2900 },
            "merge": { "status": "pending", "doc_file": null, "doc_revision": 0 }
        },
        "created_ms": 1000,
        "updated_ms": 3000
    }"#;
    let mut parsed5: FlowState =
        serde_json::from_str(five_stage_json).expect("5-stage json parses");
    parsed5.ensure_all_stages();
    assert_eq!(parsed5.current_stage, FlowStageId::CodeReview);
    assert_eq!(parsed5.stages.len(), 6);
    assert_eq!(parsed5.stages[&FlowStageId::Pr].status, FlowStageStatus::Done);
    assert_eq!(
        parsed5.stages[&FlowStageId::Pr].doc_file.as_deref(),
        Some("03-pr-draft.md")
    );
    let cr5 = &parsed5.stages[&FlowStageId::CodeReview];
    assert_eq!(cr5.status, FlowStageStatus::Active);
    assert_eq!(cr5.doc_file.as_deref(), Some("04-pr-log.md"));
    assert_eq!(cr5.doc_revision, 3);
    assert_eq!(cr5.doc_updated_ms, Some(2900));

    // 3. Legacy archive-meta.json containing `pr_fix` & `merge` normalizes cleanly in `list_archives`
    let tmp = TempGuard::new("legacy-archive");
    let proj_dir = tmp.0.join("flow-archive").join("p1").join("2026-12-25_legacy");
    fs::create_dir_all(&proj_dir).unwrap();
    let archive_meta = serde_json::json!({
        "archive_id": "arch-legacy",
        "project_id": "p1",
        "project_name": "jjdr",
        "branch": "feat/legacy-pr-fix",
        "goal": "Old 6-stage archive",
        "pr_number": 7,
        "created_ms": 1000,
        "archived_ms": 5000,
        "archive_dir": proj_dir.to_string_lossy(),
        "doc_files": ["01-plan.md", "03-pr-draft.md", "04-pr-log.md"],
        "stages": {
            "plan": { "status": "done", "doc_file": "01-plan.md", "doc_revision": 1 },
            "pr": { "status": "done", "doc_file": "03-pr-draft.md", "doc_revision": 1 },
            "pr_fix": { "status": "done", "completed_ms": 4000, "doc_file": "04-pr-log.md", "doc_revision": 1 },
            "merge": { "status": "done", "doc_file": null, "doc_revision": 0 }
        }
    });
    fs::write(
        proj_dir.join("archive-meta.json"),
        serde_json::to_vec(&archive_meta).unwrap(),
    )
    .unwrap();
    let listed = list_archives(&tmp.0, Some("p1"));
    assert_eq!(listed.len(), 1);
    assert_eq!(
        listed[0].stages[&FlowStageId::CodeReview].status,
        FlowStageStatus::Done
    );
    assert_eq!(
        listed[0].stages[&FlowStageId::CodeReview].completed_ms,
        Some(4000)
    );
    assert_eq!(
        listed[0].stages[&FlowStageId::Cleanup].status,
        FlowStageStatus::Done
    );
}

#[test]
fn fresh_worktree_with_is_merged_true_never_jumps_from_plan_to_merge() {
    let mut state = FlowState::new("p1".into(), "feat/new".into(), "".into(), 1000);
    assert_eq!(
        state.stages[&FlowStageId::Plan].status,
        FlowStageStatus::Pending
    );
    let changed = state.sync_pr_and_merge(None, None, false, false, true, 2000);
    assert!(!changed);
    assert_eq!(state.current_stage, FlowStageId::Plan);
    assert_eq!(
        state.stages[&FlowStageId::Cleanup].status,
        FlowStageStatus::Pending
    );

    state.start_plan_with_goal("Improve app perf".into(), None, 2500);
    assert_eq!(
        state.stages[&FlowStageId::Plan].status,
        FlowStageStatus::Active
    );
    assert!(!state.sync_pr_and_merge(None, None, false, false, true, 3000));
    assert_eq!(state.current_stage, FlowStageId::Plan);
}

#[test]
fn build_done_entering_self_review_with_uncommitted_changes_never_jumps_to_merge() {
    let mut state = FlowState::new(
        "p1".into(),
        "feat/uncommitted".into(),
        "Optimize".into(),
        1000,
    );
    state.transition_to(FlowStageId::Build, FlowStageStatus::Done, None, 2000);
    state.transition_to(FlowStageId::SelfReview, FlowStageStatus::Done, None, 3000);
    assert_eq!(state.stages[&FlowStageId::Build].status, FlowStageStatus::Done);
    assert_eq!(state.current_stage, FlowStageId::SelfReview);

    assert!(!state.sync_pr_and_merge(None, None, false, false, true, 3500));
    assert_eq!(state.current_stage, FlowStageId::SelfReview);

    state.transition_to(FlowStageId::Pr, FlowStageStatus::Done, None, 4000);
    assert!(!state.sync_pr_and_merge(None, None, false, false, true, 4500));
    assert_eq!(state.current_stage, FlowStageId::Pr);

    assert!(state.sync_pr_and_merge(
        Some(42),
        Some("https://github.com/o/r/pull/42".into()),
        false,
        true,
        true,
        5000
    ));
    assert_eq!(state.current_stage, FlowStageId::Cleanup);
    assert_eq!(
        state.stages[&FlowStageId::Cleanup].status,
        FlowStageStatus::AwaitingApproval
    );
}

#[test]
fn fast_revise_within_1500ms_does_not_complete_on_stale_mtime() {
    let mut state = FlowState::new("p1".into(), "feat/fast-rev".into(), "Goal".into(), 10_000);
    state.mark_stage_awaiting_approval(FlowStageId::Plan, Some(10_000), true, 10_000);
    // User requests revision 500ms later
    state.mark_current_revise(10_500);
    assert_eq!(state.stages[&FlowStageId::Plan].status, FlowStageStatus::Active);

    // Same old mtime (10_000) must NOT falsely flip back to AwaitingApproval
    assert!(!state.apply_stage_doc_check(
        FlowStageId::Plan,
        true,
        Some(10_000),
        11_000,
        false,
        false
    ));
    assert_eq!(state.stages[&FlowStageId::Plan].status, FlowStageStatus::Active);

    // Strictly newer mtime (10_001, within 1500ms NTFS tolerance of 10_500) succeeds
    assert!(state.apply_stage_doc_check(
        FlowStageId::Plan,
        true,
        Some(10_001),
        11_200,
        false,
        false
    ));
    assert_eq!(
        state.stages[&FlowStageId::Plan].status,
        FlowStageStatus::AwaitingApproval
    );
    assert_eq!(state.stages[&FlowStageId::Plan].doc_revision, 2);
}

#[test]
fn append_pr_log_truncates_multibyte_korean_utf8_over_1mib_without_panicking() {
    let tmp = TempGuard::new("utf8-pr-log");
    let wt = tmp.0.join("wt");
    fs::create_dir_all(&wt).unwrap();
    init_flow(&wt, &wt, "proj-utf8", "feat/korean", "한글 로그 테스트").unwrap();

    // Seed an existing 04-pr-log.md slightly below 1 MiB filled with 3-byte Hangul chars
    let chunk = "한글 리뷰 코멘트 반영 내역 테스트 줄입니다.\n";
    let repeat_count = (MAX_FLOW_DOC_BYTES / chunk.len()) + 5;
    let big_body = chunk.repeat(repeat_count);
    assert!(big_body.len() > MAX_FLOW_DOC_BYTES);
    fs::write(wt.join(".jjdr-flow").join("04-pr-log.md"), &big_body).unwrap();

    // Appending must truncate cleanly on UTF-8 char boundary without panicking
    append_pr_log(&wt, "최신 라운드 재리뷰 요청 완료").expect("must not panic on utf8 boundary");
    let final_log = fs::read_to_string(wt.join(".jjdr-flow").join("04-pr-log.md")).unwrap();
    assert!(final_log.len() <= MAX_FLOW_DOC_BYTES);
    assert!(final_log.contains("최신 라운드 재리뷰 요청 완료"));
}

#[test]
fn exclude_preserves_non_utf8_bytes_and_export_enforces_1mib_cap() {
    let tmp = TempGuard::new("exclude-export");
    let repo = tmp.0.join("repo");
    let info_dir = repo.join(".git").join("info");
    fs::create_dir_all(&info_dir).unwrap();
    // Write legacy CP949/non-UTF-8 bytes into existing .git/info/exclude
    let mut raw_exclude: Vec<u8> = vec![b'#', b' ', 0xC7, 0xD1, 0xB1, 0xDB, b'\n'];
    raw_exclude.extend_from_slice(b"*.local\n");
    fs::write(info_dir.join("exclude"), &raw_exclude).unwrap();

    let added = ensure_git_info_exclude(&repo, &repo).unwrap();
    assert!(added);
    let after = fs::read(info_dir.join("exclude")).unwrap();
    assert!(after.starts_with(&raw_exclude), "existing non-utf8 bytes must be preserved");
    assert!(String::from_utf8_lossy(&after).contains(".jjdr-flow/"));

    // Oversized file directly written by AI must be rejected by export_flow_doc_to_project
    init_flow(&repo, &repo, "p1", "feat/big", "Big doc").unwrap();
    let huge = "x".repeat(MAX_FLOW_DOC_BYTES + 16);
    fs::write(repo.join(".jjdr-flow").join("01-plan.md"), huge).unwrap();
    assert!(export_flow_doc_to_project(&repo, "01-plan.md", "feat/big").is_err());
}

#[test]
fn append_pr_log_survives_single_line_over_1mib_and_oversized_existing_log() {
    let tmp = TempGuard::new("oversize-pr-log");
    let wt = tmp.0.join("wt");
    fs::create_dir_all(&wt).unwrap();
    init_flow(&wt, &wt, "p1", "feat/huge-log", "Huge log test").unwrap();

    // 1. Existing log > 2 MiB: must read bounded tail without loading entire file and keep latest entry
    let huge_existing = "이전 로그 라인입니다.\n".repeat(120_000);
    assert!(huge_existing.len() > MAX_FLOW_DOC_BYTES * 2);
    fs::write(wt.join(".jjdr-flow").join("04-pr-log.md"), &huge_existing).unwrap();
    append_pr_log(&wt, "tail-check-ok").expect("bounded tail append must succeed");
    let after_tail = fs::read_to_string(wt.join(".jjdr-flow").join("04-pr-log.md")).unwrap();
    assert!(after_tail.len() <= MAX_FLOW_DOC_BYTES);
    assert!(after_tail.contains("tail-check-ok"));

    // 2. Single line > 1 MiB with no internal newlines: must NOT collapse entire log to "\n"
    let single_huge_entry = "가".repeat(MAX_FLOW_DOC_BYTES / 2); // ~1.5 MiB single UTF-8 line
    append_pr_log(&wt, &single_huge_entry).expect("single huge line append must succeed");
    let after_huge = fs::read_to_string(wt.join(".jjdr-flow").join("04-pr-log.md")).unwrap();
    assert!(after_huge.len() <= MAX_FLOW_DOC_BYTES);
    assert!(
        after_huge.trim().len() > 1024,
        "log must not evaporate into whitespace, got len={}",
        after_huge.trim().len()
    );
}

#[test]
fn review_tracker_tracks_rounds_dedupes_ids_and_caps_fifo_at_50() {
    let mut tracker = FlowReviewTracker::default();
    assert!(tracker.record_event(
        "req-1".into(),
        FlowReviewEventKind::Requested,
        vec!["@alice".into(), "ALICE".into(), "bob".into()],
        "Initial review".into(),
        1000
    ));
    assert_eq!(tracker.current_round, 1);
    assert_eq!(tracker.request_count, 1);
    assert_eq!(tracker.events[0].reviewers, vec!["alice", "bob"]);

    // Duplicate event id is idempotently ignored
    assert!(!tracker.record_event(
        "req-1".into(),
        FlowReviewEventKind::Requested,
        vec!["alice".into()],
        "Duplicate".into(),
        1500
    ));
    assert_eq!(tracker.request_count, 1);

    assert!(tracker.record_event(
        "fb-1".into(),
        FlowReviewEventKind::FeedbackReceived,
        vec!["alice".into()],
        "1 comment".into(),
        2000
    ));
    assert!(tracker.record_event(
        "fix-1".into(),
        FlowReviewEventKind::FixDispatched,
        vec!["alice".into()],
        "Applied fix".into(),
        3000
    ));
    assert!(tracker.record_event(
        "req-2".into(),
        FlowReviewEventKind::Requested,
        vec!["alice".into()],
        "Re-request".into(),
        4000
    ));
    assert_eq!(tracker.current_round, 2);
    assert_eq!(tracker.request_count, 2);
    assert_eq!(tracker.feedback_count, 1);
    assert_eq!(tracker.fix_count, 1);
    assert_eq!(tracker.last_requested_ts_ms(), 4000);

    // FIFO cap at MAX_FLOW_REVIEW_EVENTS (50)
    for i in 0..(MAX_FLOW_REVIEW_EVENTS + 10) {
        tracker.record_event(
            format!("extra-{}", i),
            FlowReviewEventKind::FeedbackReceived,
            vec!["bob".into()],
            format!("fb {}", i),
            5000 + i as u64,
        );
    }
    assert_eq!(tracker.events.len(), MAX_FLOW_REVIEW_EVENTS);
    assert_eq!(
        tracker.events.last().unwrap().id,
        format!("extra-{}", MAX_FLOW_REVIEW_EVENTS + 9)
    );
}

#[test]
fn cleanup_pr_bundle_exports_to_main_repo_with_readme_and_removes_flow_dir() {
    let tmp = TempGuard::new("cleanup-bundle");
    let repo = tmp.0.join("main-repo");
    let wt = tmp.0.join("wt-feat");
    fs::create_dir_all(&repo).unwrap();
    fs::create_dir_all(&wt).unwrap();

    let mut state = init_flow(&wt, &repo, "p1", "feat/cleanup-test", "Finish PR cleanly").unwrap();
    state.pr_number = Some(77);
    state.pr_url = Some("https://github.com/o/r/pull/77".into());
    state.review_tracker.record_event(
        "req-1".into(),
        FlowReviewEventKind::Requested,
        vec!["alice".into()],
        "R1 request".into(),
        2000,
    );

    save_flow_doc(&wt, "01-plan.md", "# Plan\nShip it").unwrap();
    save_flow_doc(&wt, "04-pr-log.md", "# Review Log\nRound 1").unwrap();
    save_flow_doc(&wt, FLOW_PROMPT_FILE, "secret internal prompt").unwrap();

    // Traversal characters in folder name get sanitized into a single safe segment, and prompt-latest.md is ignored
    let res = export_pr_bundle_to_project(
        &repo,
        &wt,
        &state,
        "../PR-77_feat-cleanup",
        &[
            "01-plan.md".into(),
            "04-pr-log.md".into(),
            FLOW_PROMPT_FILE.into(),
            "../evil.md".into(),
        ],
        true,
        5000,
    )
    .expect("pr bundle export succeeds");

    let target = PathBuf::from(&res.target_dir);
    assert!(target.starts_with(repo.join("docs").join("pr-archive")));
    assert_eq!(res.exported_files, vec!["01-plan.md", "04-pr-log.md"]);
    assert!(res.readme_created);
    assert!(!target.join(FLOW_PROMPT_FILE).exists());

    let readme = fs::read_to_string(target.join("README.md")).unwrap();
    assert!(readme.contains("PR #77"));
    assert!(readme.contains("Finish PR cleanly"));
    assert!(readme.contains("01-plan.md"));
    assert!(readme.contains("@alice"));

    // remove_flow_dir_if_exists removes .jjdr-flow cleanly while leaving worktree intact
    assert!(remove_flow_dir_if_exists(&wt).unwrap());
    assert!(!wt.join(".jjdr-flow").exists());
    assert!(wt.exists());
    assert!(!remove_flow_dir_if_exists(&wt).unwrap());
}
