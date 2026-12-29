import { useMemo } from "react";
import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import type {
  EnrichedSession,
  MyAuthoredOpenPr,
  ReviewRequestWithAssignments,
  WorktreeCardMeta,
} from "../types/domain";
import type { FlowState } from "../types/flow";
import { isPlainShellTerminal, normalizePath } from "../workers/dashboardLogic";
import {
  buildZenChillFlowsModel,
  EMPTY_ZEN_CHILL_FLOWS_SUMMARY,
  filterNonFlowOutgoingSummary,
  filterNonFlowWorkingBuckets,
  type ZenChillFlowsSummary,
} from "../utils/zenChillFlows";
import type {
  ChillOutgoingSummary,
  ChillWorkingBuckets,
} from "../utils/zenChillOverview";

interface FlowLiveSnapshotCache {
  flowsRef: Record<string, FlowState>;
  worktreesRef: ReturnType<typeof useAppStore.getState>["worktreesByProject"];
  projectsRef: ReturnType<typeof useAppStore.getState>["projects"];
  removingRef: ReturnType<typeof useAppStore.getState>["removingWorktreePaths"];
  sig: string;
}

const flowStructureSigCache = new WeakMap<object, FlowLiveSnapshotCache>();

function computeFlowWorktreesStructureSig(
  state: ReturnType<typeof useAppStore.getState>,
  flowsByWorktree: Record<string, FlowState>
): string {
  const flowKeys = Object.keys(flowsByWorktree);
  if (flowKeys.length === 0) return "";

  const token = state.computedStructureToken;
  const cached = flowStructureSigCache.get(token);
  if (
    cached &&
    cached.flowsRef === flowsByWorktree &&
    cached.worktreesRef === state.worktreesByProject &&
    cached.projectsRef === state.projects &&
    cached.removingRef === state.removingWorktreePaths
  ) {
    return cached.sig;
  }

  const flowSet = new Set<string>(flowKeys);
  const parts: string[] = [];

  for (const p of state.projects) {
    const wts = state.worktreesByProject[p.id];
    if (!wts || wts.length === 0) continue;
    for (const wt of wts) {
      const norm = normalizePath(wt.path);
      if (!flowSet.has(norm)) continue;
      const removing =
        state.removingWorktreePaths[norm] || state.removingWorktreePaths[wt.path]
          ? 1
          : 0;
      parts.push(
        `w:${p.id}:${p.name}:${p.color}:${norm}:${wt.branch}:${wt.rebase_branch ?? ""}:${wt.is_detached ? 1 : 0}:${wt.is_merged ? 1 : 0}:${wt.dirty_count}:${removing}`
      );
    }
  }

  for (const s of state.computed.allSessions) {
    if (s.terminal.state !== "live" || isPlainShellTerminal(s.terminal)) continue;
    const norm = normalizePath(s.worktreePath);
    if (!flowSet.has(norm)) continue;
    parts.push(`s:${norm}:${s.address}:${s.bucket}`);
  }

  const sig = parts.join("|");
  flowStructureSigCache.set(token, {
    flowsRef: flowsByWorktree,
    worktreesRef: state.worktreesByProject,
    projectsRef: state.projects,
    removingRef: state.removingWorktreePaths,
    sig,
  });
  return sig;
}

function collectRunningFlowSessions(
  flowsByWorktree: Record<string, FlowState>,
  runningCards: readonly EnrichedSession[]
): EnrichedSession[] {
  const allSessions = useAppStore.getState().computed.allSessions;
  const seenAddrs = new Set<string>();
  const out: EnrichedSession[] = [];
  for (const s of runningCards) {
    if (s.terminal.state !== "live" || isPlainShellTerminal(s.terminal)) continue;
    seenAddrs.add(s.address);
    out.push(s);
  }
  for (const s of allSessions) {
    if (
      s.bucket !== "running" ||
      s.terminal.state !== "live" ||
      isPlainShellTerminal(s.terminal) ||
      seenAddrs.has(s.address)
    ) {
      continue;
    }
    const norm = normalizePath(s.worktreePath);
    if (!flowsByWorktree[norm]) continue;
    seenAddrs.add(s.address);
    out.push(s);
  }
  return out;
}

function collectLiveAiAddressByFlowWorktree(
  flowsByWorktree: Record<string, FlowState>
): Map<string, string> {
  const out = new Map<string, string>();
  const allSessions = useAppStore.getState().computed.allSessions;
  for (const s of allSessions) {
    if (s.terminal.state !== "live" || isPlainShellTerminal(s.terminal)) continue;
    const norm = normalizePath(s.worktreePath);
    if (!flowsByWorktree[norm] || out.has(norm)) continue;
    out.set(norm, s.address);
  }
  return out;
}

