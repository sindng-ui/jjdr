import { useCallback, useEffect, useRef } from "react";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore, type ZenHiredSoloState } from "../store/useUiStore";
import { openFlowWorkspace } from "../utils/flowWorkspace";
import { stepDispatchIndex, type ZenDispatchWorker } from "../utils/zenDispatch";
import type { CosmosWorkerNode } from "../utils/zenDispatchCosmos";
import { playZenLeverSfx } from "../utils/zenSound";
import { normalizePath } from "../workers/dashboardLogic";

interface UseZenDispatchDrawerSyncParams {
  drawerEngaged: boolean;
  drawerEngagedRef: React.RefObject<boolean>;
  initialAutoRestoreFocusGuardRef: React.MutableRefObject<boolean>;
  setDrawerEngaged: (next: boolean) => void;
  onPersistDrawerOpen: (open: boolean) => void;
  onSyncSelectedProject?: (projectId: string) => void;
  activeCardKeyRef: React.RefObject<string | null>;
  setActiveCardKey: (next: string | null) => void;
  setSelectedWhileRunningKey: (next: string | null) => void;
  terminalDrawerOpen: boolean;
  isSolo: boolean;
  sfxEnabled: boolean;
  zenHiringStateActive: boolean;
  isAwaitingHireConfirm: boolean;
  hiredSolo: ZenHiredSoloState | null;
  clustersLength: number;
  activeNodesForView: readonly CosmosWorkerNode[];
  activeNode: CosmosWorkerNode | null;
  formalFlatNodesRef: React.RefObject<readonly CosmosWorkerNode[]>;
  effectiveWorker: ZenDispatchWorker | null;
  launchingCard: ZenDispatchWorker | null;
  dispatchedWorkerPending: ZenDispatchWorker | null;
  animatingRef: React.RefObject<boolean>;
  wakingCardKeyRef: React.RefObject<string | null>;
  clearPendingWake: () => void;
  resetTracking: (nextWorker?: ZenDispatchWorker | null) => void;
  triggerFloat: (text: string, color: string) => void;
  closeTerminalDrawer: () => void;
  requestTerminalFocus: () => void;
  selectCardAndAttach: ReturnType<typeof useUiStore.getState>["selectCardAndAttach"];
}

/**
 * Synchronizes the Zen Dispatch active worker with the right-hand terminal drawer:
 * - Resets engaged state when the user closes the drawer externally (`×`, `Ctrl+\`, `Alt+Esc`)
 * - Closes drawer while hiring / awaiting hire confirm / 0-project empty state
 * - Attaches or detaches the right terminal drawer when the effective worker changes
 */
