import { describe, expect, it } from "vitest";
import type {
  AutoReviewJob,
  EnrichedSession,
  ReviewRequestWithAssignments,
} from "../types/domain";
import {
  buildChillHeaderHighlights,
  buildChillOutgoingSummary,
  buildChillQuietSubtitle,
  classifyChillWorkingSessions,
  computeChillColumnLayout,
} from "./zenChillOverview";
import { buildRunningPrWorkerIndex } from "./prWorkingStatus";
import { normalizePath } from "../workers/dashboardLogic";

function makeSession(
  overrides: Partial<EnrichedSession> & {
    address: string;
    worktreePath: string;
    branch?: string;
  }
): EnrichedSession {
  return {
    terminal: {
      address: overrides.address,
      labels: {},
      argv: ["claude"],
      cwd: overrides.worktreePath,
      state: "live",
      created_ms: 1000,
      screen: "",
      cols: 120,
      rows: 30,
      status: { state: "working", msg: "Working..." },
      status_ms: 2000,
      turn: 1,
      title: "",
      keep: true,
    },
    bucket: "running",
    priorityScore: 10,
    isStuck: false,
    stuckMinutes: 0,
    unackedDone: false,
    projectId: "proj-1",
    projectName: "jjdr",
    projectColor: "#38bdf8",
    projectGroup: "All",
    branch: overrides.branch ?? "feat/demo",
    worktree: null,
    previewLines: overrides.previewLines ?? [],
    queuedCount: 0,
    agentLabel: "Claude",
    elapsedMs: 60_000,
    ...overrides,
  };
}

function makeAutoJob(overrides: Partial<AutoReviewJob>): AutoReviewJob {
  return {
    request_id: "req-1",
    repo_url: "https://github.com/org/repo",
    project_id: "proj-1",
    project_name: "jjdr",
    repo_path: "k:/repo",
    pr_number: 415,
    pr_url: "https://github.com/org/repo/pull/415",
    pr_title: "Add feature",
    base_branch: "main",
    head_branch: "feat/x",
    head_sha: "abc1234",
    author_id: "kim",
    worktree_path: "k:/repo/.jjdr-wt/pr-415",
    terminal_address: "term-auto-1",
    agent_id: "claude",
    model: "sonnet",
    phase: "reviewing",
    fallback_used: false,
    resume_attempts: 0,
    created_ms: 1000,
    updated_ms: 2000,
    ...overrides,
  };
}

function makeAuthoredReview(
  prNumber: number,
  branch: string,
  assignments: ReviewRequestWithAssignments["assignments"]
): ReviewRequestWithAssignments {
  return {
    request: {
      request_id: `out-${prNumber}`,
      repo_url: "https://github.com/org/jjdr",
      pr_number: prNumber,
      pr_url: `https://github.com/org/jjdr/pull/${prNumber}`,
      pr_title: `PR #${prNumber} title`,
      base_branch: "main",
      head_branch: branch,
      head_sha: "def5678",
      author_id: "me",
      created_ms: 1000,
      updated_ms: 2000,
    },
    assignments,
  };
}

