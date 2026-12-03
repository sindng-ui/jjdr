import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useUiStore } from "../store/useUiStore";
import { cardKeyForSession } from "../utils/worktreeSessions";
import { playZenLeverSfx } from "../utils/zenSound";
import { shouldAutoReturnFromReviews } from "../utils/zenReviews";
import type { EnrichedSession } from "../types/domain";

interface UseZenInboxShortcutsOptions {
  isReviewsTab: boolean;
  isNonInboxTab: boolean;
  zenReviewSettingsOpen: boolean;
  actionablePool: EnrichedSession[];
  activeCard: EnrichedSession | null;
  hasExitingCard: boolean;
  runningSessions: EnrichedSession[];
  sfxEnabled: boolean;
  terminalDrawerOpen: boolean;
  attachedAddress: string | null;
  onManualNext: () => void;
  onPrimaryAction: () => void;
}

/**
 * Handles Zen Inbox edge-triggered return from Reviews, All Clear running-session
 * peeking/cycling, and global shortcut nonce reactions (`Ctrl+N`, `Ctrl+Arrow`, `Ctrl+Enter`).
 */
export function useZenInboxShortcuts({
  isReviewsTab,
  isNonInboxTab,
  zenReviewSettingsOpen,
  actionablePool,
  activeCard,
  hasExitingCard,
  runningSessions,
  sfxEnabled,
  terminalDrawerOpen,
  attachedAddress,
  onManualNext,
  onPrimaryAction,
}: UseZenInboxShortcutsOptions) {
  const zenSkipNonce = useUiStore((s) => s.zenSkipNonce);
  const zenPrevNonce = useUiStore((s) => s.zenPrevNonce);
  const zenApproveNonce = useUiStore((s) => s.zenApproveNonce);
  const returnToZenInbox = useUiStore((s) => s.returnToZenInbox);
  const setSelectedCardKey = useUiStore((s) => s.setSelectedCardKey);
  const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
  const setAttachedAddress = useUiStore((s) => s.setAttachedAddress);
  const requestTerminalFocus = useUiStore((s) => s.requestTerminalFocus);
  const showToast = useUiStore((s) => s.showToast);

  const [peekingAddr, setPeekingAddr] = useState<string | null>(null);
  const prevSkipNonceRef = useRef(zenSkipNonce);
  const prevPrevNonceRef = useRef(zenPrevNonce);
  const prevApproveNonceRef = useRef(zenApproveNonce);
  const reviewsBaselineKeysRef = useRef<Set<string> | null>(null);
  const lastActionableSigRef = useRef<string | null>(null);

  const actionableKeysSig = useMemo(
    () => actionablePool.map((s) => cardKeyForSession(s)).join("\0"),
    [actionablePool]
  );

  // Edge-triggered auto-return to Zen Inbox whenever a NEW approval or completed task arrives while viewing Reviews
  useEffect(() => {
    if (!isReviewsTab) {
      reviewsBaselineKeysRef.current = null;
      lastActionableSigRef.current = null;
      return;
    }
    if (
      reviewsBaselineKeysRef.current !== null &&
      lastActionableSigRef.current === actionableKeysSig
    ) {
      return;
    }
    lastActionableSigRef.current = actionableKeysSig;
    const keys = actionableKeysSig ? actionableKeysSig.split("\0") : [];
    if (reviewsBaselineKeysRef.current === null) {
      reviewsBaselineKeysRef.current = new Set(keys);
      return;
    }
    const decision = shouldAutoReturnFromReviews(
      reviewsBaselineKeysRef.current,
      keys
    );
    reviewsBaselineKeysRef.current = decision.nextBaselineKeys;
    if (decision.shouldReturn && !zenReviewSettingsOpen) {
      returnToZenInbox();
      showToast(
        "새 승인/완료 태스크가 도착해 Inbox로 자동 전환했습니다",
        "info",
        2200
      );
    }
  }, [
    isReviewsTab,
    zenReviewSettingsOpen,
    actionableKeysSig,
    returnToZenInbox,
    showToast,
  ]);

  const handlePeekRunning = useCallback(
    (session: EnrichedSession) => {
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
        if (!activeCard && !hasExitingCard && runningSessions.length > 0) {
          handleCycleRunningPeek(1);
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
