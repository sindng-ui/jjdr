import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import { requestPreviewRefresh } from "../services/tauriBridge";
import {
  flowDetectBranchPr,
  flowSyncPrStatus,
} from "../services/tauriFlowBridge";
import { pollGithubReviewsNow } from "../services/tauriTeamBridge";
import { normalizePath } from "../workers/dashboardLogic";
import { extractPrUrlFromPreviewLines } from "../utils/flowViewState";
import { findLiveAiSessionForWorktree } from "../utils/flowWorkspace";

const INITIAL_PREVIEW_WAIT_MS = 250;
const RETRY_DETECT_DELAY_MS = 2_500;

export interface UseFlowPrDetectionInput {
  projectId: string;
  worktreePath: string;
  branch: string;
  isCreatingPr: boolean;
  hasPrNumber: boolean;
  effectiveAiRunning: boolean;
  attachedAddress: string | null;
}

export interface UseFlowPrDetectionResult {
  prDetecting: boolean;
  detectNow: (opts?: { manual?: boolean }) => Promise<void>;
}

/**
 * Bounded on-demand PR detector for Flow Stage 4 (`pr`):
 * 1. Immediately inspects refreshed terminal preview (0-API, 120 lines + soft-wrap recovery).
 * 2. Falls back to `flow_detect_branch_pr` (memory cache -> REST 1-shot -> non-interactive `gh`).
 * 3. Runs at most 2 bounded probes (0ms + 2.5s) after AI finishes `pr_create` so the left pane
 *    shows a calm `DETECTING PR` hero and advances to `code_review` within ~0.3–1.5s without
 *    waiting for Team Reviews' 60–180s background poll interval.
 */
export function useFlowPrDetection({
  projectId,
  worktreePath,
  branch,
  isCreatingPr,
  hasPrNumber,
  effectiveAiRunning,
  attachedAddress,
}: UseFlowPrDetectionInput): UseFlowPrDetectionResult {
  const [prDetecting, setPrDetecting] = useState(false);
  const mountedRef = useRef(true);
  const runGenRef = useRef(0);
  const inFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runGenRef.current += 1;
    };
  }, []);

  const probeOnce = useCallback(async (): Promise<boolean> => {
    const app = useAppStore.getState();
    const normWt = normalizePath(worktreePath);
    const liveAddr = findLiveAiSessionForWorktree(worktreePath, attachedAddress);

    let foundPr: { prNumber: number; prUrl: string } | null = null;
    if (liveAddr) {
      const liveLines = app.previews[liveAddr]?.lines;
      if (liveLines && liveLines.length > 0) {
        foundPr = extractPrUrlFromPreviewLines(liveLines);
      }
    }
    if (!foundPr) {
      for (const addr in app.terminals) {
        const t = app.terminals[addr];
        if (!t || t.state !== "live") continue;
        const labelWt = t.labels?.["jjdr.worktree"]
          ? normalizePath(t.labels["jjdr.worktree"])
          : "";
        const cwdWt = t.cwd ? normalizePath(t.cwd) : "";
        if (labelWt !== normWt && cwdWt !== normWt) continue;
        const lines = app.previews[addr]?.lines;
        if (lines && lines.length > 0) {
          foundPr = extractPrUrlFromPreviewLines(lines);
          if (foundPr) break;
        }
      }
    }

    if (!foundPr && branch.trim()) {
      const detected = await flowDetectBranchPr(
        projectId,
        worktreePath,
        branch.trim()
      ).catch(() => null);
      if (detected && detected.pr_number > 0 && detected.pr_url) {
        foundPr = { prNumber: detected.pr_number, prUrl: detected.pr_url };
      }
    }

    if (!foundPr) return false;

    const updated = await flowSyncPrStatus({
      worktreePath,
      prNumber: foundPr.prNumber,
      prUrl: foundPr.prUrl,
      hasChangesRequested: false,
      allApproved: false,
      isMerged: false,
    }).catch(() => null);

    if (updated) {
      useFlowStore.getState().upsertFlow(worktreePath, updated);
      const team = useAppStore.getState().settings.team;
      if (team?.enabled && team.track_outgoing_prs !== false) {
        void pollGithubReviewsNow(false).catch(() => {});
      }
      return true;
    }
    return false;
  }, [projectId, worktreePath, branch, attachedAddress]);

  const detectNow = useCallback(
    async (opts?: { manual?: boolean }) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      const myGen = ++runGenRef.current;
      if (mountedRef.current) setPrDetecting(true);
      try {
        const liveAddr = findLiveAiSessionForWorktree(
          worktreePath,
          attachedAddress
        );
        if (liveAddr) {
          void requestPreviewRefresh(liveAddr).catch(() => {});
        }
        const ok = await probeOnce();
        if (
          !ok &&
          opts?.manual &&
          mountedRef.current &&
          runGenRef.current === myGen
        ) {
          useUiStore
            .getState()
            .showToast(
              "현재 브랜치에서 열린 PR을 아직 찾지 못했습니다.",
              "info",
              2800
            );
        }
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current && runGenRef.current === myGen) {
          setPrDetecting(false);
        }
      }
    },
    [worktreePath, attachedAddress, probeOnce]
  );

  // Automatic bounded 2-shot probe when AI finishes `pr_create` (or on opening finished `creating_pr` card)
  useEffect(() => {
    if (!isCreatingPr || hasPrNumber || effectiveAiRunning) {
      runGenRef.current += 1;
      setPrDetecting(false);
      return;
    }

    const myGen = ++runGenRef.current;
    let cancelled = false;
    let timer1: ReturnType<typeof setTimeout> | null = null;
    let timer2: ReturnType<typeof setTimeout> | null = null;

    setPrDetecting(true);
    const liveAddr = findLiveAiSessionForWorktree(worktreePath, attachedAddress);
    if (liveAddr) {
      void requestPreviewRefresh(liveAddr).catch(() => {});
    }

    timer1 = setTimeout(() => {
      timer1 = null;
      if (cancelled || runGenRef.current !== myGen) return;
      inFlightRef.current = true;
      void probeOnce()
        .then((found) => {
          inFlightRef.current = false;
          if (cancelled || runGenRef.current !== myGen) return;
          if (found) {
            setPrDetecting(false);
            return;
          }
          timer2 = setTimeout(() => {
            timer2 = null;
            if (cancelled || runGenRef.current !== myGen) return;
            inFlightRef.current = true;
            void probeOnce()
              .catch(() => false)
              .finally(() => {
                inFlightRef.current = false;
                if (!cancelled && runGenRef.current === myGen && mountedRef.current) {
                  setPrDetecting(false);
                }
              });
          }, RETRY_DETECT_DELAY_MS);
        })
        .catch(() => {
          inFlightRef.current = false;
          if (!cancelled && runGenRef.current === myGen && mountedRef.current) {
            setPrDetecting(false);
          }
        });
    }, INITIAL_PREVIEW_WAIT_MS);

    return () => {
      cancelled = true;
      if (timer1 !== null) clearTimeout(timer1);
      if (timer2 !== null) clearTimeout(timer2);
    };
  }, [
    isCreatingPr,
    hasPrNumber,
    effectiveAiRunning,
    worktreePath,
    branch,
    attachedAddress,
    probeOnce,
  ]);

  return { prDetecting, detectNow };
}
