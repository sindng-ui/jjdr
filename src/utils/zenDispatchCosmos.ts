import type {
  AutoMissionInfo,
  EnrichedSession,
  MatrixProjectLane,
  MissionKind,
  MyAuthoredOpenPr,
  ProjectConfig,
  ReviewRequestWithAssignments,
  RootCardMode,
  WorktreeCardMeta,
} from "../types/domain";
import { isPlainShellTerminal, normalizePath } from "../workers/dashboardLogic";
import { isAutoReviewWorktreePath } from "./radarAutoReview";
import {
  MISSION_KIND_META,
  normalizePrNumber,
  normalizePrUrl,
  resolveEffectiveMission,
} from "./missionDetector";
import { findActionableCommentReviewers } from "./prWorktreeActions";
import { normalizeRepoKey } from "./teamReviews";
import {
  resolveWorktreePrBadge,
  selectWorktreeMatchedOpenPr,
} from "./worktreePrBadge";
import {
  classifyWorkerReadiness,
  type ZenDispatchWorker,
} from "./zenDispatch";

export * from "./zenDispatchCosmosLayout";

export type CosmosOrbitRing = 0 | 1 | 2;

export type CosmosReviewStatus =
  | "changes_requested"
  | "commented"
  | "approved"
  | "open"
  | "none";

export type CosmosWorkerState = "ai_idle" | "running" | "empty";

export type CosmosFilterMode = "all" | "pr" | "changes" | "ai";

export interface CosmosWorkerNode {
  worker: ZenDispatchWorker;
  cardKey: string;
  projectId: string;
  state: CosmosWorkerState;
  displayName: string;
  note: string;
  label: string;
  prNumber: number | null;
  prTitle: string | null;
  prUrl: string | null;
  reviewStatus: CosmosReviewStatus;
  primaryReviewer: string | null;
  actionableCount: number;
  authoredReview: ReviewRequestWithAssignments | null;
  matchedOpenPr: MyAuthoredOpenPr | null;
  orbitRing: CosmosOrbitRing;
  missionKind: MissionKind | null;
}

export interface CosmosProjectCluster {
  project: ProjectConfig;
  nodes: CosmosWorkerNode[];
  availableCount: number;
  idleAiCount: number;
  runningCount: number;
  prNodes: CosmosWorkerNode[];
  hasUrgentReview: boolean;
  hasCommentReview: boolean;
}

export interface EnrichCosmosOptions {
  worktreeMeta?: Record<string, WorktreeCardMeta>;
  autoMissionByWorktree?: Record<string, AutoMissionInfo>;
  recentAckedAt?: Record<string, number>;
  myOpenPrs?: readonly MyAuthoredOpenPr[];
  myOpenPrByProjectBranch?: Record<string, MyAuthoredOpenPr>;
  authoredReviewsByBranch?: Record<string, ReviewRequestWithAssignments[]>;
  authoredReviewsByPr?: Record<number, ReviewRequestWithAssignments[]>;
  rootCardMode?: RootCardMode;
  removingWorktreePaths?: Record<string, true>;
  includeRunning?: boolean;
}

export interface CrossProjectWarpMatch {
  projectId: string;
  cardKey: string;
  node: CosmosWorkerNode;
  exactPr: boolean;
  isCrossProject: boolean;
  /** Number of matching nodes across all non-active projects */
  crossMatchCount: number;
  /** True when live typing is unambiguous enough to auto-warp without pressing Enter */
  shouldAutoWarp: boolean;
}

const KIND_ALIASES: Record<MissionKind, readonly string[]> = {
  dev: ["dev", "개발", "구현", "기능", "feat"],
  review: ["review", "리뷰", "코드리뷰", "검토"],
  fix: ["fix", "수정", "버그", "핫픽스", "bug"],
  refactor: ["refactor", "리팩토링", "리팩터", "정리", "최적화"],
};

const EMPTY_OPEN_PRS: readonly MyAuthoredOpenPr[] = [];
const EMPTY_OPEN_PR_MAP: Record<string, MyAuthoredOpenPr> = {};
const EMPTY_REVIEWS_BY_BRANCH: Record<string, ReviewRequestWithAssignments[]> = {};
const EMPTY_REVIEWS_BY_PR: Record<number, ReviewRequestWithAssignments[]> = {};

