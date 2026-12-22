import { describe, expect, it } from "vitest";
import type {
  EnrichedSession,
  MatrixProjectLane,
  MatrixWorktreeCell,
  MyAuthoredOpenPr,
  ProjectConfig,
  ReviewRequestWithAssignments,
  TerminalInfo,
  WorktreeInfo,
} from "../types/domain";
import {
  classifyCosmosOrbitRing,
  computeCosmosLayout,
  COSMOS_ACTIVE_CENTER,
  enrichDispatchWorkersWithPr,
  findCrossProjectWarpMatch,
  getCollapsedProjectClusters,
  getLastZenDispatchCardKey,
  MAX_VISIBLE_COSMOS_NODES,
  paginateCollapsedProjects,
  pickInitialCosmosProjectId,
  readStoredDispatchCosmosPrefs,
  scoreCosmosQueryMatch,
  setLastZenDispatchCardKey,
  writeStoredDispatchCosmosPrefs,
  writeStoredDispatchViewMode,
  ZEN_DISPATCH_COSMOS_PREFS_KEY,
} from "./zenDispatchCosmos";

function makeProject(id: string, name: string, color = "#7c8cf8"): ProjectConfig {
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
  bucket: "idle" | "running" = "idle"
): EnrichedSession {
  const terminal: TerminalInfo = {
    address,
    labels: { "jjdr.project": project.id, "jjdr.agent": "claude" },
    argv: ["claude"],
    cwd: worktree.path,
    state: "live",
    created_ms: 1_000,
    status_ms: 2_000,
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
    bucket?: "idle" | "running" | "ready" | "needs_you";
    isMerged?: boolean;
    isMain?: boolean;
  } = {}
): MatrixWorktreeCell {
  const wt = makeWorktree(wtPath, branch, {
    is_merged: opts.isMerged ?? false,
    is_main: opts.isMain ?? false,
  });
  const topBucket = opts.bucket ?? "idle";
  const sessions =
    opts.hasAi === false
      ? []
      : [
          makeAiSession(
            `term:${branch}`,
            project,
            wt,
            topBucket === "running" ? "running" : "idle"
          ),
        ];
  return {
    worktree: wt,
    sessions,
    topBucket,
  };
}

function makeAuthoredReview(
  repoUrl: string,
  prNumber: number,
  headBranch: string,
  statuses: Array<{ reviewer: string; status: "changes_requested" | "commented" | "approved" | "requested" }>
): ReviewRequestWithAssignments {
  return {
    request: {
      request_id: `req-${prNumber}`,
      repo_url: repoUrl,
      pr_number: prNumber,
      pr_url: `${repoUrl}/pull/${prNumber}`,
      pr_title: `PR #${prNumber} title`,
      base_branch: "main",
      head_branch: headBranch,
      head_sha: "deadbeef",
      author_id: "me",
      created_ms: 10_000,
      updated_ms: 20_000,
    },
    assignments: statuses.map((s) => ({
      request_id: `req-${prNumber}`,
      reviewer_id: s.reviewer,
      status: s.status,
      updated_ms: 20_000,
    })),
  };
}

