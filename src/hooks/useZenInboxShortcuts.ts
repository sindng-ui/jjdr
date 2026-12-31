import { useCallback, useEffect, useRef, useState } from "react";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import { openFlowWorkspace } from "../utils/flowWorkspace";
import { getCanonicalWorktreeBranch } from "../utils/worktreePrBadge";
import { cardKeyForSession } from "../utils/worktreeSessions";
import { playZenLeverSfx } from "../utils/zenSound";
import { normalizePath } from "../workers/dashboardLogic";
import type { EnrichedSession } from "../types/domain";

interface UseZenInboxShortcutsOptions {
  isNonInboxTab: boolean;
  activeCard: EnrichedSession | null;
  hasExitingCard: boolean;
  runningSessions: EnrichedSession[];
  sfxEnabled: boolean;
  terminalDrawerOpen: boolean;
  attachedAddress: string | null;
  onManualNext: () => void;
  onPrimaryAction: () => void;
  onOpenPendingFlow?: () => boolean;
}

/**
 * Handles Zen Inbox All Clear running-session peeking/cycling and global
 * shortcut nonce reactions (`Ctrl+N`, `Ctrl+Arrow`, `Ctrl+Enter`).
 */
export function useZenInboxShortcuts({
  isNonInboxTab,
  activeCard,
  hasExitingCard,
  runningSessions,
  sfxEnabled,
  terminalDrawerOpen,
  attachedAddress,
  onManualNext,
  onPrimaryAction,
  onOpenPendingFlow,
}: UseZenInboxShortcutsOptions) {
  const zenSkipNonce = useUiStore((s) => s.zenSkipNonce);
  const zenPrevNonce = useUiStore((s) => s.zenPrevNonce);
  const zenApproveNonce = useUiStore((s) => s.zenApproveNonce);
  const setSelectedCardKey = useUiStore((s) => s.setSelectedCardKey);
  const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
  const setAttachedAddress = useUiStore((s) => s.setAttachedAddress);
  const requestTerminalFocus = useUiStore((s) => s.requestTerminalFocus);

  const [peekingAddr, setPeekingAddr] = useState<string | null>(null);
  const prevSkipNonceRef = useRef(zenSkipNonce);
  const prevPrevNonceRef = useRef(zenPrevNonce);
  const prevApproveNonceRef = useRef(zenApproveNonce);

  const handlePeekRunning = useCallback(
    (session: EnrichedSession) => {
      const normWt = normalizePath(session.worktreePath);
      const flow = normWt
        ? useFlowStore.getState().flowsByWorktree[normWt] ?? null
        : null;
      if (flow && session.projectId) {
        setPeekingAddr(null);
        openFlowWorkspace({
          projectId: session.projectId,
          projectName: session.projectName,
          worktreePath: session.worktreePath,
          branch: getCanonicalWorktreeBranch(session),
          address: session.address,
          stage: flow.current_stage,
          returnToZenInbox: true,
        });
        return;
      }
      setPeekingAddr(session.address);
      setSelectedCardKey(cardKeyForSession(session));
      setSelectedAddress(session.address);
      if (session.terminal.state === "live") {
        setAttachedAddress(session.address);
        requestTerminalFocus();
      }
    },
    [setSelectedCardKey, setSelectedAddress, setAttachedAddress, requestTerminalFocus]
  );

  useEffect(() => {
    if (!terminalDrawerOpen && !attachedAddress && peekingAddr !== null) {
      setPeekingAddr(null);
    }
  }, [terminalDrawerOpen, attachedAddress, peekingAddr]);

  const handleCycleRunningPeek = useCallback(
    (delta: 1 | -1) => {
      if (runningSessions.length === 0) return;
      const drawerOpen = terminalDrawerOpen || Boolean(attachedAddress);
      const curIdx =
        drawerOpen && peekingAddr
          ? runningSessions.findIndex((s) => s.address === peekingAddr)
          : -1;
      const nextIdx =
        curIdx === -1
          ? delta > 0
            ? 0
            : runningSessions.length - 1
          : (curIdx + delta + runningSessions.length) % runningSessions.length;
      playZenLeverSfx(sfxEnabled);
      handlePeekRunning(runningSessions[nextIdx]);
    },
    [
      runningSessions,
      terminalDrawerOpen,
      attachedAddress,
      peekingAddr,
      sfxEnabled,
      handlePeekRunning,
    ]
  );

  useEffect(() => {
    if (zenSkipNonce !== prevSkipNonceRef.current) {
      prevSkipNonceRef.current = zenSkipNonce;
      if (!isNonInboxTab) {
        if (!activeCard && !hasExitingCard) {
          if (onOpenPendingFlow?.()) {
            playZenLeverSfx(sfxEnabled);
            return;
          }
          if (runningSessions.length > 0) {
            handleCycleRunningPeek(1);
          }
        } else {
          onManualNext();
        }
      }
    }
  }, [
    zenSkipNonce,
    isNonInboxTab,
    activeCard,
    hasExitingCard,
    runningSessions.length,
    sfxEnabled,
    onOpenPendingFlow,
    handleCycleRunningPeek,
    onManualNext,
  ]);

  useEffect(() => {
    if (zenPrevNonce !== prevPrevNonceRef.current) {
      prevPrevNonceRef.current = zenPrevNonce;
      if (
        !isNonInboxTab &&
        !activeCard &&
        !hasExitingCard &&
        runningSessions.length > 0
      ) {
        handleCycleRunningPeek(-1);
      }
    }
  }, [
    zenPrevNonce,
    isNonInboxTab,
    activeCard,
    hasExitingCard,
    runningSessions.length,
    handleCycleRunningPeek,
  ]);

  useEffect(() => {
    if (zenApproveNonce !== prevApproveNonceRef.current) {
      prevApproveNonceRef.current = zenApproveNonce;
      if (!isNonInboxTab) {
        onPrimaryAction();
      }
    }
  }, [zenApproveNonce, isNonInboxTab, onPrimaryAction]);

  return {
    peekingAddr,
    setPeekingAddr,
    handlePeekRunning,
  };
}
