import { describe, expect, it } from "vitest";
import {
  AUTOPILOT_STAGE_HANDOFF_DELAY_MS,
  MAX_AUTOPILOT_SELF_REVIEW_FIXES,
  buildAutopilotSelfReviewNudgeKey,
  buildLiveAiAddressByWorktree,
  clearFlowAutopilotDispatchBarrier,
  formatAutopilotPauseBanner,
  getAutopilotManualResumeSeq,
  isFlowAutopilotDispatchBarrierActive,
  isFlowAutopilotWatchable,
  markAutopilotManualResume,
  markFlowAutopilotDispatchBarrier,
  resolveAutopilotStageStep,
  selectAutopilotFavoriteReviewers,
  shouldPauseAutopilotOnAppRestart,
} from "../flowAutopilot";
import type { TerminalInfo } from "../../types/domain";
import type { FlowState } from "../../types/flow";

function makeFlow(overrides: Partial<FlowState> = {}): FlowState {
  return {
    version: 1,
    id: "flow-1",
    project_id: "p1",
    branch: "feat/autopilot",
    goal: "Implement autopilot",
    preset: "full",
    current_stage: "plan",
    waiting_for_answer: false,
    created_ms: 1_000,
    updated_ms: 1_000,
    autopilot: {
      enabled: true,
      status: "running",
      auto_resumable: false,
      self_review_fix_attempts: 0,
    },
    stages: {
      plan: { status: "awaiting_approval", doc_file: "01-plan.md", doc_revision: 1 },
      build: { status: "pending", doc_revision: 0 },
      self_review: { status: "pending", doc_file: "02-self-review.md", doc_revision: 0 },
      pr: { status: "pending", doc_file: "03-pr-draft.md", doc_revision: 0 },
      code_review: { status: "pending", doc_file: "04-pr-log.md", doc_revision: 0 },
      cleanup: { status: "pending", doc_file: "05-summary.md", doc_revision: 0 },
    },
    ...overrides,
  };
}

