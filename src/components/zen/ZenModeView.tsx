import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  cardKeyForSession,
  getWorktreeLiveSessions,
} from "../../utils/worktreeSessions";
import {
  computeSessionDigest,
  isPermissionApprovalPending,
  normalizePath,
} from "../../workers/dashboardLogic";
import {
  ackAutoReviewJob,
  acknowledgeGeminiSession,
  sendTerminalKeys,
} from "../../services/tauriBridge";
import {
  computeNextSkippedOrder,
  incrementTodayClearedCount,
  readStoredZenStyle,
  readTodayClearedCount,
  selectZenTopCard,
  writeStoredZenStyle,
  type ZenCardStyle,
} from "../../utils/zenQueue";
import {
  formatZenComboLabel,
  playZenAllClearSfx,
  playZenLeverSfx,
  playZenStampSfx,
  readStoredZenSfxEnabled,
  writeStoredZenSfxEnabled,
} from "../../utils/zenSound";
import { buildDispatchProjectSummaries } from "../../utils/zenDispatch";
import { recordZenRecapEvent } from "../../utils/zenRecap";
import { getWorkerPersona } from "../../utils/workerPersona";
import type { WorkingBackdropMonster } from "../../utils/zenPixelWorkers";
import { summarizeTeamReviews } from "../../utils/zenReviews";
import { useZenInboxShortcuts } from "../../hooks/useZenInboxShortcuts";
import { ZenHeroCard } from "./ZenHeroCard";
import { ZenTactileControl } from "./ZenTactileControl";
import { ZenEmptyBriefing } from "./ZenEmptyBriefing";
import { ZenDispatchView } from "./ZenDispatchView";
import { ZenReviewsView } from "./ZenReviewsView";
import { ZenModeTopBar } from "./ZenModeTopBar";
import { ZenRecapModal } from "./ZenRecapModal";
import { useZenChillBackdrop } from "../../hooks/useZenChillBackdrop";
import type {
  AutoReviewJob,
  EnrichedSession,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import "../../styles/zenMode.css";

const EMPTY_AUTHORED_REVIEWS: ReviewRequestWithAssignments[] = [];
const EMPTY_AUTO_REVIEW_JOBS: AutoReviewJob[] = [];
const EMPTY_BACKDROP_MONSTERS: WorkingBackdropMonster[] = [];
const EMPTY_RUNNING_SESSIONS: EnrichedSession[] = [];

/**
 * Computes a primitive structural signature of `matrixLanes` (ignoring volatile
 * `previewLines`) so `ZenModeView` skips re-rendering on 280ms preview ticks.
 */
function computeDispatchLanesSig(
  lanes: ReturnType<typeof useAppStore.getState>["computed"]["matrixLanes"]
): string {
  if (lanes.length === 0) return "";
  const parts: string[] = [];
  for (const lane of lanes) {
    parts.push(`${lane.project.id}:${lane.project.name}:${lane.project.color}`);
    for (const cell of lane.cells) {
      const sPart = cell.sessions
        .map((s) => `${s.address}:${s.bucket}:${s.terminal.state}`)
        .join(",");
      parts.push(
        `${cell.worktree.path}|${cell.worktree.branch}|${cell.worktree.is_main ? 1 : 0}|${cell.worktree.is_merged ? 1 : 0}|${cell.topBucket}|${sPart}`
      );
    }
  }
  return parts.join("\n");
}

const ZenChillBackdropCanvas = lazy(() =>
  import("./ZenChillBackdropCanvas").then((m) => ({
    default: m.ZenChillBackdropCanvas,
  }))
);

function sessionReadyStamp(s: EnrichedSession): string {
  const digest = computeSessionDigest(s.terminal, s.previewLines);
  const st = s.terminal.status?.state ?? "";
  const statusMs = st === "blocked" ? `:${s.terminal.status_ms ?? 0}` : "";
  return `${s.address}:${s.terminal.turn}:${st}${statusMs}:${digest}`;
}

export const ZenModeView = React.memo(function ZenModeView() {
  const zenModeTab = useUiStore((s) => s.zenModeTab);
  const needsYouSessions = useAppStore((s) => s.computed.byBucket.needs_you);
  const readySessions = useAppStore((s) => s.computed.byBucket.ready);
  const runningSessions = useAppStore((s) =>
    zenModeTab === "inbox"
      ? s.computed.byBucket.running
      : EMPTY_RUNNING_SESSIONS
  );
  const idleCount = useAppStore((s) => s.computed.byBucket.idle.length);
  const dispatchLanesSig = useAppStore((s) =>
    computeDispatchLanesSig(s.computed.matrixLanes)
  );
  const worktreeMeta = useAppStore((s) => s.worktreeMeta);
  const removingWorktreePaths = useAppStore((s) => s.removingWorktreePaths);
  const rootCardMode = useAppStore((s) => s.settings.root_card_mode);
  const teamEnabled = useAppStore((s) => s.settings.team?.enabled ?? false);
  const authoredReviews = useAppStore((s) =>
    teamEnabled ? s.authoredReviews : EMPTY_AUTHORED_REVIEWS
  );
  const autoReviewJobs = useAppStore((s) =>
    teamEnabled ? s.autoReviewJobs : EMPTY_AUTO_REVIEW_JOBS
  );

  const zenReviewSettingsOpen = useUiStore((s) => s.zenReviewSettingsOpen);
  const openZenDispatch = useUiStore((s) => s.openZenDispatch);
  const openZenReviews = useUiStore((s) => s.openZenReviews);
  const returnToZenInbox = useUiStore((s) => s.returnToZenInbox);
  const setManualReviewModalOpen = useUiStore((s) => s.setManualReviewModalOpen);
  const dismissedAuthoredReviewIds = useUiStore(
    (s) => s.dismissedAuthoredReviewIds
  );
  const recordZenAcked = useUiStore((s) => s.recordZenAcked);
  const dismissedStamps = useUiStore((s) => s.zenDismissedStamps);
  const dismissZenCardStamp = useUiStore((s) => s.dismissZenCardStamp);
  const terminalDrawerOpen = useUiStore((s) => s.terminalDrawerOpen);
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const setSelectedCardKey = useUiStore((s) => s.setSelectedCardKey);
  const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
  const setAttachedAddress = useUiStore((s) => s.setAttachedAddress);
  const closeTerminalDrawer = useUiStore((s) => s.closeTerminalDrawer);
  const requestTerminalFocus = useUiStore((s) => s.requestTerminalFocus);
  const setDiffTarget = useUiStore((s) => s.setDiffTarget);
  const setEditWorktreeTarget = useUiStore((s) => s.setEditWorktreeTarget);
  const setTeardownTarget = useUiStore((s) => s.setTeardownTarget);
  const setViewMode = useUiStore((s) => s.setViewMode);
  const showToast = useUiStore((s) => s.showToast);

  const [styleMode, setStyleMode] = useState<ZenCardStyle>(() =>
    readStoredZenStyle()
  );
  const [sfxEnabled, setSfxEnabled] = useState<boolean>(() =>
    readStoredZenSfxEnabled()
  );
  const [clearedToday, setClearedToday] = useState<number>(() =>
    readTodayClearedCount()
  );
  const [celebrateNonce, setCelebrateNonce] = useState(0);
  const [recapOpen, setRecapOpen] = useState(false);
  const {
    chillConfig,
    peekSceneryOnly,
    photoVersion,
    handleChangeChillConfig,
    handleTogglePeekScenery,
    handlePhotoChanged,
  } = useZenChillBackdrop();
  const [lockedCardKey, setLockedCardKey] = useState<string | null>(null);
  const [skippedKeys, setSkippedKeys] = useState<string[]>([]);

  const [dialAngle, setDialAngle] = useState(0);
  const [enterNonce, setEnterNonce] = useState(0);
  const [enterKind, setEnterKind] = useState<"rise" | "drop">("rise");
  const [exitAnimClass, setExitAnimClass] = useState("");
  const [exitingCard, setExitingCard] = useState<EnrichedSession | null>(null);
  const [stampLabel, setStampLabel] = useState<string | null>(null);
  const [thumpActive, setThumpActive] = useState(false);
  const [floatNotice, setFloatNotice] = useState<{
    id: number;
    text: string;
    color: string;
  } | null>(null);

  // Store action callbacks for child panels & Zen shortcuts hook
  const animatingRef = useRef(false);
  const pullLiftRef = useRef<HTMLDivElement>(null);
  const handlePullProgress = useCallback((ratio: number) => {
    const el = pullLiftRef.current;
    if (!el) return;
    el.style.transform =
      ratio > 0
        ? `translateY(${-(ratio * 22).toFixed(1)}px) scale(${(
            1 -
            ratio * 0.03
          ).toFixed(3)})`
        : "";
  }, []);
  const lastAttachedKeyRef = useRef<string | null>(null);
  const lastLockedSessionRef = useRef<EnrichedSession | null>(null);
  const comboRef = useRef<{ count: number; lastMs: number }>({
    count: 0,
    lastMs: 0,
  });

  const handleEditRunning = useCallback(
    (session: EnrichedSession) => {
      if (!session.projectId) return;
      setEditWorktreeTarget({
        projectId: session.projectId,
        worktreePath: session.worktree?.path ?? session.worktreePath,
        branch: session.worktree?.branch ?? session.branch ?? "",
        isMain: session.worktree?.is_main ?? false,
      });
    },
    [setEditWorktreeTarget]
  );

  const logClearedSession = useCallback(
    (s: EnrichedSession | null) => {
      if (!s) return;
      const meta = worktreeMeta[normalizePath(s.worktreePath)];
      recordZenRecapEvent({
        kind: "cleared",
        cardKey: cardKeyForSession(s),
        worktreePath: s.worktreePath,
        projectId: s.projectId,
        projectName: s.projectName,
        projectColor: s.projectColor,
        branch: s.branch,
        displayName: meta?.display_name ?? undefined,
        note: meta?.note ?? undefined,
        addedLines: s.worktree?.added_lines,
        deletedLines: s.worktree?.deleted_lines,
        isMerged: s.worktree?.is_merged,
        summary: s.terminal.status?.msg || s.previewLines.slice(-1)[0] || "",
      });
    },
    [worktreeMeta]
  );

  const nextComboStep = useCallback((isApproval: boolean): string => {
    const now = Date.now();
    const withinWindow = now - comboRef.current.lastMs <= 25_000;
    const nextCount = withinWindow ? comboRef.current.count + 1 : 1;
    comboRef.current = { count: nextCount, lastMs: now };
    return formatZenComboLabel(nextCount, isApproval);
  }, []);

  const handleToggleSfx = useCallback(() => {
    setSfxEnabled((prev) => {
      const next = !prev;
      writeStoredZenSfxEnabled(next);
      if (next) playZenLeverSfx(true);
      return next;
    });
  }, []);

  // Filter out cards the user explicitly stamped "결재 완료" at the exact same turn/status_ms
  const visibleNeedsYou = useMemo(
    () =>
      needsYouSessions.filter((s) => {
        const ck = cardKeyForSession(s);
        return dismissedStamps[ck] !== sessionReadyStamp(s);
      }),
    [needsYouSessions, dismissedStamps]
  );

  const visibleReady = useMemo(
    () =>
      readySessions.filter((s) => {
        const ck = cardKeyForSession(s);
        return dismissedStamps[ck] !== sessionReadyStamp(s);
      }),
    [readySessions, dismissedStamps]
  );

  const actionablePool = useMemo(
    () => [...visibleNeedsYou, ...visibleReady],
    [visibleNeedsYou, visibleReady]
  );

  const selection = useMemo(
    () =>
      selectZenTopCard(
        visibleNeedsYou,
        visibleReady,
        lockedCardKey,
        skippedKeys
      ),
    [visibleNeedsYou, visibleReady, lockedCardKey, skippedKeys]
  );

  const activeCard = selection.activeCard;
  const activeKey = activeCard ? cardKeyForSession(activeCard) : null;

  const triggerFloat = useCallback((text: string, color: string) => {
    setFloatNotice({ id: Date.now(), text, color });
  }, []);

  const projectSummaries = useMemo(() => {
    void dispatchLanesSig;
    return buildDispatchProjectSummaries(
      useAppStore.getState().computed.matrixLanes,
      {
        worktreeMeta,
        rootCardMode,
        removingWorktreePaths,
      }
    );
  }, [dispatchLanesSig, worktreeMeta, rootCardMode, removingWorktreePaths]);

  const totalDispatchAvailable = useMemo(
    () =>
      projectSummaries.reduce((acc, item) => acc + item.totalAvailableCount, 0),
    [projectSummaries]
  );

  const isDispatchTab = zenModeTab === "dispatch";
  const isReviewsTab = zenModeTab === "reviews" && teamEnabled;
  const isNonInboxTab = isDispatchTab || isReviewsTab;

  const visibleAuthoredReviews = useMemo(
    () =>
      authoredReviews.filter(
        (item) => !dismissedAuthoredReviewIds[item.request.request_id]
      ),
    [authoredReviews, dismissedAuthoredReviewIds]
  );

  const reviewSummary = useMemo(
    () =>
      teamEnabled
        ? summarizeTeamReviews(visibleAuthoredReviews, autoReviewJobs)
        : null,
    [teamEnabled, visibleAuthoredReviews, autoReviewJobs]
  );

  const handleSelectDispatchTab = useCallback(() => {
    openZenDispatch(null);
  }, [openZenDispatch]);
  const handleStartDispatchFromBriefing = useCallback(
    (pid?: string | null) => openZenDispatch(pid ?? null),
    [openZenDispatch]
  );
  const handleOpenRadar = useCallback(() => setViewMode("radar"), [setViewMode]);
  const handleOpenRecapModal = useCallback(() => setRecapOpen(true), []);
  const handleCloseRecapModal = useCallback(() => setRecapOpen(false), []);
  const handleOpenManualModal = useCallback(
    () => setManualReviewModalOpen(true),
    [setManualReviewModalOpen]
  );

  // Maintain Sticky Lock & handle automatic advance when the locked card resolves via right terminal
  useEffect(() => {
    if (isNonInboxTab || animatingRef.current) return;

    if (selection.lockedCardResolved) {
      if (lockedCardKey) {
        recordZenAcked(lockedCardKey);
      }
      logClearedSession(lastLockedSessionRef.current);
      lastLockedSessionRef.current = activeCard;
      const nextCount = incrementTodayClearedCount();
      setClearedToday(nextCount);
      const comboText = nextComboStep(false);
      triggerFloat(
        comboText,
        comboRef.current.count >= 3 ? "var(--warn-fg)" : "var(--ready-fg)"
      );
      if (!activeKey) {
        playZenAllClearSfx(sfxEnabled);
        setCelebrateNonce((n) => n + 1);
      } else {
        playZenStampSfx(sfxEnabled);
      }
      setEnterKind(styleMode === "gacha_dial" ? "drop" : "rise");
      setEnterNonce((n) => n + 1);
      setLockedCardKey(activeKey);
      return;
    }

    if (activeCard) {
      lastLockedSessionRef.current = activeCard;
    }

    if (!lockedCardKey && activeKey) {
      setLockedCardKey(activeKey);
      setEnterKind(styleMode === "gacha_dial" ? "drop" : "rise");
      setEnterNonce((n) => n + 1);
    }
  }, [
    isNonInboxTab,
    selection.lockedCardResolved,
    lockedCardKey,
    activeCard,
    activeKey,
    styleMode,
    sfxEnabled,
    nextComboStep,
    logClearedSession,
    recordZenAcked,
    triggerFloat,
  ]);

  const manualNextRef = useRef<() => void>(() => {});
  const primaryActionRef = useRef<() => void>(() => {});
  const invokeManualNext = useCallback(() => manualNextRef.current(), []);
  const invokePrimaryAction = useCallback(() => primaryActionRef.current(), []);

  const { peekingAddr, setPeekingAddr, handlePeekRunning } =
    useZenInboxShortcuts({
      isReviewsTab,
      isNonInboxTab,
      zenReviewSettingsOpen,
      actionablePool,
      activeCard,
      hasExitingCard: Boolean(exitingCard),
      runningSessions,
      sfxEnabled,
      terminalDrawerOpen,
      attachedAddress,
      onManualNext: invokeManualNext,
      onPrimaryAction: invokePrimaryAction,
    });

  // Auto-attach right terminal pane to the active Zen Hero Card;
  // automatically close right pane whenever All Clear briefing is shown (unless user explicitly clicked to peek a running card).
  useEffect(() => {
    if (isNonInboxTab) {
      lastAttachedKeyRef.current = null;
      return;
    }
    if (activeCard && activeKey) {
      setPeekingAddr(null);
      const syncKey = `${activeKey}::${activeCard.address}`;
      if (lastAttachedKeyRef.current !== syncKey) {
        lastAttachedKeyRef.current = syncKey;
        setSelectedCardKey(activeKey);
        setSelectedAddress(activeCard.address);
        if (activeCard.terminal.state === "live") {
          setAttachedAddress(activeCard.address);
          requestTerminalFocus();
        }
      }
    } else if (!exitingCard) {
      lastAttachedKeyRef.current = null;
      if (!peekingAddr && (terminalDrawerOpen || attachedAddress)) {
        closeTerminalDrawer();
      }
    }
  }, [
    isNonInboxTab,
    activeCard,
    activeKey,
    exitingCard,
    peekingAddr,
    terminalDrawerOpen,
    attachedAddress,
    setSelectedCardKey,
    setSelectedAddress,
    setAttachedAddress,
    requestTerminalFocus,
    closeTerminalDrawer,
  ]);

  // Ensure right terminal receives keyboard focus ONCE whenever a new Zen card finishes rising into view
  const lastFocusedCardEnterRef = useRef<string | null>(null);
  const hasExitingCard = Boolean(exitingCard);
  const activeAddr = activeCard?.address ?? null;
  const isActiveLive = activeCard?.terminal.state === "live";

  useEffect(() => {
    if (isNonInboxTab || hasExitingCard || !activeKey || !activeAddr || !isActiveLive) {
      return;
    }
    const token = `${enterNonce}::${activeKey}::${activeAddr}`;
    if (lastFocusedCardEnterRef.current === token) return;
    lastFocusedCardEnterRef.current = token;
    requestTerminalFocus();
  }, [
    isNonInboxTab,
    enterNonce,
    hasExitingCard,
    activeKey,
    activeAddr,
    isActiveLive,
    requestTerminalFocus,
  ]);

  const handleChangeStyle = useCallback((next: ZenCardStyle) => {
    setStyleMode(next);
    writeStoredZenStyle(next);
    setEnterKind(next === "gacha_dial" ? "drop" : "rise");
    setEnterNonce((n) => n + 1);
  }, []);

  // Manual Skip / Next via Ctrl+N, Arcade Ball Lever, or Gacha Dial
  const handleManualNext = useCallback(() => {
    if (animatingRef.current || !activeCard || !activeKey) return;
    if (actionablePool.length <= 1) {
      if (styleMode === "gacha_dial") {
        setDialAngle((a) => a + 180);
      }
      setThumpActive(true);
      setTimeout(() => setThumpActive(false), 240);
      triggerFloat("Last card in queue!", "var(--text-secondary)");
      return;
    }

    animatingRef.current = true;
    playZenLeverSfx(sfxEnabled);
    const isGacha = styleMode === "gacha_dial";
    if (isGacha) {
      setDialAngle((a) => a + 180);
      triggerFloat("Next capsule!", "var(--warn-fg)");
      setExitAnimClass("zen-exit-roll");
    } else {
      triggerFloat("Next priority!", "var(--accent)");
      setExitAnimClass("zen-exit-fly-up");
    }

    const { nextKey, nextSkippedKeys } = computeNextSkippedOrder(
      actionablePool,
      activeKey,
      skippedKeys
    );

    setTimeout(() => {
      setExitAnimClass("");
      setSkippedKeys(nextSkippedKeys);
      setLockedCardKey(nextKey);
      setEnterKind(isGacha ? "drop" : "rise");
      setEnterNonce((n) => n + 1);
      animatingRef.current = false;
    }, 260);
  }, [
    activeCard,
    activeKey,
    actionablePool,
    skippedKeys,
    styleMode,
    sfxEnabled,
    showToast,
    triggerFloat,
  ]);

  // Primary Boss Stamp Action (Approve permission or Acknowledge/Clear Ready card)
  const handlePrimaryAction = useCallback(() => {
    if (animatingRef.current || !activeCard || !activeKey) return;
    animatingRef.current = true;
    (document.activeElement as HTMLElement | null)?.blur();

    const cardSnapshot = activeCard;
    const isApproval = isPermissionApprovalPending(cardSnapshot.terminal);
    const stamp = isApproval ? "APPROVED" : "CLEARED";
    const isGacha = styleMode === "gacha_dial";
    const digest = computeSessionDigest(
      cardSnapshot.terminal,
      cardSnapshot.previewLines
    );
    const stampKey = sessionReadyStamp(cardSnapshot);

    // Freeze the exiting card visually for the 560ms stamp + fly-out animation,
    // while immediately persisting acknowledgment so status_ms updates can NEVER resurrect it.
    setExitingCard(cardSnapshot);
    setStampLabel(stamp);
    setThumpActive(true);
    playZenStampSfx(sfxEnabled);
    if (isGacha) {
      setDialAngle((a) => a + 180);
    }
    const comboText = nextComboStep(isApproval);
    triggerFloat(
      comboText,
      comboRef.current.count >= 3 ? "var(--warn-fg)" : "var(--ready-fg)"
    );

    if (isApproval) {
      void sendTerminalKeys(cardSnapshot.address, ["enter"]).catch((err) =>
        showToast(`Approval send failed: ${String(err)}`, "error")
      );
    } else {
      useAppStore
        .getState()
        .acknowledgeSession(
          cardSnapshot.address,
          cardSnapshot.terminal.turn,
          digest
        );
      void acknowledgeGeminiSession(cardSnapshot.address).catch(() => {});
      // If this card is an ephemeral Auto-Review worker, trigger background worktree teardown & next FIFO dispatch
      const autoJob =
        useAppStore.getState().autoReviewJobsByWorktree[
          normalizePath(cardSnapshot.worktreePath)
        ];
      if (autoJob) {
        void ackAutoReviewJob(autoJob.request_id).catch(() => {});
      }
    }
    dismissZenCardStamp(activeKey, stampKey);
    recordZenAcked(activeKey);
    logClearedSession(cardSnapshot);
    lastLockedSessionRef.current = null;

    setTimeout(() => {
      setThumpActive(false);
      setExitAnimClass(isGacha ? "zen-exit-roll" : "zen-exit-fly-right");

      setTimeout(() => {
        const nextCount = incrementTodayClearedCount();
        setClearedToday(nextCount);
        setStampLabel(null);
        setExitAnimClass("");
        setExitingCard(null);
        // Advance lock to next remaining card immediately
        const remaining = actionablePool.filter(
          (item) => cardKeyForSession(item) !== activeKey
        );
        const nextSel = selectZenTopCard(
          remaining.filter((r) => r.bucket === "needs_you"),
          remaining.filter((r) => r.bucket === "ready"),
          null,
          skippedKeys
        );
        const nextCardKey = nextSel.activeCard
          ? cardKeyForSession(nextSel.activeCard)
          : null;
        setLockedCardKey(nextCardKey);
        if (!nextCardKey) {
          playZenAllClearSfx(sfxEnabled);
          setCelebrateNonce((n) => n + 1);
        }
        setEnterKind(isGacha ? "drop" : "rise");
        setEnterNonce((n) => n + 1);
        animatingRef.current = false;
      }, 260);
    }, 300);
  }, [
    activeCard,
    activeKey,
    actionablePool,
    skippedKeys,
    styleMode,
    sfxEnabled,
    nextComboStep,
    logClearedSession,
    dismissZenCardStamp,
    recordZenAcked,
    showToast,
    triggerFloat,
  ]);

  manualNextRef.current = handleManualNext;
  primaryActionRef.current = handlePrimaryAction;

  const displayCard = exitingCard ?? activeCard;
  const displayKey = displayCard ? cardKeyForSession(displayCard) : null;
  const isAllClearStage = !isNonInboxTab && !displayCard;
  const showChillBackdrop = isAllClearStage && chillConfig.scene !== "none";

  const runningWorktreeSig = useMemo(() => {
    if (!showChillBackdrop || runningSessions.length === 0) return "";
    const seen = new Set<string>();
    const keys: string[] = [];
    for (const s of runningSessions) {
      const norm = normalizePath(s.worktreePath) || s.address;
      if (seen.has(norm)) continue;
      seen.add(norm);
      keys.push(norm);
    }
    return keys.join("\0");
  }, [showChillBackdrop, runningSessions]);

  const handleOpenHeroDiff = useCallback(() => {
    if (!displayCard?.projectId || !displayCard.worktree) return;
    setDiffTarget({
      projectId: displayCard.projectId,
      worktreePath: displayCard.worktree.path,
      branch: displayCard.worktree.branch,
    });
  }, [displayCard, setDiffTarget]);

  const handleDismissHeroMerged = useCallback(() => {
    if (
      !displayCard?.projectId ||
      !displayCard.worktree ||
      displayCard.worktree.is_main ||
      !displayCard.worktree.is_merged
    ) {
      return;
    }
    const liveTabs = getWorktreeLiveSessions(
      useAppStore.getState().computed.allSessions,
      displayCard
    );
    setTeardownTarget({
      projectId: displayCard.projectId,
      worktreePath: displayCard.worktree.path,
      branch: displayCard.worktree.branch,
      isMerged: true,
      dirtyCount: displayCard.worktree.dirty_count,
      terminalAddresses: liveTabs.map((s) => s.address),
    });
  }, [displayCard, setTeardownTarget]);

  const workingBackdropMonsters = useMemo<WorkingBackdropMonster[]>(() => {
    if (!runningWorktreeSig) return EMPTY_BACKDROP_MONSTERS;
    return runningWorktreeSig.split("\0").map((norm) => ({
      key: norm,
      persona: getWorkerPersona(norm),
    }));
  }, [runningWorktreeSig]);

  const enterAnimClass = exitingCard
    ? ""
    : enterKind === "drop"
    ? "zen-anim-drop"
    : "zen-anim-rise";

  return (
    <div className="flex-1 h-full min-h-0 overflow-hidden flex flex-col px-6 py-4 min-w-0 relative">
      {/* Full-Stage Zero-Blur 2D Pixel Art Backdrop (mounted only on All Clear / Time to Chill when selected) */}
      {showChillBackdrop && (
        <Suspense fallback={null}>
          <ZenChillBackdropCanvas
            config={chillConfig}
            photoVersion={photoVersion}
            soundMuted={!sfxEnabled}
            workingMonsters={workingBackdropMonsters}
          />
        </Suspense>
      )}

      {/* Calm Minimal Top Bar: Inbox <-> Dispatch <-> Reviews + Style Switcher + Backdrop + Today Cleared */}
      <ZenModeTopBar
        zenModeTab={isReviewsTab ? "reviews" : isDispatchTab ? "dispatch" : "inbox"}
        teamEnabled={teamEnabled}
        actionableCount={actionablePool.length}
        totalDispatchAvailable={totalDispatchAvailable}
        reviewBadgeCount={reviewSummary?.totalBadgeCount ?? 0}
        reviewHasAttention={reviewSummary?.hasAttention ?? false}
        styleMode={styleMode}
        isAllClearStage={isAllClearStage}
        chillConfig={chillConfig}
        peekSceneryOnly={peekSceneryOnly}
        photoVersion={photoVersion}
        sfxEnabled={sfxEnabled}
        clearedToday={clearedToday}
        onSelectInbox={returnToZenInbox}
        onSelectDispatch={handleSelectDispatchTab}
        onSelectReviews={openZenReviews}
        onChangeStyle={handleChangeStyle}
        onChangeChillConfig={handleChangeChillConfig}
        onTogglePeekScenery={handleTogglePeekScenery}
        onPhotoChanged={handlePhotoChanged}
        onToggleSfx={handleToggleSfx}
        onOpenRecap={handleOpenRecapModal}
      />

      {/* Main Zen Stage: Reviews Dashboard OR Dispatch View OR Inbox Hero Card OR All Clear Briefing */}
      {isReviewsTab ? (
        <ZenReviewsView />
      ) : isDispatchTab ? (
        <ZenDispatchView styleMode={styleMode} sfxEnabled={sfxEnabled} />
      ) : !displayCard ? (
        <ZenEmptyBriefing
          runningCards={runningSessions}
          idleCount={idleCount}
          clearedToday={clearedToday}
          celebrateNonce={celebrateNonce}
          peekingAddress={terminalDrawerOpen || attachedAddress ? peekingAddr : null}
          projectSummaries={projectSummaries}
          scenicMode={chillConfig.scene !== "none"}
          peekSceneryOnly={peekSceneryOnly}
          teamEnabled={teamEnabled}
          reviewSummary={reviewSummary}
          visibleAuthoredReviews={visibleAuthoredReviews}
          autoReviewJobs={autoReviewJobs}
          onPeekSession={handlePeekRunning}
          onEditSession={handleEditRunning}
          onStartDispatch={handleStartDispatchFromBriefing}
          onOpenReviews={openZenReviews}
          onOpenManualReview={handleOpenManualModal}
          onOpenRecap={handleOpenRecapModal}
          onOpenRadar={handleOpenRadar}
        />
      ) : (
        <div className="flex-1 min-h-0 flex items-center justify-center relative">
          {floatNotice && (
            <div
              key={floatNotice.id}
              className="zen-float-pop pointer-events-none absolute top-6 right-12 z-30 font-mono-code text-sm font-black"
              style={{ color: floatNotice.color }}
            >
              {floatNotice.text}
            </div>
          )}

          <div className="w-full max-w-xl flex items-center justify-center gap-5">
            <div ref={pullLiftRef} className="w-full max-w-lg flex justify-center">
              <ZenHeroCard
                key={`${displayKey}-${enterNonce}`}
                session={displayCard}
                styleMode={styleMode}
                remainingCount={selection.remainingCount}
                enterAnimClass={enterAnimClass}
                exitAnimClass={exitAnimClass}
                stampLabel={stampLabel}
                thumpActive={thumpActive}
                onPrimaryAction={handlePrimaryAction}
                onOpenDiff={
                  displayCard.projectId && displayCard.worktree
                    ? handleOpenHeroDiff
                    : undefined
                }
                onDismissMerged={
                  displayCard.projectId &&
                  displayCard.worktree &&
                  !displayCard.worktree.is_main &&
                  displayCard.worktree.is_merged
                    ? handleDismissHeroMerged
                    : undefined
                }
              />
            </div>

            <ZenTactileControl
              styleMode={styleMode}
              remainingCount={selection.remainingCount}
              dialAngle={dialAngle}
              onPullProgress={handlePullProgress}
              onTriggerNext={handlePrimaryAction}
            />
          </div>
        </div>
      )}

      {recapOpen && (
        <ZenRecapModal open={recapOpen} onClose={handleCloseRecapModal} />
      )}
    </div>
  );
});