describe("zenChillOverview", () => {
  it("classifies running sessions with Auto-Review > My PR > Other priority and collects pending auto jobs", () => {
    const sAuto = makeSession({
      address: "term-auto-1",
      worktreePath: "k:/repo/.jjdr-wt/pr-415",
      branch: "pr-415",
    });
    const sMyPrAuthored = makeSession({
      address: "term-my-1",
      worktreePath: "k:/repo/wt-login",
      branch: "feat/login",
    });
    const sMyPrDetected = makeSession({
      address: "term-my-2",
      worktreePath: "k:/repo/wt-fix",
      branch: "fix/bug",
    });
    const sManualReviewOther = makeSession({
      address: "term-other-1",
      worktreePath: "k:/repo/wt-manual-rev",
      branch: "review/pr-999",
    });
    const sOther = makeSession({
      address: "term-other-2",
      worktreePath: "k:/repo/wt-misc",
      branch: "feat/wip",
    });

    const autoJobRunning = makeAutoJob({
      request_id: "req-running",
      pr_number: 415,
      author_id: "kim",
      worktree_path: "k:/repo/.jjdr-wt/pr-415",
      terminal_address: "term-auto-1",
      phase: "reviewing",
    });
    const autoJobQueued = makeAutoJob({
      request_id: "req-queued",
      pr_number: 420,
      author_id: "lee",
      worktree_path: null,
      terminal_address: null,
      phase: "queued",
      created_ms: 3000,
    });
    const autoJobCreating = makeAutoJob({
      request_id: "req-creating",
      pr_number: 419,
      author_id: "park",
      worktree_path: null,
      terminal_address: null,
      phase: "creating_wt",
      created_ms: 2500,
    });

    const authored = makeAuthoredReview(412, "feat/login", [
      {
        request_id: "out-412",
        reviewer_id: "alice",
        status: "requested",
        updated_ms: 2000,
      },
    ]);

    const buckets = classifyChillWorkingSessions({
      runningCards: [
        sAuto,
        sMyPrAuthored,
        sMyPrDetected,
        sManualReviewOther,
        sOther,
      ],
      worktreeMeta: {
        "k:/repo/wt-fix": { pr_number: 418, mission_kind: "fix" },
        "k:/repo/wt-manual-rev": { pr_number: 999, mission_kind: "review" },
      },
      autoMissionByWorktree: {},
      autoReviewJobs: [autoJobRunning, autoJobQueued, autoJobCreating],
      autoReviewJobsByWorktree: {
        "k:/repo/.jjdr-wt/pr-415": autoJobRunning,
      },
      authoredReviewsByPr: { 412: [authored] },
      authoredReviewsByBranch: { "feat/login": [authored] },
    });

    expect(buckets.autoReview).toHaveLength(1);
    expect(buckets.autoReview[0].prNumber).toBe(415);
    expect(buckets.autoReview[0].autoReviewJob?.author_id).toBe("kim");

    expect(buckets.myPr.map((i) => i.prNumber)).toEqual([412, 418]);
    expect(buckets.myPr[0].authoredReview?.request.pr_number).toBe(412);

    // Manual review of someone else's PR (#999 with kind='review' and no authoredReview) goes to Other
    expect(buckets.other.map((i) => i.session.address)).toEqual([
      "term-other-1",
      "term-other-2",
    ]);

    // Pending auto jobs: creating_wt first, then queued, excluding running job
    expect(buckets.pendingAutoReviewJobs.map((j) => j.pr_number)).toEqual([
      419, 420,
    ]);
    expect(buckets.nonEmptyCategories).toEqual([
      "my_pr",
      "auto_review",
      "other",
    ]);
  });

  it("computes balanced and skew-compensated 12-col layouts", () => {
    expect(
      computeChillColumnLayout({ my_pr: 0, auto_review: 0, other: 0 }, "scenic")
    ).toEqual([]);

    // 1 active category -> full 12 cols
    expect(
      computeChillColumnLayout({ my_pr: 0, auto_review: 0, other: 4 }, "scenic")
    ).toEqual([
      {
        category: "other",
        count: 4,
        spanCols: 12,
        innerGridCols: 3,
        maxVisibleCompact: 6,
      },
    ]);

    // 2 active skewed (1 vs 4) -> 4 : 8 (1-col : 2-col)
    expect(
      computeChillColumnLayout({ my_pr: 1, auto_review: 0, other: 4 }, "scenic")
    ).toEqual([
      {
        category: "my_pr",
        count: 1,
        spanCols: 4,
        innerGridCols: 1,
        maxVisibleCompact: 2,
      },
      {
        category: "other",
        count: 4,
        spanCols: 8,
        innerGridCols: 2,
        maxVisibleCompact: 4,
      },
    ]);

    // 3 active balanced (2 / 2 / 2) -> 4 : 4 : 4
    expect(
      computeChillColumnLayout({ my_pr: 2, auto_review: 2, other: 2 }, "scenic")
    ).toEqual([
      {
        category: "my_pr",
        count: 2,
        spanCols: 4,
        innerGridCols: 1,
        maxVisibleCompact: 2,
      },
      {
        category: "auto_review",
        count: 2,
        spanCols: 4,
        innerGridCols: 1,
        maxVisibleCompact: 2,
      },
      {
        category: "other",
        count: 2,
        spanCols: 4,
        innerGridCols: 1,
        maxVisibleCompact: 2,
      },
    ]);

    // 3 active skewed (1 / 1 / 5) -> 3 : 3 : 6 (dominant gets 2-col sub-grid)
    expect(
      computeChillColumnLayout({ my_pr: 1, auto_review: 1, other: 5 }, "scenic")
    ).toEqual([
      {
        category: "my_pr",
        count: 1,
        spanCols: 3,
        innerGridCols: 1,
        maxVisibleCompact: 2,
      },
      {
        category: "auto_review",
        count: 1,
        spanCols: 3,
        innerGridCols: 1,
        maxVisibleCompact: 2,
      },
      {
        category: "other",
        count: 5,
        spanCols: 6,
        innerGridCols: 2,
        maxVisibleCompact: 4,
      },
    ]);
  });

  it("builds outgoing summary with Korean labels, attention count, and linked working session", () => {
    const nowMs = Date.now();
    const sMyPr = makeSession({
      address: "term-my-1",
      worktreePath: "k:/repo/wt-login",
      branch: "feat/login",
    });
    const rActive = makeAuthoredReview(412, "feat/login", [
      {
        request_id: "out-412",
        reviewer_id: "kim",
        status: "changes_requested",
        updated_ms: nowMs,
      },
      {
        request_id: "out-412",
        reviewer_id: "lee",
        status: "requested",
        updated_ms: nowMs,
      },
    ]);
    const rDone = makeAuthoredReview(410, "feat/old", [
      {
        request_id: "out-410",
        reviewer_id: "park",
        status: "approved",
        updated_ms: nowMs,
      },
    ]);

    const buckets = classifyChillWorkingSessions({
      runningCards: [sMyPr],
      worktreeMeta: {},
      autoMissionByWorktree: {},
      autoReviewJobs: [],
      autoReviewJobsByWorktree: {},
      authoredReviewsByPr: { 412: [rActive] },
      authoredReviewsByBranch: { "feat/login": [rActive] },
    });

    const summary = buildChillOutgoingSummary(
      [rActive, rDone],
      buckets.myPr,
      nowMs
    );

    expect(summary.active).toHaveLength(1);
    expect(summary.completed).toHaveLength(1);
    // S10: Waiting PR (`pendingCount > 0`) counts under waiting rather than attention
    expect(summary.attentionCount).toBe(0);
    expect(summary.waitingCount).toBe(1);
    expect(summary.nonAttentionWaitingCount).toBe(1);
    expect(summary.checkReadyCount).toBe(0);
    expect(summary.approvedCount).toBe(1);
    expect(summary.active[0].prNumber).toBe(412);
    expect(summary.active[0].reviewers.map((r) => `${r.reviewerId}:${r.koLabel}`)).toEqual([
      "kim:수정요청",
      "lee:대기",
    ]);
    expect(summary.active[0].linkedWorkingSession?.address).toBe("term-my-1");
  });

  it("preserves mission and ClassifiedWorkingItem references for unchanged sessions across 280ms preview ticks", () => {
    const sStable = makeSession({
      address: "term-stable",
      worktreePath: "k:/repo/wt-stable",
      branch: "feat/stable",
    });
    const sChanging1 = makeSession({
      address: "term-changing",
      worktreePath: "k:/repo/wt-changing",
      branch: "feat/changing",
      previewLines: ["step 1"],
    });
    const sChanging2 = { ...sChanging1, previewLines: ["step 2"] };

    const common = {
      worktreeMeta: {},
      autoMissionByWorktree: {},
      autoReviewJobs: [],
      autoReviewJobsByWorktree: {},
      authoredReviewsByPr: {},
      authoredReviewsByBranch: {},
    };

    const first = classifyChillWorkingSessions({
      ...common,
      runningCards: [sStable, sChanging1],
    });
    const second = classifyChillWorkingSessions({
      ...common,
      runningCards: [sStable, sChanging2],
    });

    const stable1 = first.other.find((i) => i.session.address === "term-stable");
    const stable2 = second.other.find((i) => i.session.address === "term-stable");
    expect(stable1).toBeDefined();
    expect(stable2).toBe(stable1);
    expect(stable2?.mission).toBe(stable1?.mission);
  });

  it("buildChillHeaderHighlights prioritizes working, PR changes req, queued reviews, and cleared over idle", () => {
    const busy = buildChillHeaderHighlights({
      runningCount: 2,
      outgoingAttentionCount: 1,
      outgoingActiveCount: 3,
      pendingAutoReviewCount: 2,
      clearedToday: 5,
    });
    expect(busy.map((c) => c.label)).toEqual([
      "2 working",
      "1 PR changes req",
      "2 review queued",
    ]);
    expect(busy[1].action).toBe("reviews");

    const waitingAndCleared = buildChillHeaderHighlights({
      runningCount: 0,
      outgoingAttentionCount: 0,
      outgoingActiveCount: 2,
      pendingAutoReviewCount: 0,
      clearedToday: 4,
    });
    expect(waitingAndCleared.map((c) => c.label)).toEqual([
      "2 PR waiting",
      "4 cleared",
    ]);
    expect(waitingAndCleared[0].action).toBe("reviews");
    expect(waitingAndCleared[1].action).toBe("recap");

    const allClear = buildChillHeaderHighlights({
      runningCount: 0,
      outgoingAttentionCount: 0,
      outgoingActiveCount: 0,
      pendingAutoReviewCount: 0,
      clearedToday: 0,
    });
    expect(allClear.map((c) => c.label)).toEqual(["All clear"]);
  });

  it("buildChillQuietSubtitle produces calm context-aware copy across all chill states", () => {
    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 0,
        outgoingActiveCount: 0,
        outgoingAttentionCount: 0,
      })
    ).toEqual({
      text: "All clear · Everything is settled",
      tone: "ready",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 1,
        outgoingActiveCount: 1,
        outgoingAttentionCount: 0,
      })
    ).toEqual({
      text: "All clear · 1 PR waiting",
      tone: "ready",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 2,
        outgoingActiveCount: 2,
        outgoingAttentionCount: 0,
      })
    ).toEqual({
      text: "All clear · 2 PRs waiting",
      tone: "ready",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 2,
        outgoingActiveCount: 1,
        outgoingAttentionCount: 1,
      })
    ).toEqual({
      text: "All clear · 1 PR needs feedback",
      tone: "warn",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 2,
        outgoingActiveCount: 0,
        outgoingAttentionCount: 2,
      })
    ).toEqual({
      text: "All clear · 2 PRs need feedback",
      tone: "warn",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 1,
        outgoingActiveCount: 0,
        outgoingAttentionCount: 0,
      })
    ).toEqual({
      text: "All clear · 1 PR reviewed",
      tone: "ready",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 1,
        outgoingTotalCount: 0,
        outgoingActiveCount: 0,
        outgoingAttentionCount: 0,
      })
    ).toEqual({
      text: "1 auto-review queued",
      tone: "run",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 2,
        outgoingTotalCount: 1,
        outgoingActiveCount: 1,
        outgoingAttentionCount: 0,
      })
    ).toEqual({
      text: "2 auto-reviews queued · 1 PR waiting",
      tone: "run",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 1,
        outgoingTotalCount: 1,
        outgoingActiveCount: 1,
        outgoingAttentionCount: 1,
      })
    ).toEqual({
      text: "1 auto-review queued · 1 PR needs feedback",
      tone: "warn",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 2,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 0,
        outgoingActiveCount: 0,
        outgoingAttentionCount: 0,
      })
    ).toEqual({
      text: "2 working · Cards surface automatically when ready",
      tone: "run",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 3,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 2,
        outgoingActiveCount: 2,
        outgoingAttentionCount: 0,
      })
    ).toEqual({
      text: "3 working · 2 PRs waiting",
      tone: "run",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 3,
        pendingAutoReviewCount: 1,
        outgoingTotalCount: 2,
        outgoingActiveCount: 2,
        outgoingAttentionCount: 1,
      })
    ).toEqual({
      text: "3 working · 1 PR needs feedback",
      tone: "warn",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 2,
        pendingAutoReviewCount: 1,
        outgoingTotalCount: 0,
        outgoingActiveCount: 0,
        outgoingAttentionCount: 0,
      })
    ).toEqual({
      text: "2 working · 1 queued",
      tone: "run",
    });

    // Stage-aware subtitle copy (commented / approved / waiting combinations)
    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 3,
        outgoingActiveCount: 2,
        outgoingAttentionCount: 0,
        outgoingWaitingCount: 2,
        outgoingCheckReadyCount: 1,
        outgoingApprovedCount: 0,
      })
    ).toEqual({
      text: "All clear · 1 PR ready to check · 2 waiting",
      tone: "ready",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 3,
        outgoingActiveCount: 2,
        outgoingAttentionCount: 0,
        outgoingWaitingCount: 2,
        outgoingCheckReadyCount: 0,
        outgoingApprovedCount: 1,
      })
    ).toEqual({
      text: "All clear · 1 PR approved · 2 waiting",
      tone: "ready",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 2,
        outgoingActiveCount: 0,
        outgoingAttentionCount: 0,
        outgoingWaitingCount: 0,
        outgoingCheckReadyCount: 0,
        outgoingApprovedCount: 2,
      })
    ).toEqual({
      text: "All clear · 2 PRs approved",
      tone: "ready",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 3,
        outgoingActiveCount: 3,
        outgoingAttentionCount: 1,
        outgoingWaitingCount: 2,
        outgoingCheckReadyCount: 0,
        outgoingApprovedCount: 0,
      })
    ).toEqual({
      text: "All clear · 1 PR needs feedback · 2 waiting",
      tone: "warn",
    });

    // Single mixed PR (changes_requested + requested) must NOT double-count as "1 needs feedback · 1 waiting"
    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 1,
        outgoingActiveCount: 1,
        outgoingAttentionCount: 1,
        outgoingWaitingCount: 1,
        outgoingOtherWaitingCount: 0,
        outgoingCheckReadyCount: 0,
        outgoingApprovedCount: 0,
      })
    ).toEqual({
      text: "All clear · 1 PR needs feedback",
      tone: "warn",
    });

    // 1 mixed PR (changes_requested + requested) + 1 pure waiting PR -> "1 needs feedback · 1 waiting"
    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 2,
        outgoingActiveCount: 2,
        outgoingAttentionCount: 1,
        outgoingWaitingCount: 2,
        outgoingOtherWaitingCount: 1,
        outgoingCheckReadyCount: 0,
        outgoingApprovedCount: 0,
      })
    ).toEqual({
      text: "All clear · 1 PR needs feedback · 1 waiting",
      tone: "warn",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 2,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 1,
        outgoingActiveCount: 0,
        outgoingAttentionCount: 0,
        outgoingWaitingCount: 0,
        outgoingCheckReadyCount: 1,
        outgoingApprovedCount: 0,
      })
    ).toEqual({
      text: "2 working · 1 PR ready to check",
      tone: "run",
    });

    // Flow-aware subtitle & header highlight cases (without double-counting PR feedback)
    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 0,
        outgoingActiveCount: 0,
        outgoingAttentionCount: 0,
        flowsTotalCount: 2,
        flowsActionCount: 1,
        flowsNonReviewActionCount: 1,
      })
    ).toEqual({
      text: "1 flow needs action",
      tone: "warn",
    });

    expect(
      buildChillQuietSubtitle({
        runningCount: 0,
        pendingAutoReviewCount: 0,
        outgoingTotalCount: 0,
        outgoingActiveCount: 0,
        outgoingAttentionCount: 0,
        flowsTotalCount: 2,
        flowsActionCount: 0,
        flowsNonReviewActionCount: 0,
      })
    ).toEqual({
      text: "All clear · 2 flows in progress",
      tone: "ready",
    });

    expect(
      buildChillHeaderHighlights({
        runningCount: 0,
        outgoingAttentionCount: 0,
        outgoingActiveCount: 0,
        pendingAutoReviewCount: 0,
        clearedToday: 0,
        flowsTotalCount: 3,
        flowsActionCount: 2,
        flowsNonReviewActionCount: 2,
      }).map((c) => c.label)
    ).toEqual(["2 flow action"]);
  });

  it("cross-links outgoing items via runningPrWorkers respecting manual PR overrides and repo isolation", () => {
    const wtPath = "k:/repo/wt-manual";
    const sWorking = makeSession({
      address: "term-manual-pr",
      worktreePath: wtPath,
      branch: "scratch/work",
      projectId: "proj-1",
      projectName: "jjdr",
    });
    const revMatched = makeAuthoredReview(77, "feat/pr-77", [
      {
        request_id: "out-77",
        reviewer_id: "kim",
        status: "changes_requested",
        updated_ms: 2000,
      },
    ]);
    const revOtherRepo: ReviewRequestWithAssignments = {
      ...makeAuthoredReview(77, "feat/pr-77", [
        {
          request_id: "out-other-77",
          reviewer_id: "lee",
          status: "requested",
          updated_ms: 2000,
        },
      ]),
      request: {
        ...makeAuthoredReview(77, "feat/pr-77", []).request,
        request_id: "out-other-77",
        repo_url: "https://github.com/org/other-repo",
        pr_url: "https://github.com/org/other-repo/pull/77",
      },
    };

    const runningIdx = buildRunningPrWorkerIndex({
      allSessions: [sWorking],
      worktreeMeta: {
        [normalizePath(wtPath)]: {
          display_name: "PR77 수정중",
          pr_number: 77,
          pr_url: "https://github.com/org/jjdr/pull/77",
        },
      },
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      autoMissionByWorktree: {},
      autoReviewJobsByWorktree: {},
      projects: [
        {
          id: "proj-1",
          name: "jjdr",
          repo_path: "k:/repo/jjdr",
          default_branch: "main",
          default_agent: "claude",
          bootstrap: { copy_files: [] },
          group: "All",
          color: "#38bdf8",
        },
      ],
    });

    const summary = buildChillOutgoingSummary(
      [revMatched, revOtherRepo],
      [],
      Date.now(),
      runningIdx
    );

    const matchedItem = summary.items.find(
      (i) => i.review.request.request_id === "out-77"
    );
    const otherItem = summary.items.find(
      (i) => i.review.request.request_id === "out-other-77"
    );

    expect(matchedItem?.workingInfo?.worktreeLabel).toBe("PR77 수정중");
    expect(matchedItem?.linkedWorkingSession?.address).toBe("term-manual-pr");
    expect(otherItem?.workingInfo).toBeNull();
    expect(otherItem?.linkedWorkingSession).toBeNull();
  });
});
