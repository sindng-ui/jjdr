import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import { tryAutoOpenZenFlowCard } from "../../utils/flowWorkspace";
import { partitionZenInboxSessions } from "../../utils/zenFlowRouting";
import { cardKeyForSession, getWorktreeLiveSessions } from "../../utils/worktreeSessions";
import { isPermissionApprovalPending, normalizePath } from "../../workers/dashboardLogic";
import { approveTerminal } from "../../services/tauriBridge";
import { acknowledgeReadySession, computeSessionReadyStamp } from "../../utils/sessionAck";
import { computeNextSkippedOrder, incrementTodayClearedCount, readStoredZenStyle, readTodayClearedCount, selectZenTopCard, type ZenCardStyle } from "../../utils/zenQueue";
import { formatZenComboLabel, playZenAllClearSfx, playZenLeverSfx, playZenStampSfx, playZenTicketStampSfx, readStoredZenSfxEnabled, writeStoredZenSfxEnabled } from "../../utils/zenSound";
import { buildDispatchProjectSummaries } from "../../utils/zenDispatch";
import { readStoredDispatchViewMode, writeStoredDispatchViewMode, type ZenDispatchViewMode } from "../../utils/zenDispatchCosmos";
import { recordZenRecapEvent } from "../../utils/zenRecap";
import { extractLiveActivityDigest } from "../../utils/liveDigest";
import { selectStructuralBucket } from "../../utils/zenBucketSelectors";
import { assignDistinctWorkerPersonas, getWorkerPersona } from "../../utils/workerPersona";
import type { WorkingBackdropMonster } from "../../utils/zenPixelWorkers";
import { summarizeTeamReviews } from "../../utils/zenReviews";
import { useZenInboxShortcuts } from "../../hooks/useZenInboxShortcuts";
import { ZenHeroCard } from "./ZenHeroCard";
import { ZenEmptyBriefing } from "./ZenEmptyBriefing";
import { ZenDispatchView } from "./ZenDispatchView";
import { ZenModeTopBar } from "./ZenModeTopBar";
import { useZenChillBackdrop } from "../../hooks/useZenChillBackdrop";
import type { AutoReviewJob, EnrichedSession, ReviewRequestWithAssignments } from "../../types/domain";
import "../../styles/zenMode.css";

const EMPTY_AUTHORED_REVIEWS: ReviewRequestWithAssignments[] = [];
const EMPTY_AUTO_REVIEW_JOBS: AutoReviewJob[] = [];
const EMPTY_BACKDROP_MONSTERS: WorkingBackdropMonster[] = [];
const EMPTY_RUNNING_SESSIONS: EnrichedSession[] = [];

const dispatchLanesSigCache = new WeakMap<object, string>();

/**
 * Computes a primitive structural signature of `matrixLanes` (ignoring volatile
 * `previewLines`) with WeakMap memoization keyed on `structureToken` (or `computed`)
 * so 30ms `applyBatch` & 280ms preview ticks hit 100% O(1) cache.
 */
export function computeDispatchLanesSig(
  computed: ReturnType<typeof useAppStore.getState>["computed"],
  structureToken: object = computed
): string {
  const cached = dispatchLanesSigCache.get(structureToken);
  if (cached !== undefined) return cached;
  const lanes = computed.matrixLanes;
  if (lanes.length === 0) {
    dispatchLanesSigCache.set(structureToken, "");
    return "";
  }
  const parts: string[] = [];
  for (const lane of lanes) {
    parts.push(`${lane.project.id}:${lane.project.name}:${lane.project.color}`);
    for (const cell of lane.cells) {
      const includeStatusMsg = cell.topBucket === "idle";
      const sPart = cell.sessions
        .map(
          (s) =>
            `${s.address}:${s.bucket}:${s.terminal.state}:${s.terminal.status?.state ?? ""}:${includeStatusMsg ? s.terminal.status?.msg ?? "" : ""}:${s.terminal.turn}`
        )
        .join(",");
      parts.push(
        `${cell.worktree.path}|${cell.worktree.branch}|${cell.worktree.is_main ? 1 : 0}|${cell.worktree.is_detached ? 1 : 0}|${cell.worktree.rebase_branch ?? ""}|${cell.worktree.is_merged ? 1 : 0}|${cell.worktree.dirty_count}|${cell.topBucket}|${sPart}`
      );
    }
  }
  const sig = parts.join("\n");
  dispatchLanesSigCache.set(structureToken, sig);
  return sig;
}

