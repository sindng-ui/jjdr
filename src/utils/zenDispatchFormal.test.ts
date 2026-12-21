import { beforeEach, describe, expect, it } from "vitest";
import type {
  EnrichedSession,
  MatrixProjectLane,
  MatrixWorktreeCell,
  ProjectConfig,
  ReviewRequestWithAssignments,
  TerminalInfo,
  WorktreeInfo,
} from "../types/domain";
import {
  enrichDispatchWorkersWithPr,
  findCrossProjectWarpMatch,
  readStoredDispatchCosmosPrefs,
  readStoredDispatchViewMode,
  writeStoredDispatchCosmosPrefs,
  writeStoredDispatchViewMode,
  ZEN_DISPATCH_COSMOS_PREFS_KEY,
} from "./zenDispatchCosmos";
import {
  buildFormalDispatchList,
  computeFormalProjectColWidthPx,
  FORMAL_COMPACT_MAX_PX,
  FORMAL_WIDE_MIN_PX,
  formatFormalRowSubtitle,
  formatFormalSectionHint,
  pickNextFormalRapidFireCandidate,
  resolveFormalWidthTier,
} from "./zenDispatchFormal";

function makeProject(
  id: string,
  name: string,
  color = "#7c8cf8"
): ProjectConfig {
  return {
    id,
    name,
    repo_path: `/repos/${name}`,
    color,
    default_branch: "main",
    default_agent: "claude",
    verify_command: null,
    bootstrap: { copy_files: [], setup_command: null },
    group: "Default",
  };
}

