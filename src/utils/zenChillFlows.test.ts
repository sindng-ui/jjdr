import { describe, expect, it } from "vitest";
import type {
  EnrichedSession,
  ProjectConfig,
  ReviewRequestWithAssignments,
  WorktreeInfo,
} from "../types/domain";
import type { FlowState } from "../types/flow";
import { normalizePath } from "../workers/dashboardLogic";
import {
  buildChillOutgoingSummary,
  classifyChillWorkingSessions,
} from "./zenChillOverview";
import {
  buildZenChillFlowsModel,
  computeScenicDeckLayout,
  EMPTY_ZEN_CHILL_FLOWS_SUMMARY,
  filterNonFlowOutgoingSummary,
  filterNonFlowWorkingBuckets,
} from "./zenChillFlows";

function makeProject(id: string, name: string, repoPath: string): ProjectConfig {
  return {
    id,
    name,
    repo_path: repoPath,
    default_branch: "main",
    default_agent: "claude",
    bootstrap: { copy_files: [] },
    group: "All",
    color: "#38bdf8",
  };
}

function makeWorktree(
  path: string,
  branch: string,
  overrides: Partial<WorktreeInfo> = {}
): WorktreeInfo {
  return {
    path,
    branch,
    head: "abc1234",
    is_main: false,
    is_bare: false,
    is_detached: false,
    is_merged: false,
    dirty_count: 0,
    added_lines: 0,
    deleted_lines: 0,
    changed_files: [],
    overlap_files: [],
    ...overrides,
  };
}

function makeFlow(
  id: string,
  projectId: string,
  branch: string,
  overrides: Partial<FlowState> = {}
): FlowState {
  return {
    version: 1,
    id,
    project_id: projectId,
    branch,
    goal: `Goal for ${branch}`,
    current_stage: "plan",
    stages: {
      plan: { status: "pending", doc_file: "01-plan.md", doc_revision: 0 },
      build: { status: "pending", doc_file: null, doc_revision: 0 },
      self_review: { status: "pending", doc_file: "02-self-review.md", doc_revision: 0 },
      pr: { status: "pending", doc_file: "03-pr-draft.md", doc_revision: 0 },
      code_review: { status: "pending", doc_file: "04-pr-log.md", doc_revision: 0 },
      cleanup: { status: "pending", doc_file: "05-summary.md", doc_revision: 0 },
    },
    waiting_for_answer: false,
    created_ms: 1000,
    updated_ms: 2000,
    ...overrides,
  };
}

function makeSession(overrides: {
  address: string;
  projectId: string;
  projectName: string;
  worktreePath: string;
  branch: string;
}): EnrichedSession {
  return {
    address: overrides.address,
    projectId: overrides.projectId,
    projectName: overrides.projectName,
    projectColor: "#38bdf8",
    projectGroup: "All",
    worktreePath: overrides.worktreePath,
    worktree: null,
    branch: overrides.branch,
    agentLabel: "Claude",
    bucket: "running",
    priorityScore: 20,
    isStuck: false,
    stuckMinutes: 0,
    unackedDone: false,
    queuedCount: 0,
    elapsedMs: 120_000,
    previewLines: ["Editing file..."],
    liveDigest: "Editing auth.ts",
    liveDigestStage: "editing",
    terminal: {
      address: overrides.address,
      cwd: overrides.worktreePath,
      argv: ["claude"],
      state: "live",
      screen: "",
      cols: 120,
      rows: 40,
      title: "claude",
      keep: true,
      created_ms: 1000,
      status_ms: 1500,
      turn: 2,
      labels: { "jjdr.worktree": overrides.worktreePath },
      status: { state: "working", msg: "Editing auth.ts" },
    },
  };
}