const ZenChillBackdropCanvas = lazy(() =>
  import("./ZenChillBackdropCanvas").then((m) => ({
    default: m.ZenChillBackdropCanvas,
  }))
);

const runningWorktreeSigCache = new WeakMap<object, string>();

function computeRunningWorktreeSig(
  runningSessions: EnrichedSession[],
  structureToken: object
): string {
  const cached = runningWorktreeSigCache.get(structureToken);
  if (cached !== undefined) return cached;
  if (runningSessions.length === 0) {
    runningWorktreeSigCache.set(structureToken, "");
    return "";
  }
  const entries = runningSessions.map((s) => ({
    createdMs: s.terminal.created_ms ?? 0,
    norm: normalizePath(s.worktreePath) || s.address,
  }));
  entries.sort(
    (a, b) => a.createdMs - b.createdMs || a.norm.localeCompare(b.norm)
  );
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const e of entries) {
    if (seen.has(e.norm)) continue;
    seen.add(e.norm);
    keys.push(e.norm);
  }
  const sig = keys.join("\0");
  runningWorktreeSigCache.set(structureToken, sig);
  return sig;
}

export const ZenModeView = React.memo(function ZenModeView() {
  const zenModeTab = useUiStore((s) => s.zenModeTab);
  const dismissedStamps = useUiStore((s) => s.zenDismissedStamps);
  const needsYouSessions = useAppStore((s) =>
    selectStructuralBucket(s, "needs_you")
  );
  const readySessions = useAppStore((s) =>
    selectStructuralBucket(s, "ready")
  );

  // Filter out cards the user explicitly stamped "결재 완료" at the exact same turn/status_ms
  const visibleNeedsYou = useMemo(
    () =>
      needsYouSessions.filter((s) => {
        const ck = cardKeyForSession(s);
        return dismissedStamps[ck] !== computeSessionReadyStamp(s);
      }),
    [needsYouSessions, dismissedStamps]
  );

  const visibleReady = useMemo(
    () =>
      readySessions.filter((s) => {
        const ck = cardKeyForSession(s);
        return dismissedStamps[ck] !== computeSessionReadyStamp(s);
      }),
    [readySessions, dismissedStamps]
  );

  const flowsByWorktree = useFlowStore((s) => s.flowsByWorktree);
  const {
    quickNeedsYou,
    quickReady,
    flowNeedsYou,
    flowReady,
  } = useMemo(
    () =>
      partitionZenInboxSessions(visibleNeedsYou, visibleReady, flowsByWorktree),
    [visibleNeedsYou, visibleReady, flowsByWorktree]
  );

  const flowAttentionSessions = useMemo(
    () => [...flowNeedsYou, ...flowReady],
    [flowNeedsYou, flowReady]
  );

  const needsRunningList =
    zenModeTab === "inbox" &&
    quickNeedsYou.length === 0 &&
    quickReady.length === 0;

  const runningSessions = useAppStore((s) =>
    needsRunningList
      ? selectStructuralBucket(s, "running")
      : EMPTY_RUNNING_SESSIONS
  );
  const idleCount = useAppStore((s) => s.computed.byBucket.idle.length);
  const dispatchLanesSig = useAppStore((s) =>
    computeDispatchLanesSig(s.computed, s.computedStructureToken)
  );
  const removingWorktreePaths = useAppStore((s) => s.removingWorktreePaths);
  const rootCardMode = useAppStore((s) => s.settings.root_card_mode);
  const teamEnabled = useAppStore((s) => s.settings.team?.enabled ?? false);
  const authoredReviews = useAppStore((s) =>
    teamEnabled ? s.authoredReviews : EMPTY_AUTHORED_REVIEWS
  );
  const autoReviewJobs = useAppStore((s) =>
    teamEnabled ? s.autoReviewJobs : EMPTY_AUTO_REVIEW_JOBS
  );

  const openZenDispatch = useUiStore((s) => s.openZenDispatch);
  const openZenReviews = useUiStore((s) => s.openZenReviews);
  const returnToZenInbox = useUiStore((s) => s.returnToZenInbox);
  const setManualReviewModalOpen = useUiStore((s) => s.setManualReviewModalOpen);
  const setRecapModalOpen = useUiStore((s) => s.setRecapModalOpen);
  const dismissedAuthoredReviewIds = useUiStore(
    (s) => s.dismissedAuthoredReviewIds
  );
  const recordZenAcked = useUiStore((s) => s.recordZenAcked);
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

  const [styleMode] = useState<ZenCardStyle>(() => readStoredZenStyle());
  const [dispatchViewMode, setDispatchViewMode] = useState<ZenDispatchViewMode>(() => readStoredDispatchViewMode());
  const [sfxEnabled, setSfxEnabled] = useState<boolean>(() =>
    readStoredZenSfxEnabled()
  );
  const sfxEnabledRef = useRef(sfxEnabled);
  sfxEnabledRef.current = sfxEnabled;
  const [clearedToday, setClearedToday] = useState<number>(() =>
    readTodayClearedCount()
  );
  const [celebrateNonce, setCelebrateNonce] = useState(0);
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

  const [enterNonce, setEnterNonce] = useState(0);
  const [exitAnimClass, setExitAnimClass] = useState("");
  const [exitingCard, setExitingCard] = useState<EnrichedSession | null>(null);
  const [stampLabel, setStampLabel] = useState<string | null>(null);
  const [thumpActive, setThumpActive] = useState(false);
  const [stubTearActive, setStubTearActive] = useState(false);
  const [stampPulseNonce, setStampPulseNonce] = useState(0);
  const [floatNotice, setFloatNotice] = useState<{
    id: number;
    text: string;
    color: string;
  } | null>(null);

  // Store action callbacks for child panels & Zen shortcuts hook
  const animatingRef = useRef(false);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const scheduleTimeout = useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const id of timers) clearTimeout(id);
      timers.clear();
      animatingRef.current = false;
    };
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
        isDetached: session.worktree?.is_detached ?? false,
        headSha: session.worktree?.head,
        rebaseBranch: session.worktree?.rebase_branch ?? null,
        sessionBranchHint: session.terminal.labels["jjdr.branch"] ?? null,
      });
    },
    [setEditWorktreeTarget]
  );

  const logClearedSession = useCallback((s: EnrichedSession | null) => {
    if (!s) return;
    const appState = useAppStore.getState();
    const fresh =
      appState.computed.allSessions.find((x) => x.address === s.address) ?? s;
    const meta = appState.worktreeMeta[normalizePath(fresh.worktreePath)];
    recordZenRecapEvent({
      kind: "cleared",
      cardKey: cardKeyForSession(fresh),
      worktreePath: fresh.worktreePath,
      projectId: fresh.projectId,
      projectName: fresh.projectName,
      projectColor: fresh.projectColor,
      branch: fresh.branch,
      displayName: meta?.display_name ?? undefined,
      note: meta?.note ?? undefined,
      addedLines: fresh.worktree?.added_lines,
      deletedLines: fresh.worktree?.deleted_lines,
      isMerged: fresh.worktree?.is_merged,
      summary:
        (fresh.liveDigest !== undefined
          ? fresh.liveDigest
          : extractLiveActivityDigest(
              fresh.previewLines,
              fresh.terminal.status?.msg
            )) || "",
    });
  }, []);

  const nextComboStep = useCallback((isApproval: boolean): string => {
    const now = Date.now();
    const withinWindow = now - comboRef.current.lastMs <= 25_000;
    const nextCount = withinWindow ? comboRef.current.count + 1 : 1;
    comboRef.current = { count: nextCount, lastMs: now };
    return formatZenComboLabel(nextCount, isApproval);
  }, []);

  const handleToggleSfx = useCallback(() => {
    const next = !sfxEnabledRef.current;
    sfxEnabledRef.current = next;
    setSfxEnabled(next);
    writeStoredZenSfxEnabled(next);
    if (next) playZenLeverSfx(true);
  }, []);

  const actionablePool = useMemo(
    () => [...quickNeedsYou, ...quickReady],
    [quickNeedsYou, quickReady]
  );

  const selection = useMemo(
    () =>
      selectZenTopCard(
        quickNeedsYou,
        quickReady,
        lockedCardKey,
        skippedKeys
      ),
    [quickNeedsYou, quickReady, lockedCardKey, skippedKeys]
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
        worktreeMeta: useAppStore.getState().worktreeMeta,
        rootCardMode,
        removingWorktreePaths,
      }
    );
  }, [dispatchLanesSig, rootCardMode, removingWorktreePaths]);

  const totalDispatchAvailable = useMemo(
    () =>
      projectSummaries.reduce((acc, item) => acc + item.totalAvailableCount, 0),
    [projectSummaries]
  );

  const isDispatchTab = zenModeTab === "dispatch";
  const isNonInboxTab = isDispatchTab;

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
  const handleOpenRecapModal = useCallback(
    () => setRecapModalOpen(true),
    [setRecapModalOpen]
  );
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
      setEnterNonce((n) => n + 1);
      setLockedCardKey(activeKey);
      return;
    }

    if (activeCard) {
      lastLockedSessionRef.current = activeCard;
    }

    if (!lockedCardKey && activeKey) {
      setLockedCardKey(activeKey);
      setEnterNonce((n) => n + 1);
    }
  }, [
    isNonInboxTab,
    selection.lockedCardResolved,
    lockedCardKey,
    activeCard,
    activeKey,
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

  const handleOpenPendingFlow = useCallback((): boolean => {
    if (flowAttentionSessions.length === 0) return false;
    const flowStore = useFlowStore.getState();
    for (const sess of flowAttentionSessions) {
      const normWt = normalizePath(sess.worktreePath);
      const flow = normWt ? flowStore.flowsByWorktree[normWt] ?? null : null;
      if (!flow) continue;
      const ck = cardKeyForSession(sess);
      flowStore.clearZenAutoOpened(ck);
      if (tryAutoOpenZenFlowCard(sess, ck, flow)) return true;
    }
    return false;
  }, [flowAttentionSessions]);

  const { peekingAddr, setPeekingAddr, handlePeekRunning } =
    useZenInboxShortcuts({
      isNonInboxTab,
      activeCard,
      hasExitingCard: Boolean(exitingCard),
      runningSessions,
      sfxEnabled,
      terminalDrawerOpen,
      attachedAddress,
      onManualNext: invokeManualNext,
      onPrimaryAction: invokePrimaryAction,
      onOpenPendingFlow: handleOpenPendingFlow,
    });

  // Auto-open Alt+W Flow Workspace directly when a Flow worktree needs user confirmation in Zen Inbox
  // (Flow cards are strictly excluded from ZenHeroCard so a Pebble Slip stamp NEVER renders for Flow)
  useEffect(() => {
    if (
      isNonInboxTab ||
      exitingCard ||
      animatingRef.current ||
      actionablePool.length > 0 ||
      flowAttentionSessions.length === 0
    ) {
      return;
    }
    for (const sess of flowAttentionSessions) {
      const normWt = normalizePath(sess.worktreePath);
      const flow = normWt ? flowsByWorktree[normWt] ?? null : null;
      if (!flow) continue;
      if (tryAutoOpenZenFlowCard(sess, cardKeyForSession(sess), flow)) {
        break;
      }
    }
  }, [
    isNonInboxTab,
    exitingCard,
    actionablePool.length,
    flowAttentionSessions,
    flowsByWorktree,
    authoredReviews,
  ]);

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
          if (!useUiStore.getState().docTerminalSplitMode) {
            requestTerminalFocus();
          }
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

  const handleChangeDispatchViewMode = useCallback((next: ZenDispatchViewMode) => {
    setDispatchViewMode(next);
    writeStoredDispatchViewMode(next);
  }, []);

  // Manual Skip / Next via Ctrl+N or right stub Skip button
  const handleManualNext = useCallback(() => {
    if (animatingRef.current || !activeCard || !activeKey) return;
    if (actionablePool.length <= 1) {
      setThumpActive(true);
      scheduleTimeout(() => setThumpActive(false), 240);
      triggerFloat("Last card in queue!", "var(--text-secondary)");
      return;
    }

    animatingRef.current = true;
    playZenLeverSfx(sfxEnabled);
    triggerFloat("Next priority!", "var(--accent)");
    setExitAnimClass("zen-pebble-exit-up");

    const { nextKey, nextSkippedKeys } = computeNextSkippedOrder(
      actionablePool,
      activeKey,
      skippedKeys
    );

    scheduleTimeout(() => {
      setExitAnimClass("");
      setSkippedKeys(nextSkippedKeys);
      if (nextKey) {
        useFlowStore.getState().clearZenAutoOpened(nextKey);
      }
      setLockedCardKey(nextKey);
      setEnterNonce((n) => n + 1);
      animatingRef.current = false;
    }, 250);
  }, [
    activeCard,
    activeKey,
    actionablePool,
    skippedKeys,
    sfxEnabled,
    triggerFloat,
    scheduleTimeout,
  ]);

  // Primary Stamp Action (Approve permission or Acknowledge/Clear Ready card)
  const handlePrimaryAction = useCallback(() => {
    if (animatingRef.current || !activeCard || !activeKey) return;
    animatingRef.current = true;
    (document.activeElement as HTMLElement | null)?.blur();

    const cardSnapshot = activeCard;
    const isApproval = isPermissionApprovalPending(cardSnapshot.terminal);
    const stamp = isApproval ? "APPROVED" : "CLEARED";
    const stampKey = computeSessionReadyStamp(cardSnapshot);

    // Freeze the exiting card visually for the 650ms stamp + tear-off choreography,
    // while immediately persisting acknowledgment so status_ms updates can NEVER resurrect it.
    setExitingCard(cardSnapshot);
    setStampLabel(stamp);
    setThumpActive(true);
    setStubTearActive(false);
    setStampPulseNonce((n) => n + 1);
    playZenTicketStampSfx(sfxEnabled);
    const comboText = nextComboStep(isApproval);
    triggerFloat(
      comboText,
      comboRef.current.count >= 3 ? "var(--warn-fg)" : "var(--ready-fg)"
    );

    if (isApproval) {
      void approveTerminal(cardSnapshot.address).catch((err) =>
        showToast(`Approval send failed: ${String(err)}`, "error")
      );
      dismissZenCardStamp(activeKey, stampKey);
      recordZenAcked(activeKey);
      logClearedSession(cardSnapshot);
    } else {
      acknowledgeReadySession(cardSnapshot, {
        playSfx: false,
        incrementDailyCount: false,
        showFeedbackToast: false,
      });
    }
    lastLockedSessionRef.current = null;

    scheduleTimeout(() => {
      setThumpActive(false);
      setStubTearActive(true);

      scheduleTimeout(() => {
        setExitAnimClass("zen-pebble-exit-up");

        scheduleTimeout(() => {
          const nextCount = incrementTodayClearedCount();
          setClearedToday(nextCount);
          setStampLabel(null);
          setStubTearActive(false);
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
          setEnterNonce((n) => n + 1);
          animatingRef.current = false;
        }, 250);
      }, 90);
    }, 310);
  }, [
    activeCard,
    activeKey,
    actionablePool,
    skippedKeys,
    sfxEnabled,
    nextComboStep,
    logClearedSession,
    dismissZenCardStamp,
    recordZenAcked,
    showToast,
    triggerFloat,
    scheduleTimeout,
  ]);

  manualNextRef.current = handleManualNext;
  primaryActionRef.current = handlePrimaryAction;

  const displayCard = exitingCard ?? activeCard;
  const displayKey = displayCard ? cardKeyForSession(displayCard) : null;
  const isAllClearStage = !isNonInboxTab && !displayCard;
  const showChillBackdrop = isAllClearStage && chillConfig.scene !== "none";

  const runningWorktreeSig = useMemo(() => {
    if (!showChillBackdrop) return "";
    return computeRunningWorktreeSig(
      runningSessions,
      useAppStore.getState().computedStructureToken
    );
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
    const keys = runningWorktreeSig.split("\0");
    const personaMap = assignDistinctWorkerPersonas(keys);
    return keys.map((norm) => ({
      key: norm,
      persona: personaMap.get(norm) ?? getWorkerPersona(norm),
    }));
  }, [runningWorktreeSig]);

  const enterAnimClass = exitingCard ? "" : "zen-anim-rise";
  const displayQueueIdx = displayKey
    ? actionablePool.findIndex((s) => cardKeyForSession(s) === displayKey)
    : -1;
  const queueTotal = Math.max(1, actionablePool.length);
  const queueIndex = displayQueueIdx >= 0 ? displayQueueIdx + 1 : 1;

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

      {/* Calm Minimal Top Bar: Inbox <-> Dispatch + Backdrop + Today Cleared */}
      <ZenModeTopBar
        zenModeTab={isDispatchTab ? "dispatch" : "inbox"}
        actionableCount={actionablePool.length}
        totalDispatchAvailable={totalDispatchAvailable}
        dispatchViewMode={dispatchViewMode}
        isAllClearStage={isAllClearStage}
        chillConfig={chillConfig}
        peekSceneryOnly={peekSceneryOnly}
        photoVersion={photoVersion}
        sfxEnabled={sfxEnabled}
        clearedToday={clearedToday}
        onSelectInbox={returnToZenInbox}
        onSelectDispatch={handleSelectDispatchTab}
        onChangeDispatchViewMode={handleChangeDispatchViewMode}
        onChangeChillConfig={handleChangeChillConfig}
        onTogglePeekScenery={handleTogglePeekScenery}
        onPhotoChanged={handlePhotoChanged}
        onToggleSfx={handleToggleSfx}
        onOpenRecap={handleOpenRecapModal}
      />

      {/* Main Zen Stage: Dispatch View OR Inbox Hero Card OR All Clear Briefing */}
      {isDispatchTab ? (
        <ZenDispatchView styleMode={styleMode} dispatchViewMode={dispatchViewMode} sfxEnabled={sfxEnabled} />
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

          <div className="w-full max-w-[664px] flex items-center justify-center">
            <ZenHeroCard
              key={`${displayKey}-${enterNonce}`}
              session={displayCard}
              queueIndex={queueIndex}
              queueTotal={queueTotal}
              remainingCount={selection.remainingCount}
              enterAnimClass={enterAnimClass}
              exitAnimClass={exitAnimClass}
              stampLabel={stampLabel}
              thumpActive={thumpActive}
              stubTearActive={stubTearActive}
              stampPulseNonce={stampPulseNonce}
              onPrimaryAction={invokePrimaryAction}
              onSkip={invokeManualNext}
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
        </div>
      )}
    </div>
  );
});
