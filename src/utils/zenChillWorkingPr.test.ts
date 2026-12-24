import { describe, expect, it } from "vitest";
import type {
  EnrichedSession,
  MyAuthoredOpenPr,
  ProjectConfig,
  ReviewRequestWithAssignments,
  WorktreeInfo,
} from "../types/domain";
import { classifyChillWorkingSessions } from "./zenChillOverview";
import {
  getCanonicalWorktreeBranch,
  shouldShowWorktreePrPrefix,
} from "./worktreePrBadge";
import {
  resolveCanonicalWorktreePr,
  selectCanonicalWorktreeAuthoredReview,
  type SelectWorktreeAuthoredReviewState,
} from "./worktreeReviewStatus";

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

function makeWorktree(overrides: Partial<WorktreeInfo> = {}): WorktreeInfo {
  return {
    path: "k:/repo/jjdr-wt-feat",
    head: "abc1234",
    branch: "feat/login",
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

function makeSession(
  overrides: Partial<EnrichedSession> & {
    address: string;
    worktreePath: string;
    branch?: string;
  }
): EnrichedSession {
  const branch = overrides.branch ?? "feat/login";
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
    branch,
    worktree: makeWorktree({ path: overrides.worktreePath, branch }),
    previewLines: [],
    queuedCount: 0,
    agentLabel: "Claude",
    elapsedMs: 60_000,
    ...overrides,
  };
}

function makeOpenPr(
  prNumber: number,
  branch: string,
  projectId = "proj-1",
  repo = "org/jjdr"
): MyAuthoredOpenPr {
  return {
    repo_url: `https://github.com/${repo}`,
    pr_number: prNumber,
    pr_url: `https://github.com/${repo}/pull/${prNumber}`,
    pr_title: `PR #${prNumber} title`,
    head_branch: branch,
    author_id: "me",
    updated_ms: 5000,
    project_ids: [projectId],
  };
}

function makeAuthoredReview(
  prNumber: number,
  branch: string,
  repo = "org/jjdr"
): ReviewRequestWithAssignments {
  return {
    request: {
      request_id: `out-${repo}-${prNumber}`,
      repo_url: `https://github.com/${repo}`,
      pr_number: prNumber,
      pr_url: `https://github.com/${repo}/pull/${prNumber}`,
      pr_title: `PR #${prNumber} title`,
      base_branch: "main",
      head_branch: branch,
      head_sha: "def5678",
      author_id: "me",
      created_ms: 1000,
      updated_ms: 2000,
    },
    assignments: [
      {
        request_id: `out-${repo}-${prNumber}`,
        reviewer_id: "alice",
        status: "changes_requested",
        updated_ms: 2000,
      },
    ],
  };
}

describe("Time to Chill Working Card Radar PR parity", () => {
  const proj1 = makeProject("proj-1", "jjdr", "k:/repo/jjdr");
  const proj2 = makeProject("proj-2", "other-app", "k:/repo/other-app");

  it("trusts myOpenPrByProjectBranch (#500) over noisy terminal/prompt PR #123 and binds #500 authoredReview", () => {
    const wt = "k:/repo/wt-login";
    const session = makeSession({
      address: "term-1",
      worktreePath: wt,
      branch: "feat/login",
      previewLines: ["Running gh pr view 123 to compare with PR #123"],
    });
    const openPr500 = makeOpenPr(500, "feat/login", "proj-1");
    const review500 = makeAuthoredReview(500, "feat/login");

    const buckets = classifyChillWorkingSessions({
      runningCards: [session],
      worktreeMeta: {},
      autoMissionByWorktree: {
        [wt]: {
          kind: "review",
          prNumber: 123,
          prUrl: "https://github.com/org/jjdr/pull/123",
          source: "preview",
          updatedAt: 3000,
        },
      },
      autoReviewJobs: [],
      autoReviewJobsByWorktree: {},
      authoredReviewsByPr: { 500: [review500] },
      authoredReviewsByBranch: { "feat/login": [review500] },
      myOpenPrs: [openPr500],
      myOpenPrByProjectBranch: { "proj-1::feat/login": openPr500 },
      projects: [proj1],
      teamEnabled: true,
      trackOutgoingPrs: true,
    });

    expect(buckets.myPr).toHaveLength(1);
    expect(buckets.other).toHaveLength(0);
    expect(buckets.myPr[0].prNumber).toBe(500);
    expect(buckets.myPr[0].prUrl).toBe("https://github.com/org/jjdr/pull/500");
    expect(buckets.myPr[0].authoredReview?.request.pr_number).toBe(500);
  });

  it("returns null PR (like Radar) when no open PR or authored review matches, ignoring prompt/preview/branch PR numbers", () => {
    const wt = "k:/repo/wt-pr-123";
    const session = makeSession({
      address: "term-2",
      worktreePath: wt,
      branch: "pr-123",
      previewLines: ["Checked PR #123 and https://github.com/org/jjdr/pull/123"],
    });

    const buckets = classifyChillWorkingSessions({
      runningCards: [session],
      worktreeMeta: {},
      autoMissionByWorktree: {
        [wt]: {
          kind: "fix",
          prNumber: 123,
          prUrl: "https://github.com/org/jjdr/pull/123",
          source: "prompt",
          updatedAt: 3000,
        },
      },
      autoReviewJobs: [],
      autoReviewJobsByWorktree: {},
      authoredReviewsByPr: {},
      authoredReviewsByBranch: {},
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      projects: [proj1],
      teamEnabled: true,
      trackOutgoingPrs: true,
    });

    expect(buckets.myPr).toHaveLength(0);
    expect(buckets.other).toHaveLength(1);
    expect(buckets.other[0].prNumber).toBeNull();
    expect(buckets.other[0].prUrl).toBeNull();
    expect(buckets.other[0].authoredReview).toBeNull();
  });

  it("prioritizes manual cardMeta.pr_number over branch PR without leaking stale branch authoredReview", () => {
    const wt = "k:/repo/wt-override";
    const session = makeSession({
      address: "term-3",
      worktreePath: wt,
      branch: "feat/login",
    });
    const openPr500 = makeOpenPr(500, "feat/login", "proj-1");
    const openPr777 = makeOpenPr(777, "feat/other", "proj-1");
    const review500 = makeAuthoredReview(500, "feat/login");

    const buckets = classifyChillWorkingSessions({
      runningCards: [session],
      worktreeMeta: {
        [wt]: { pr_number: 777 },
      },
      autoMissionByWorktree: {},
      autoReviewJobs: [],
      autoReviewJobsByWorktree: {},
      authoredReviewsByPr: { 500: [review500] },
      authoredReviewsByBranch: { "feat/login": [review500] },
      myOpenPrs: [openPr500, openPr777],
      myOpenPrByProjectBranch: { "proj-1::feat/login": openPr500 },
      projects: [proj1],
      teamEnabled: true,
      trackOutgoingPrs: true,
    });

    expect(buckets.myPr).toHaveLength(1);
    expect(buckets.myPr[0].prNumber).toBe(777);
    expect(buckets.myPr[0].prUrl).toBe("https://github.com/org/jjdr/pull/777");
    expect(buckets.myPr[0].authoredReview).toBeNull();
  });

  it("respects pr_badge_hidden and ROOT (is_main) suppression identically to Radar", () => {
    const wtHidden = "k:/repo/wt-hidden";
    const wtRoot = "k:/repo/jjdr";
    const sHidden = makeSession({
      address: "term-hidden",
      worktreePath: wtHidden,
      branch: "feat/login",
    });
    const sRoot = makeSession({
      address: "term-root",
      worktreePath: wtRoot,
      branch: "feat/login",
      worktree: makeWorktree({ path: wtRoot, branch: "feat/login", is_main: true }),
    });
    const openPr500 = makeOpenPr(500, "feat/login", "proj-1");
    const review500 = makeAuthoredReview(500, "feat/login");

    const buckets = classifyChillWorkingSessions({
      runningCards: [sHidden, sRoot],
      worktreeMeta: {
        [wtHidden]: { pr_badge_hidden: true },
        [wtRoot]: { pr_number: 999 },
      },
      autoMissionByWorktree: {},
      autoReviewJobs: [],
      autoReviewJobsByWorktree: {},
      authoredReviewsByPr: { 500: [review500] },
      authoredReviewsByBranch: { "feat/login": [review500] },
      myOpenPrs: [openPr500],
      myOpenPrByProjectBranch: { "proj-1::feat/login": openPr500 },
      projects: [proj1],
      teamEnabled: true,
      trackOutgoingPrs: true,
    });

    expect(buckets.myPr).toHaveLength(0);
    expect(buckets.other).toHaveLength(2);
    for (const item of buckets.other) {
      expect(item.prNumber).toBeNull();
      expect(item.prUrl).toBeNull();
      expect(item.authoredReview).toBeNull();
    }
  });

  it("ignores stale launch branch labels on detached worktrees and isolates multi-project repos", () => {
    const wtDetached = "k:/repo/wt-detached";
    const sDetached = makeSession({
      address: "term-detached",
      worktreePath: wtDetached,
      branch: "feat/shared",
      worktree: makeWorktree({
        path: wtDetached,
        branch: "",
        is_detached: true,
      }),
    });
    const sProj2 = makeSession({
      address: "term-p2",
      projectId: "proj-2",
      projectName: "other-app",
      worktreePath: "k:/repo/other-wt",
      branch: "feat/shared",
      worktree: makeWorktree({ path: "k:/repo/other-wt", branch: "feat/shared" }),
    });
    const openPrProj1 = makeOpenPr(500, "feat/shared", "proj-1", "org/jjdr");
    const reviewProj1 = makeAuthoredReview(500, "feat/shared", "org/jjdr");

    expect(getCanonicalWorktreeBranch(sDetached)).toBe("");

    const buckets = classifyChillWorkingSessions({
      runningCards: [sDetached, sProj2],
      worktreeMeta: {},
      autoMissionByWorktree: {},
      autoReviewJobs: [],
      autoReviewJobsByWorktree: {},
      authoredReviewsByPr: { 500: [reviewProj1] },
      authoredReviewsByBranch: { "feat/shared": [reviewProj1] },
      myOpenPrs: [openPrProj1],
      myOpenPrByProjectBranch: { "proj-1::feat/shared": openPrProj1 },
      projects: [proj1, proj2],
      teamEnabled: true,
      trackOutgoingPrs: true,
    });

    expect(buckets.myPr).toHaveLength(0);
    expect(buckets.other).toHaveLength(2);
    expect(buckets.other[0].prNumber).toBeNull();
    expect(buckets.other[1].prNumber).toBeNull();
  });

  it("suppresses authoredReview when teamEnabled=false or trackOutgoingPrs=false while preserving manual PR", () => {
    const wt = "k:/repo/wt-manual-only";
    const s = makeSession({
      address: "term-manual-only",
      worktreePath: wt,
      branch: "feat/login",
    });
    const review500 = makeAuthoredReview(500, "feat/login");

    const buckets = classifyChillWorkingSessions({
      runningCards: [s],
      worktreeMeta: { [wt]: { pr_number: 500 } },
      autoMissionByWorktree: {},
      autoReviewJobs: [],
      autoReviewJobsByWorktree: {},
      authoredReviewsByPr: { 500: [review500] },
      authoredReviewsByBranch: { "feat/login": [review500] },
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      projects: [proj1],
      teamEnabled: true,
      trackOutgoingPrs: false,
    });

    expect(buckets.myPr).toHaveLength(1);
    expect(buckets.myPr[0].prNumber).toBe(500);
    expect(buckets.myPr[0].authoredReview).toBeNull();
  });

  it("invalidates chillWorkingItemCache when myOpenPrs updates while preserving reference on unchanged ticks", () => {
    const wt = "k:/repo/wt-cache-test";
    const s = makeSession({
      address: "term-cache-test",
      worktreePath: wt,
      branch: "feat/cache",
    });
    const baseInput = {
      runningCards: [s],
      worktreeMeta: {},
      autoMissionByWorktree: {},
      autoReviewJobs: [],
      autoReviewJobsByWorktree: {},
      authoredReviewsByPr: {},
      authoredReviewsByBranch: {},
      projects: [proj1],
      teamEnabled: true,
      trackOutgoingPrs: true,
    };

    const before1 = classifyChillWorkingSessions({
      ...baseInput,
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
    });
    const before2 = classifyChillWorkingSessions({
      ...baseInput,
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
    });
    expect(before1.other[0].prNumber).toBeNull();
    expect(before2.other[0]).toBe(before1.other[0]);

    const openPr888 = makeOpenPr(888, "feat/cache", "proj-1");
    const after1 = classifyChillWorkingSessions({
      ...baseInput,
      myOpenPrs: [openPr888],
      myOpenPrByProjectBranch: { "proj-1::feat/cache": openPr888 },
    });
    const after2 = classifyChillWorkingSessions({
      ...baseInput,
      myOpenPrs: [openPr888],
      myOpenPrByProjectBranch: { "proj-1::feat/cache": openPr888 },
    });

    expect(after1.myPr).toHaveLength(1);
    expect(after1.myPr[0].prNumber).toBe(888);
    expect(after2.myPr[0]).toBe(after1.myPr[0]);
  });

  it("shouldShowWorktreePrPrefix mirrors Radar duplicate-prefix suppression", () => {
    expect(shouldShowWorktreePrPrefix(null, "feat/login")).toBe(false);
    expect(shouldShowWorktreePrPrefix(500, "feat/login")).toBe(true);
    expect(shouldShowWorktreePrPrefix(500, "#500 Login fix")).toBe(false);
    expect(shouldShowWorktreePrPrefix(500, "PR #500 Login fix")).toBe(false);
    expect(
      shouldShowWorktreePrPrefix(500, "#500 Login fix", { isManual: true })
    ).toBe(true);
    expect(
      shouldShowWorktreePrPrefix(500, "PR #500 review", { isAutoReview: true })
    ).toBe(true);
  });

  it("selectCanonicalWorktreeAuthoredReview & resolveCanonicalWorktreePr enforce exactPrNumber guard", () => {
    const rev400 = makeAuthoredReview(400, "feat/x");
    const state: SelectWorktreeAuthoredReviewState = {
      settings: { team: { enabled: true, track_outgoing_prs: true } },
      authoredReviewsByPr: { 400: [rev400] },
      authoredReviewsByBranch: { "feat/x": [rev400] },
    };

    expect(
      selectCanonicalWorktreeAuthoredReview(state, {
        isMain: false,
        isAutoReview: false,
        project: proj1,
        branch: "feat/x",
        prNumber: 500,
        exactPrNumber: 500,
      })
    ).toBeNull();

    const openPr500 = makeOpenPr(500, "feat/x", "proj-1");
    const resolved = resolveCanonicalWorktreePr({
      isMain: false,
      worktreePath: "k:/repo/wt-x",
      projectId: "proj-1",
      project: proj1,
      branch: "feat/x",
      matchedOpenPr: openPr500,
      authoredState: state,
    });
    expect(resolved.prNumber).toBe(500);
    expect(resolved.source).toBe("open_pr");
    expect(resolved.authoredReview).toBeNull();
  });
});