function makeAuthoredReview(params: {
  requestId: string;
  repoUrl: string;
  prNumber: number;
  headBranch: string;
  status: "requested" | "changes_requested" | "commented" | "approved" | "dismissed";
  reviewerId?: string;
}): ReviewRequestWithAssignments {
  return {
    request: {
      request_id: params.requestId,
      repo_url: params.repoUrl,
      pr_number: params.prNumber,
      pr_title: `PR #${params.prNumber} (${params.headBranch})`,
      pr_url: `${params.repoUrl}/pull/${params.prNumber}`,
      head_branch: params.headBranch,
      base_branch: "main",
      head_sha: "deadbeef1234",
      author_id: "me",
      created_ms: 1000,
      updated_ms: 5000,
    },
    assignments: [
      {
        request_id: params.requestId,
        reviewer_id: params.reviewerId ?? "kim",
        status: params.status,
        updated_ms: 5000,
        requested_at_ms: 2000,
      },
    ],
  };
}

describe("zenChillFlows engine", () => {
  it("returns constant empty summary and preserves input references when 0 flows exist", () => {
    const outgoing = buildChillOutgoingSummary([], []);
    const working = classifyChillWorkingSessions({
      runningCards: [],
      worktreeMeta: {},
      autoMissionByWorktree: {},
      autoReviewJobs: [],
      autoReviewJobsByWorktree: {},
      authoredReviewsByPr: {},
      authoredReviewsByBranch: {},
    });

    const summary = buildZenChillFlowsModel({
      flowsByWorktree: {},
      projects: [],
      worktreesByProject: {},
      worktreeMeta: {},
      runningCards: [],
      liveAiAddressByWorktree: new Map(),
      outgoingSummary: outgoing,
      authoredReviewsByPr: {},
      authoredReviewsByBranch: {},
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      teamEnabled: true,
      trackOutgoingPrs: true,
    });

    expect(summary).toBe(EMPTY_ZEN_CHILL_FLOWS_SUMMARY);
    expect(filterNonFlowOutgoingSummary(outgoing, summary.claimedOutgoingRequestIds)).toBe(outgoing);
    expect(filterNonFlowWorkingBuckets(working, summary.claimedWorktreePaths)).toBe(working);
  });

  it("keeps all non-working flow states visible and sorts by work urgency", () => {
    const proj = makeProject("p1", "jjdr", "K:/repo/jjdr");
    const wtPlan = makeWorktree("K:/repo/wt-plan", "feat/plan");
    const wtApprove = makeWorktree("K:/repo/wt-approve", "feat/approve");
    const wtNeedRev = makeWorktree("K:/repo/wt-rev", "feat/rev");
    const wtCleanup = makeWorktree("K:/repo/wt-clean", "feat/clean", { is_merged: true });
    const wtInterrupted = makeWorktree("K:/repo/wt-int", "feat/int");
    const wtWorking = makeWorktree("K:/repo/wt-work", "feat/work");

    const fPlan = makeFlow("f1", "p1", "feat/plan", {
      goal: "",
      current_stage: "plan",
    });
    const fApprove = makeFlow("f2", "p1", "feat/approve", {
      current_stage: "plan",
      stages: {
        ...makeFlow("f2", "p1", "feat/approve").stages,
        plan: { status: "awaiting_approval", doc_file: "01-plan.md", doc_revision: 1, doc_updated_ms: 2000 },
      },
    });
    const fNeedRev = makeFlow("f3", "p1", "feat/rev", {
      current_stage: "code_review",
      pr_number: 55,
      pr_url: "https://github.com/org/jjdr/pull/55",
      stages: {
        ...makeFlow("f3", "p1", "feat/rev").stages,
        code_review: { status: "active", doc_file: "04-pr-log.md", doc_revision: 0 },
      },
    });
    const fCleanup = makeFlow("f4", "p1", "feat/clean", {
      current_stage: "cleanup",
      pr_number: 44,
      stages: {
        ...makeFlow("f4", "p1", "feat/clean").stages,
        cleanup: { status: "awaiting_approval", doc_file: "05-summary.md", doc_revision: 0 },
      },
    });
    const fInterrupted = makeFlow("f5", "p1", "feat/int", {
      current_stage: "build",
      stages: {
        ...makeFlow("f5", "p1", "feat/int").stages,
        build: { status: "active", doc_file: null, doc_revision: 0 },
      },
    });
    const fWorking = makeFlow("f6", "p1", "feat/work", {
      current_stage: "build",
      stages: {
        ...makeFlow("f6", "p1", "feat/work").stages,
        build: { status: "active", doc_file: null, doc_revision: 0 },
      },
    });

    const runningSession = makeSession({
      address: "term-work",
      projectId: "p1",
      projectName: "jjdr",
      worktreePath: wtWorking.path,
      branch: wtWorking.branch,
    });

    const summary = buildZenChillFlowsModel({
      flowsByWorktree: {
        [normalizePath(wtPlan.path)]: fPlan,
        [normalizePath(wtApprove.path)]: fApprove,
        [normalizePath(wtNeedRev.path)]: fNeedRev,
        [normalizePath(wtCleanup.path)]: fCleanup,
        [normalizePath(wtInterrupted.path)]: fInterrupted,
        [normalizePath(wtWorking.path)]: fWorking,
      },
      projects: [proj],
      worktreesByProject: {
        p1: [wtPlan, wtApprove, wtNeedRev, wtCleanup, wtInterrupted, wtWorking],
      },
      worktreeMeta: {},
      runningCards: [runningSession],
      liveAiAddressByWorktree: new Map([[normalizePath(wtWorking.path), "term-work"]]),
      outgoingSummary: buildChillOutgoingSummary([], []),
      authoredReviewsByPr: {},
      authoredReviewsByBranch: {},
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      teamEnabled: true,
      trackOutgoingPrs: true,
    });

    expect(summary.totalCount).toBe(6);
    expect(summary.hasBothGroups).toBe(true);
    expect(summary.workingFlowCount).toBe(1);
    // Original OS path preserved (never lowercased normWt)
    expect(summary.items.find((i) => i.flow.id === "f1")?.worktreePath).toBe("K:/repo/wt-plan");

    // Urgency ordering: awaiting_approval (plan) -> goal_entry -> interrupted -> needs_reviewer -> cleanup_ready -> working
    const kinds = summary.items.map((i) => i.actionKind);
    expect(kinds[0]).toBe("awaiting_approval");
    expect(kinds).toContain("goal_entry");
    expect(kinds).toContain("interrupted");
    expect(kinds).toContain("needs_reviewer");
    expect(kinds).toContain("cleanup_ready");
    expect(kinds[kinds.length - 1]).toBe("working");
    expect(summary.items.find((i) => i.flow.id === "f2")?.actionHint).toBeNull();
    expect(summary.items.find((i) => i.flow.id === "f3")?.actionHint).toBe("리뷰어 지정");
    expect(summary.items.find((i) => i.flow.id === "f3")?.chipSummary.label).toBe("코드리뷰");
    expect(summary.items.find((i) => i.flow.id === "f4")?.actionKind).toBe("cleanup_ready");
    expect(summary.items.find((i) => i.flow.id === "f4")?.actionHint).toBe("머지됨 · 정리");
    expect(summary.items.find((i) => i.flow.id === "f5")?.actionHint).toBe("이어서 진행");
    expect(summary.items.find((i) => i.flow.id === "f5")?.chipSummary.tone).toBe("warn");
    expect(summary.items.find((i) => i.flow.id === "f5")?.chipSummary.label).toBe("구현 중단");
  });

  it("deduplicates Flow-owned Outgoing PRs and Flow-owned Working sessions with multi-repo isolation", () => {
    const projA = makeProject("p1", "jjdr", "K:/repo/jjdr");
    const wtFlowPr = makeWorktree("K:/repo/wt-pr10", "feat/pr-10");
    const wtQuickWorking = makeWorktree("K:/repo/wt-quick", "fix/quick");

    const fCodeRev = makeFlow("f-pr10", "p1", "feat/pr-10", {
      current_stage: "code_review",
      pr_number: 10,
      pr_url: "https://github.com/org/jjdr/pull/10",
      stages: {
        ...makeFlow("f-pr10", "p1", "feat/pr-10").stages,
        code_review: { status: "active", doc_file: "04-pr-log.md", doc_revision: 0 },
      },
    });

    const revFlowPr = makeAuthoredReview({
      requestId: "req-jjdr-10",
      repoUrl: "https://github.com/org/jjdr",
      prNumber: 10,
      headBranch: "feat/pr-10",
      status: "changes_requested",
    });
    // Same PR #10 in a different repository must NOT be claimed by jjdr Flow!
    const revOtherRepoPr10 = makeAuthoredReview({
      requestId: "req-other-10",
      repoUrl: "https://github.com/org/other-service",
      prNumber: 10,
      headBranch: "feat/pr-10",
      status: "requested",
    });
    const revNonFlowPr = makeAuthoredReview({
      requestId: "req-jjdr-99",
      repoUrl: "https://github.com/org/jjdr",
      prNumber: 99,
      headBranch: "fix/quick",
      status: "commented",
    });

    const allReviews = [revFlowPr, revOtherRepoPr10, revNonFlowPr];
    const outgoingSummary = buildChillOutgoingSummary(allReviews, [], 0);

    const sFlowWorking = makeSession({
      address: "term-flow",
      projectId: "p1",
      projectName: "jjdr",
      worktreePath: wtFlowPr.path,
      branch: wtFlowPr.branch,
    });
    const sQuickWorking = makeSession({
      address: "term-quick",
      projectId: "p1",
      projectName: "jjdr",
      worktreePath: wtQuickWorking.path,
      branch: wtQuickWorking.branch,
    });

    const authoredByPr: Record<number, ReviewRequestWithAssignments[]> = {
      10: [revFlowPr, revOtherRepoPr10],
      99: [revNonFlowPr],
    };
    const authoredByBranch: Record<string, ReviewRequestWithAssignments[]> = {
      "feat/pr-10": [revFlowPr, revOtherRepoPr10],
      "fix/quick": [revNonFlowPr],
    };

    const workingBuckets = classifyChillWorkingSessions({
      runningCards: [sFlowWorking, sQuickWorking],
      worktreeMeta: {},
      autoMissionByWorktree: {},
      autoReviewJobs: [],
      autoReviewJobsByWorktree: {},
      authoredReviewsByPr: authoredByPr,
      authoredReviewsByBranch: authoredByBranch,
      projects: [projA],
      teamEnabled: true,
      trackOutgoingPrs: true,
    });

    const flowSummary = buildZenChillFlowsModel({
      flowsByWorktree: { [normalizePath(wtFlowPr.path)]: fCodeRev },
      projects: [projA],
      worktreesByProject: { p1: [wtFlowPr, wtQuickWorking] },
      worktreeMeta: {},
      runningCards: [sFlowWorking, sQuickWorking],
      liveAiAddressByWorktree: new Map([
        [normalizePath(wtFlowPr.path), "term-flow"],
        [normalizePath(wtQuickWorking.path), "term-quick"],
      ]),
      outgoingSummary,
      authoredReviewsByPr: authoredByPr,
      authoredReviewsByBranch: authoredByBranch,
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      teamEnabled: true,
      trackOutgoingPrs: true,
    });

    expect(flowSummary.items).toHaveLength(1);
    expect(flowSummary.items[0].matchedOutgoing?.review.request.request_id).toBe(
      "req-jjdr-10"
    );
    expect(flowSummary.items[0].runningSession?.address).toBe("term-flow");

    const nonFlowOutgoing = filterNonFlowOutgoingSummary(
      outgoingSummary,
      flowSummary.claimedOutgoingRequestIds
    );
    expect(nonFlowOutgoing.items.map((i) => i.review.request.request_id).sort()).toEqual([
      "req-jjdr-99",
      "req-other-10",
    ]);

    const nonFlowWorking = filterNonFlowWorkingBuckets(
      workingBuckets,
      flowSummary.claimedWorktreePaths
    );
    expect(nonFlowWorking.totalRunningCount).toBe(1);
    expect([...nonFlowWorking.myPr, ...nonFlowWorking.other].map((i) => i.session.address)).toEqual([
      "term-quick",
    ]);
  });

  it("renders dynamic pipelineDots for custom stages (c_*)", () => {
    const proj = makeProject("p1", "jjdr", "K:/repo/jjdr");
    const wt = makeWorktree("K:/repo/wt-custom", "feat/custom");
    const customFlow = makeFlow("f-c", "p1", "feat/custom", {
      pipeline: ["plan", "c_design", "build", "pr", "cleanup"],
      custom_stages: [
        {
          id: "c_design",
          label: "설계 검토",
          short_label: "설계",
          mode: "doc_gate",
          doc_file: "c-design.md",
          allow_code_edits: false,
          skip_in_hotfix: true,
        },
      ],
      current_stage: "c_design",
      stages: {
        plan: { status: "done", doc_file: "01-plan.md", doc_revision: 1 },
        c_design: { status: "awaiting_approval", doc_file: "c-design.md", doc_revision: 1 },
        build: { status: "pending", doc_file: null, doc_revision: 0 },
        pr: { status: "pending", doc_file: "03-pr-draft.md", doc_revision: 0 },
        cleanup: { status: "pending", doc_file: "05-summary.md", doc_revision: 0 },
      },
    });

    const summary = buildZenChillFlowsModel({
      flowsByWorktree: { [normalizePath(wt.path)]: customFlow },
      projects: [proj],
      worktreesByProject: { p1: [wt] },
      worktreeMeta: {},
      runningCards: [],
      liveAiAddressByWorktree: new Map(),
      outgoingSummary: buildChillOutgoingSummary([], []),
      authoredReviewsByPr: {},
      authoredReviewsByBranch: {},
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      teamEnabled: false,
      trackOutgoingPrs: false,
    });

    expect(summary.items[0].pipelineDots.map((d) => d.stage)).toEqual([
      "plan",
      "c_design",
      "build",
      "pr",
      "cleanup",
    ]);
    expect(summary.items[0].pipelineDots[1]).toMatchObject({
      stage: "c_design",
      label: "설계",
      status: "awaiting_approval",
      isCurrent: true,
    });
  });

  it("computes balanced 12-column Scenic deck layouts across 1..4 active lanes", () => {
    const oneLane = computeScenicDeckLayout({
      flows: 3,
      my_pr: 0,
      auto_review: 0,
      other: 0,
    });
    expect(oneLane).toEqual([
      { category: "flows", count: 3, spanCols: 12, innerGridCols: 3, maxVisibleCompact: 6 },
    ]);

    const twoLanes = computeScenicDeckLayout({
      flows: 4,
      my_pr: 0,
      auto_review: 1,
      other: 0,
    });
    expect(twoLanes.map((a) => [a.category, a.spanCols, a.innerGridCols])).toEqual([
      ["flows", 8, 2],
      ["auto_review", 4, 1],
    ]);

    const threeLanes = computeScenicDeckLayout({
      flows: 5,
      my_pr: 1,
      auto_review: 1,
      other: 0,
    });
    expect(threeLanes.map((a) => [a.category, a.spanCols])).toEqual([
      ["flows", 6],
      ["my_pr", 3],
      ["auto_review", 3],
    ]);

    const fourLanes = computeScenicDeckLayout({
      flows: 2,
      my_pr: 1,
      auto_review: 1,
      other: 1,
    });
    expect(fourLanes.map((a) => [a.category, a.spanCols])).toEqual([
      ["flows", 3],
      ["my_pr", 3],
      ["auto_review", 3],
      ["other", 3],
    ]);
  });

  it("suppresses stale waiting_for_answer in chipSummary when Flow AI session is actively running", () => {
    const proj = makeProject("p1", "jjdr", "K:/repo/jjdr");
    const wt = makeWorktree("K:/repo/wt-plan-run", "feat/plan-run");
    const flow = makeFlow("f-plan-run", "p1", "feat/plan-run", {
      current_stage: "plan",
      waiting_for_answer: true,
      stages: {
        ...makeFlow("f-plan-run", "p1", "feat/plan-run").stages,
        plan: { status: "active", doc_file: "01-plan.md", doc_revision: 0 },
      },
    });
    const runningSession = makeSession({
      address: "term-plan-run",
      projectId: "p1",
      projectName: "jjdr",
      worktreePath: wt.path,
      branch: wt.branch,
    });
    const summary = buildZenChillFlowsModel({
      flowsByWorktree: { [normalizePath(wt.path)]: flow },
      projects: [proj],
      worktreesByProject: { p1: [wt] },
      worktreeMeta: {},
      runningCards: [runningSession],
      liveAiAddressByWorktree: new Map([[normalizePath(wt.path), "term-plan-run"]]),
      outgoingSummary: buildChillOutgoingSummary([], []),
      authoredReviewsByPr: {},
      authoredReviewsByBranch: {},
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      teamEnabled: true,
      trackOutgoingPrs: true,
    });
    expect(summary.items).toHaveLength(1);
    expect(summary.items[0].actionKind).toBe("working");
    expect(summary.items[0].chipSummary.label).toBe("계획 중");
    expect(summary.items[0].chipSummary.shortLabel).toBe("계획 중");
    expect(summary.items[0].chipSummary.tone).toBe("run");
  });

  it("separates worktreeName from goalPreview, masks stale build awaiting_approval while running, and respects teamEnabled=false", () => {
    const proj = makeProject("p1", "jjdr", "K:/repo/jjdr");
    const wtBuild = makeWorktree("K:/repo/wt-auth", "feat/oauth-refresh");
    const wtCustomName = makeWorktree("K:/repo/wt-custom-name", "feat/cache");
    const wtReviewNoTeam = makeWorktree("K:/repo/wt-noteam", "feat/noteam");

    const fBuildRunning = makeFlow("f-build", "p1", "feat/oauth-refresh", {
      goal: "Add automatic\nOAuth refresh token rotation",
      current_stage: "build",
      stages: {
        ...makeFlow("f-build", "p1", "feat/oauth-refresh").stages,
        plan: { status: "done", doc_file: "01-plan.md", doc_revision: 1 },
        build: { status: "awaiting_approval", doc_file: null, doc_revision: 0 },
      },
    });
    const fCustomName = makeFlow("f-cname", "p1", "feat/cache", {
      goal: "Redis Cache",
      current_stage: "plan",
      stages: {
        ...makeFlow("f-cname", "p1", "feat/cache").stages,
        plan: { status: "awaiting_approval", doc_file: "01-plan.md", doc_revision: 1 },
      },
    });
    const fReviewNoTeam = makeFlow("f-noteam", "p1", "feat/noteam", {
      goal: "Solo PR review tracking",
      current_stage: "code_review",
      pr_number: 88,
      stages: {
        ...makeFlow("f-noteam", "p1", "feat/noteam").stages,
        code_review: { status: "active", doc_file: "04-pr-log.md", doc_revision: 0 },
      },
    });

    const runningBuildSession = makeSession({
      address: "term-build",
      projectId: "p1",
      projectName: "jjdr",
      worktreePath: wtBuild.path,
      branch: wtBuild.branch,
    });

    const summary = buildZenChillFlowsModel({
      flowsByWorktree: {
        [normalizePath(wtBuild.path)]: fBuildRunning,
        [normalizePath(wtCustomName.path)]: fCustomName,
        [normalizePath(wtReviewNoTeam.path)]: fReviewNoTeam,
      },
      projects: [proj],
      worktreesByProject: { p1: [wtBuild, wtCustomName, wtReviewNoTeam] },
      worktreeMeta: {
        [normalizePath(wtCustomName.path)]: { display_name: "Redis Cache" },
      },
      runningCards: [runningBuildSession],
      liveAiAddressByWorktree: new Map([[normalizePath(wtBuild.path), "term-build"]]),
      outgoingSummary: buildChillOutgoingSummary([], []),
      authoredReviewsByPr: {},
      authoredReviewsByBranch: {},
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      teamEnabled: false,
      trackOutgoingPrs: false,
    });

    const buildItem = summary.items.find((i) => i.flow.id === "f-build")!;
    expect(buildItem.worktreeName).toBe("feat/oauth-refresh");
    expect(buildItem.title).toBe("feat/oauth-refresh");
    expect(buildItem.goalPreview).toBe("Add automatic OAuth refresh token rotation");
    expect(buildItem.actionKind).toBe("working");
    expect(buildItem.chipSummary.label).toBe("구현 중");
    expect(buildItem.chipSummary.tone).toBe("run");
    expect(buildItem.pipelineDots.find((d) => d.stage === "build")?.status).toBe("active");

    // Duplicate goal matching worktree display_name collapses goalPreview to null
    const customNameItem = summary.items.find((i) => i.flow.id === "f-cname")!;
    expect(customNameItem.worktreeName).toBe("Redis Cache");
    expect(customNameItem.goalPreview).toBeNull();

    // When teamEnabled is false, code_review without outgoing review must NOT emit needs_reviewer
    const noTeamItem = summary.items.find((i) => i.flow.id === "f-noteam")!;
    expect(noTeamItem.actionKind).toBe("idle");
    expect(noTeamItem.actionHint).toBeNull();
    expect(noTeamItem.chipSummary.tone).toBe("muted");
    expect(noTeamItem.workingFallbackText).toBeNull();
    expect(buildItem.workingFallbackText).toBe("승인된 계획에 따라 코드 구현 중...");
  });

  it("shows live code_review feedback-fix status and fallback text when AI is fixing review comments", () => {
    const proj = makeProject("p1", "jjdr", "K:/repo/jjdr");
    const wtCr = makeWorktree("K:/repo/wt-cr", "feat/cr-fix");
    const crFlow = makeFlow("f-cr", "p1", "feat/cr-fix", {
      current_stage: "code_review",
      pr_number: 91,
      pr_url: "https://github.com/org/jjdr/pull/91",
      review_tracker: {
        current_round: 1,
        request_count: 1,
        feedback_count: 1,
        fix_count: 1,
        events: [
          {
            id: "e1",
            kind: "fix_dispatched",
            ts_ms: 4000,
            round: 1,
            reviewers: ["alice"],
            summary: "Fixing review comments",
          },
        ],
      },
      stages: {
        ...makeFlow("f-cr", "p1", "feat/cr-fix").stages,
        code_review: { status: "active", doc_file: "04-pr-log.md", doc_revision: 0 },
      },
    });
    const review = makeAuthoredReview({
      requestId: "req-91",
      repoUrl: "https://github.com/org/jjdr",
      prNumber: 91,
      headBranch: "feat/cr-fix",
      status: "changes_requested",
      reviewerId: "alice",
    });
    const outgoing = buildChillOutgoingSummary([review], []);
    const runningCrSession = makeSession({
      address: "term-cr",
      projectId: "p1",
      projectName: "jjdr",
      worktreePath: wtCr.path,
      branch: wtCr.branch,
    });

    const summary = buildZenChillFlowsModel({
      flowsByWorktree: { [normalizePath(wtCr.path)]: crFlow },
      projects: [proj],
      worktreesByProject: { p1: [wtCr] },
      worktreeMeta: {},
      runningCards: [runningCrSession],
      liveAiAddressByWorktree: new Map([[normalizePath(wtCr.path), "term-cr"]]),
      outgoingSummary: outgoing,
      authoredReviewsByPr: { 91: [review] },
      authoredReviewsByBranch: {},
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      teamEnabled: true,
      trackOutgoingPrs: true,
    });

    expect(summary.workingFlowCount).toBe(1);
    const item = summary.items[0];
    expect(item.actionKind).toBe("working");
    expect(item.chipSummary.label).toBe("리뷰 수정 중 · R1");
    expect(item.chipSummary.shortLabel).toBe("수정 중 · R1");
    expect(item.chipSummary.tone).toBe("run");
    expect(item.workingFallbackText).toBe("PR #91 리뷰 지적사항 수정 중...");
  });
});
