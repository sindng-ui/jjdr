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

const FORMAL_PROJECT_COL_BOUNDS: Record<
  FormalWidthTier,
  { min: number; max: number }
> = {
  wide: { min: 184, max: 228 },
  medium: { min: 148, max: 180 },
  compact: { min: 118, max: 140 },
};

function estimateProjectNameWidthPx(name: string): number {
  let width = 34; // color dot + horizontal padding + gap
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    width += code >= 0x1100 ? 11.2 : 7.2;
  }
  return Math.ceil(width);
}

/**
 * Computes a shared left project-column width (px) across all Formal Dispatch rows
 * so long project names remain legible while preserving strict vertical alignment.
 */
export function computeFormalProjectColWidthPx(
  clusters: readonly CosmosProjectCluster[],
  widthTier: FormalWidthTier
): number {
  const { min, max } = FORMAL_PROJECT_COL_BOUNDS[widthTier];
  if (clusters.length === 0) return min;
  let longest = 0;
  for (const cluster of clusters) {
    const est = estimateProjectNameWidthPx(cluster.project.name.trim());
    if (est > longest) longest = est;
  }
  return Math.min(max, Math.max(min, longest));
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
      collapsible: true,
    });
  }
  if (ready.length > 0) {
    sections.push({
      key: "ready",
      title: "바로 투입 가능",
      nodes: ready,
      collapsible: true,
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

/**
 * Formats a concise, non-redundant subtitle line for a Formal Dispatch row.
 * Omits repeated branch/label text (`1002` under `1002`, `main` under `main`)
 * and falls back to note or uncommitted dirty file count when meaningful.
 */
export function formatFormalRowSubtitle(node: CosmosWorkerNode): string {
  const label = node.label.trim();
  const prTitle = node.prTitle?.trim() || "";
  const branch = node.worker.worktree.branch?.trim() || "";
  const note = node.note.trim();
  const dirty = node.worker.worktree.dirty_count;
  const isMerged = node.worker.worktree.is_merged;

  if (prTitle && prTitle !== label) {
    return note ? `${prTitle} · ${note}` : prTitle;
  }
  if (branch && branch !== label) {
    return note ? `${branch} · ${note}` : branch;
  }
  if (note) {
    return note;
  }
  if (!isMerged && dirty > 0) {
    return `수정 파일 ${dirty}개`;
  }
  return "";
}

/**
 * Formats the short action/summary hint shown next to each section header.
 * For the reserve section, breaks down merged teardown candidates vs empty slots.
 */
export function formatFormalSectionHint(
  section: FormalDispatchSection
): string {
  if (section.key === "urgent") return "코멘트·수정요청 우선 처리";
  if (section.key === "ready") return "클릭·Enter 즉시 작업 지시";

  let mergedCount = 0;
  let emptyCount = 0;
  for (const node of section.nodes) {
    if (node.worker.worktree.is_merged) {
      mergedCount += 1;
    } else if (node.state === "empty") {
      emptyCount += 1;
    }
  }
  const parts: string[] = [];
  if (mergedCount > 0) parts.push(`정리 가능 ${mergedCount}`);
  if (emptyCount > 0) parts.push(`빈 슬롯 ${emptyCount}`);
  return parts.join(" · ");
}
