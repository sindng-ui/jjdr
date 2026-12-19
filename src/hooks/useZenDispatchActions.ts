import { useCallback, useRef, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import type { MatrixProjectLane, ProjectConfig } from "../types/domain";
import type { ZenDispatchWorker } from "../utils/zenDispatch";
import type { CosmosWorkerNode } from "../utils/zenDispatchCosmos";
import { buildReviewFixQuickDispatchTargetFromPr } from "../utils/prWorktreeActions";
import { launchSession } from "../services/tauriBridge";

interface UseZenDispatchActionsParams {
  projects: readonly ProjectConfig[];
  matrixLanes: MatrixProjectLane[];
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
  projects,
  matrixLanes,
  commentFixTemplate,
  effectiveWorker,
  displaySolo,
  onBeforeWake,
  triggerFloat,
}: UseZenDispatchActionsParams) {
  const setSelectedCardKey = useUiStore((s) => s.setSelectedCardKey);
  const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
  const setAttachedAddress = useUiStore((s) => s.setAttachedAddress);
  const requestTerminalFocus = useUiStore((s) => s.requestTerminalFocus);
  const setEditWorktreeTarget = useUiStore((s) => s.setEditWorktreeTarget);
  const setDiffTarget = useUiStore((s) => s.setDiffTarget);
  const setTeardownTarget = useUiStore((s) => s.setTeardownTarget);
  const openQuickDispatch = useUiStore((s) => s.openQuickDispatch);
  const showToast = useUiStore((s) => s.showToast);

  const [wakingCardKey, setWakingCardKey] = useState<string | null>(null);
  const wakingCardKeyRef = useRef<string | null>(null);

  const handleWakeWorker = useCallback(
    async (worker: ZenDispatchWorker) => {
      if (worker.aiSession || wakingCardKeyRef.current) return;
      const { project, worktree, cardKey, normWtPath } = worker;
      onBeforeWake(cardKey);
      setWakingCardKey(cardKey);
      wakingCardKeyRef.current = cardKey;
      try {
        const defaultCmd = project.default_agent || "agy";
        const argv = defaultCmd.split(/\s+/).filter(Boolean);
        const newAddr = await launchSession({
          project_id: project.id,
          cwd: worktree.path,
          branch: worktree.branch,
          argv,
          name: `${project.name}-${worktree.branch || "main"}`,
          autonomous: true,
        });
        useAppStore.getState().recordLastAgent(normWtPath, argv);
        if (newAddr) {
          setSelectedCardKey(cardKey);
          setSelectedAddress(newAddr);
          setAttachedAddress(newAddr);
          requestTerminalFocus();
          triggerFloat("AI 기상 완료!", "var(--ready-fg)");
        }
      } catch (err) {
        wakingCardKeyRef.current = null;
        showToast(`AI 시작 실패: ${String(err)}`, "error");
      } finally {
        setWakingCardKey(null);
      }
    },
    [
      onBeforeWake,
      setSelectedCardKey,
      setSelectedAddress,
      setAttachedAddress,
      requestTerminalFocus,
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
      const { target } = buildReviewFixQuickDispatchTargetFromPr(
        node.authoredReview,
        projects,
        matrixLanes,
        useAppStore.getState().computed.allSessions,
        commentFixTemplate
      );
      openQuickDispatch(target);
    },
    [projects, matrixLanes, commentFixTemplate, openQuickDispatch]
  );

  const handleEditWorker = useCallback(
    (worker: ZenDispatchWorker) =>
      setEditWorktreeTarget({
        projectId: worker.project.id,
        worktreePath: worker.worktree.path,
        branch: worker.worktree.branch,
        isMain: worker.worktree.is_main,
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