function pickPreferredLiveAiSession(
  sessions: readonly EnrichedSession[]
): EnrichedSession | null {
  const aiSessions = sessions.filter(
    (s) => s.terminal.state === "live" && !isPlainShellTerminal(s.terminal)
  );
  if (aiSessions.length === 0) return null;
  if (aiSessions.length === 1) return aiSessions[0];
  return [...aiSessions].sort((a, b) => {
    const ta = a.terminal.status_ms ?? a.terminal.created_ms ?? 0;
    const tb = b.terminal.status_ms ?? b.terminal.created_ms ?? 0;
    return tb - ta;
  })[0];
}

function extractRepoKeyFromUrl(raw?: string | null): string {
  const norm = normalizeRepoKey(raw);
  if (!norm) return "";
  return norm.replace(/\/pull\/\d+.*$/, "").replace(/\/+$/, "");
}

function repoMatchesProject(
  repoUrl: string,
  project: ProjectConfig,
  expectedRepoUrl?: string | null
): boolean {
  const candidateKey = extractRepoKeyFromUrl(repoUrl);
  if (expectedRepoUrl) {
    const expectedKey = extractRepoKeyFromUrl(expectedRepoUrl);
    if (expectedKey && candidateKey && expectedKey === candidateKey) {
      return true;
    }
  }
  const leaf = candidateKey.split("/").pop() ?? "";
  if (!leaf) return false;
  const lowerPath = project.repo_path.toLowerCase();
  return (
    project.name.toLowerCase() === leaf ||
    lowerPath.endsWith(`/${leaf}`) ||
    lowerPath.endsWith(`\\${leaf}`)
  );
}

function pickBestAuthoredReview(
  candidates: readonly ReviewRequestWithAssignments[] | undefined,
  project: ProjectConfig,
  branch: string,
  requireRepoMatch: boolean,
  expectedRepoUrl?: string | null
): ReviewRequestWithAssignments | null {
  if (!candidates || candidates.length === 0) return null;
  const normBranch = branch.trim().toLowerCase();
  const repoMatched = candidates.filter((c) =>
    repoMatchesProject(c.request.repo_url, project, expectedRepoUrl)
  );
  if (requireRepoMatch && repoMatched.length === 0) return null;
  const pool = repoMatched.length > 0 ? repoMatched : candidates;
  const branchExact = pool.filter(
    (c) => c.request.head_branch.trim().toLowerCase() === normBranch
  );
  const finalPool = branchExact.length > 0 ? branchExact : pool;
  if (finalPool.length === 1) return finalPool[0];
  return [...finalPool].sort(
    (a, b) =>
      (b.request.updated_ms ?? b.request.created_ms ?? 0) -
      (a.request.updated_ms ?? a.request.created_ms ?? 0)
  )[0];
}

function resolveReviewSummary(
  prNumber: number | null,
  authoredReview: ReviewRequestWithAssignments | null
): {
  reviewStatus: CosmosReviewStatus;
  primaryReviewer: string | null;
  actionableCount: number;
} {
  if (!authoredReview) {
    return {
      reviewStatus: prNumber !== null ? "open" : "none",
      primaryReviewer: null,
      actionableCount: 0,
    };
  }
  const actionable = findActionableCommentReviewers(authoredReview.assignments);
  if (actionable.length > 0) {
    const hasChangesRequested = actionable.some(
      (a) => a.status === "changes_requested"
    );
    return {
      reviewStatus: hasChangesRequested ? "changes_requested" : "commented",
      primaryReviewer: actionable[0].reviewer_id,
      actionableCount: actionable.length,
    };
  }
  const assignments = authoredReview.assignments;
  const hasApproved = assignments.some((a) => a.status === "approved");
  const hasPending = assignments.some((a) => a.status === "requested");
  if (hasApproved && !hasPending) {
    return {
      reviewStatus: "approved",
      primaryReviewer:
        assignments.find((a) => a.status === "approved")?.reviewer_id ?? null,
      actionableCount: 0,
    };
  }
  return {
    reviewStatus: "open",
    primaryReviewer: assignments[0]?.reviewer_id ?? null,
    actionableCount: 0,
  };
}

export function classifyCosmosOrbitRing(input: {
  isMerged: boolean;
  state: CosmosWorkerState;
  reviewStatus: CosmosReviewStatus;
}): CosmosOrbitRing {
  if (input.isMerged || input.state === "empty") return 2;
  if (
    input.reviewStatus === "changes_requested" ||
    input.reviewStatus === "commented"
  ) {
    return 0;
  }
  return 1;
}

function reviewPriorityRank(status: CosmosReviewStatus): number {
  if (status === "changes_requested") return 0;
  if (status === "commented") return 1;
  if (status === "open") return 2;
  if (status === "approved") return 3;
  return 4;
}