export interface UseZenChillFlowsInput {
  runningCards: readonly EnrichedSession[];
  worktreeMeta: Record<string, WorktreeCardMeta>;
  outgoingSummary: ChillOutgoingSummary;
  workingBuckets: ChillWorkingBuckets;
  authoredReviewsByPr: Record<number, ReviewRequestWithAssignments[]>;
  authoredReviewsByBranch: Record<string, ReviewRequestWithAssignments[]>;
  myOpenPrs: readonly MyAuthoredOpenPr[];
  myOpenPrByProjectBranch: Record<string, MyAuthoredOpenPr>;
  teamEnabled: boolean;
  trackOutgoingPrs: boolean;
  localDayAnchorMs: number;
}

export interface UseZenChillFlowsResult {
  flowSummary: ZenChillFlowsSummary;
  nonFlowOutgoingSummary: ChillOutgoingSummary;
  nonFlowWorkingBuckets: ChillWorkingBuckets;
  flowMatchedOutgoingCount: number;
}

/**
 * Zero-re-render atomic hook bridging `useFlowStore` with Zen Time to Chill.
 * - 0-cost immediate return when 0 Flow worktrees exist.
 * - WeakMap-cached structural signature keyed on `computedStructureToken` guarantees
 *   0 re-renders on 30ms/280ms preview ticks while tracking live Flow worktrees,
 *   sessions, and deduplicated Outgoing Reviews / Working buckets.
 */
export function useZenChillFlows(
  input: UseZenChillFlowsInput
): UseZenChillFlowsResult {
  const {
    runningCards,
    worktreeMeta,
    outgoingSummary,
    workingBuckets,
    authoredReviewsByPr,
    authoredReviewsByBranch,
    myOpenPrs,
    myOpenPrByProjectBranch,
    teamEnabled,
    trackOutgoingPrs,
    localDayAnchorMs,
  } = input;

  const flowsByWorktree = useFlowStore((s) => s.flowsByWorktree);
  const hasFlows = Object.keys(flowsByWorktree).length > 0;

  const flowStructureSig = useAppStore((s) =>
    hasFlows ? computeFlowWorktreesStructureSig(s, flowsByWorktree) : ""
  );

  const flowSummary = useMemo<ZenChillFlowsSummary>(() => {
    if (!hasFlows) return EMPTY_ZEN_CHILL_FLOWS_SUMMARY;
    void flowStructureSig;
    const app = useAppStore.getState();
    const liveAiAddressByWorktree =
      collectLiveAiAddressByFlowWorktree(flowsByWorktree);
    const effectiveRunningCards = collectRunningFlowSessions(
      flowsByWorktree,
      runningCards
    );
    return buildZenChillFlowsModel({
      flowsByWorktree,
      projects: app.projects,
      worktreesByProject: app.worktreesByProject,
      worktreeMeta,
      removingWorktreePaths: app.removingWorktreePaths,
      runningCards: effectiveRunningCards,
      liveAiAddressByWorktree,
      outgoingSummary,
      authoredReviewsByPr,
      authoredReviewsByBranch,
      myOpenPrs,
      myOpenPrByProjectBranch,
      teamEnabled,
      trackOutgoingPrs,
    });
  }, [
    hasFlows,
    flowsByWorktree,
    flowStructureSig,
    worktreeMeta,
    runningCards,
    outgoingSummary,
    authoredReviewsByPr,
    authoredReviewsByBranch,
    myOpenPrs,
    myOpenPrByProjectBranch,
    teamEnabled,
    trackOutgoingPrs,
  ]);

  const nonFlowOutgoingSummary = useMemo(
    () =>
      filterNonFlowOutgoingSummary(
        outgoingSummary,
        flowSummary.claimedOutgoingRequestIds,
        localDayAnchorMs
      ),
    [outgoingSummary, flowSummary.claimedOutgoingRequestIds, localDayAnchorMs]
  );

  const nonFlowWorkingBuckets = useMemo(
    () =>
      filterNonFlowWorkingBuckets(
        workingBuckets,
        flowSummary.claimedWorktreePaths
      ),
    [workingBuckets, flowSummary.claimedWorktreePaths]
  );

  return {
    flowSummary,
    nonFlowOutgoingSummary,
    nonFlowWorkingBuckets,
    flowMatchedOutgoingCount: flowSummary.claimedOutgoingRequestIds.size,
  };
}