function makeWorktree(
  path: string,
  branch: string,
  overrides: Partial<WorktreeInfo> = {}
): WorktreeInfo {
  return {
    path,
    head: "abc1234",
    branch,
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

function makeAiSession(
  address: string,
  project: ProjectConfig,
  worktree: WorktreeInfo,
  bucket: "idle" | "running" = "idle",
  statusMs = 2_000
): EnrichedSession {
  const terminal: TerminalInfo = {
    address,
    labels: { "jjdr.project": project.id, "jjdr.agent": "claude" },
    argv: ["claude"],
    cwd: worktree.path,
    state: "live",
    created_ms: 1_000,
    status_ms: statusMs,
    screen: "",
    cols: 120,
    rows: 40,
    turn: 1,
    title: "claude",
    keep: true,
    status: { state: bucket === "running" ? "working" : "idle" },
  };
  return {
    address,
    terminal,
    bucket,
    priorityScore: 1_000,
    isStuck: false,
    stuckMinutes: 0,
    unackedDone: false,
    projectId: project.id,
    projectName: project.name,
    projectColor: project.color,
    projectGroup: project.group,
    worktreePath: worktree.path,
    branch: worktree.branch,
    worktree,
    previewLines: [],
    queuedCount: 0,
    agentLabel: "claude",
    elapsedMs: 1_000,
  };
}

function makeCell(
  project: ProjectConfig,
  wtPath: string,
  branch: string,
  opts: {
    hasAi?: boolean;
    bucket?: "idle" | "running";
    isMerged?: boolean;
    statusMs?: number;
  } = {}
): MatrixWorktreeCell {
  const wt = makeWorktree(wtPath, branch, {
    is_merged: opts.isMerged ?? false,
  });
  const topBucket = opts.bucket ?? "idle";
  const sessions =
    opts.hasAi === false
      ? []
      : [
          makeAiSession(
            `term:${project.id}:${branch}`,
            project,
            wt,
            topBucket,
            opts.statusMs ?? 2_000
          ),
        ];
  return { worktree: wt, sessions, topBucket };
}

function makeAuthoredReview(
  repoUrl: string,
  prNumber: number,
  headBranch: string,
  status: "changes_requested" | "commented" | "approved" | "requested"
): ReviewRequestWithAssignments {
  return {
    request: {
      request_id: `req-${prNumber}`,
      repo_url: repoUrl,
      pr_number: prNumber,
      pr_url: `${repoUrl}/pull/${prNumber}`,
      pr_title: `PR #${prNumber} title`,
      author_id: "me",
      head_branch: headBranch,
      base_branch: "main",
      head_sha: "deadbeef",
      created_ms: 1_000,
      updated_ms: 2_000,
    },
    assignments: [
      {
        request_id: `req-${prNumber}`,
        reviewer_id: "minsu",
        status,
        requested_tier: "high",
        updated_ms: 2_000,
      },
    ],
  };
}

describe("zenDispatchFormal (Option B Narrow-First Switchboard)", () => {
  beforeEach(() => {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(ZEN_DISPATCH_COSMOS_PREFS_KEY);
    }
  });

  it("classifies 3-tier container widths cleanly across exact breakpoints", () => {
    expect(resolveFormalWidthTier(320)).toBe("compact");
    expect(resolveFormalWidthTier(FORMAL_COMPACT_MAX_PX - 1)).toBe("compact");
    expect(resolveFormalWidthTier(FORMAL_COMPACT_MAX_PX)).toBe("medium");
    expect(resolveFormalWidthTier(FORMAL_WIDE_MIN_PX - 1)).toBe("medium");
    expect(resolveFormalWidthTier(FORMAL_WIDE_MIN_PX)).toBe("wide");
    expect(resolveFormalWidthTier(1180)).toBe("wide");
    expect(resolveFormalWidthTier(Number.NaN)).toBe("compact");
  });

  it("defaults viewMode to 'cosmos' and listScope to 'all' while persisting user selection and staying backward-compatible with legacy prefs", () => {
    const defaults = readStoredDispatchCosmosPrefs();
    expect(defaults.viewMode).toBe("cosmos");
    expect(defaults.listScope).toBe("all");
    expect(readStoredDispatchViewMode()).toBe("cosmos");

    if (typeof window !== "undefined" && window.localStorage) {
      // Simulate legacy v1 JSON saved before viewMode/listScope existed
      window.localStorage.setItem(
        ZEN_DISPATCH_COSMOS_PREFS_KEY,
        JSON.stringify({
          lastProjectId: "proj-a",
          motionEnabled: false,
          rapidFire: true,
          seed: 777,
        })
      );
      const migrated = readStoredDispatchCosmosPrefs();
      expect(migrated.viewMode).toBe("cosmos");
      expect(migrated.listScope).toBe("all");
      expect(migrated.rapidFire).toBe(true);
      expect(migrated.seed).toBe(777);

      // Switching to list persists locally without clobbering other fields
      writeStoredDispatchViewMode("list");
      const afterSwitch = readStoredDispatchCosmosPrefs();
      expect(afterSwitch.viewMode).toBe("list");
      expect(afterSwitch.rapidFire).toBe(true);
      expect(afterSwitch.lastProjectId).toBe("proj-a");

      // Switching back to cosmos & saving listScope persists cleanly
      writeStoredDispatchCosmosPrefs({
        ...afterSwitch,
        viewMode: "cosmos",
        listScope: "project",
      });
      const afterSave = readStoredDispatchCosmosPrefs();
      expect(afterSave.viewMode).toBe("cosmos");
      expect(afterSave.listScope).toBe("project");
    }
  });

  it("merges all projects in 'all' scope and orders sections deterministically (urgent -> ready -> reserve)", () => {
    const projA = makeProject("p-a", "jjdr", "#7c8cf8");
    const projB = makeProject("p-b", "billing-api", "#4dc49c");

    const lanes: MatrixProjectLane[] = [
      {
        project: projA,
        cells: [
          makeCell(projA, "/repos/jjdr-empty", "exp/sandbox", { hasAi: false }),
          makeCell(projA, "/repos/jjdr-open", "feat/open-pr", { statusMs: 3_000 }),
          makeCell(projA, "/repos/jjdr-run", "ci/running", { bucket: "running" }),
        ],
      },
      {
        project: projB,
        cells: [
          makeCell(projB, "/repos/bill-fix", "fix/webhook", { statusMs: 4_000 }),
          makeCell(projB, "/repos/bill-merged", "chore/old", {
            hasAi: false,
            isMerged: true,
          }),
        ],
      },
    ];

    const reviewBill = makeAuthoredReview(
      "https://github.com/org/billing-api",
      318,
      "fix/webhook",
      "changes_requested"
    );
    const reviewOpen = makeAuthoredReview(
      "https://github.com/org/jjdr",
      475,
      "feat/open-pr",
      "requested"
    );

    const clusters = enrichDispatchWorkersWithPr(lanes, {
      authoredReviewsByBranch: {
        "fix/webhook": [reviewBill],
        "feat/open-pr": [reviewOpen],
      },
      authoredReviewsByPr: {
        318: [reviewBill],
        475: [reviewOpen],
      },
      includeRunning: false,
    });

    const result = buildFormalDispatchList({
      clusters,
      listScope: "all",
      activeProjectId: projA.id,
      filter: "all",
      includeRunning: false,
      searchQuery: "",
    });

    expect(result.sections.map((s) => s.key)).toEqual([
      "urgent",
      "ready",
      "reserve",
    ]);
    expect(result.sections[2].collapsible).toBe(true);
    expect(result.totalRunningCount).toBe(1);
    expect(result.flatNodes.map((n) => n.label)).toEqual([
      "fix/webhook",
      "feat/open-pr",
      "exp/sandbox",
      "chore/old",
    ]);
    expect(result.flatNodes).toEqual(result.sections.flatMap((s) => s.nodes));
  });

  it("scopes to activeProjectId in 'project' mode and detects cross-project PR search match", () => {
    const projA = makeProject("p-a", "jjdr");
    const projB = makeProject("p-b", "billing-api");
    const lanes: MatrixProjectLane[] = [
      {
        project: projA,
        cells: [makeCell(projA, "/repos/jjdr-1", "feat/local")],
      },
      {
        project: projB,
        cells: [makeCell(projB, "/repos/bill-318", "fix/webhook")],
      },
    ];
    const reviewBill = makeAuthoredReview(
      "https://github.com/org/billing-api",
      318,
      "fix/webhook",
      "changes_requested"
    );
    const clusters = enrichDispatchWorkersWithPr(lanes, {
      authoredReviewsByBranch: { "fix/webhook": [reviewBill] },
      authoredReviewsByPr: { 318: [reviewBill] },
    });

    const res = buildFormalDispatchList({
      clusters,
      listScope: "project",
      activeProjectId: projA.id,
      filter: "all",
      includeRunning: false,
      searchQuery: "318",
    });

    expect(res.flatNodes).toHaveLength(0);
    expect(res.crossProjectMatch?.isCrossProject).toBe(true);
    expect(res.crossProjectMatch?.projectId).toBe(projB.id);
    expect(res.crossProjectMatch?.node.prNumber).toBe(318);
  });

  it("selects next eligible standby worker for rapidFire while skipping dispatched, running, and merged items", () => {
    const projA = makeProject("p-a", "jjdr");
    const lanes: MatrixProjectLane[] = [
      {
        project: projA,
        cells: [
          makeCell(projA, "/repos/w1", "feat/first", { statusMs: 5_000 }),
          makeCell(projA, "/repos/w2", "feat/running", { bucket: "running" }),
          makeCell(projA, "/repos/w3", "feat/merged", {
            hasAi: false,
            isMerged: true,
          }),
          makeCell(projA, "/repos/w4", "feat/next-standby", { statusMs: 3_000 }),
        ],
      },
    ];
    const clusters = enrichDispatchWorkersWithPr(lanes, {
      includeRunning: true,
    });
    const list = buildFormalDispatchList({
      clusters,
      listScope: "all",
      activeProjectId: projA.id,
      filter: "all",
      includeRunning: true,
      searchQuery: "",
    });

    const firstKey = list.flatNodes.find((n) => n.label === "feat/first")!.cardKey;
    const next = pickNextFormalRapidFireCandidate(list.flatNodes, firstKey, "all");
    expect(next?.label).toBe("feat/next-standby");
  });

  it("classifies merged worktrees with stale changes_requested reviews into reserve and skips them in rapidFire", () => {
    const projA = makeProject("p-a", "jjdr");
    const lanes: MatrixProjectLane[] = [
      {
        project: projA,
        cells: [
          makeCell(projA, "/repos/w-merged", "fix/stale-merged", {
            isMerged: true,
            statusMs: 5_000,
          }),
          makeCell(projA, "/repos/w-ready", "feat/standby", { statusMs: 3_000 }),
        ],
      },
    ];
    const staleRev = makeAuthoredReview(
      "https://github.com/org/jjdr",
      512,
      "fix/stale-merged",
      "changes_requested"
    );
    const clusters = enrichDispatchWorkersWithPr(lanes, {
      authoredReviewsByBranch: { "fix/stale-merged": [staleRev] },
      authoredReviewsByPr: { 512: [staleRev] },
    });

    const list = buildFormalDispatchList({
      clusters,
      listScope: "all",
      activeProjectId: projA.id,
      filter: "all",
      includeRunning: false,
      searchQuery: "",
    });

    expect(list.sections.map((s) => s.key)).toEqual(["ready", "reserve"]);
    expect(list.sections[1].nodes[0].label).toBe("fix/stale-merged");
    expect(list.sections[1].nodes[0].worker.worktree.is_merged).toBe(true);

    const standbyKey = list.sections[0].nodes[0].cardKey;
    expect(
      pickNextFormalRapidFireCandidate(list.flatNodes, standbyKey, "all")
    ).toBeNull();
  });

  it("marks ambiguous single-digit cross-project exact PR match as shouldAutoWarp=false", () => {
    const projA = makeProject("p-a", "jjdr");
    const projB = makeProject("p-b", "billing-api");
    const lanes: MatrixProjectLane[] = [
      {
        project: projA,
        cells: [makeCell(projA, "/repos/jjdr-50", "feat/pr-50")],
      },
      {
        project: projB,
        cells: [makeCell(projB, "/repos/bill-5", "fix/pr-5")],
      },
    ];
    const rev50 = makeAuthoredReview(
      "https://github.com/org/jjdr",
      50,
      "feat/pr-50",
      "requested"
    );
    const rev5 = makeAuthoredReview(
      "https://github.com/org/billing-api",
      5,
      "fix/pr-5",
      "changes_requested"
    );
    const clusters = enrichDispatchWorkersWithPr(lanes, {
      authoredReviewsByBranch: {
        "feat/pr-50": [rev50],
        "fix/pr-5": [rev5],
      },
      authoredReviewsByPr: { 50: [rev50], 5: [rev5] },
    });

    const match = findCrossProjectWarpMatch(clusters, projA.id, "5", "all", false);
    expect(match).not.toBeNull();
    expect(match?.isCrossProject).toBe(true);
    expect(match?.exactPr).toBe(true);
    expect(match?.shouldAutoWarp).toBe(false);
  });

  it("deduplicates redundant branch/label subtitles and preserves PR title, note, and dirty count", () => {
    const proj = makeProject("p-a", "jjdr");
    const lanes: MatrixProjectLane[] = [
      {
        project: proj,
        cells: [
          makeCell(proj, "/repos/w-dup", "1002"),
          {
            ...makeCell(proj, "/repos/w-dirty", "main"),
            worktree: makeWorktree("/repos/w-dirty", "main", {
              is_main: true,
              dirty_count: 3,
            }),
          },
          {
            ...makeCell(proj, "/repos/w-merged-dirty", "333", {
              isMerged: true,
            }),
            worktree: makeWorktree("/repos/w-merged-dirty", "333", {
              is_merged: true,
              dirty_count: 2,
            }),
          },
          makeCell(proj, "/repos/w-pr", "222"),
          makeCell(proj, "/repos/w-alias", "feat/auth"),
        ],
      },
    ];
    const rev = makeAuthoredReview(
      "https://github.com/org/jjdr",
      6,
      "222",
      "commented"
    );
    const clusters = enrichDispatchWorkersWithPr(lanes, {
      worktreeMeta: {
        "/repos/w-alias": {
          display_name: "Auth Refactor",
          note: "체크리스트 확인",
        },
        "/repos/w-pr": {
          note: "용인 날씨",
        },
      },
      authoredReviewsByBranch: { "222": [rev] },
      authoredReviewsByPr: { 6: [rev] },
    });
    const list = buildFormalDispatchList({
      clusters,
      listScope: "all",
      activeProjectId: proj.id,
      filter: "all",
      includeRunning: false,
      searchQuery: "",
    });
    const byBranch = (b: string) =>
      list.flatNodes.find((n) => n.worker.worktree.branch === b)!;

    expect(formatFormalRowSubtitle(byBranch("1002"))).toBe("");
    expect(formatFormalRowSubtitle(byBranch("main"))).toBe("수정 파일 3개");
    expect(formatFormalRowSubtitle(byBranch("333"))).toBe("");
    expect(formatFormalRowSubtitle(byBranch("222"))).toBe(
      "PR #6 title · 용인 날씨"
    );
    expect(formatFormalRowSubtitle(byBranch("feat/auth"))).toBe(
      "feat/auth · 체크리스트 확인"
    );
  });

  it("formats section header hints including merged/empty breakdown for reserve", () => {
    const proj = makeProject("p-a", "jjdr");
    const lanes: MatrixProjectLane[] = [
      {
        project: proj,
        cells: [
          makeCell(proj, "/repos/w-urgent", "fix/bug"),
          makeCell(proj, "/repos/w-ready", "feat/ok"),
          makeCell(proj, "/repos/w-empty", "main", { hasAi: false }),
          makeCell(proj, "/repos/w-m1", "done-1", { isMerged: true }),
          makeCell(proj, "/repos/w-m2", "done-2", { isMerged: true }),
        ],
      },
    ];
    const rev = makeAuthoredReview(
      "https://github.com/org/jjdr",
      10,
      "fix/bug",
      "changes_requested"
    );
    const clusters = enrichDispatchWorkersWithPr(lanes, {
      authoredReviewsByBranch: { "fix/bug": [rev] },
      authoredReviewsByPr: { 10: [rev] },
    });
    const list = buildFormalDispatchList({
      clusters,
      listScope: "all",
      activeProjectId: proj.id,
      filter: "all",
      includeRunning: false,
      searchQuery: "",
    });

    expect(formatFormalSectionHint(list.sections[0])).toBe(
      "코멘트·수정요청 우선 처리"
    );
    expect(formatFormalSectionHint(list.sections[1])).toBe(
      "클릭·Enter 즉시 작업 지시"
    );
    expect(formatFormalSectionHint(list.sections[2])).toBe(
      "정리 가능 2 · 빈 슬롯 1"
    );

    // Merged-only & empty-only reserve cases
    expect(
      formatFormalSectionHint({
        ...list.sections[2],
        nodes: list.sections[2].nodes.filter((n) => n.worker.worktree.is_merged),
      })
    ).toBe("정리 가능 2");
    expect(
      formatFormalSectionHint({
        ...list.sections[2],
        nodes: list.sections[2].nodes.filter(
          (n) => !n.worker.worktree.is_merged
        ),
      })
    ).toBe("빈 슬롯 1");
  });

  it("computes wider clamped project column widths across responsive tiers", () => {
    const shortProj = makeProject("p-s", "api");
    const longProj = makeProject("p-l", "very-long-monorepo-project-service-name");
    const shortClusters = enrichDispatchWorkersWithPr(
      [{ project: shortProj, cells: [makeCell(shortProj, "/repos/a", "main")] }],
      {}
    );
    const longClusters = enrichDispatchWorkersWithPr(
      [{ project: longProj, cells: [makeCell(longProj, "/repos/b", "main")] }],
      {}
    );

    expect(computeFormalProjectColWidthPx(shortClusters, "wide")).toBe(184);
    expect(computeFormalProjectColWidthPx(shortClusters, "medium")).toBe(148);
    expect(computeFormalProjectColWidthPx(shortClusters, "compact")).toBe(118);

    expect(computeFormalProjectColWidthPx(longClusters, "wide")).toBe(228);
    expect(computeFormalProjectColWidthPx(longClusters, "medium")).toBe(180);
    expect(computeFormalProjectColWidthPx(longClusters, "compact")).toBe(140);
  });
});