/**
 * Enriches all project lanes with real GitHub open PRs (`myOpenPrByProjectBranch` /
 * `myOpenPrs`) and authored review status (`authoredReviewsByPr` / `authoredReviewsByBranch`)
 * for the 1-screen Cosmic Dispatch switchboard.
 */
export function enrichDispatchWorkersWithPr(
  matrixLanes: readonly MatrixProjectLane[],
  options: EnrichCosmosOptions = {}
): CosmosProjectCluster[] {
  const {
    worktreeMeta = {},
    autoMissionByWorktree = {},
    recentAckedAt = {},
    myOpenPrs = EMPTY_OPEN_PRS,
    myOpenPrByProjectBranch = EMPTY_OPEN_PR_MAP,
    authoredReviewsByBranch = EMPTY_REVIEWS_BY_BRANCH,
    authoredReviewsByPr = EMPTY_REVIEWS_BY_PR,
    rootCardMode,
    removingWorktreePaths,
    includeRunning = false,
  } = options;

  return matrixLanes.map((lane) => {
    const project = lane.project;
    const nodes: CosmosWorkerNode[] = [];
    let availableCount = 0;
    let idleAiCount = 0;
    let runningCount = 0;

    lane.cells.forEach((cell) => {
      const normPath = normalizePath(cell.worktree.path);
      if (removingWorktreePaths?.[normPath]) return;
      if (cell.worktree.is_main && rootCardMode === "hidden") return;
      if (isAutoReviewWorktreePath(cell.worktree.path)) return;

      if (cell.topBucket === "running") runningCount += 1;
      if (cell.topBucket !== "idle" && !(includeRunning && cell.topBucket === "running")) {
        return;
      }

      const cardKey = `wt::${project.id}::${normPath}`;
      const meta = worktreeMeta[normPath];
      const autoMission = autoMissionByWorktree[normPath];
      const aiSession = pickPreferredLiveAiSession(cell.sessions);
      const isRunning = cell.topBucket === "running";
      const state: CosmosWorkerState = isRunning
        ? "running"
        : aiSession
        ? "ai_idle"
        : "empty";

      if (!isRunning) {
        availableCount += 1;
        if (aiSession) idleAiCount += 1;
      }

      const tier: 0 | 1 = aiSession ? 0 : 1;
      const readiness = classifyWorkerReadiness(cell.worktree, aiSession, meta);
      const sessionActivityMs = aiSession
        ? aiSession.terminal.status_ms ?? aiSession.terminal.created_ms ?? 0
        : 0;
      const mruMs = Math.max(recentAckedAt[cardKey] ?? 0, sessionActivityMs);

      const worker: ZenDispatchWorker = {
        cardKey,
        normWtPath: normPath,
        project,
        worktree: cell.worktree,
        sessions: cell.sessions,
        aiSession,
        tier,
        readiness,
        mruMs,
      };

      const displayName = meta?.display_name?.trim() || "";
      const note = meta?.note?.trim() || "";
      const label = displayName || cell.worktree.branch || "main";

      const matchedOpenPr =
        selectWorktreeMatchedOpenPr(
          cell.worktree.is_main,
          project.id,
          cell.worktree.branch,
          meta,
          myOpenPrs,
          myOpenPrByProjectBranch
        ) ?? null;

      // Empty titleText ensures PR# resolves even if displayName already starts with `#N`
      const resolvedBadge = resolveWorktreePrBadge({
        isMain: cell.worktree.is_main,
        worktreePath: cell.worktree.path,
        titleText: "",
        cardMeta: meta,
        matchedOpenPr: matchedOpenPr ?? undefined,
      });

      const mission = resolveEffectiveMission(meta, autoMission, {
        branch: cell.worktree.branch,
        statusMsg: aiSession?.terminal.status?.msg,
        previewLines: aiSession?.previewLines,
      });

      const expectedRepoUrl = matchedOpenPr?.repo_url ?? resolvedBadge?.prUrl ?? null;
      const branchReviewCandidates =
        !cell.worktree.is_main && !meta?.pr_badge_hidden && cell.worktree.branch
          ? authoredReviewsByBranch[cell.worktree.branch]
          : undefined;
      const branchMatchedReview = pickBestAuthoredReview(
        branchReviewCandidates,
        project,
        cell.worktree.branch,
        true,
        expectedRepoUrl
      );

      const prNumber =
        resolvedBadge?.prNumber ??
        (branchMatchedReview
          ? normalizePrNumber(branchMatchedReview.request.pr_number)
          : null) ??
        (!cell.worktree.is_main && !meta?.pr_badge_hidden
          ? mission.prNumber
          : null);

      const authoredReview =
        prNumber !== null
          ? pickBestAuthoredReview(
              authoredReviewsByPr[prNumber],
              project,
              cell.worktree.branch,
              true,
              expectedRepoUrl
            ) ?? branchMatchedReview
          : branchMatchedReview;

      const prTitle =
        resolvedBadge?.prTitle ??
        authoredReview?.request.pr_title?.trim() ??
        matchedOpenPr?.pr_title?.trim() ??
        null;
      const prUrl =
        resolvedBadge?.prUrl ??
        normalizePrUrl(authoredReview?.request.pr_url) ??
        normalizePrUrl(matchedOpenPr?.pr_url) ??
        mission.prUrl ??
        null;

      const { reviewStatus, primaryReviewer, actionableCount } =
        resolveReviewSummary(prNumber, authoredReview);

      const orbitRing = classifyCosmosOrbitRing({
        isMerged: cell.worktree.is_merged,
        state,
        reviewStatus,
      });

      nodes.push({
        worker,
        cardKey,
        projectId: project.id,
        state,
        displayName,
        note,
        label,
        prNumber,
        prTitle,
        prUrl,
        reviewStatus,
        primaryReviewer,
        actionableCount,
        authoredReview,
        matchedOpenPr,
        orbitRing,
        missionKind: mission.kind,
      });
    });

    nodes.sort((a, b) => {
      if (a.orbitRing !== b.orbitRing) return a.orbitRing - b.orbitRing;
      const rA = reviewPriorityRank(a.reviewStatus);
      const rB = reviewPriorityRank(b.reviewStatus);
      if (rA !== rB) return rA - rB;
      const hasPrA = a.prNumber !== null ? 0 : 1;
      const hasPrB = b.prNumber !== null ? 0 : 1;
      if (hasPrA !== hasPrB) return hasPrA - hasPrB;
      if (a.worker.mruMs !== b.worker.mruMs) return b.worker.mruMs - a.worker.mruMs;
      return a.label.localeCompare(b.label);
    });

    const prNodes = nodes
      .filter((n) => n.prNumber !== null && !n.worker.worktree.is_merged)
      .sort(
        (a, b) =>
          reviewPriorityRank(a.reviewStatus) - reviewPriorityRank(b.reviewStatus) ||
          (b.prNumber ?? 0) - (a.prNumber ?? 0)
      );

    return {
      project,
      nodes,
      availableCount,
      idleAiCount,
      runningCount,
      prNodes,
      hasUrgentReview: prNodes.some((n) => n.reviewStatus === "changes_requested"),
      hasCommentReview: prNodes.some((n) => n.reviewStatus === "commented"),
    };
  });
}

