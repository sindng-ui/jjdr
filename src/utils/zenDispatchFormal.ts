import {
  findCrossProjectWarpMatch,
  passesCosmosFilter,
  scoreCosmosQueryMatch,
  type CosmosFilterMode,
  type CosmosProjectCluster,
  type CosmosReviewStatus,
  type CosmosWorkerNode,
  type CrossProjectWarpMatch,
  type ZenDispatchListScope,
} from "./zenDispatchCosmos";

export type FormalWidthTier = "compact" | "medium" | "wide";

export const FORMAL_COMPACT_MAX_PX = 480;
export const FORMAL_WIDE_MIN_PX = 720;

export function resolveFormalWidthTier(widthPx: number): FormalWidthTier {
  if (!Number.isFinite(widthPx) || widthPx < FORMAL_COMPACT_MAX_PX) {
    return "compact";
  }
  if (widthPx < FORMAL_WIDE_MIN_PX) {
    return "medium";
  }
  return "wide";
}

export type FormalSectionKey = "urgent" | "ready" | "reserve";

export interface FormalDispatchSection {
  key: FormalSectionKey;
  title: string;
  nodes: CosmosWorkerNode[];
  collapsible: boolean;
}

export interface FormalDispatchBuildParams {
  clusters: readonly CosmosProjectCluster[];
  listScope: ZenDispatchListScope;
  activeProjectId: string | null;
  filter: CosmosFilterMode;
  includeRunning: boolean;
  searchQuery: string;
}

export interface FormalDispatchBuildResult {
  flatNodes: CosmosWorkerNode[];
  sections: FormalDispatchSection[];
  totalRunningCount: number;
  totalAvailableInScope: number;
  crossProjectMatch: CrossProjectWarpMatch | null;
}

function formalReviewRank(status: CosmosReviewStatus): number {
  if (status === "changes_requested") return 0;
  if (status === "commented") return 1;
  if (status === "open") return 2;
  if (status === "approved") return 3;
  return 4;
}

function compareFormalNodes(a: CosmosWorkerNode, b: CosmosWorkerNode): number {
  if (a.orbitRing !== b.orbitRing) return a.orbitRing - b.orbitRing;
  const mergedA = a.worker.worktree.is_merged ? 1 : 0;
  const mergedB = b.worker.worktree.is_merged ? 1 : 0;
  if (mergedA !== mergedB) return mergedA - mergedB;
  const rA = formalReviewRank(a.reviewStatus);
  const rB = formalReviewRank(b.reviewStatus);
  if (rA !== rB) return rA - rB;
  const hasPrA = a.prNumber !== null ? 0 : 1;
  const hasPrB = b.prNumber !== null ? 0 : 1;
  if (hasPrA !== hasPrB) return hasPrA - hasPrB;
  if (a.worker.mruMs !== b.worker.mruMs) return b.worker.mruMs - a.worker.mruMs;
  const labelCmp = a.label.localeCompare(b.label);
  if (labelCmp !== 0) return labelCmp;
  return a.cardKey.localeCompare(b.cardKey);
}

/**
 * Pure deterministic builder for the Formal Switchboard List (Option B):
 * - Combines all projects (`all`) or focuses on `activeProjectId` (`project`)
 * - Applies filter + search query
 * - Produces 3 fixed priority sections (`urgent` -> `ready` -> `reserve`)
 *   whose flattened order matches `flatNodes` 1:1 for Up/Down keyboard navigation.
 */
export function buildFormalDispatchList({
  clusters,
  listScope,
  activeProjectId,
  filter,
  includeRunning,
  searchQuery,
}: FormalDispatchBuildParams): FormalDispatchBuildResult {
  const scopedClusters =
    listScope === "all"
      ? clusters
      : clusters.filter((c) => c.project.id === activeProjectId);

  let totalRunningCount = 0;
  let totalAvailableInScope = 0;
  const rawNodes: CosmosWorkerNode[] = [];

  for (const cluster of scopedClusters) {
    totalRunningCount += cluster.runningCount;
    totalAvailableInScope += cluster.availableCount;
    for (const node of cluster.nodes) {
      if (passesCosmosFilter(node, filter, includeRunning)) {
        rawNodes.push(node);
      }
    }
  }

  const trimmed = searchQuery.trim();
  const hasQuery = trimmed.length > 0;
  const matchedNodes = hasQuery
    ? rawNodes.filter((n) => scoreCosmosQueryMatch(n, trimmed).matched)
    : rawNodes;

  matchedNodes.sort(compareFormalNodes);

  const urgent: CosmosWorkerNode[] = [];
  const ready: CosmosWorkerNode[] = [];
  const reserve: CosmosWorkerNode[] = [];

  for (const node of matchedNodes) {
    if (node.orbitRing === 0) urgent.push(node);
    else if (node.orbitRing === 1) ready.push(node);
    else reserve.push(node);
  }

  const sections: FormalDispatchSection[] = [];
  if (urgent.length > 0) {
    sections.push({
      key: "urgent",
      title: "리뷰 대응 필요",
      nodes: urgent,
      collapsible: false,
    });
  }
  if (ready.length > 0) {
    sections.push({
      key: "ready",
      title: "바로 투입 가능",
      nodes: ready,
      collapsible: false,
    });
  }
  if (reserve.length > 0) {
    sections.push({
      key: "reserve",
      title: "빈 슬롯 · 정리 대기",
      nodes: reserve,
      collapsible: true,
    });
  }

  const flatNodes = [...urgent, ...ready, ...reserve];

  const crossProjectMatch =
    listScope === "project" && flatNodes.length === 0 && hasQuery
      ? findCrossProjectWarpMatch(
          clusters,
          activeProjectId,
          trimmed,
          filter,
          includeRunning
        )
      : null;

  return {
    flatNodes,
    sections,
    totalRunningCount,
    totalAvailableInScope,
    crossProjectMatch,
  };
}

/**
 * Picks the next standby worker for Rapid-Fire auto-advance from the current
 * visible formal list (skipping the just-dispatched, running, and merged worktrees).
 */
export function pickNextFormalRapidFireCandidate(
  nodes: readonly CosmosWorkerNode[],
  dispatchedCardKey: string,
  filter: CosmosFilterMode
): CosmosWorkerNode | null {
  return (
    nodes.find(
      (n) =>
        n.cardKey !== dispatchedCardKey &&
        n.state !== "running" &&
        !n.worker.worktree.is_merged &&
        passesCosmosFilter(n, filter, false)
    ) ?? null
  );
}
