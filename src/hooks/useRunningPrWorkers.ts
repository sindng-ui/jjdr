import { useMemo } from "react";
import { useAppStore } from "../store/useAppStore";
import {
  EMPTY_RUNNING_PR_WORKER_INDEX,
  getCachedRunningPrWorkerIndex,
  selectRunningPrWorkersSig,
  type RunningPrWorkerIndex,
} from "../utils/prWorkingStatus";

/**
 * Zero-re-render hook returning an immutable index of local running AI worktrees
 * mapped to PRs. Subscribes only to a WeakMap-cached primitive signature string
 * keyed on `computedStructureToken`, so 30ms/280ms preview streaming ticks cause 0 re-renders.
 */
export function useRunningPrWorkers(enabled = true): RunningPrWorkerIndex {
  const sig = useAppStore((s) =>
    enabled ? selectRunningPrWorkersSig(s) : ""
  );

  return useMemo(
    () =>
      enabled && sig
        ? getCachedRunningPrWorkerIndex(useAppStore.getState())
        : EMPTY_RUNNING_PR_WORKER_INDEX,
    [enabled, sig]
  );
}