export function useZenDispatchDrawerSync({
  drawerEngaged,
  drawerEngagedRef,
  initialAutoRestoreFocusGuardRef,
  setDrawerEngaged,
  onPersistDrawerOpen,
  onSyncSelectedProject,
  activeCardKeyRef,
  setActiveCardKey,
  setSelectedWhileRunningKey,
  terminalDrawerOpen,
  isSolo,
  sfxEnabled,
  zenHiringStateActive,
  isAwaitingHireConfirm,
  hiredSolo,
  clustersLength,
  activeNodesForView,
  activeNode,
  formalFlatNodesRef,
  effectiveWorker,
  launchingCard,
  dispatchedWorkerPending,
  animatingRef,
  wakingCardKeyRef,
  clearPendingWake,
  resetTracking,
  triggerFloat,
  closeTerminalDrawer,
  requestTerminalFocus,
  selectCardAndAttach,
}: UseZenDispatchDrawerSyncParams) {
  const lastSyncRef = useRef<string | null>(null);
  const prevDrawerOpenRef = useRef(terminalDrawerOpen);

  const resetLastSync = useCallback(() => {
    lastSyncRef.current = null;
  }, []);

  const handleSelectNode = useCallback(
    (node: CosmosWorkerNode, opts?: { engageDrawer?: boolean }) => {
      if (animatingRef.current) return;
      const shouldEngage = opts?.engageDrawer ?? true;
      if (shouldEngage && node.projectId) {
        const normWt = normalizePath(node.worker.worktree.path);
        const flow = normWt
          ? useFlowStore.getState().flowsByWorktree[normWt] ?? null
          : null;
        if (flow) {
          openFlowWorkspace({
            projectId: node.projectId,
            projectName: node.worker.project.name,
            worktreePath: node.worker.worktree.path,
            branch: node.worker.worktree.branch,
            address: node.worker.aiSession?.address ?? null,
            stage: flow.current_stage,
            returnToZenInbox: false,
          });
          return;
        }
      }
      setSelectedWhileRunningKey(
        node.state === "running" ? node.cardKey : null
      );
      if (wakingCardKeyRef.current && wakingCardKeyRef.current !== node.cardKey) {
        clearPendingWake();
      }
      if (shouldEngage) {
        initialAutoRestoreFocusGuardRef.current = false;
        if (!drawerEngagedRef.current) {
          lastSyncRef.current = null;
          setDrawerEngaged(true);
        }
        onPersistDrawerOpen(true);
      }
      if (node.projectId) {
        onSyncSelectedProject?.(node.projectId);
      }
      if (activeCardKeyRef.current === node.cardKey) {
        if (shouldEngage) {
          const ui = useUiStore.getState();
          const addr = node.worker.aiSession?.address;
          if (addr) {
            if (!ui.terminalDrawerOpen || ui.attachedAddress !== addr) {
              lastSyncRef.current = `${node.cardKey}::${addr}`;
              selectCardAndAttach({
                cardKey: node.cardKey,
                address: addr,
                attach: true,
                focusTerminal: true,
              });
            } else {
              requestTerminalFocus();
            }
          } else if (!ui.terminalDrawerOpen) {
            lastSyncRef.current = `${node.cardKey}::empty`;
            selectCardAndAttach({
              cardKey: node.cardKey,
              address: null,
              detachToEmpty: true,
            });
          }
        }
        return;
      }
      resetTracking(node.worker);
      setActiveCardKey(node.cardKey);
    },
    [
      animatingRef,
      wakingCardKeyRef,
      drawerEngagedRef,
      initialAutoRestoreFocusGuardRef,
      activeCardKeyRef,
      setDrawerEngaged,
      onPersistDrawerOpen,
      onSyncSelectedProject,
      setActiveCardKey,
      setSelectedWhileRunningKey,
      clearPendingWake,
      resetTracking,
      selectCardAndAttach,
      requestTerminalFocus,
    ]
  );

  // Sync external drawer close (`×`, `Ctrl+\`, `Alt+Esc`) back to full-width view.
  // System closes during hiring / hire-confirm / 0-projects never wipe the user's drawer preference.
  useEffect(() => {
    const wasOpen = prevDrawerOpenRef.current;
    prevDrawerOpenRef.current = terminalDrawerOpen;
    if (
      wasOpen &&
      !terminalDrawerOpen &&
      drawerEngagedRef.current &&
      !isSolo &&
      !zenHiringStateActive &&
      !isAwaitingHireConfirm &&
      clustersLength > 0
    ) {
      lastSyncRef.current = null;
      setDrawerEngaged(false);
      onPersistDrawerOpen(false);
    }
  }, [
    terminalDrawerOpen,
    isSolo,
    zenHiringStateActive,
    isAwaitingHireConfirm,
    clustersLength,
    drawerEngagedRef,
    setDrawerEngaged,
    onPersistDrawerOpen,
  ]);

  // Close drawer while hiring, awaiting hire confirmation, or no projects exist
  useEffect(() => {
    if (zenHiringStateActive || isAwaitingHireConfirm || clustersLength === 0) {
      lastSyncRef.current = null;
      clearPendingWake();
      const ui = useUiStore.getState();
      if (ui.terminalDrawerOpen || ui.attachedAddress) closeTerminalDrawer();
    }
  }, [
    zenHiringStateActive,
    isAwaitingHireConfirm,
    clustersLength,
    clearPendingWake,
    closeTerminalDrawer,
  ]);

  // Attach or detach right terminal drawer whenever the active worker changes
  useEffect(() => {
    if (
      (!drawerEngaged && !hiredSolo?.confirmed) ||
      zenHiringStateActive ||
      isAwaitingHireConfirm ||
      launchingCard ||
      animatingRef.current ||
      dispatchedWorkerPending
    ) {
      return;
    }
    if (!effectiveWorker) {
      lastSyncRef.current = null;
      return;
    }
    const targetAddr =
      effectiveWorker.aiSession?.address ??
      (hiredSolo?.confirmed ? hiredSolo.address : null);

    if (targetAddr) {
      if (wakingCardKeyRef.current === effectiveWorker.cardKey) {
        clearPendingWake();
      }
      const syncKey = `${effectiveWorker.cardKey}::${targetAddr}`;
      if (lastSyncRef.current !== syncKey) {
        lastSyncRef.current = syncKey;
        const suppressFocus = initialAutoRestoreFocusGuardRef.current;
        if (suppressFocus) initialAutoRestoreFocusGuardRef.current = false;
        selectCardAndAttach({
          cardKey: effectiveWorker.cardKey,
          address: targetAddr,
          attach: true,
          focusTerminal: !suppressFocus,
        });
      }
      return;
    }

    if (wakingCardKeyRef.current === effectiveWorker.cardKey) return;
    const emptySyncKey = `${effectiveWorker.cardKey}::empty`;
    if (lastSyncRef.current !== emptySyncKey) {
      lastSyncRef.current = emptySyncKey;
      if (initialAutoRestoreFocusGuardRef.current) {
        initialAutoRestoreFocusGuardRef.current = false;
      }
      selectCardAndAttach({
        cardKey: effectiveWorker.cardKey,
        address: null,
        detachToEmpty: true,
      });
    }
  }, [
    drawerEngaged,
    zenHiringStateActive,
    isAwaitingHireConfirm,
    hiredSolo,
    effectiveWorker,
    launchingCard,
    dispatchedWorkerPending,
    animatingRef,
    wakingCardKeyRef,
    initialAutoRestoreFocusGuardRef,
    clearPendingWake,
    selectCardAndAttach,
  ]);

  const handleStepWorker = useCallback(
    (delta: number) => {
      if (
        zenHiringStateActive ||
        hiredSolo ||
        animatingRef.current ||
        activeNodesForView.length === 0
      ) {
        return;
      }
      clearPendingWake();
      if (!drawerEngagedRef.current) {
        const targetNode = activeNode ?? activeNodesForView[0];
        if (!targetNode) return;
        playZenLeverSfx(sfxEnabled);
        setSelectedWhileRunningKey(
          targetNode.state === "running" ? targetNode.cardKey : null
        );
        lastSyncRef.current = null;
        initialAutoRestoreFocusGuardRef.current = false;
        setDrawerEngaged(true);
        onPersistDrawerOpen(true);
        resetTracking(targetNode.worker);
        setActiveCardKey(targetNode.cardKey);
        return;
      }
      if (activeNodesForView.length <= 1) {
        triggerFloat("현재 범위의 유일한 대기 일꾼", "var(--text-secondary)");
        return;
      }
      playZenLeverSfx(sfxEnabled);
      const curIdx = activeNode
        ? activeNodesForView.findIndex((n) => n.cardKey === activeNode.cardKey)
        : 0;
      const nextIdx = stepDispatchIndex(
        Math.max(0, curIdx),
        activeNodesForView.length,
        delta
      );
      const nextNode = activeNodesForView[nextIdx];
      if (!nextNode) return;
      setSelectedWhileRunningKey(
        nextNode.state === "running" ? nextNode.cardKey : null
      );
      resetTracking(nextNode.worker);
      setActiveCardKey(nextNode.cardKey);
    },
    [
      zenHiringStateActive,
      hiredSolo,
      animatingRef,
      activeNodesForView,
      activeNode,
      sfxEnabled,
      drawerEngagedRef,
      initialAutoRestoreFocusGuardRef,
      setDrawerEngaged,
      onPersistDrawerOpen,
      setSelectedWhileRunningKey,
      setActiveCardKey,
      clearPendingWake,
      triggerFloat,
      resetTracking,
    ]
  );

  const handleMoveListCursor = useCallback(
    (delta: number) => {
      const list = formalFlatNodesRef.current;
      if (
        zenHiringStateActive ||
        hiredSolo ||
        animatingRef.current ||
        list.length === 0
      ) {
        return;
      }
      clearPendingWake();
      const curIdx = activeCardKeyRef.current
        ? list.findIndex((n) => n.cardKey === activeCardKeyRef.current)
        : -1;
      const nextIdx =
        curIdx < 0
          ? delta > 0
            ? 0
            : list.length - 1
          : stepDispatchIndex(curIdx, list.length, delta);
      const nextNode = list[nextIdx];
      if (!nextNode) return;
      setSelectedWhileRunningKey(
        nextNode.state === "running" ? nextNode.cardKey : null
      );
      if (drawerEngagedRef.current) {
        resetTracking(nextNode.worker);
      }
      setActiveCardKey(nextNode.cardKey);
    },
    [
      zenHiringStateActive,
      hiredSolo,
      animatingRef,
      formalFlatNodesRef,
      activeCardKeyRef,
      drawerEngagedRef,
      setSelectedWhileRunningKey,
      setActiveCardKey,
      clearPendingWake,
      resetTracking,
    ]
  );

  return {
    resetLastSync,
    handleSelectNode,
    handleStepWorker,
    handleMoveListCursor,
  };
}