describe("zenDispatchCosmos", () => {
  it("classifies worktrees into 3 orbits (inner review PR, middle open/idle AI, outer dormant/merged)", () => {
    expect(
      classifyCosmosOrbitRing({
        isMerged: false,
        state: "ai_idle",
        reviewStatus: "changes_requested",
      })
    ).toBe(0);
    expect(
      classifyCosmosOrbitRing({
        isMerged: false,
        state: "ai_idle",
        reviewStatus: "commented",
      })
    ).toBe(0);
    expect(
      classifyCosmosOrbitRing({
        isMerged: false,
        state: "ai_idle",
        reviewStatus: "open",
      })
    ).toBe(1);
    expect(
      classifyCosmosOrbitRing({
        isMerged: false,
        state: "ai_idle",
        reviewStatus: "approved",
      })
    ).toBe(1);
    expect(
      classifyCosmosOrbitRing({
        isMerged: false,
        state: "ai_idle",
        reviewStatus: "none",
      })
    ).toBe(1);
    expect(
      classifyCosmosOrbitRing({
        isMerged: false,
        state: "empty",
        reviewStatus: "changes_requested",
      })
    ).toBe(2);
    expect(
      classifyCosmosOrbitRing({
        isMerged: true,
        state: "ai_idle",
        reviewStatus: "changes_requested",
      })
    ).toBe(2);
  });

  it("matches myOpenPrByProjectBranch and authoredReviewsByPr/Branch into rich CosmosWorkerNodes", () => {
    const p1 = makeProject("p1", "jjdr");
    const lane: MatrixProjectLane = {
      project: p1,
      cells: [
        makeCell(p1, "/repos/jjdr-wt-1", "feat/zen-dispatch", { hasAi: true }),
        makeCell(p1, "/repos/jjdr-wt-2", "fix/poller", { hasAi: true }),
        makeCell(p1, "/repos/jjdr-wt-3", "chore/idle-slot", { hasAi: false }),
        makeCell(p1, "/repos/jjdr-wt-4", "feat/running-task", {
          hasAi: true,
          bucket: "running",
        }),
      ],
    };

    const openPr: MyAuthoredOpenPr = {
      repo_url: "https://github.com/org/jjdr",
      project_ids: ["p1"],
      pr_number: 482,
      pr_url: "https://github.com/org/jjdr/pull/482",
      pr_title: "Zen Dispatch Cosmos",
      head_branch: "feat/zen-dispatch",
      author_id: "me",
      updated_ms: 30_000,
    };
    const rev482 = makeAuthoredReview(
      "https://github.com/org/jjdr",
      482,
      "feat/zen-dispatch",
      [{ reviewer: "kim", status: "changes_requested" }]
    );
    const rev495 = makeAuthoredReview(
      "https://github.com/org/jjdr",
      495,
      "fix/poller",
      [{ reviewer: "lee", status: "commented" }]
    );

    const clusters = enrichDispatchWorkersWithPr([lane], {
      worktreeMeta: {
        "/repos/jjdr-wt-1": { display_name: "#482 젠 개편" },
      },
      myOpenPrs: [openPr],
      myOpenPrByProjectBranch: { "p1::feat/zen-dispatch": openPr },
      authoredReviewsByPr: { 482: [rev482], 495: [rev495] },
      authoredReviewsByBranch: { "fix/poller": [rev495] },
      includeRunning: false,
    });

    expect(clusters).toHaveLength(1);
    const c = clusters[0];
    expect(c.nodes).toHaveLength(3); // running excluded when includeRunning=false
    expect(c.runningCount).toBe(1);
    expect(c.hasUrgentReview).toBe(true);

    const n482 = c.nodes.find((n) => n.prNumber === 482);
    expect(n482).toBeDefined();
    expect(n482?.reviewStatus).toBe("changes_requested");
    expect(n482?.primaryReviewer).toBe("kim");
    expect(n482?.orbitRing).toBe(0);
    expect(n482?.authoredReview?.request.pr_number).toBe(482);

    const n495 = c.nodes.find((n) => n.prNumber === 495);
    expect(n495).toBeDefined();
    expect(n495?.reviewStatus).toBe("commented");
    expect(n495?.orbitRing).toBe(0);

    const dormant = c.nodes.find((n) => n.worker.worktree.branch === "chore/idle-slot");
    expect(dormant?.state).toBe("empty");
    expect(dormant?.orbitRing).toBe(2);

    // Include running toggle brings running worktree in
    const withRunning = enrichDispatchWorkersWithPr([lane], {
      includeRunning: true,
    });
    expect(withRunning[0].nodes.some((n) => n.state === "running")).toBe(true);
  });

  it("keeps all nodes strictly inside x:12..88 and y:12..64 without core overlap and caps at 14", () => {
    const p1 = makeProject("p1", "jjdr");
    const cells: MatrixWorktreeCell[] = [];
    for (let i = 0; i < 18; i++) {
      cells.push(
        makeCell(p1, `/repos/jjdr-wt-${i}`, `feat/branch-${i}`, {
          hasAi: i < 12,
        })
      );
    }
    const [cluster] = enrichDispatchWorkersWithPr([{ project: p1, cells }]);

    const pinnedKey = cluster.nodes[16].cardKey;
    const layoutA = computeCosmosLayout(cluster.nodes, "p1", 2026, pinnedKey);
    const layoutB = computeCosmosLayout(cluster.nodes, "p1", 2026, pinnedKey);
    const layoutOtherSeed = computeCosmosLayout(cluster.nodes, "p1", 7777, pinnedKey);

    expect(layoutA.visibleNodes).toHaveLength(MAX_VISIBLE_COSMOS_NODES);
    expect(layoutA.overflowCount).toBe(4);
    expect(layoutA.visibleNodes.some((n) => n.cardKey === pinnedKey)).toBe(true);

    for (const node of layoutA.visibleNodes) {
      const pos = layoutA.positions[node.cardKey];
      expect(pos).toBeDefined();
      expect(pos.x).toBeGreaterThanOrEqual(12);
      expect(pos.x).toBeLessThanOrEqual(88);
      expect(pos.y).toBeGreaterThanOrEqual(12);
      expect(pos.y).toBeLessThanOrEqual(64);
      // Determinism
      expect(pos.x).toBeCloseTo(layoutB.positions[node.cardKey].x, 5);
      expect(pos.y).toBeCloseTo(layoutB.positions[node.cardKey].y, 5);
      // Avoid sitting directly on top of center core (50, 37)
      const distFromCore = Math.hypot(
        pos.x - COSMOS_ACTIVE_CENTER.x,
        pos.y - COSMOS_ACTIVE_CENTER.y
      );
      expect(distFromCore).toBeGreaterThan(8);
    }

    // Re-seeding actually moves at least one node
    const moved = layoutA.visibleNodes.some((n) => {
      const a = layoutA.positions[n.cardKey];
      const b = layoutOtherSeed.positions[n.cardKey];
      return Math.hypot(a.x - b.x, a.y - b.y) > 0.5;
    });
    expect(moved).toBe(true);
  });

  it("finds cross-project PR matches via findCrossProjectWarpMatch", () => {
    const p1 = makeProject("p1", "jjdr");
    const p2 = makeProject("p2", "api-server");

    const pr1204: MyAuthoredOpenPr = {
      repo_url: "https://github.com/org/api-server",
      project_ids: ["p2"],
      pr_number: 1204,
      pr_url: "https://github.com/org/api-server/pull/1204",
      pr_title: "Fix token refresh lock",
      head_branch: "fix/token-refresh",
      author_id: "me",
      updated_ms: 40_000,
    };

    const clusters = enrichDispatchWorkersWithPr(
      [
        {
          project: p1,
          cells: [makeCell(p1, "/repos/jjdr-1", "feat/ui")],
        },
        {
          project: p2,
          cells: [makeCell(p2, "/repos/api-1", "fix/token-refresh")],
        },
      ],
      {
        myOpenPrs: [pr1204],
        myOpenPrByProjectBranch: { "p2::fix/token-refresh": pr1204 },
      }
    );

    const match = findCrossProjectWarpMatch(clusters, "p1", "#1204", "all", false);
    expect(match).not.toBeNull();
    expect(match?.isCrossProject).toBe(true);
    expect(match?.projectId).toBe("p2");
    expect(match?.exactPr).toBe(true);
    expect(match?.node.prNumber).toBe(1204);
  });

  it("sorts collapsed projects by urgent review priority and paginates >4 projects cleanly", () => {
    const projects = [
      makeProject("p0", "active-proj"),
      makeProject("p1", "plain-a"),
      makeProject("p2", "plain-b"),
      makeProject("p3", "urgent-proj"),
      makeProject("p4", "plain-c"),
      makeProject("p5", "plain-d"),
      makeProject("p6", "plain-e"),
    ];
    const lanes: MatrixProjectLane[] = projects.map((p) => ({
      project: p,
      cells: [makeCell(p, `/repos/${p.name}-wt`, "feat/work")],
    }));

    const urgentRev = makeAuthoredReview(
      "https://github.com/org/urgent-proj",
      310,
      "feat/work",
      [{ reviewer: "park", status: "changes_requested" }]
    );

    const clusters = enrichDispatchWorkersWithPr(lanes, {
      authoredReviewsByBranch: { "feat/work": [urgentRev] },
      authoredReviewsByPr: { 310: [urgentRev] },
    });

    const collapsed = getCollapsedProjectClusters(clusters, "p0");
    expect(collapsed).toHaveLength(6);
    expect(collapsed[0].project.id).toBe("p3"); // urgent review rises to first page

    const page0 = paginateCollapsedProjects(collapsed, 0);
    expect(page0.totalPages).toBe(2);
    expect(page0.items).toHaveLength(4);
    expect(page0.positions["p3"].y).toBeGreaterThanOrEqual(85);

    const page1 = paginateCollapsedProjects(collapsed, 1);
    expect(page1.items).toHaveLength(2);
    expect(Object.keys(page1.positions)).toHaveLength(2);
  });

  it("picks initial project with priority: preferred -> stored -> urgent -> available -> first", () => {
    const p1 = makeProject("p1", "empty-proj");
    const p2 = makeProject("p2", "urgent-proj");
    const p3 = makeProject("p3", "standby-proj");
    const rev = makeAuthoredReview(
      "https://github.com/org/urgent-proj",
      77,
      "fix/urgent",
      [{ reviewer: "choi", status: "changes_requested" }]
    );
    const clusters = enrichDispatchWorkersWithPr(
      [
        { project: p1, cells: [] },
        { project: p2, cells: [makeCell(p2, "/r/p2", "fix/urgent")] },
        { project: p3, cells: [makeCell(p3, "/r/p3", "feat/standby")] },
      ],
      {
        authoredReviewsByBranch: { "fix/urgent": [rev] },
        authoredReviewsByPr: { 77: [rev] },
      }
    );

    expect(pickInitialCosmosProjectId(clusters, "p3", "p1")).toBe("p3");
    expect(pickInitialCosmosProjectId(clusters, null, "p1")).toBe("p1");
    expect(pickInitialCosmosProjectId(clusters, null, "missing")).toBe("p2");
  });

  it("prevents cross-repo PR number collisions and ignores mission PR numbers on ROOT worktrees", () => {
    const pFrontend = makeProject("p-fe", "frontend-app");
    const pBackend = makeProject("p-be", "backend-api");
    const feOpenPr42: MyAuthoredOpenPr = {
      repo_url: "https://github.com/org/frontend-app",
      project_ids: ["p-fe"],
      pr_number: 42,
      pr_url: "https://github.com/org/frontend-app/pull/42",
      pr_title: "Frontend PR 42",
      head_branch: "feat/fe-42",
      author_id: "me",
      updated_ms: 50_000,
    };
    // Project B ALSO has PR #42 with changes_requested
    const beReview42 = makeAuthoredReview(
      "https://github.com/org/backend-api",
      42,
      "fix/be-42",
      [{ reviewer: "kim", status: "changes_requested" }]
    );

    const clusters = enrichDispatchWorkersWithPr(
      [
        {
          project: pFrontend,
          cells: [
            makeCell(pFrontend, "/repos/frontend-app", "main", { isMain: true }),
            makeCell(pFrontend, "/repos/frontend-wt-42", "feat/fe-42"),
          ],
        },
        {
          project: pBackend,
          cells: [makeCell(pBackend, "/repos/backend-wt-42", "fix/be-42")],
        },
      ],
      {
        myOpenPrs: [feOpenPr42],
        myOpenPrByProjectBranch: { "p-fe::feat/fe-42": feOpenPr42 },
        authoredReviewsByPr: { 42: [beReview42] },
        authoredReviewsByBranch: { "fix/be-42": [beReview42] },
        autoMissionByWorktree: {
          "/repos/frontend-app": {
            kind: "dev",
            prNumber: 999,
            prUrl: "https://github.com/org/frontend-app/pull/999",
            source: "preview",
            updatedAt: 50_000,
          },
        },
      }
    );

    const feRoot = clusters[0].nodes.find((n) => n.worker.worktree.is_main);
    expect(feRoot?.prNumber).toBeNull();

    const fe42 = clusters[0].nodes.find((n) => n.worker.worktree.branch === "feat/fe-42");
    expect(fe42?.prNumber).toBe(42);
    expect(fe42?.authoredReview).toBeNull();
    expect(fe42?.reviewStatus).toBe("open");
    expect(fe42?.prUrl).toBe("https://github.com/org/frontend-app/pull/42");

    const be42 = clusters[1].nodes.find((n) => n.worker.worktree.branch === "fix/be-42");
    expect(be42?.prNumber).toBe(42);
    expect(be42?.reviewStatus).toBe("changes_requested");
    expect(be42?.primaryReviewer).toBe("kim");
  });

  it("matches authored reviews via matchedOpenPr repo_url even when local folder name differs", () => {
    const localProj: ProjectConfig = {
      ...makeProject("p-custom", "my-local-alias"),
      repo_path: "/repos/custom-checkout-dir",
    };
    const openPr: MyAuthoredOpenPr = {
      repo_url: "https://github.com/org/real-remote-repo",
      project_ids: ["p-custom"],
      pr_number: 88,
      pr_url: "https://github.com/org/real-remote-repo/pull/88",
      pr_title: "Remote Repo PR",
      head_branch: "feat/remote",
      author_id: "me",
      updated_ms: 60_000,
    };
    const rev88 = makeAuthoredReview(
      "https://github.com/org/real-remote-repo",
      88,
      "feat/remote",
      [{ reviewer: "han", status: "commented" }]
    );

    const [cluster] = enrichDispatchWorkersWithPr(
      [{ project: localProj, cells: [makeCell(localProj, "/repos/wt-88", "feat/remote")] }],
      {
        myOpenPrs: [openPr],
        myOpenPrByProjectBranch: { "p-custom::feat/remote": openPr },
        authoredReviewsByPr: { 88: [rev88] },
      }
    );

    expect(cluster.nodes[0].reviewStatus).toBe("commented");
    expect(cluster.nodes[0].primaryReviewer).toBe("han");
  });

  it("avoids premature cross-project auto-warp on ambiguous single digits and ignores bare '@'", () => {
    const p1 = makeProject("p1", "active");
    const p2 = makeProject("p2", "service-a");
    const p3 = makeProject("p3", "service-b");
    const pr1204: MyAuthoredOpenPr = {
      repo_url: "https://github.com/org/service-a",
      project_ids: ["p2"],
      pr_number: 1204,
      pr_url: "https://github.com/org/service-a/pull/1204",
      pr_title: "Fix lock",
      head_branch: "fix/lock",
      author_id: "me",
      updated_ms: 10_000,
    };
    const pr15: MyAuthoredOpenPr = {
      repo_url: "https://github.com/org/service-b",
      project_ids: ["p3"],
      pr_number: 15,
      pr_url: "https://github.com/org/service-b/pull/15",
      pr_title: "Update docs",
      head_branch: "docs/update",
      author_id: "me",
      updated_ms: 10_000,
    };
    const rev15 = makeAuthoredReview(
      "https://github.com/org/service-b",
      15,
      "docs/update",
      [{ reviewer: "park", status: "commented" }]
    );

    const clusters = enrichDispatchWorkersWithPr(
      [
        { project: p1, cells: [makeCell(p1, "/repos/p1-wt", "feat/home")] },
        { project: p2, cells: [makeCell(p2, "/repos/p2-wt", "fix/lock")] },
        { project: p3, cells: [makeCell(p3, "/repos/p3-wt", "docs/update")] },
      ],
      {
        myOpenPrs: [pr1204, pr15],
        myOpenPrByProjectBranch: {
          "p2::fix/lock": pr1204,
          "p3::docs/update": pr15,
        },
        authoredReviewsByPr: { 15: [rev15] },
      }
    );

    // Typing just "1" matches both #1204 and #15 across collapsed projects -> do NOT auto-warp yet
    const singleDigit = findCrossProjectWarpMatch(clusters, "p1", "1", "all", false);
    expect(singleDigit?.isCrossProject).toBe(true);
    expect(singleDigit?.crossMatchCount).toBe(2);
    expect(singleDigit?.shouldAutoWarp).toBe(false);

    // Completing "1204" is an exact >=2-digit PR match -> auto-warp immediately
    const exactMatch = findCrossProjectWarpMatch(clusters, "p1", "1204", "all", false);
    expect(exactMatch?.projectId).toBe("p2");
    expect(exactMatch?.exactPr).toBe(true);
    expect(exactMatch?.shouldAutoWarp).toBe(true);

    // Bare "@" must NOT match reviewed nodes
    const reviewedNode = clusters[2].nodes[0];
    expect(scoreCosmosQueryMatch(reviewedNode, "@").matched).toBe(false);
    expect(scoreCosmosQueryMatch(reviewedNode, "@park").matched).toBe(true);
  });

  it("keeps horizontal layout bounds symmetric inside 15..85%", () => {
    const p1 = makeProject("p1", "jjdr");
    const cells = Array.from({ length: 14 }, (_, i) =>
      makeCell(p1, `/repos/jjdr-wt-${i}`, `feat/sym-${i}`, { hasAi: true })
    );
    const [cluster] = enrichDispatchWorkersWithPr([{ project: p1, cells }]);
    const layout = computeCosmosLayout(cluster.nodes, "p1", 2026);
    for (const node of layout.visibleNodes) {
      const pos = layout.positions[node.cardKey];
      expect(pos.x).toBeGreaterThanOrEqual(15);
      expect(pos.x).toBeLessThanOrEqual(85);
      expect(pos.y).toBeGreaterThanOrEqual(12);
      expect(pos.y).toBeLessThanOrEqual(64);
    }
  });

  it("rejects reviews from a different GitHub org sharing the same leaf repo name when expectedRepoUrl is known", () => {
    const proj = makeProject("p-org-a", "service");
    const openPrOrgA: MyAuthoredOpenPr = {
      repo_url: "https://github.com/org-a/service",
      project_ids: ["p-org-a"],
      pr_number: 77,
      pr_url: "https://github.com/org-a/service/pull/77",
      pr_title: "Org A feature",
      head_branch: "feat/shared-name",
      author_id: "me",
      updated_ms: 50_000,
    };
    const foreignReviewOrgB = makeAuthoredReview(
      "https://github.com/org-b/service",
      77,
      "feat/shared-name",
      [{ reviewer: "stranger", status: "changes_requested" }]
    );

    const [cluster] = enrichDispatchWorkersWithPr(
      [
        {
          project: proj,
          cells: [makeCell(proj, "/repos/service-wt-77", "feat/shared-name")],
        },
      ],
      {
        myOpenPrs: [openPrOrgA],
        myOpenPrByProjectBranch: { "p-org-a::feat/shared-name": openPrOrgA },
        authoredReviewsByPr: { 77: [foreignReviewOrgB] },
        authoredReviewsByBranch: { "feat/shared-name": [foreignReviewOrgB] },
      }
    );

    expect(cluster.nodes[0].prNumber).toBe(77);
    expect(cluster.nodes[0].authoredReview).toBeNull();
    expect(cluster.nodes[0].reviewStatus).toBe("open");
  });

  it("finds and promotes overflow (>14) worktrees into visible layout when searched by branch name", () => {
    const p1 = makeProject("p1", "jjdr");
    const cells = Array.from({ length: 18 }, (_, i) =>
      makeCell(
        p1,
        `/repos/jjdr-wt-${i}`,
        i === 16 ? "feat/hidden-payment-flow" : `feat/slot-${String(i).padStart(2, "0")}`,
        { hasAi: i < 14 }
      )
    );
    const [cluster] = enrichDispatchWorkersWithPr([{ project: p1, cells }]);
    expect(cluster.nodes.length).toBe(18);

    // Confirm hidden node sits beyond the 14-node cap by default
    const baseLayout = computeCosmosLayout(cluster.nodes, "p1", 2026, null);
    expect(baseLayout.visibleNodes.length).toBe(MAX_VISIBLE_COSMOS_NODES);
    expect(baseLayout.overflowCount).toBe(4);
    expect(
      baseLayout.visibleNodes.some(
        (n) => n.worker.worktree.branch === "feat/hidden-payment-flow"
      )
    ).toBe(false);

    // Search across full filteredActiveNodes (as ZenDispatchCosmosStage does) -> promote pinned key
    let bestKey: string | null = null;
    let bestScore = -1;
    for (const node of cluster.nodes) {
      const res = scoreCosmosQueryMatch(node, "payment");
      if (res.matched && res.score > bestScore) {
        bestScore = res.score;
        bestKey = node.cardKey;
      }
    }
    expect(bestKey).not.toBeNull();

    const pinnedLayout = computeCosmosLayout(cluster.nodes, "p1", 2026, bestKey);
    expect(pinnedLayout.visibleNodes.some((n) => n.cardKey === bestKey)).toBe(true);
    expect(pinnedLayout.positions[bestKey!]).toBeDefined();
  });

  it("persists drawerOpen in ZenDispatchCosmosPrefs across viewMode switches and tracks session lastCardKey", () => {
    const storeMap = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storeMap.set(k, v);
        },
      },
    };
    try {
      // Legacy payload without drawerOpen defaults safely to false
      storeMap.set(
        ZEN_DISPATCH_COSMOS_PREFS_KEY,
        JSON.stringify({ lastProjectId: "p1", viewMode: "cosmos" })
      );
      expect(readStoredDispatchCosmosPrefs().drawerOpen).toBe(false);

      writeStoredDispatchCosmosPrefs({
        ...readStoredDispatchCosmosPrefs(),
        drawerOpen: true,
        lastProjectId: "p2",
      });
      expect(readStoredDispatchCosmosPrefs()).toMatchObject({
        drawerOpen: true,
        lastProjectId: "p2",
        viewMode: "cosmos",
      });

      // Toggling cosmos <-> list must preserve drawerOpen
      writeStoredDispatchViewMode("list");
      expect(readStoredDispatchCosmosPrefs()).toMatchObject({
        drawerOpen: true,
        viewMode: "list",
      });

      setLastZenDispatchCardKey("wt::p2::/repos/b");
      expect(getLastZenDispatchCardKey()).toBe("wt::p2::/repos/b");
      setLastZenDispatchCardKey(null);
      expect(getLastZenDispatchCardKey()).toBeNull();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window: unknown }).window = prevWindow;
      }
    }
  });
});