export function passesCosmosFilter(
  node: CosmosWorkerNode,
  filter: CosmosFilterMode,
  includeRunning: boolean
): boolean {
  if (!includeRunning && node.state === "running") return false;
  if (filter === "pr") return node.prNumber !== null;
  if (filter === "changes") {
    return (
      node.reviewStatus === "changes_requested" ||
      node.reviewStatus === "commented"
    );
  }
  if (filter === "ai") return node.state === "ai_idle";
  return true;
}

export function extractPrDigits(raw: string): string | null {
  const m = /^(?:pr|mr)?#?(\d{1,7})$/i.exec(raw.trim());
  return m ? m[1] : null;
}

export function scoreCosmosQueryMatch(
  node: CosmosWorkerNode,
  rawQuery: string
): { matched: boolean; score: number; exactPr: boolean } {
  const trimmed = rawQuery.trim();
  if (!trimmed) return { matched: true, score: 0, exactPr: false };

  const tokens = trimmed
    .split(/\s+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

  const prDigits = node.prNumber !== null ? String(node.prNumber) : "";
  const lowName = node.displayName.toLowerCase();
  const lowBranch = (node.worker.worktree.branch || "").toLowerCase();
  const lowProject = node.worker.project.name.toLowerCase();
  const lowTitle = (node.prTitle || "").toLowerCase();
  const lowReviewer = (node.primaryReviewer || "").toLowerCase();
  const lowNote = node.note.toLowerCase();
  const kindTerms = node.missionKind
    ? [
        MISSION_KIND_META[node.missionKind].label.toLowerCase(),
        ...KIND_ALIASES[node.missionKind],
      ]
    : [];

  let totalScore = 0;
  let exactPr = false;

  for (const tok of tokens) {
    let best = 0;
    const qDigits = extractPrDigits(tok);
    if (qDigits && prDigits) {
      if (prDigits === qDigits) {
        best = Math.max(best, 120);
        exactPr = true;
      } else if (prDigits.includes(qDigits)) {
        best = Math.max(best, 92);
      }
    }
    if (lowName && lowName.includes(tok)) {
      best = Math.max(best, lowName.startsWith(tok) ? 88 : 78);
    }
    if (lowBranch && lowBranch.includes(tok)) {
      best = Math.max(best, lowBranch.startsWith(tok) ? 82 : 72);
    }
    if (lowTitle && lowTitle.includes(tok)) best = Math.max(best, 70);
    const reviewerTok = tok.replace(/^@/, "");
    if (reviewerTok && lowReviewer && lowReviewer.includes(reviewerTok)) {
      best = Math.max(best, 66);
    }
    if (kindTerms.some((term) => term.includes(tok))) best = Math.max(best, 62);
    if (lowProject.includes(tok)) {
      best = Math.max(best, lowProject.startsWith(tok) ? 60 : 52);
    }
    if (lowNote && lowNote.includes(tok)) best = Math.max(best, 44);
    if (best === 0) return { matched: false, score: 0, exactPr: false };
    totalScore += best;
  }

  return { matched: true, score: totalScore, exactPr };
}

/**
 * Finds the best match for a live search query across the active project and all
 * collapsed projects (active exact PR -> cross-project exact PR -> active -> cross).
 */
export function findCrossProjectWarpMatch(
  clusters: readonly CosmosProjectCluster[],
  activeProjectId: string | null,
  rawQuery: string,
  filter: CosmosFilterMode,
  includeRunning: boolean
): CrossProjectWarpMatch | null {
  const q = rawQuery.trim();
  if (!q) return null;

  let bestActiveExactPr: Omit<
    CrossProjectWarpMatch,
    "crossMatchCount" | "shouldAutoWarp"
  > | null = null;
  let bestActive: {
    match: Omit<CrossProjectWarpMatch, "crossMatchCount" | "shouldAutoWarp">;
    score: number;
  } | null = null;
  let bestCrossExactPr: Omit<
    CrossProjectWarpMatch,
    "crossMatchCount" | "shouldAutoWarp"
  > | null = null;
  let bestCross: {
    match: Omit<CrossProjectWarpMatch, "crossMatchCount" | "shouldAutoWarp">;
    score: number;
  } | null = null;
  let activeMatchCount = 0;
  let crossMatchCount = 0;

  for (const cluster of clusters) {
    const isCross = cluster.project.id !== activeProjectId;
    for (const node of cluster.nodes) {
      if (!passesCosmosFilter(node, filter, includeRunning)) continue;
      const res = scoreCosmosQueryMatch(node, q);
      if (!res.matched) continue;
      const candidate = {
        projectId: cluster.project.id,
        cardKey: node.cardKey,
        node,
        exactPr: res.exactPr,
        isCrossProject: isCross,
      };
      if (!isCross) {
        activeMatchCount += 1;
        if (res.exactPr && !bestActiveExactPr) bestActiveExactPr = candidate;
        if (!bestActive || res.score > bestActive.score) {
          bestActive = { match: candidate, score: res.score };
        }
      } else {
        crossMatchCount += 1;
        if (res.exactPr && !bestCrossExactPr) bestCrossExactPr = candidate;
        if (!bestCross || res.score > bestCross.score) {
          bestCross = { match: candidate, score: res.score };
        }
      }
    }
  }

  const picked =
    bestActiveExactPr ??
    bestCrossExactPr ??
    bestActive?.match ??
    bestCross?.match ??
    null;
  if (!picked) return null;

  const totalMatches = activeMatchCount + crossMatchCount;
  const qDigits = extractPrDigits(q);
  let shouldAutoWarp = false;
  if (picked.isCrossProject) {
    if (picked.exactPr) {
      shouldAutoWarp =
        q.startsWith("#") ||
        (qDigits !== null && qDigits.length >= 2) ||
        totalMatches === 1;
    } else {
      shouldAutoWarp =
        q.length >= 3 && activeMatchCount === 0 && crossMatchCount === 1;
    }
  }

  return {
    ...picked,
    crossMatchCount,
    shouldAutoWarp,
  };
}
