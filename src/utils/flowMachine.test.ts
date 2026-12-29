import { describe, expect, it } from "vitest";
import type { FlowStageId, FlowState } from "../types/flow";
import {
  buildFlowDocAbsPath,
  detectSelfReviewNeedsFix,
  resolveFlowChipSummary,
  resolveFlowGateActions,
  resolveFlowWorkingFallbackText,
  suggestBranchNameFromGoal,
} from "./flowMachine";

function mkFlow(overrides: Partial<FlowState> = {}): FlowState {
  const stages: FlowState["stages"] = {
    plan: { status: "active", doc_file: "01-plan.md", doc_revision: 0 },
    build: { status: "pending", doc_file: null, doc_revision: 0 },
    self_review: { status: "pending", doc_file: "02-self-review.md", doc_revision: 0 },
    pr: { status: "pending", doc_file: "03-pr-draft.md", doc_revision: 0 },
    code_review: { status: "pending", doc_file: "04-pr-log.md", doc_revision: 0 },
    cleanup: { status: "pending", doc_file: "05-summary.md", doc_revision: 0 },
  };
  return {
    version: 1,
    id: "flow-1",
    project_id: "p1",
    branch: "feat/oauth",
    goal: "Add OAuth refresh",
    current_stage: "plan",
    stages,
    waiting_for_answer: false,
    created_ms: 1000,
    updated_ms: 1000,
    ...overrides,
  };
}

