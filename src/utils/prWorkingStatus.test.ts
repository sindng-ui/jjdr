import { describe, expect, it } from "vitest";
import type {
  AutoMissionInfo,
  AutoReviewJob,
  EnrichedSession,
  MyAuthoredOpenPr,
  ProjectConfig,
  WorktreeCardMeta,
} from "../types/domain";
import { EMPTY_COMPUTED } from "../store/appStoreHelpers";
import { normalizePath } from "../workers/dashboardLogic";
import {
  buildRunningPrWorkerIndex,
  extractRepoKeyFromPrUrl,
  findRunningWorkerForPr,
  formatPrWorkingTooltip,
  getCachedRunningPrWorkerIndex,
  selectRunningPrWorkersSig,
  type RunningPrStoreSlice,
} from "./prWorkingStatus";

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

function makeSession(
  overrides: Partial<EnrichedSession> & {
    address: string;
    worktreePath: string;
    branch?: string;
    isMain?: boolean;
    labels?: Record<string, string>;
    argv?: string[];
    terminalState?: "live" | "finished";
  }
): EnrichedSession {
  const {
    isMain = false,
    labels = {},
    argv = ["claude"],
    terminalState = "live",
    branch = "feat/demo",
    ...rest
  } = overrides;
  return {
    terminal: {
      address: overrides.address,
      labels,
      argv,
      cwd: overrides.worktreePath,
      state: terminalState,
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
    projectId: "proj-a",
    projectName: "repo-a",
    projectColor: "#38bdf8",
    projectGroup: "All",
    branch,
    worktree: {
      path: overrides.worktreePath,
      head: "abc",
      branch,
      is_main: isMain,
      is_bare: false,
      is_detached: false,
      is_merged: false,
      dirty_count: 0,
      added_lines: 0,
      deleted_lines: 0,
      changed_files: [],
      overlap_files: [],
    },
    previewLines: [],
    queuedCount: 0,
    agentLabel: "Claude",
    elapsedMs: 30_000,
    ...rest,
  };
}

function makeOpenPr(
  overrides: Partial<MyAuthoredOpenPr> & {
    repo_url: string;
    pr_number: number;
    head_branch: string;
    project_ids: string[];
  }
): MyAuthoredOpenPr {
  return {
    pr_url: `${overrides.repo_url}/pull/${overrides.pr_number}`,
    pr_title: `PR #${overrides.pr_number}`,
    author_id: "me",
    updated_ms: 5000,
    ...overrides,
  };
}

const PROJ_A = makeProject("proj-a", "repo-a", "c:/work/repo-a");
const PROJ_B = makeProject("proj-b", "repo-b", "c:/work/repo-b");

describe("prWorkingStatus", () => {
  it("extracts normalized repo keys from PR URLs", () => {
    expect(
      extractRepoKeyFromPrUrl("https://github.com/Org/Repo-A/pull/42#discussion")
    ).toBe("github.com/org/repo-a");
    expect(
      extractRepoKeyFromPrUrl("https://ghe.example.com/team/app/pulls/7")
    ).toBe("ghe.example.com/team/app");
    expect(extractRepoKeyFromPrUrl("not-a-url")).toBeNull();
  });

  it("matches a running worktree with manual #PR override and prefers manual over branch auto-detection", () => {
    const wtPath = "c:/work/repo-a/.wt/feat-old";
    const normWt = normalizePath(wtPath);
    const session = makeSession({
      address: "term-1",
      worktreePath: wtPath,
      branch: "feat/old",
      projectId: "proj-a",
      projectName: "repo-a",
    });

    const openPrOld = makeOpenPr({
      repo_url: "https://github.com/org/repo-a",
      pr_number: 100,
      head_branch: "feat/old",
      project_ids: ["proj-a"],
    });
    const openPrManual = makeOpenPr({
      repo_url: "https://github.com/org/repo-a",
      pr_number: 205,
      head_branch: "feat/other",
      project_ids: ["proj-a"],
    });

    const worktreeMeta: Record<string, WorktreeCardMeta> = {
      [normWt]: {
        display_name: "결제 수정 워커",
        pr_number: 205,
      },
    };

    const index = buildRunningPrWorkerIndex({
      allSessions: [session],
      worktreeMeta,
      myOpenPrs: [openPrOld, openPrManual],
      myOpenPrByProjectBranch: {
        "proj-a::feat/old": openPrOld,
      },
      autoMissionByWorktree: {},
      autoReviewJobsByWorktree: {},
      projects: [PROJ_A],
    });

    // Matches the manually overridden PR #205
    const match205 = findRunningWorkerForPr(index, {
      repoUrl: "https://github.com/org/repo-a",
      prNumber: 205,
      headBranch: "feat/other",
    });
    expect(match205).not.toBeNull();
    expect(match205?.source).toBe("manual");
    expect(match205?.worktreeLabel).toBe("결제 수정 워커");
    expect(match205?.count).toBe(1);

    // Must NOT also match PR #100 even though branch matches feat/old
    const match100 = findRunningWorkerForPr(index, {
      repoUrl: "https://github.com/org/repo-a",
      prNumber: 100,
      headBranch: "feat/old",
    });
    expect(match100).toBeNull();
  });

  it("respects pr_badge_hidden and suppresses auto-matching on that worktree", () => {
    const wtPath = "c:/work/repo-a/.wt/feat-hidden";
    const normWt = normalizePath(wtPath);
    const session = makeSession({
      address: "term-hidden",
      worktreePath: wtPath,
      branch: "feat/hidden",
    });
    const openPr = makeOpenPr({
      repo_url: "https://github.com/org/repo-a",
      pr_number: 77,
      head_branch: "feat/hidden",
      project_ids: ["proj-a"],
    });

    const index = buildRunningPrWorkerIndex({
      allSessions: [session],
      worktreeMeta: {
        [normWt]: { pr_badge_hidden: true },
      },
      myOpenPrs: [openPr],
      myOpenPrByProjectBranch: {
        "proj-a::feat/hidden": openPr,
      },
      autoMissionByWorktree: {},
      autoReviewJobsByWorktree: {},
      projects: [PROJ_A],
    });

    expect(
      findRunningWorkerForPr(index, {
        repoUrl: "https://github.com/org/repo-a",
        prNumber: 77,
        headBranch: "feat/hidden",
      })
    ).toBeNull();
  });

  it("matches auto-detected non-main branch worktrees, excludes main root from auto-branch, but allows manual override on main", () => {
    const mainWt = "c:/work/repo-a";
    const featureWt = "c:/work/repo-a/.wt/feat-auth";

    const sMainAuto = makeSession({
      address: "term-main",
      worktreePath: mainWt,
      branch: "feat/main-pr",
      isMain: true,
    });
    const sFeature = makeSession({
      address: "term-feat",
      worktreePath: featureWt,
      branch: "feat/auth",
      isMain: false,
    });

    const prMain = makeOpenPr({
      repo_url: "https://github.com/org/repo-a",
      pr_number: 11,
      head_branch: "feat/main-pr",
      project_ids: ["proj-a"],
    });
    const prAuth = makeOpenPr({
      repo_url: "https://github.com/org/repo-a",
      pr_number: 12,
      head_branch: "feat/auth",
      project_ids: ["proj-a"],
    });

    const indexAuto = buildRunningPrWorkerIndex({
      allSessions: [sMainAuto, sFeature],
      worktreeMeta: {},
      myOpenPrs: [prMain, prAuth],
      myOpenPrByProjectBranch: {
        "proj-a::feat/main-pr": prMain,
        "proj-a::feat/auth": prAuth,
      },
      autoMissionByWorktree: {},
      autoReviewJobsByWorktree: {},
      projects: [PROJ_A],
    });

    expect(
      findRunningWorkerForPr(indexAuto, {
        repoUrl: "https://github.com/org/repo-a",
        prNumber: 12,
        headBranch: "feat/auth",
      })?.source
    ).toBe("auto_branch");

    expect(
      findRunningWorkerForPr(indexAuto, {
        repoUrl: "https://github.com/org/repo-a",
        prNumber: 11,
        headBranch: "feat/main-pr",
      })
    ).toBeNull();

    // Manual override on main root IS honored
    const indexManualMain = buildRunningPrWorkerIndex({
      allSessions: [sMainAuto],
      worktreeMeta: {
        [normalizePath(mainWt)]: { pr_number: 11 },
      },
      myOpenPrs: [prMain],
      myOpenPrByProjectBranch: {},
      autoMissionByWorktree: {},
      autoReviewJobsByWorktree: {},
      projects: [PROJ_A],
    });
    expect(
      findRunningWorkerForPr(indexManualMain, {
        repoUrl: "https://github.com/org/repo-a",
        prNumber: 11,
      })?.source
    ).toBe("manual");
  });

  it("matches prompt-derived fix missions and ignores review missions", () => {
    const wtFix = "c:/work/repo-a/.wt/fix-comments";
    const wtReview = "c:/work/repo-a/.wt/manual-review";

    const sFix = makeSession({
      address: "term-fix",
      worktreePath: wtFix,
      branch: "custom-branch",
    });
    const sReview = makeSession({
      address: "term-review",
      worktreePath: wtReview,
      branch: "review-branch",
    });

    const autoMission: Record<string, AutoMissionInfo> = {
      [normalizePath(wtFix)]: {
        kind: "fix",
        prNumber: 301,
        prUrl: "https://github.com/org/repo-a/pull/301",
        source: "prompt",
        updatedAt: 1000,
      },
      [normalizePath(wtReview)]: {
        kind: "review",
        prNumber: 302,
        prUrl: "https://github.com/org/repo-a/pull/302",
        source: "prompt",
        updatedAt: 1000,
      },
    };

    const index = buildRunningPrWorkerIndex({
      allSessions: [sFix, sReview],
      worktreeMeta: {},
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      autoMissionByWorktree: autoMission,
      autoReviewJobsByWorktree: {},
      projects: [PROJ_A],
    });

    expect(
      findRunningWorkerForPr(index, {
        repoUrl: "https://github.com/org/repo-a",
        prNumber: 301,
      })?.source
    ).toBe("auto_prompt");

    expect(
      findRunningWorkerForPr(index, {
        repoUrl: "https://github.com/org/repo-a",
        prNumber: 302,
      })
    ).toBeNull();
  });

  it("prevents cross-repository collisions for identically numbered PRs", () => {
    const wtA = "c:/work/repo-a/.wt/pr-12";
    const sA = makeSession({
      address: "term-a",
      worktreePath: wtA,
      branch: "fix/shared-name",
      projectId: "proj-a",
      projectName: "repo-a",
    });

    const openPrA = makeOpenPr({
      repo_url: "https://github.com/org/repo-a",
      pr_number: 12,
      head_branch: "fix/shared-name",
      project_ids: ["proj-a"],
    });
    const openPrB = makeOpenPr({
      repo_url: "https://github.com/org/repo-b",
      pr_number: 12,
      head_branch: "fix/shared-name",
      project_ids: ["proj-b"],
    });

    const index = buildRunningPrWorkerIndex({
      allSessions: [sA],
      worktreeMeta: {
        [normalizePath(wtA)]: { pr_number: 12 },
      },
      myOpenPrs: [openPrA, openPrB],
      myOpenPrByProjectBranch: {
        "proj-a::fix/shared-name": openPrA,
      },
      autoMissionByWorktree: {},
      autoReviewJobsByWorktree: {},
      projects: [PROJ_A, PROJ_B],
    });

    expect(
      findRunningWorkerForPr(index, {
        repoUrl: "https://github.com/org/repo-a",
        prNumber: 12,
        headBranch: "fix/shared-name",
      })?.session.address
    ).toBe("term-a");

    expect(
      findRunningWorkerForPr(index, {
        repoUrl: "https://github.com/org/repo-b",
        prNumber: 12,
        headBranch: "fix/shared-name",
      })
    ).toBeNull();
  });

  it("excludes auto-review worktrees, plain shells, and non-running sessions", () => {
    const wtAutoPath = "c:/work/repo-a/.jjdr-wt/repo-a-rev-pr50-abc";
    const wtAutoJob = "c:/work/repo-a/.wt/job-wt";
    const wtAutoLabel = "c:/work/repo-a/.wt/label-wt";
    const wtShell = "c:/work/repo-a/.wt/shell-wt";
    const wtReady = "c:/work/repo-a/.wt/ready-wt";
    const wtNeedsYou = "c:/work/repo-a/.wt/needs-wt";
    const wtFinished = "c:/work/repo-a/.wt/finished-wt";

    const sessions: EnrichedSession[] = [
      makeSession({ address: "t1", worktreePath: wtAutoPath, branch: "pr-50" }),
      makeSession({ address: "t2", worktreePath: wtAutoJob, branch: "pr-50" }),
      makeSession({
        address: "t3",
        worktreePath: wtAutoLabel,
        branch: "pr-50",
        labels: { "jjdr.role": "auto_review" },
      }),
      makeSession({
        address: "t4",
        worktreePath: wtShell,
        branch: "pr-50",
        argv: ["powershell.exe"],
        agentLabel: "shell",
      }),
      makeSession({
        address: "t5",
        worktreePath: wtReady,
        branch: "pr-50",
        bucket: "ready",
      }),
      makeSession({
        address: "t6",
        worktreePath: wtNeedsYou,
        branch: "pr-50",
        bucket: "needs_you",
      }),
      makeSession({
        address: "t7",
        worktreePath: wtFinished,
        branch: "pr-50",
        terminalState: "finished",
      }),
    ];

    const worktreeMeta: Record<string, WorktreeCardMeta> = {
      [normalizePath(wtAutoPath)]: { pr_number: 50 },
      [normalizePath(wtAutoJob)]: { pr_number: 50 },
      [normalizePath(wtAutoLabel)]: { pr_number: 50 },
      [normalizePath(wtShell)]: { pr_number: 50 },
      [normalizePath(wtReady)]: { pr_number: 50 },
      [normalizePath(wtNeedsYou)]: { pr_number: 50 },
      [normalizePath(wtFinished)]: { pr_number: 50 },
    };

    const autoJob: AutoReviewJob = {
      request_id: "req-50",
      repo_url: "https://github.com/org/repo-a",
      project_id: "proj-a",
      project_name: "repo-a",
      repo_path: "c:/work/repo-a",
      pr_number: 50,
      pr_url: "https://github.com/org/repo-a/pull/50",
      pr_title: "PR 50",
      base_branch: "main",
      head_branch: "pr-50",
      head_sha: "sha",
      author_id: "other",
      worktree_path: wtAutoJob,
      terminal_address: "t2",
      agent_id: "claude",
      model: "sonnet",
      phase: "reviewing",
      fallback_used: false,
      resume_attempts: 0,
      created_ms: 1000,
      updated_ms: 2000,
    };

    const index = buildRunningPrWorkerIndex({
      allSessions: sessions,
      worktreeMeta,
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      autoMissionByWorktree: {},
      autoReviewJobsByWorktree: {
        [normalizePath(wtAutoJob)]: autoJob,
      },
      projects: [PROJ_A],
    });

    expect(index.workers).toHaveLength(0);
    expect(
      findRunningWorkerForPr(index, {
        repoUrl: "https://github.com/org/repo-a",
        prNumber: 50,
      })
    ).toBeNull();
  });

  it("picks highest-priority representative and reports count when multiple worktrees edit the same PR", () => {
    const wtAuto = "c:/work/repo-a/.wt/feat-multi";
    const wtManual = "c:/work/repo-a/.wt/fix-extra";

    const sAuto = makeSession({
      address: "term-auto",
      worktreePath: wtAuto,
      branch: "feat/multi",
      priorityScore: 5,
    });
    const sManual = makeSession({
      address: "term-manual",
      worktreePath: wtManual,
      branch: "scratch/fix",
      priorityScore: 20,
      agentLabel: "Codex",
    });

    const openPr = makeOpenPr({
      repo_url: "https://github.com/org/repo-a",
      pr_number: 88,
      head_branch: "feat/multi",
      project_ids: ["proj-a"],
    });

    const index = buildRunningPrWorkerIndex({
      allSessions: [sAuto, sManual],
      worktreeMeta: {
        [normalizePath(wtManual)]: {
          display_name: "긴급 수정",
          pr_number: 88,
        },
      },
      myOpenPrs: [openPr],
      myOpenPrByProjectBranch: {
        "proj-a::feat/multi": openPr,
      },
      autoMissionByWorktree: {},
      autoReviewJobsByWorktree: {},
      projects: [PROJ_A],
    });

    const match = findRunningWorkerForPr(index, {
      repoUrl: "https://github.com/org/repo-a",
      prNumber: 88,
      headBranch: "feat/multi",
    });
    expect(match).not.toBeNull();
    expect(match?.source).toBe("manual");
    expect(match?.session.address).toBe("term-manual");
    expect(match?.count).toBe(2);
    expect(formatPrWorkingTooltip(match!, true)).toContain("긴급 수정 (Codex) 외 1개");
    expect(formatPrWorkingTooltip(match!, true)).toContain("클릭하여 터미널 보기");
  });

  it("memoizes index via WeakMap on computedStructureToken and preserves matchCache reference identity", () => {
    const wtPath = "c:/work/repo-a/.wt/feat-cache";
    const session = makeSession({
      address: "term-cache",
      worktreePath: wtPath,
      branch: "feat/cache",
    });
    const openPr = makeOpenPr({
      repo_url: "https://github.com/org/repo-a",
      pr_number: 99,
      head_branch: "feat/cache",
      project_ids: ["proj-a"],
    });

    const token = {};
    const state1: RunningPrStoreSlice = {
      computed: {
        ...EMPTY_COMPUTED,
        allSessions: [session],
      },
      computedStructureToken: token,
      worktreeMeta: {},
      myOpenPrs: [openPr],
      myOpenPrByProjectBranch: {
        "proj-a::feat/cache": openPr,
      },
      autoMissionByWorktree: {},
      autoReviewJobsByWorktree: {},
      projects: [PROJ_A],
    };

    // Simulate a 280ms preview_delta where `computed` object rotates but `computedStructureToken` stays identical
    const state2: RunningPrStoreSlice = {
      ...state1,
      computed: {
        ...state1.computed,
        allSessions: [{ ...session, previewLines: ["streaming..."] }],
      },
    };

    const idx1 = getCachedRunningPrWorkerIndex(state1);
    const idx2 = getCachedRunningPrWorkerIndex(state2);
    expect(idx2).toBe(idx1);
    expect(selectRunningPrWorkersSig(state1)).toBe(
      selectRunningPrWorkersSig(state2)
    );

    const m1 = findRunningWorkerForPr(idx1, {
      repoUrl: "https://github.com/org/repo-a",
      prNumber: 99,
      headBranch: "feat/cache",
    });
    const m2 = findRunningWorkerForPr(idx2, {
      repoUrl: "https://github.com/org/repo-a",
      prNumber: 99,
      headBranch: "feat/cache",
    });
    expect(m1).not.toBeNull();
    expect(m2).toBe(m1);
  });

  it("skips unmatchable main/hidden workers early so sig stays empty", () => {
    const mainWt = "c:/work/repo-a";
    const hiddenWt = "c:/work/repo-a/.wt/hidden";
    const sMain = makeSession({
      address: "term-main-unlinked",
      worktreePath: mainWt,
      branch: "main",
      isMain: true,
    });
    const sHidden = makeSession({
      address: "term-hidden-unlinked",
      worktreePath: hiddenWt,
      branch: "feat/hidden",
    });

    const index = buildRunningPrWorkerIndex({
      allSessions: [sMain, sHidden],
      worktreeMeta: {
        [normalizePath(hiddenWt)]: { pr_badge_hidden: true },
      },
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      autoMissionByWorktree: {},
      autoReviewJobsByWorktree: {},
      projects: [PROJ_A],
    });
    expect(index.workers).toHaveLength(0);
    expect(index.sig).toBe("");
  });

  it("enforces Guard B via projectIdsByRepoKey for newly created PRs in renamed local folders", () => {
    const customProjB: ProjectConfig = {
      ...PROJ_B,
      id: "proj-custom-b",
      name: "local-folder-xyz",
      repo_path: "c:/work/local-folder-xyz",
    };
    const wtA = "c:/work/repo-a/.wt/pr-55";
    const sA = makeSession({
      address: "term-a",
      worktreePath: wtA,
      branch: "feat/shared",
      projectId: "proj-a",
      projectName: "repo-a",
    });
    // Another PR (#10) in repo-b maps `github.com/org/repo-b -> proj-custom-b`
    const existingRepoBPr = makeOpenPr({
      repo_url: "https://github.com/org/repo-b",
      pr_number: 10,
      head_branch: "feat/other",
      project_ids: ["proj-custom-b"],
    });

    const index = buildRunningPrWorkerIndex({
      allSessions: [sA],
      worktreeMeta: { [normalizePath(wtA)]: { pr_number: 55 } },
      myOpenPrs: [existingRepoBPr],
      myOpenPrByProjectBranch: {},
      autoMissionByWorktree: {},
      autoReviewJobsByWorktree: {},
      projects: [PROJ_A, customProjB],
    });

    // Newly created PR #55 in repo-b (not yet in myOpenPrs) must NOT match proj-a's worker
    expect(
      findRunningWorkerForPr(index, {
        repoUrl: "https://github.com/org/repo-b",
        prNumber: 55,
        headBranch: "feat/shared",
      })
    ).toBeNull();
  });

  it("caps matchCache at 256 entries under large query churn", () => {
    const wt = "c:/work/repo-a/.wt/pr-1";
    const session = makeSession({
      address: "term-1",
      worktreePath: wt,
      branch: "feat/cap",
    });
    const index = buildRunningPrWorkerIndex({
      allSessions: [session],
      worktreeMeta: { [normalizePath(wt)]: { pr_number: 1 } },
      myOpenPrs: [],
      myOpenPrByProjectBranch: {},
      autoMissionByWorktree: {},
      autoReviewJobsByWorktree: {},
      projects: [PROJ_A],
    });

    for (let i = 1; i <= 300; i++) {
      findRunningWorkerForPr(index, {
        repoUrl: "https://github.com/org/repo-a",
        prNumber: i,
      });
    }
    expect(index.matchCache.size).toBeLessThanOrEqual(256);
  });
});
