import type {
  AutoMissionInfo,
  AutoReviewJob,
  MyAuthoredOpenPr,
  ProjectConfig,
  WorktreeCardMeta,
} from "../types/domain";
import {
  buildRunningPrWorkerIndex,
  type RunningPrStoreSlice,
  type RunningPrWorkerIndex,
  type RunningPrWorktreeMatch,
} from "./prWorkingStatus";

interface CachedRunningPrIndex {
  worktreeMeta: Record<string, WorktreeCardMeta>;
  myOpenPrs: readonly MyAuthoredOpenPr[];
  myOpenPrByProjectBranch: Record<string, MyAuthoredOpenPr>;
  autoMissionByWorktree: Record<string, AutoMissionInfo>;
  autoReviewJobsByWorktree: Record<string, AutoReviewJob>;
  projects: readonly ProjectConfig[];
  index: RunningPrWorkerIndex;
}

const runningPrCache = new WeakMap<object, CachedRunningPrIndex>();

/**
 * WeakMap-memoized lookup keyed on `computedStructureToken` so 30ms `applyBatch`
 * and 280ms `preview_delta`/`elapsed_delta` ticks hit 100% O(1) with zero allocations.
 */
export function getCachedRunningPrWorkerIndex(
  state: RunningPrStoreSlice
): RunningPrWorkerIndex {
  const token = state.computedStructureToken;
  const cached = runningPrCache.get(token);
  if (
    cached &&
    cached.worktreeMeta === state.worktreeMeta &&
    cached.myOpenPrs === state.myOpenPrs &&
    cached.myOpenPrByProjectBranch === state.myOpenPrByProjectBranch &&
    cached.autoMissionByWorktree === state.autoMissionByWorktree &&
    cached.autoReviewJobsByWorktree === state.autoReviewJobsByWorktree &&
    cached.projects === state.projects
  ) {
    return cached.index;
  }

  const index = buildRunningPrWorkerIndex({
    allSessions: state.computed.allSessions,
    worktreeMeta: state.worktreeMeta,
    myOpenPrs: state.myOpenPrs,
    myOpenPrByProjectBranch: state.myOpenPrByProjectBranch,
    autoMissionByWorktree: state.autoMissionByWorktree,
    autoReviewJobsByWorktree: state.autoReviewJobsByWorktree,
    projects: state.projects,
  });

  runningPrCache.set(token, {
    worktreeMeta: state.worktreeMeta,
    myOpenPrs: state.myOpenPrs,
    myOpenPrByProjectBranch: state.myOpenPrByProjectBranch,
    autoMissionByWorktree: state.autoMissionByWorktree,
    autoReviewJobsByWorktree: state.autoReviewJobsByWorktree,
    projects: state.projects,
    index,
  });

  return index;
}

/**
 * Primitive Zustand selector returning a stable string signature of running PR workers.
 * Unrelated preview streaming or non-running updates return the exact same string -> 0 re-renders.
 */
export function selectRunningPrWorkersSig(state: RunningPrStoreSlice): string {
  return getCachedRunningPrWorkerIndex(state).sig;
}

export function formatPrWorkingTooltip(
  match: RunningPrWorktreeMatch,
  clickable = false
): string {
  const extra = match.count > 1 ? ` 외 ${match.count - 1}개` : "";
  const actionHint = clickable ? " · 클릭하여 터미널 보기" : "";
  return `내 PC에서 수정 중 · ${match.worktreeLabel} (${match.agentLabel})${extra}${actionHint}`;
}