describe("flowMachine", () => {
  it("distinguishes pending goal, waiting_for_answer vs awaiting_approval in chip summary", () => {
    const emptyGoal = mkFlow({
      goal: "",
      stages: {
        ...mkFlow().stages,
        plan: { status: "pending", doc_file: "01-plan.md", doc_revision: 0 },
      },
    });
    expect(resolveFlowChipSummary(emptyGoal).label).toBe("계획 시작");
    expect(resolveFlowChipSummary(emptyGoal).needsApproval).toBe(true);

    const asking = mkFlow({ waiting_for_answer: true });
    expect(resolveFlowChipSummary(asking).label).toBe("계획 확인 필요");
    expect(resolveFlowChipSummary(asking).shortLabel).toBe("계획 확인");
    expect(resolveFlowChipSummary(asking).needsApproval).toBe(false);

    // While AI is actively running, stale waiting_for_answer must NEVER override running status
    const runningWithStaleWaiting = resolveFlowChipSummary(asking, {
      isAiRunning: true,
    });
    expect(runningWithStaleWaiting.label).toBe("계획 중");
    expect(runningWithStaleWaiting.shortLabel).toBe("계획 중");
    expect(runningWithStaleWaiting.tone).toBe("run");

    const cleanupWithStaleWaiting = mkFlow({
      current_stage: "cleanup",
      waiting_for_answer: true,
      stages: {
        ...mkFlow().stages,
        cleanup: { status: "active", doc_file: "05-summary.md", doc_revision: 0 },
      },
    });
    expect(resolveFlowChipSummary(cleanupWithStaleWaiting).label).toBe("정리 중");

    const cleanupReady = mkFlow({
      current_stage: "cleanup",
      stages: {
        ...mkFlow().stages,
        cleanup: { status: "awaiting_approval", doc_file: "05-summary.md", doc_revision: 0 },
      },
    });
    expect(resolveFlowChipSummary(cleanupReady).label).toBe("정리 대기");
    expect(resolveFlowChipSummary(cleanupReady).needsApproval).toBe(true);

    const ready = mkFlow({
      stages: {
        ...mkFlow().stages,
        plan: { status: "awaiting_approval", doc_file: "01-plan.md", doc_revision: 1 },
      },
    });
    expect(resolveFlowChipSummary(ready).label).toBe("계획 결재");
    expect(resolveFlowChipSummary(ready).needsApproval).toBe(true);

    const creatingPr = mkFlow({
      current_stage: "pr",
      stages: {
        ...mkFlow().stages,
        pr: { status: "active", doc_file: "03-pr-draft.md", doc_revision: 0, note: "creating_pr" },
      },
    });
    expect(resolveFlowChipSummary(creatingPr).label).toBe("PR 생성 중");

    const draftingPr = mkFlow({
      current_stage: "pr",
      stages: {
        ...mkFlow().stages,
        pr: { status: "active", doc_file: "03-pr-draft.md", doc_revision: 0, note: "drafting_pr" },
      },
    });
    expect(resolveFlowChipSummary(draftingPr).label).toBe("PR 초안 중");

    const activeCodeReview = mkFlow({
      current_stage: "code_review",
      pr_number: 7,
      review_tracker: {
        current_round: 2,
        request_count: 2,
        feedback_count: 1,
        fix_count: 1,
        events: [],
      },
      stages: {
        ...mkFlow().stages,
        pr: { status: "done", doc_file: "03-pr-draft.md", doc_revision: 0 },
        code_review: { status: "active", doc_file: "04-pr-log.md", doc_revision: 0 },
      },
    });
    expect(resolveFlowChipSummary(activeCodeReview).label).toBe("PR #7 · R2");
  });

  it("hides local verify button for ci_only projects and exposes 1-click skip to PR at build stage", () => {
    const buildFlow = mkFlow({
      current_stage: "build",
      stages: {
        ...mkFlow().stages,
        plan: { status: "done", doc_file: "01-plan.md", doc_revision: 1 },
        build: { status: "awaiting_approval", doc_file: null, doc_revision: 0 },
      },
    });

    const ciActions = resolveFlowGateActions(buildFlow, {
      buildPolicy: "ci_only",
      verifyCommand: "make all",
    });
    expect(ciActions.isCiOnly).toBe(true);
    expect(ciActions.showLocalVerify).toBe(false);
    expect(ciActions.primary?.id).toBe("start_self_review");
    expect(ciActions.skip?.targetStage).toBe("pr");
    expect(ciActions.skip?.promptKind).toBe("pr_create");

    const localActions = resolveFlowGateActions(buildFlow, {
      buildPolicy: "local",
      verifyCommand: "npm test",
    });
    expect(localActions.isCiOnly).toBe(false);
    expect(localActions.showLocalVerify).toBe(true);
  });

  it("detects Self-Review verdict accurately and switches primary CTA", () => {
    expect(detectSelfReviewNeedsFix("## Verdict: NEEDS_FIX\n- Bug")).toBe(true);
    expect(detectSelfReviewNeedsFix("## Verdict: CLEAN\n- Critical checks passed")).toBe(false);
    expect(detectSelfReviewNeedsFix(null)).toBe(false);

    const reviewFlow = mkFlow({
      current_stage: "self_review" as FlowStageId,
      stages: {
        ...mkFlow().stages,
        self_review: { status: "awaiting_approval", doc_file: "02-self-review.md", doc_revision: 1 },
      },
    });
    const needsFixActions = resolveFlowGateActions(reviewFlow, { selfReviewNeedsFix: true });
    expect(needsFixActions.primary?.id).toBe("apply_self_review_fixes");
    expect(needsFixActions.secondaryDirectPr?.promptKind).toBe("pr_create");

    const cleanActions = resolveFlowGateActions(reviewFlow, { selfReviewNeedsFix: false });
    expect(cleanActions.primary?.id).toBe("create_pr");
    expect(cleanActions.primary?.targetStage).toBe("pr");
    expect(cleanActions.primary?.promptKind).toBe("pr_create");
    expect(cleanActions.secondaryPrDraft?.id).toBe("prepare_pr_draft");
    expect(cleanActions.secondaryPrDraft?.targetStage).toBe("pr");

    const prDraftFlow = mkFlow({
      current_stage: "pr" as FlowStageId,
      stages: {
        ...mkFlow().stages,
        pr: { status: "awaiting_approval", doc_file: "03-pr-draft.md", doc_revision: 1 },
      },
    });
    const prCreateActions = resolveFlowGateActions(prDraftFlow, { prDraftExists: true });
    expect(prCreateActions.primary?.id).toBe("create_pr");
    expect(prCreateActions.primary?.targetStage).toBeUndefined();
    expect(prCreateActions.primary?.markCurrent).toBeUndefined();
    expect(prCreateActions.secondaryPrDraft).toBeNull();

    const prNoDraftActions = resolveFlowGateActions(prDraftFlow, { prDraftExists: false });
    expect(prNoDraftActions.primary?.id).toBe("create_pr");
    expect(prNoDraftActions.secondaryPrDraft?.id).toBe("prepare_pr_draft");

    const prCreatedFlow = mkFlow({
      current_stage: "pr" as FlowStageId,
      pr_number: 1,
      stages: {
        ...mkFlow().stages,
        pr: { status: "active", doc_file: "03-pr-draft.md", doc_revision: 0 },
      },
    });
    const prAdvanceActions = resolveFlowGateActions(prCreatedFlow);
    expect(prAdvanceActions.primary?.id).toBe("advance_to_code_review");
    expect(prAdvanceActions.primary?.targetStage).toBe("code_review");

    const codeReviewFlow = mkFlow({
      current_stage: "code_review" as FlowStageId,
      pr_number: 1,
      stages: {
        ...mkFlow().stages,
        pr: { status: "done", doc_file: "03-pr-draft.md", doc_revision: 0 },
        code_review: { status: "active", doc_file: "04-pr-log.md", doc_revision: 0 },
      },
    });
    const crWaitingActions = resolveFlowGateActions(codeReviewFlow, { hasPrFeedback: false });
    expect(crWaitingActions.primary?.id).toBe("complete_code_review");
    expect(crWaitingActions.primary?.targetStage).toBe("cleanup");
    expect(crWaitingActions.primary?.label).toContain("정리");

    const crFeedbackActions = resolveFlowGateActions(codeReviewFlow, { hasPrFeedback: true });
    expect(crFeedbackActions.primary?.id).toBe("complete_code_review");
    expect(crFeedbackActions.primary?.label).toContain("리뷰 반영 완료");
  });

  it("suggests clean branch slugs from goals and joins worktree paths safely", () => {
    expect(suggestBranchNameFromGoal("Fix OAuth token refresh crash")).toBe(
      "fix/fix-oauth-token-refresh-crash"
    );
    expect(suggestBranchNameFromGoal("Refactor cache layer")).toBe(
      "refactor/refactor-cache-layer"
    );
    expect(buildFlowDocAbsPath("K:\\repo\\wt\\", "01-plan.md")).toBe(
      "K:\\repo\\wt\\.jjdr-flow\\01-plan.md"
    );
    const fallbackSlug = suggestBranchNameFromGoal("-- -- !!!");
    expect(fallbackSlug).toMatch(/^feat\/item-\d{4}$/);
    expect(fallbackSlug).not.toContain("--");
  });

  it("handles latest Self-Review verdict, negated critical lines, and case-insensitive ci_only policy", () => {
    expect(
      detectSelfReviewNeedsFix(
        "## Verdict: NEEDS_FIX\n- Old bug\n\n## Fixes Applied\n- Fixed\n\n## Verdict: CLEAN"
      )
    ).toBe(false);
    expect(
      detectSelfReviewNeedsFix("**Verdict: NEEDS_FIX**\n- Still broken")
    ).toBe(true);
    expect(
      detectSelfReviewNeedsFix("## Summary\n- No critical issues found\n- Critical: none")
    ).toBe(false);
    expect(
      detectSelfReviewNeedsFix("## Findings\n- Critical bug in auth middleware")
    ).toBe(true);

    const buildFlow = mkFlow({
      current_stage: "build",
      stages: {
        ...mkFlow().stages,
        build: { status: "awaiting_approval", doc_file: null, doc_revision: 0 },
      },
    });
    const ciTrimmed = resolveFlowGateActions(buildFlow, {
      buildPolicy: " CI_ONLY ",
      verifyCommand: "npm test",
    });
    expect(ciTrimmed.isCiOnly).toBe(true);
    expect(ciTrimmed.showLocalVerify).toBe(false);
  });

  it("prioritizes live AI running over stale awaiting_approval, warns on interrupted sessions, omits duplicate PR prefix, and appends goal to tooltip", () => {
    const staleBuild = mkFlow({
      current_stage: "build",
      goal: "Implement OAuth token refresh",
      stages: {
        ...mkFlow().stages,
        plan: { status: "done", doc_file: "01-plan.md", doc_revision: 1 },
        build: { status: "awaiting_approval", doc_file: null, doc_revision: 0 },
      },
    });
    const runningBuild = resolveFlowChipSummary(staleBuild, {
      isAiRunning: true,
      hasLiveAiSession: true,
    });
    expect(runningBuild.label).toBe("구현 중");
    expect(runningBuild.shortLabel).toBe("구현 중");
    expect(runningBuild.tone).toBe("run");
    expect(runningBuild.needsApproval).toBe(false);
    expect(runningBuild.tooltip).toContain("Implement OAuth token refresh");

    // Idle stale awaiting_approval still shows "구현 완료"
    const doneBuild = resolveFlowChipSummary(staleBuild, {
      isAiRunning: false,
      hasLiveAiSession: true,
    });
    expect(doneBuild.label).toBe("구현 완료");
    expect(doneBuild.needsApproval).toBe(true);

    // Interrupted active build (dead AI session) shows amber "구현 중단"
    const interruptedBuild = mkFlow({
      current_stage: "build",
      stages: {
        ...mkFlow().stages,
        build: { status: "active", doc_file: null, doc_revision: 0 },
      },
    });
    const interruptedChip = resolveFlowChipSummary(interruptedBuild, {
      isAiRunning: false,
      hasLiveAiSession: false,
    });
    expect(interruptedChip.label).toBe("구현 중단");
    expect(interruptedChip.shortLabel).toBe("구현 중단");
    expect(interruptedChip.tone).toBe("warn");
    expect(interruptedChip.needsApproval).toBe(false);

    // Long-lived stages (code_review, cleanup) must NOT show interrupted warning when no AI session is open
    const idleCodeReview = mkFlow({
      current_stage: "code_review",
      pr_number: 55,
      review_tracker: {
        current_round: 2,
        request_count: 2,
        feedback_count: 1,
        fix_count: 1,
        events: [],
      },
      stages: {
        ...mkFlow().stages,
        code_review: { status: "active", doc_file: "04-pr-log.md", doc_revision: 0 },
      },
    });
    const omittedPrReview = resolveFlowChipSummary(idleCodeReview, {
      isAiRunning: false,
      hasLiveAiSession: false,
      omitPrPrefix: true,
    });
    expect(omittedPrReview.label).toBe("코드리뷰 · R2");
    expect(omittedPrReview.shortLabel).toBe("리뷰 · R2");
    expect(omittedPrReview.tone).toBe("muted");

    const prCreated = mkFlow({
      current_stage: "pr",
      pr_number: 55,
      stages: {
        ...mkFlow().stages,
        pr: { status: "done", doc_file: "03-pr-draft.md", doc_revision: 0 },
      },
    });
    expect(
      resolveFlowChipSummary(prCreated, { omitPrPrefix: true }).label
    ).toBe("PR 완료");
    expect(
      resolveFlowChipSummary(prCreated, { isAiRunning: true, omitPrPrefix: true })
        .label
    ).toBe("PR 마무리 중");
    expect(
      resolveFlowChipSummary(prCreated, { isAiRunning: true, omitPrPrefix: true })
        .shortLabel
    ).toBe("PR 마무리 중");
  });

  it("exposes clear live working labels, shortLabels, and stage fallback text across all 6 stages and custom stages", () => {
    const planInit = mkFlow({ current_stage: "plan" });
    expect(resolveFlowChipSummary(planInit, { isAiRunning: true })).toMatchObject({
      label: "계획 중",
      shortLabel: "계획 중",
      tone: "run",
    });
    expect(resolveFlowWorkingFallbackText(planInit)).toBe(
      "01-plan.md 계획서 작성 중..."
    );

    const planRevise = mkFlow({
      current_stage: "plan",
      stages: {
        ...mkFlow().stages,
        plan: { status: "active", doc_file: "01-plan.md", doc_revision: 2 },
      },
    });
    expect(resolveFlowChipSummary(planRevise, { isAiRunning: true })).toMatchObject({
      label: "계획 수정 중",
      shortLabel: "계획 수정 중",
      tone: "run",
    });
    expect(resolveFlowWorkingFallbackText(planRevise)).toBe(
      "01-plan.md 계획서 수정 반영 중..."
    );

    const buildFlow = mkFlow({ current_stage: "build" });
    expect(resolveFlowChipSummary(buildFlow, { isAiRunning: true })).toMatchObject({
      label: "구현 중",
      shortLabel: "구현 중",
      tone: "run",
    });
    expect(resolveFlowWorkingFallbackText(buildFlow)).toBe(
      "승인된 계획에 따라 코드 구현 중..."
    );

    const selfRev = mkFlow({ current_stage: "self_review" });
    expect(resolveFlowChipSummary(selfRev, { isAiRunning: true })).toMatchObject({
      label: "자체리뷰 중",
      shortLabel: "자체리뷰 중",
      tone: "run",
    });
    const selfRevFix = mkFlow({
      current_stage: "self_review",
      stages: {
        ...mkFlow().stages,
        self_review: { status: "active", doc_file: "02-self-review.md", doc_revision: 1 },
      },
    });
    expect(resolveFlowChipSummary(selfRevFix, { isAiRunning: true })).toMatchObject({
      label: "자체리뷰 수정 중",
      shortLabel: "리뷰 수정 중",
      tone: "run",
    });
    expect(resolveFlowWorkingFallbackText(selfRevFix)).toBe(
      "자체 리뷰 지적사항 반영 중..."
    );

    const prDraft = mkFlow({
      current_stage: "pr",
      stages: {
        ...mkFlow().stages,
        pr: {
          status: "active",
          doc_file: "03-pr-draft.md",
          doc_revision: 0,
          note: "drafting_pr",
        },
      },
    });
    expect(resolveFlowChipSummary(prDraft, { isAiRunning: true })).toMatchObject({
      label: "PR 초안 중",
      shortLabel: "PR 초안 중",
      tone: "run",
    });
    expect(resolveFlowWorkingFallbackText(prDraft)).toBe(
      "03-pr-draft.md PR 본문 작성 중..."
    );

    const crBase = mkFlow({
      current_stage: "code_review",
      pr_number: 77,
      review_tracker: {
        current_round: 1,
        request_count: 1,
        feedback_count: 0,
        fix_count: 0,
        events: [],
      },
      stages: {
        ...mkFlow().stages,
        code_review: { status: "active", doc_file: "04-pr-log.md", doc_revision: 0 },
      },
    });
    expect(
      resolveFlowChipSummary(crBase, { isAiRunning: true, omitPrPrefix: true })
    ).toMatchObject({
      label: "리뷰 작업 중 · R1",
      shortLabel: "작업 중 · R1",
      tone: "run",
    });
    expect(
      resolveFlowChipSummary(crBase, {
        isAiRunning: true,
        omitPrPrefix: true,
        hasReviewFeedback: true,
      })
    ).toMatchObject({
      label: "리뷰 수정 중 · R1",
      shortLabel: "수정 중 · R1",
      tone: "run",
    });
    expect(
      resolveFlowWorkingFallbackText(crBase, { hasReviewFeedback: true })
    ).toBe("PR #77 리뷰 지적사항 수정 중...");

    const cleanupFlow = mkFlow({ current_stage: "cleanup" });
    expect(resolveFlowChipSummary(cleanupFlow, { isAiRunning: true })).toMatchObject({
      label: "정리 작업 중",
      shortLabel: "정리 작업 중",
      tone: "run",
    });
    expect(resolveFlowWorkingFallbackText(cleanupFlow)).toBe(
      "05-summary.md 회고 요약 · 정리 작업 중..."
    );

    const customStageFlow = mkFlow({
      current_stage: "c_qa",
      custom_stages: [
        {
          id: "c_qa",
          label: "QA 검증",
          short_label: "QA",
          mode: "doc_gate",
          doc_file: "c-qa.md",
          allow_code_edits: false,
          skip_in_hotfix: false,
        },
      ],
      stages: {
        ...mkFlow().stages,
        c_qa: { status: "active", doc_file: "c-qa.md", doc_revision: 1 },
      },
    });
    expect(
      resolveFlowChipSummary(customStageFlow, { isAiRunning: true })
    ).toMatchObject({
      label: "QA 수정 중",
      shortLabel: "QA 수정 중",
      tone: "run",
    });
    expect(resolveFlowWorkingFallbackText(customStageFlow)).toBe(
      "QA 검증 단계 진행 중..."
    );
  });
});
