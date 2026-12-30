import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import type { ZenDispatchWorker } from "../utils/zenDispatch";
import type { CosmosWorkerNode } from "../utils/zenDispatchCosmos";
import { buildReviewFixQuickDispatchTargetFromPr } from "../utils/prWorktreeActions";
import {
  findLiveTerminalForWorktree,
  resolveWorktreeLaunchArgv,
} from "../utils/worktreeLaunchGuard";
import { launchSession } from "../services/tauriBridge";

const PENDING_WAKE_ATTACH_TIMEOUT_MS = 5_000;

interface UseZenDispatchActionsParams {
  commentFixTemplate?: string | null;
  effectiveWorker: ZenDispatchWorker | null;
  displaySolo: ZenDispatchWorker | null;
  onBeforeWake: (cardKey: string) => void;
  triggerFloat: (text: string, color: string) => void;
}

/**
 * Encapsulates worker/node/solo action callbacks for Zen Dispatch:
 * wake dormant AI, review-fix quick dispatch, worktree edit/diff/teardown.
 */
export function useZenDispatchActions({
  commentFixTemplate,
  effectiveWorker,
  displaySolo,
  onBeforeWake,
  triggerFloat,
}: UseZenDispatchActionsParams) {
  const selectCardAndAttach = useUiStore((s) => s.selectCardAndAttach);
  const setEditWorktreeTarget = useUiStore((s) => s.setEditWorktreeTarget);
  const setDiffTarget = useUiStore((s) => s.setDiffTarget);
  const setTeardownTarget = useUiStore((s) => s.setTeardownTarget);
  const openQuickDispatch = useUiStore((s) => s.openQuickDispatch);
  const showToast = useUiStore((s) => s.showToast);

  const [wakingCardKey, setWakingCardKey] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const inFlightWakeRef = useRef<string | null>(null);
  const wakingCardKeyRef = useRef<string | null>(null);
  const pendingAttachTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  const clearPendingWake = useCallback(() => {
    wakingCardKeyRef.current = null;
    if (pendingAttachTimerRef.current !== null) {
      clearTimeout(pendingAttachTimerRef.current);
      pendingAttachTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      inFlightWakeRef.current = null;
      clearPendingWake();
    };
  }, [clearPendingWake]);

  const handleWakeWorker = useCallback(
    async (worker: ZenDispatchWorker) => {
      if (worker.aiSession || inFlightWakeRef.current) return;
      const { project, worktree, cardKey, normWtPath } = worker;
      const app = useAppStore.getState();
      const rawLiveAi = findLiveTerminalForWorktree(app.terminals, worktree.path, {
        projectId: project.id,
        aiOnly: true,
      });
      if (rawLiveAi) {
        selectCardAndAttach({
          cardKey,
          address: rawLiveAi.address,
          attach: true,
          focusTerminal: true,
        });
        return;
      }
      onBeforeWake(cardKey);
      setWakingCardKey(cardKey);
      inFlightWakeRef.current = cardKey;
      clearPendingWake();
      wakingCardKeyRef.current = cardKey;
      try {
        const argv = resolveWorktreeLaunchArgv({
          worktreePath: worktree.path,
          projectDefaultAgent: project.default_agent,
          lastAgentByWorktree: app.lastAgentByWorktree,
        });
        const newAddr = await launchSession({
          project_id: project.id,
          cwd: worktree.path,
          branch: worktree.branch,
          argv,
          name: `${project.name}-${worktree.branch || "main"}`,
          autonomous: true,
        });
        useAppStore.getState().recordLastAgent(normWtPath, argv);
        if (!mountedRef.current) return;
        if (newAddr) {
          // Hold pending-wake guard briefly until snapshot catches up (5s ceiling prevents deadlock)
          pendingAttachTimerRef.current = setTimeout(() => {
            pendingAttachTimerRef.current = null;
            if (wakingCardKeyRef.current === cardKey) {
              wakingCardKeyRef.current = null;
            }
          }, PENDING_WAKE_ATTACH_TIMEOUT_MS);
          selectCardAndAttach({
            cardKey,
            address: newAddr,
            attach: true,
            focusTerminal: true,
          });
          triggerFloat("AI 기상 완료!", "var(--ready-fg)");
        } else {
          clearPendingWake();
        }
      } catch (err) {
        clearPendingWake();
        if (mountedRef.current) {
          showToast(`AI 시작 실패: ${String(err)}`, "error");
        }
      } finally {
        inFlightWakeRef.current = null;
        if (mountedRef.current) {
          setWakingCardKey(null);
        }
      }
    },
    [
      onBeforeWake,
      clearPendingWake,
      selectCardAndAttach,
      triggerFloat,
      showToast,
    ]
  );

  const handleWakeNode = useCallback(
    (node: CosmosWorkerNode) => void handleWakeWorker(node.worker),
    [handleWakeWorker]
  );

  const handleWakeDormantAi = useCallback(() => {
    if (effectiveWorker && !effectiveWorker.aiSession) {
      void handleWakeWorker(effectiveWorker);
    }
  }, [effectiveWorker, handleWakeWorker]);

  const handleReviewFixNode = useCallback(
    (node: CosmosWorkerNode) => {
      if (!node.authoredReview) return;
      const app = useAppStore.getState();
      const { target } = buildReviewFixQuickDispatchTargetFromPr(
        node.authoredReview,
        app.projects,
        app.computed.matrixLanes,
        app.computed.allSessions,
        commentFixTemplate
      );
      openQuickDispatch(target);
    },
    [commentFixTemplate, openQuickDispatch]
  );

  const handleEditWorker = useCallback(
    (worker: ZenDispatchWorker) =>
      setEditWorktreeTarget({
        projectId: worker.project.id,
        worktreePath: worker.worktree.path,
        branch: worker.worktree.branch,
        isMain: worker.worktree.is_main,
        isDetached: worker.worktree.is_detached,
        headSha: worker.worktree.head,
        rebaseBranch: worker.worktree.rebase_branch ?? null,
        sessionBranchHint: worker.aiSession?.terminal.labels["jjdr.branch"] ?? null,
      }),
    [setEditWorktreeTarget]
  );

  const handleDiffWorker = useCallback(
    (worker: ZenDispatchWorker) =>
      setDiffTarget({
        projectId: worker.project.id,
        worktreePath: worker.worktree.path,
        branch: worker.worktree.branch,
      }),
    [setDiffTarget]
  );

  const handleTeardownWorker = useCallback(
    (worker: ZenDispatchWorker) => {
      if (worker.worktree.is_main) return;
      setTeardownTarget({
        projectId: worker.project.id,
        worktreePath: worker.worktree.path,
        branch: worker.worktree.branch,
        isMerged: worker.worktree.is_merged,
        dirtyCount: worker.worktree.dirty_count,
        terminalAddresses: worker.sessions.map((s) => s.address),
      });
    },
    [setTeardownTarget]
  );

  const handleEditNode = useCallback(
    (node: CosmosWorkerNode) => handleEditWorker(node.worker),
    [handleEditWorker]
  );
  const handleDiffNode = useCallback(
    (node: CosmosWorkerNode) => handleDiffWorker(node.worker),
    [handleDiffWorker]
  );
  const handleTeardownNode = useCallback(
    (node: CosmosWorkerNode) => handleTeardownWorker(node.worker),
    [handleTeardownWorker]
  );

  const handleWakeSolo = useCallback(() => {
    if (displaySolo) void handleWakeWorker(displaySolo);
  }, [displaySolo, handleWakeWorker]);
  const handleEditSolo = useCallback(() => {
    if (displaySolo) handleEditWorker(displaySolo);
  }, [displaySolo, handleEditWorker]);
  const handleDiffSolo = useCallback(() => {
    if (displaySolo) handleDiffWorker(displaySolo);
  }, [displaySolo, handleDiffWorker]);
  const handleTeardownSolo = useCallback(() => {
    if (displaySolo && !displaySolo.worktree.is_main) {
      handleTeardownWorker(displaySolo);
    }
  }, [displaySolo, handleTeardownWorker]);

  return {
    wakingCardKey,
    wakingCardKeyRef,
    clearPendingWake,
    handleWakeNode,
    handleWakeDormantAi,
    handleReviewFixNode,
    handleEditNode,
    handleDiffNode,
    handleTeardownNode,
    handleWakeSolo,
    handleEditSolo,
    handleDiffSolo,
    handleTeardownSolo,
  };
}