describe("flowAutopilot pure engine", () => {
  it("uses 5-second handoff delay and manages bounded dispatch barriers", () => {
    expect(AUTOPILOT_STAGE_HANDOFF_DELAY_MS).toBe(5_000);
    markFlowAutopilotDispatchBarrier("k:/wt-1", 8_000, 10_000);
    expect(isFlowAutopilotDispatchBarrierActive("k:/wt-1", 15_000)).toBe(true);
    expect(isFlowAutopilotDispatchBarrierActive("k:/wt-1", 18_001)).toBe(false);
    markFlowAutopilotDispatchBarrier("k:/wt-2", 8_000, 10_000);
    clearFlowAutopilotDispatchBarrier("k:/wt-2");
    expect(isFlowAutopilotDispatchBarrierActive("k:/wt-2", 10_500)).toBe(false);
  });

  it("assigns top 2 favorite reviewers as 1st=high, 2nd=medium and preserves backups", () => {
    const picked = selectAutopilotFavoriteReviewers({
      favoriteHandles: ["@MeUser", "alice", "bob", "charlie", "alice"],
      myGithubId: "meuser",
      prAuthorId: "author1",
    });
    expect(picked.reviewerIds).toEqual(["alice", "bob"]);
    expect(picked.reviewerTiers).toEqual({ alice: "high", bob: "medium" });
    expect(picked.backupHandles).toEqual(["charlie"]);
    expect(picked.shortageNote).toBeNull();
  });

  it("handles 1 favorite reviewer with high tier + shortage note, and 0 favorites cleanly", () => {
    const one = selectAutopilotFavoriteReviewers({
      favoriteHandles: ["alice", "meuser"],
      myGithubId: "meuser",
    });
    expect(one.reviewerIds).toEqual(["alice"]);
    expect(one.reviewerTiers).toEqual({ alice: "high" });
    expect(one.shortageNote).toContain("@alice");

    const zero = selectAutopilotFavoriteReviewers({
      favoriteHandles: ["meuser"],
      myGithubId: "meuser",
    });
    expect(zero.reviewerIds).toEqual([]);
    expect(zero.reviewerTiers).toEqual({});
  });

  it("advances Plan -> Build -> Self-Review -> Fix (max 2) -> PR -> Code Review -> Complete", () => {
    const common = {
      hasLiveAiSession: true,
      isAiRunning: false,
      isEditingDoc: false,
      assignmentsCount: 0,
      teamEnabled: true,
      trackOutgoing: true,
    };

    // 1. Plan awaiting_approval -> Build
    const s1 = resolveAutopilotStageStep({ ...common, flow: makeFlow() });
    expect(s1).toMatchObject({
      type: "dispatch_stage",
      kind: "build",
      targetStage: "build",
    });

    // 2. Build awaiting_approval -> Self-Review
    const buildFlow = makeFlow({
      current_stage: "build",
      stages: {
        ...makeFlow().stages,
        plan: { status: "done", doc_file: "01-plan.md", doc_revision: 1 },
        build: { status: "awaiting_approval", doc_revision: 0 },
      },
    });
    expect(resolveAutopilotStageStep({ ...common, flow: buildFlow })).toMatchObject({
      type: "dispatch_stage",
      kind: "self_review",
      targetStage: "self_review",
    });

    // 3. Self-Review NEEDS_FIX (attempt 0 -> fix, attempt 2 -> pause)
    const reviewFlow = makeFlow({
      current_stage: "self_review",
      stages: {
        ...makeFlow().stages,
        self_review: { status: "awaiting_approval", doc_file: "02-self-review.md", doc_revision: 1 },
      },
    });
    expect(
      resolveAutopilotStageStep({ ...common, flow: reviewFlow, selfReviewNeedsFix: true })
    ).toMatchObject({ type: "dispatch_self_review_fix" });

    const maxFixFlow = makeFlow({
      ...reviewFlow,
      autopilot: {
        enabled: true,
        status: "running",
        auto_resumable: false,
        self_review_fix_attempts: MAX_AUTOPILOT_SELF_REVIEW_FIXES,
      },
    });
    expect(
      resolveAutopilotStageStep({ ...common, flow: maxFixFlow, selfReviewNeedsFix: true })
    ).toMatchObject({
      type: "pause",
      reason: "self_review_max_fixes",
      autoResumable: false,
    });

    // 4. Self-Review CLEAN -> PR Create
    expect(
      resolveAutopilotStageStep({ ...common, flow: reviewFlow, selfReviewNeedsFix: false })
    ).toMatchObject({
      type: "dispatch_stage",
      kind: "pr_create",
      targetStage: "pr",
    });

    // 5. PR creating_pr idle -> detect_pr
    const prCreatingFlow = makeFlow({
      current_stage: "pr",
      stages: {
        ...makeFlow().stages,
        pr: { status: "active", note: "creating_pr", doc_revision: 0 },
      },
    });
    expect(resolveAutopilotStageStep({ ...common, flow: prCreatingFlow })).toEqual({
      type: "detect_pr",
    });

    // 6. Code Review with PR #99 -> request_favorite_reviewers
    const codeReviewFlow = makeFlow({
      current_stage: "code_review",
      pr_number: 99,
      pr_url: "https://github.com/org/repo/pull/99",
      stages: {
        ...makeFlow().stages,
        pr: { status: "done", doc_revision: 0 },
        code_review: { status: "active", doc_revision: 0 },
      },
    });
    expect(resolveAutopilotStageStep({ ...common, flow: codeReviewFlow })).toEqual({
      type: "request_favorite_reviewers",
    });

    // 7. Code Review already requested -> complete (idempotent)
    expect(
      resolveAutopilotStageStep({
        ...common,
        flow: codeReviewFlow,
        assignmentsCount: 2,
      })
    ).toEqual({ type: "complete", prNumber: 99 });
  });

  it("supports custom stages before PR, right after PR (pending), and skips stages after code_review", () => {
    const common = {
      hasLiveAiSession: true,
      isAiRunning: false,
      isEditingDoc: false,
      assignmentsCount: 0,
      teamEnabled: true,
      trackOutgoing: true,
    };

    const customStages = [
      {
        id: "c_design",
        label: "Design Spec",
        mode: "doc_gate" as const,
        doc_file: "c-design.md",
        allow_code_edits: false,
        skip_in_hotfix: true,
      },
      {
        id: "c_post_pr",
        label: "Post PR Check",
        mode: "action_gate" as const,
        allow_code_edits: false,
        skip_in_hotfix: false,
      },
      {
        id: "c_post_review",
        label: "Release Note",
        mode: "doc_gate" as const,
        doc_file: "c-release.md",
        allow_code_edits: false,
        skip_in_hotfix: false,
      },
    ];
    const pipeline = [
      "plan",
      "c_design",
      "build",
      "self_review",
      "pr",
      "c_post_pr",
      "code_review",
      "c_post_review",
      "cleanup",
    ];

    // Plan -> c_design
    const f1 = makeFlow({
      pipeline,
      custom_stages: customStages,
      current_stage: "plan",
      stages: {
        ...makeFlow().stages,
        c_design: { status: "pending", doc_file: "c-design.md", doc_revision: 0 },
        c_post_pr: { status: "pending", doc_revision: 0 },
        c_post_review: { status: "pending", doc_file: "c-release.md", doc_revision: 0 },
      },
    });
    expect(resolveAutopilotStageStep({ ...common, flow: f1 })).toMatchObject({
      type: "dispatch_stage",
      kind: "custom_stage",
      targetStage: "c_design",
    });

    // Post-PR custom stage starts automatically when pending
    const f2 = makeFlow({
      ...f1,
      pr_number: 55,
      pr_url: "https://github.com/org/repo/pull/55",
      current_stage: "c_post_pr",
    });
    expect(resolveAutopilotStageStep({ ...common, flow: f2 })).toMatchObject({
      type: "dispatch_stage",
      kind: "custom_stage",
      targetStage: "c_post_pr",
    });

    // Post-PR custom stage done -> transition_stage to code_review
    const f3 = makeFlow({
      ...f2,
      stages: {
        ...f2.stages,
        c_post_pr: { status: "awaiting_approval", doc_revision: 0 },
      },
    });
    expect(resolveAutopilotStageStep({ ...common, flow: f3 })).toMatchObject({
      type: "transition_stage",
      targetStage: "code_review",
    });

    // Stage after code_review -> complete (out of autopilot scope), never fabricating review_requested_pr
    const f4WithoutReq = makeFlow({
      ...f3,
      current_stage: "c_post_review",
    });
    expect(resolveAutopilotStageStep({ ...common, flow: f4WithoutReq })).toEqual({
      type: "complete",
      prNumber: null,
    });
    const f4WithReq = makeFlow({
      ...f3,
      current_stage: "c_post_review",
      autopilot: {
        enabled: true,
        status: "running",
        auto_resumable: false,
        self_review_fix_attempts: 0,
        review_requested_pr: 55,
      },
    });
    expect(resolveAutopilotStageStep({ ...common, flow: f4WithReq })).toEqual({
      type: "complete",
      prNumber: 55,
    });
  });

  it("pauses on human waiting_for_answer / no_changes / team disabled / session interrupted", () => {
    const common = {
      hasLiveAiSession: true,
      isAiRunning: false,
      isEditingDoc: false,
      assignmentsCount: 0,
      teamEnabled: true,
      trackOutgoing: true,
    };

    const noChanges = makeFlow({
      current_stage: "build",
      waiting_for_answer: true,
      stages: {
        ...makeFlow().stages,
        build: { status: "active", note: "no_changes", doc_revision: 0 },
      },
    });
    expect(resolveAutopilotStageStep({ ...common, flow: noChanges })).toMatchObject({
      type: "pause",
      reason: "no_changes",
      autoResumable: true,
    });

    const interrupted = makeFlow({ current_stage: "build" });
    expect(
      resolveAutopilotStageStep({ ...common, flow: interrupted, hasLiveAiSession: false })
    ).toMatchObject({
      type: "pause",
      reason: "session_interrupted",
      autoResumable: false,
    });

    const teamOff = makeFlow({
      current_stage: "code_review",
      pr_number: 12,
      pr_url: "https://github.com/org/repo/pull/12",
      stages: { ...makeFlow().stages, code_review: { status: "active", doc_revision: 0 } },
    });
    expect(
      resolveAutopilotStageStep({ ...common, flow: teamOff, teamEnabled: false })
    ).toMatchObject({
      type: "pause",
      reason: "team_review_disabled",
      autoResumable: false,
    });
  });

  it("hardens watchable fast-path, stable self-review nudge keys, manual resume seq, pr->code_review transition, and app_restarted banner", () => {
    // 1. Watchable fast-path: only running or auto-resumable paused flows stay watched
    expect(isFlowAutopilotWatchable(makeFlow())).toBe(true);
    expect(
      isFlowAutopilotWatchable(
        makeFlow({
          autopilot: {
            enabled: true,
            status: "paused",
            auto_resumable: true,
            self_review_fix_attempts: 0,
          },
        })
      )
    ).toBe(true);
    expect(
      isFlowAutopilotWatchable(
        makeFlow({
          autopilot: {
            enabled: true,
            status: "paused",
            auto_resumable: false,
            self_review_fix_attempts: 0,
          },
        })
      )
    ).toBe(false);
    expect(
      isFlowAutopilotWatchable(
        makeFlow({
          autopilot: {
            enabled: true,
            status: "completed",
            auto_resumable: false,
            self_review_fix_attempts: 0,
          },
        })
      )
    ).toBe(false);

    // 2. Self-review nudge key stays invariant across SyncStageDoc started_ms mutations
    const srBefore = makeFlow({
      current_stage: "self_review",
      stages: {
        ...makeFlow().stages,
        self_review: {
          status: "active",
          started_ms: 10_000,
          doc_file: "02-self-review.md",
          doc_revision: 1,
        },
      },
      autopilot: {
        enabled: true,
        status: "running",
        auto_resumable: false,
        self_review_fix_attempts: 1,
      },
    });
    const srAfterSyncDoc = makeFlow({
      ...srBefore,
      stages: {
        ...srBefore.stages,
        self_review: { ...srBefore.stages.self_review, started_ms: 25_000 },
      },
    });
    expect(buildAutopilotSelfReviewNudgeKey(srBefore)).toBe(
      buildAutopilotSelfReviewNudgeKey(srAfterSyncDoc)
    );

    // 3. Manual resume sequence increments monotonically per worktree
    const s0 = getAutopilotManualResumeSeq("k:/wt-resume-test");
    const s1 = markAutopilotManualResume("k:/wt-resume-test");
    const s2 = markAutopilotManualResume("k:/wt-resume-test");
    expect(s1).toBeGreaterThan(s0);
    expect(s2).toBeGreaterThan(s1);
    expect(getAutopilotManualResumeSeq("k:/wt-resume-test")).toBe(s2);

    // 4. PR stage with pr_number already populated transitions directly to code_review (no wait deadlock)
    const prAlreadyCreated = makeFlow({
      current_stage: "pr",
      pr_number: 77,
      pr_url: "https://github.com/org/repo/pull/77",
      stages: {
        ...makeFlow().stages,
        pr: { status: "active", doc_revision: 0 },
      },
    });
    expect(
      resolveAutopilotStageStep({
        flow: prAlreadyCreated,
        hasLiveAiSession: true,
        isAiRunning: false,
        isEditingDoc: false,
        assignmentsCount: 0,
        teamEnabled: true,
        trackOutgoing: true,
      })
    ).toMatchObject({
      type: "transition_stage",
      targetStage: "code_review",
      markCurrent: "done",
    });

    // 5. app_restarted pause banner metadata
    const restartBanner = formatAutopilotPauseBanner("app_restarted");
    expect(restartBanner.title).toContain("앱 재시작");
  });

  it("pauses only pre-boot handoff flows on app restart and indexes live AI terminals in one O(T) pass", () => {
    const bootedAtMs = 50_000;
    const preBootAwaiting = makeFlow({ updated_ms: 40_000 });
    expect(shouldPauseAutopilotOnAppRestart(preBootAwaiting, false, bootedAtMs)).toBe(true);
    expect(shouldPauseAutopilotOnAppRestart(preBootAwaiting, true, bootedAtMs)).toBe(false);

    // Fresh flow created/updated after app boot must NOT be paused as app_restarted
    const postBootAwaiting = makeFlow({ updated_ms: 55_000 });
    expect(shouldPauseAutopilotOnAppRestart(postBootAwaiting, false, bootedAtMs)).toBe(false);

    // Pending plan (goal not entered) does not trigger app_restarted; pending build does
    const preBootPendingPlan = makeFlow({
      updated_ms: 40_000,
      current_stage: "plan",
      stages: {
        ...makeFlow().stages,
        plan: { status: "pending", doc_file: "01-plan.md", doc_revision: 0 },
      },
    });
    expect(shouldPauseAutopilotOnAppRestart(preBootPendingPlan, false, bootedAtMs)).toBe(false);
    const preBootPendingBuild = makeFlow({
      updated_ms: 40_000,
      current_stage: "build",
      stages: {
        ...makeFlow().stages,
        build: { status: "pending", doc_revision: 0 },
      },
    });
    expect(shouldPauseAutopilotOnAppRestart(preBootPendingBuild, false, bootedAtMs)).toBe(true);

    const mkTerm = (partial: Partial<TerminalInfo>): TerminalInfo => ({
      address: "t1",
      name: null,
      labels: {},
      argv: ["codex", "--no-daemon"],
      cwd: "K:\\repo\\wt-a",
      state: "live",
      created_ms: 1_000,
      screen: "exact",
      cols: 120,
      rows: 30,
      turn: 0,
      title: "",
      keep: true,
      ...partial,
    });
    const indexed = buildLiveAiAddressByWorktree({
      "t-shell": mkTerm({ address: "t-shell", argv: ["pwsh.exe"], created_ms: 100 }),
      "t-standalone": mkTerm({
        address: "t-standalone",
        labels: { "jjdr.role": "standalone_shell", "jjdr.worktree": "K:/repo/wt-a" },
        created_ms: 200,
      }),
      "t-dead": mkTerm({ address: "t-dead", state: "finished", created_ms: 300 }),
      "t-ai-new": mkTerm({ address: "t-ai-new", created_ms: 2_000 }),
      "t-ai-old": mkTerm({ address: "t-ai-old", created_ms: 1_000 }),
    });
    expect(indexed.get("k:/repo/wt-a")).toBe("t-ai-old");
    expect(indexed.size).toBe(1);
  });
});
