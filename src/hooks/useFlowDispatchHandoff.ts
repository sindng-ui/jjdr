import { useCallback, useEffect, useRef, useState } from "react";
import { DISPATCH_HANDOFF_GRACE_MS } from "../utils/flowViewState";
import { normalizePath } from "../workers/dashboardLogic";

/**
 * Optimistic 6s handoff latch that keeps `FlowWorkingHero` active from frame 1
 * after dispatching a Flow prompt until `herdr-core` reports `isAiRunning = true`.
 * Cleans up automatically on `isAiRunning`, worktree change, error, or unmount.
 */
export function useFlowDispatchHandoff(
  worktreePath: string,
  isAiRunning: boolean
): {
  dispatchPending: boolean;
  beginDispatchHandoff: () => void;
  clearDispatchHandoff: () => void;
} {
  const [dispatchPending, setDispatchPending] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const normWorktreePath = normalizePath(worktreePath);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const clearDispatchHandoff = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (mountedRef.current) {
      setDispatchPending(false);
    }
  }, []);

  const beginDispatchHandoff = useCallback(() => {
    if (!mountedRef.current) return;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }
    setDispatchPending(true);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (mountedRef.current) {
        setDispatchPending(false);
      }
    }, DISPATCH_HANDOFF_GRACE_MS);
  }, []);

  useEffect(() => {
    if (isAiRunning && dispatchPending) {
      clearDispatchHandoff();
    }
  }, [isAiRunning, dispatchPending, clearDispatchHandoff]);

  useEffect(() => {
    clearDispatchHandoff();
  }, [normWorktreePath, clearDispatchHandoff]);

  return { dispatchPending, beginDispatchHandoff, clearDispatchHandoff };
}
