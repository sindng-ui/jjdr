import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import type {
  MyAuthoredOpenPr,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import type { ZenCardStyle } from "../../utils/zenQueue";
import type { ZenDispatchWorker } from "../../utils/zenDispatch";
import {
  enrichDispatchWorkersWithPr,
  findCrossProjectWarpMatch,
  getLastZenDispatchCardKey,
  passesCosmosFilter,
  pickInitialCosmosProjectId,
  readStoredDispatchCosmosPrefs,
  setLastZenDispatchCardKey,
  writeStoredDispatchCosmosPrefs,
  type CosmosFilterMode,
  type CosmosWorkerNode,
  type ZenDispatchCosmosPrefs,
  type ZenDispatchListScope,
  type ZenDispatchViewMode,
} from "../../utils/zenDispatchCosmos";
import {
  buildFormalDispatchList,
  pickNextFormalRapidFireCandidate,
  type FormalDispatchBuildResult,
} from "../../utils/zenDispatchFormal";
import { playZenLeverSfx, playZenWarpSfx } from "../../utils/zenSound";
import { useZenDispatchShortcuts } from "../../hooks/useZenDispatchShortcuts";
import { useZenDispatchMonitor } from "../../hooks/useZenDispatchMonitor";
import { useZenDispatchActions } from "../../hooks/useZenDispatchActions";
import { useZenDispatchCelebration } from "../../hooks/useZenDispatchCelebration";
import { useZenDispatchDrawerSync } from "../../hooks/useZenDispatchDrawerSync";
import { ZenHiringStage } from "./ZenDispatchPicker";
import {
  resolveSoloHiredWorker,
  ZenDispatchEmptyProjects,
  ZenDispatchSoloReveal,
} from "./ZenDispatchSoloReveal";
import { ZenDispatchCosmosStage } from "./ZenDispatchCosmosStage";
import { ZenDispatchFormalStage } from "./ZenDispatchFormalStage";
import { computeDispatchLanesSig } from "./ZenModeView";

const EMPTY_OPEN_PRS: MyAuthoredOpenPr[] = [];
const EMPTY_OPEN_PR_MAP: Record<string, MyAuthoredOpenPr> = {};
const EMPTY_REVIEWS_BY_BRANCH: Record<string, ReviewRequestWithAssignments[]> = {};
const EMPTY_REVIEWS_BY_PR: Record<number, ReviewRequestWithAssignments[]> = {};
const EMPTY_NODES: CosmosWorkerNode[] = [];

const EMPTY_FORMAL_RESULT: FormalDispatchBuildResult = {
  flatNodes: [],
  sections: [],
  totalRunningCount: 0,
  totalAvailableInScope: 0,
  crossProjectMatch: null,
};

interface ZenDispatchViewProps {
  styleMode: ZenCardStyle;
  dispatchViewMode: ZenDispatchViewMode;
  sfxEnabled: boolean;
}

export const ZenDispatchView = React.memo(function ZenDispatchView({
  styleMode,
  dispatchViewMode,
  sfxEnabled,
}: ZenDispatchViewProps) {
  const projects = useAppStore((s) => s.projects);
  const dispatchLanesSig = useAppStore((s) =>
    computeDispatchLanesSig(s.computed, s.computedStructureToken)
  );
  const matrixLanes = useMemo(
    () => useAppStore.getState().computed.matrixLanes,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dispatchLanesSig]
  );
  const worktreeMeta = useAppStore((s) => s.worktreeMeta);
  const autoMissionByWorktree = useAppStore((s) => s.autoMissionByWorktree);
  const removingWorktreePaths = useAppStore((s) => s.removingWorktreePaths);
  const rootCardMode = useAppStore((s) => s.settings.root_card_mode);
  const teamEnabled = useAppStore((s) => s.settings.team?.enabled ?? false);
  const commentFixTemplate = useAppStore(
    (s) => s.settings.team?.comment_fix_prompt_template
  );
  const myOpenPrs = useAppStore((s) =>
    teamEnabled ? s.myOpenPrs : EMPTY_OPEN_PRS
  );
  const myOpenPrByProjectBranch = useAppStore((s) =>
    teamEnabled ? s.myOpenPrByProjectBranch : EMPTY_OPEN_PR_MAP
  );
  const authoredReviewsByBranch = useAppStore((s) =>
    teamEnabled ? s.authoredReviewsByBranch : EMPTY_REVIEWS_BY_BRANCH
  );
  const authoredReviewsByPr = useAppStore((s) =>
    teamEnabled ? s.authoredReviewsByPr : EMPTY_REVIEWS_BY_PR
  );

  const step = useUiStore((s) => s.zenDispatchStep);
  const zenDispatchProjectId = useUiStore((s) => s.zenDispatchProjectId);
  const terminalDrawerOpen = useUiStore((s) => s.terminalDrawerOpen);
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const lastTerminalSubmit = useUiStore((s) => s.lastTerminalSubmit);
  const zenSkipNonce = useUiStore((s) => s.zenSkipNonce);
  const zenPrevNonce = useUiStore((s) => s.zenPrevNonce);
  const zenApproveNonce = useUiStore((s) => s.zenApproveNonce);
  const zenRecentAckedAt = useUiStore((s) => s.zenRecentAckedAt);
  const hiredSolo = useUiStore((s) => s.zenHiredSolo);
  const zenHiringState = useUiStore((s) => s.zenHiringState);
  const soloTerminal = useAppStore((s) =>
    hiredSolo?.address ? s.terminals[hiredSolo.address] ?? null : null
  );

  const setZenDispatchStep = useUiStore((s) => s.setZenDispatchStep);
  const setZenDispatchProjectId = useUiStore((s) => s.setZenDispatchProjectId);
  const clearZenHiredSolo = useUiStore((s) => s.clearZenHiredSolo);
  const setZenHiringState = useUiStore((s) => s.setZenHiringState);
  const selectCardAndAttach = useUiStore((s) => s.selectCardAndAttach);
  const closeTerminalDrawer = useUiStore((s) => s.closeTerminalDrawer);
  const requestTerminalFocus = useUiStore((s) => s.requestTerminalFocus);
  const setCreateWorktreeProjectId = useUiStore((s) => s.setCreateWorktreeProjectId);
  const setProjectModalProject = useUiStore((s) => s.setProjectModalProject);
  const showToast = useUiStore((s) => s.showToast);

  const [prefs, setPrefs] = useState<ZenDispatchCosmosPrefs>(readStoredDispatchCosmosPrefs);
  const [filter, setFilter] = useState<CosmosFilterMode>("all");
  const [includeRunning, setIncludeRunning] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCardKey, setActiveCardKey] = useState<string | null>(() => {
    const ui = useUiStore.getState();
    return (ui.terminalDrawerOpen || ui.attachedAddress) && ui.selectedCardKey
      ? ui.selectedCardKey
      : getLastZenDispatchCardKey();
  });
  const enteredWithOpenDrawerRef = useRef<boolean | null>(null);
  if (enteredWithOpenDrawerRef.current === null) {
    const ui = useUiStore.getState();
    enteredWithOpenDrawerRef.current = ui.terminalDrawerOpen || Boolean(ui.attachedAddress);
  }
  const [drawerEngaged, setDrawerEngaged] = useState<boolean>(
    () => Boolean(enteredWithOpenDrawerRef.current) || prefs.drawerOpen
  );
  const [selectedWhileRunningKey, setSelectedWhileRunningKey] = useState<string | null>(null);

  const initialAutoRestoreFocusGuardRef = useRef(drawerEngaged);
  const activeCardKeyRef = useRef<string | null>(null);
  activeCardKeyRef.current = activeCardKey;
  const drawerEngagedRef = useRef(drawerEngaged);
  drawerEngagedRef.current = drawerEngaged;
  const didMountPrefsRef = useRef(false);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const dispatchViewModeRef = useRef(dispatchViewMode);
  dispatchViewModeRef.current = dispatchViewMode;
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const includeRunningRef = useRef(includeRunning);
  includeRunningRef.current = includeRunning;
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const resetTrackingRef = useRef<
    (nextWorker?: ZenDispatchWorker | null) => void
  >(() => {});

  // React 19 StrictMode-pure persistence outside the setState updater
  useEffect(() => {
    if (!didMountPrefsRef.current) {
      didMountPrefsRef.current = true;
      return;
    }
    writeStoredDispatchCosmosPrefs({
      ...prefs,
      viewMode: dispatchViewModeRef.current,
    });
  }, [prefs]);

  const updatePrefs = useCallback(
    (updater: (prev: ZenDispatchCosmosPrefs) => ZenDispatchCosmosPrefs) => setPrefs(updater),
    []
  );
  const handlePersistDrawerOpen = useCallback((open: boolean) => {
    setPrefs((prev) => (prev.drawerOpen === open ? prev : { ...prev, drawerOpen: open }));
  }, []);
  useEffect(() => {
    if (enteredWithOpenDrawerRef.current && !prefsRef.current.drawerOpen) {
      handlePersistDrawerOpen(true);
    }
  }, [handlePersistDrawerOpen]);
  const handleSyncSelectedProject = useCallback((projectId: string) => {
    setPrefs((prev) =>
      prev.lastProjectId === projectId ? prev : { ...prev, lastProjectId: projectId }
    );
  }, []);

  useEffect(() => {
    if (activeCardKey) setLastZenDispatchCardKey(activeCardKey);
  }, [activeCardKey]);

  useEffect(() => {
    if (step !== "browse_worker" && projects.length > 0 && !zenHiringState) {
      setZenDispatchStep("browse_worker");
    }
  }, [step, projects.length, zenHiringState, setZenDispatchStep]);

  const clusters = useMemo(
    () =>
      enrichDispatchWorkersWithPr(matrixLanes, {
        worktreeMeta,
        autoMissionByWorktree,
        recentAckedAt: zenRecentAckedAt,
        myOpenPrs,
        myOpenPrByProjectBranch,
        authoredReviewsByBranch,
        authoredReviewsByPr,
        rootCardMode,
        removingWorktreePaths,
        includeRunning,
      }),
    [
      matrixLanes,
      worktreeMeta,
      autoMissionByWorktree,
      zenRecentAckedAt,
      myOpenPrs,
      myOpenPrByProjectBranch,
      authoredReviewsByBranch,
      authoredReviewsByPr,
      rootCardMode,
      removingWorktreePaths,
      includeRunning,
    ]
  );

  const clustersRef = useRef(clusters);
  clustersRef.current = clusters;

  const resolvedProjectId = useMemo(
    () =>
      pickInitialCosmosProjectId(
        clusters,
        hiredSolo?.projectId ?? zenDispatchProjectId,
        prefs.lastProjectId
      ),
    [clusters, hiredSolo?.projectId, zenDispatchProjectId, prefs.lastProjectId]
  );
  const resolvedProjectIdRef = useRef(resolvedProjectId);
  resolvedProjectIdRef.current = resolvedProjectId;

  const activeCluster = useMemo(
    () =>
      resolvedProjectId
        ? clusters.find((c) => c.project.id === resolvedProjectId) ?? null
        : null,
    [clusters, resolvedProjectId]
  );
  const activeClusterRef = useRef(activeCluster);
  activeClusterRef.current = activeCluster;

  const selectedLane = useMemo(
    () =>
      resolvedProjectId
        ? matrixLanes.find((l) => l.project.id === resolvedProjectId) ?? null
        : null,
    [matrixLanes, resolvedProjectId]
  );

  const filteredActiveNodes = useMemo(
    () =>
      dispatchViewMode === "cosmos" && activeCluster
        ? activeCluster.nodes.filter((n) =>
            passesCosmosFilter(n, filter, includeRunning)
          )
        : EMPTY_NODES,
    [dispatchViewMode, activeCluster, filter, includeRunning]
  );

  const effectiveListScope: ZenDispatchListScope = zenDispatchProjectId
    ? "project"
    : prefs.listScope;
  const effectiveListScopeRef = useRef(effectiveListScope);
  effectiveListScopeRef.current = effectiveListScope;

  const formalListData = useMemo<FormalDispatchBuildResult>(() => {
    if (dispatchViewMode !== "list") return EMPTY_FORMAL_RESULT;
    return buildFormalDispatchList({
      clusters,
      listScope: effectiveListScope,
      activeProjectId: resolvedProjectId,
      filter,
      includeRunning,
      searchQuery,
    });
  }, [
    dispatchViewMode,
    clusters,
    effectiveListScope,
    resolvedProjectId,
    filter,
    includeRunning,
    searchQuery,
  ]);
  const formalFlatNodesRef = useRef(formalListData.flatNodes);
  formalFlatNodesRef.current = formalListData.flatNodes;

  const activeNodesForView =
    dispatchViewMode === "list"
      ? formalListData.flatNodes
      : filteredActiveNodes;

  const activeNode = useMemo<CosmosWorkerNode | null>(() => {
    if (activeNodesForView.length === 0) return null;
    if (activeCardKey) {
      const exact = activeNodesForView.find(
        (n) => n.cardKey === activeCardKey
      );
      if (exact) return exact;
    }
    return activeNodesForView[0] ?? null;
  }, [activeNodesForView, activeCardKey]);
  const activeNodeProjectIdRef = useRef<string | null>(null);
  activeNodeProjectIdRef.current = activeNode?.projectId ?? null;

  const activeDeck = useMemo(
    () => activeNodesForView.map((n) => n.worker),
    [activeNodesForView]
  );

  const soloWorker = useMemo(
    () =>
      resolveSoloHiredWorker({
        hiredSolo,
        activeCluster,
        selectedLane,
        projects,
        soloTerminal,
      }),
    [hiredSolo, activeCluster, selectedLane, projects, soloTerminal]
  );

  const isSolo = Boolean(hiredSolo);
  const isAwaitingHireConfirm = Boolean(hiredSolo && !hiredSolo.confirmed);
  const effectiveWorker = isSolo ? soloWorker : activeNode?.worker ?? null;

  useEffect(() => {
    if (
      activeNode &&
      activeNode.state !== "running" &&
      selectedWhileRunningKey === activeNode.cardKey
    ) {
      setSelectedWhileRunningKey(null);
    }
  }, [activeNode, selectedWhileRunningKey]);

  // Keep monitoring a node selected while idle even after it transitions to `running` at 80ms
  // so `includeRunning` ON never cancels the 650ms DISPATCHED! confirmation timer.
  const isObservingRunning =
    !isSolo &&
    (!drawerEngaged ||
      (activeNode?.state === "running" &&
        selectedWhileRunningKey === activeNode.cardKey));
  const monitoredWorker = isObservingRunning ? null : effectiveWorker;

  const pickNextRapidFireCandidateRef = useRef<
    (dispatchedCardKey: string) => CosmosWorkerNode | null
  >(() => null);
  pickNextRapidFireCandidateRef.current = (dispatchedCardKey: string) => {
    if (dispatchViewModeRef.current === "list") {
      return pickNextFormalRapidFireCandidate(
        formalFlatNodesRef.current,
        dispatchedCardKey,
        filterRef.current
      );
    }
    return (
      activeClusterRef.current?.nodes.find(
        (n) =>
          n.cardKey !== dispatchedCardKey &&
          n.state !== "running" &&
          passesCosmosFilter(n, filterRef.current, false)
      ) ?? null
    );
  };

  const handleRapidFireAdvance = useCallback(
    (nextCandidate: CosmosWorkerNode | null) => {
      setSelectedWhileRunningKey(null);
      if (nextCandidate) {
        resetTrackingRef.current(nextCandidate.worker);
        setActiveCardKey(nextCandidate.cardKey);
        showToast(
          `연속배정: ${nextCandidate.prNumber ? `#${nextCandidate.prNumber} ` : ""}${nextCandidate.label} 대기 중`,
          "info",
          2200
        );
      } else {
        setActiveCardKey(null);
        setDrawerEngaged(false);
        closeTerminalDrawer();
        showToast(
          dispatchViewModeRef.current === "list" &&
            effectiveListScopeRef.current === "all"
            ? "대기 중인 워크트리가 없습니다"
            : "현재 프로젝트에 대기 중인 워크트리가 없습니다",
          "info",
          2400
        );
      }
    },
    [closeTerminalDrawer, showToast]
  );

  const invokeResetTracking = useCallback(
    (nextWorker?: ZenDispatchWorker | null) =>
      resetTrackingRef.current(nextWorker),
    []
  );

  const {
    launchingCard,
    dispatchTrailEvent,
    stampLabel,
    thumpActive,
    floatNotice,
    animatingRef,
    scheduleRaf,
    triggerFloat,
    handleReturnToTerminal,
    handleConfirmHire,
    triggerDispatched,
  } = useZenDispatchCelebration({
    sfxEnabled,
    hiredSolo,
    soloWorker,
    prefsRef,
    activeClusterRef,
    filterRef,
    pickNextRapidFireCandidateRef,
    resetTracking: invokeResetTracking,
    onRapidFireAdvance: handleRapidFireAdvance,
  });

  const { isAwaitingTrustSetup, dispatchedWorkerPending, resetTracking } =
    useZenDispatchMonitor({
      step: "browse_worker",
      hasHiringState: Boolean(zenHiringState),
      isAwaitingHireConfirm,
      isAnimatingOrLaunching: animatingRef.current || Boolean(launchingCard),
      suppressMonitoring: isObservingRunning,
      selectedLane,
      allLanes: matrixLanes,
      deck: activeDeck,
      effectiveWorker: monitoredWorker,
      hiredSolo,
      attachedAddress,
      lastTerminalSubmit,
    });
  resetTrackingRef.current = resetTracking;

  const displaySolo = useMemo(
    () =>
      isSolo && soloWorker
        ? launchingCard ?? dispatchedWorkerPending ?? soloWorker
        : null,
    [isSolo, soloWorker, launchingCard, dispatchedWorkerPending]
  );

  const handleBeforeWake = useCallback(
    (cardKey: string) => {
      setSelectedWhileRunningKey(null);
      initialAutoRestoreFocusGuardRef.current = false;
      setDrawerEngaged(true);
      handlePersistDrawerOpen(true);
      setActiveCardKey(cardKey);
    },
    [handlePersistDrawerOpen]
  );

  const {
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
  } = useZenDispatchActions({
    commentFixTemplate,
    effectiveWorker,
    displaySolo,
    onBeforeWake: handleBeforeWake,
    triggerFloat,
  });

  useEffect(() => {
    if (dispatchedWorkerPending) {
      triggerDispatched(dispatchedWorkerPending);
      return;
    }
    if (
      (drawerEngaged || isSolo) &&
      !zenHiringState &&
      !isAwaitingHireConfirm &&
      effectiveWorker &&
      activeCardKey !== effectiveWorker.cardKey
    ) {
      setActiveCardKey(effectiveWorker.cardKey);
    }
  }, [
    dispatchedWorkerPending,
    triggerDispatched,
    drawerEngaged,
    isSolo,
    zenHiringState,
    isAwaitingHireConfirm,
    effectiveWorker,
    activeCardKey,
  ]);

  const {
    resetLastSync,
    handleSelectNode,
    handleStepWorker,
    handleMoveListCursor,
  } = useZenDispatchDrawerSync({
    drawerEngaged,
    drawerEngagedRef,
    initialAutoRestoreFocusGuardRef,
    setDrawerEngaged,
    onPersistDrawerOpen: handlePersistDrawerOpen,
    onSyncSelectedProject: handleSyncSelectedProject,
    activeCardKeyRef,
    setActiveCardKey,
    setSelectedWhileRunningKey,
    terminalDrawerOpen,
    isSolo,
    sfxEnabled,
    zenHiringStateActive: Boolean(zenHiringState),
    isAwaitingHireConfirm,
    hiredSolo,
    clustersLength: clusters.length,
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
  });

  const handleActivateProject = useCallback(
    (
      targetProjectId: string,
      focusCardKey: string | null = null,
      opts?: { engageDrawer?: boolean }
    ) => {
      if (animatingRef.current) return;
      if (
        dispatchViewModeRef.current === "cosmos" &&
        targetProjectId !== resolvedProjectIdRef.current
      ) {
        playZenWarpSfx(sfxEnabled);
      }
      clearPendingWake();
      clearZenHiredSolo();
      const isCosmos = dispatchViewModeRef.current === "cosmos";
      if (isCosmos && prefsRef.current.listScope === "all") {
        setZenDispatchProjectId(null);
      } else {
        setZenDispatchProjectId(targetProjectId);
      }
      updatePrefs((prev) => ({
        ...prev,
        lastProjectId: targetProjectId,
        listScope: isCosmos ? prev.listScope : "project",
      }));
      const targetCluster = clustersRef.current.find(
        (c) => c.project.id === targetProjectId
      );
      const nextNode = focusCardKey
        ? targetCluster?.nodes.find((n) => n.cardKey === focusCardKey) ?? null
        : targetCluster?.nodes.find((n) =>
            passesCosmosFilter(n, filterRef.current, includeRunningRef.current)
          ) ??
          targetCluster?.nodes[0] ??
          null;
      setSelectedWhileRunningKey(
        nextNode?.state === "running" ? nextNode.cardKey : null
      );
      if (opts?.engageDrawer === true) {
        resetLastSync();
        initialAutoRestoreFocusGuardRef.current = false;
        setDrawerEngaged(true);
        handlePersistDrawerOpen(true);
      }
      resetTracking(nextNode?.worker ?? null);
      setActiveCardKey(nextNode?.cardKey ?? null);
    },
    [
      animatingRef,
      sfxEnabled,
      clearPendingWake,
      clearZenHiredSolo,
      setZenDispatchProjectId,
      updatePrefs,
      handlePersistDrawerOpen,
      resetLastSync,
      resetTracking,
    ]
  );

  const handleSelectProjectScope = useCallback(
    (scopeOrProjectId: "all" | string) => {
      if (scopeOrProjectId === "all") {
        if (animatingRef.current) return;
        clearPendingWake();
        clearZenHiredSolo();
        setZenDispatchProjectId(null);
        updatePrefs((prev) => ({ ...prev, listScope: "all" }));
        setSelectedWhileRunningKey(null);
        setActiveCardKey(null);
        return;
      }
      handleActivateProject(scopeOrProjectId, null);
    },
    [
      animatingRef,
      clearPendingWake,
      clearZenHiredSolo,
      setZenDispatchProjectId,
      updatePrefs,
      handleActivateProject,
    ]
  );

  const handleConfirmListSelection = useCallback(() => {
    if (!activeNode) return;
    handleSelectNode(activeNode, { engageDrawer: true });
  }, [activeNode, handleSelectNode]);

  const applyLiveSearchMatch = useCallback(
    (nextQuery: string) => {
      if (!nextQuery.trim()) return;
      const isFormalAll =
        dispatchViewModeRef.current === "list" &&
        effectiveListScopeRef.current === "all";
      const warpMatch = findCrossProjectWarpMatch(
        clustersRef.current,
        isFormalAll ? null : resolvedProjectIdRef.current,
        nextQuery,
        filterRef.current,
        includeRunningRef.current
      );
      if (!warpMatch) return;
      if (!isFormalAll && warpMatch.isCrossProject && warpMatch.shouldAutoWarp) {
        handleActivateProject(warpMatch.projectId, warpMatch.cardKey, {
          engageDrawer: false,
        });
      } else if (
        (isFormalAll || !warpMatch.isCrossProject) &&
        warpMatch.exactPr &&
        warpMatch.cardKey !== activeCardKeyRef.current
      ) {
        handleSelectNode(warpMatch.node, { engageDrawer: false });
      }
    },
    [handleActivateProject, handleSelectNode]
  );

  const handleFormalSearchChange = useCallback(
    (nextQuery: string) => {
      setSearchQuery(nextQuery);
      applyLiveSearchMatch(nextQuery);
    },
    [applyLiveSearchMatch]
  );

  const handleHireNewForCurrentScope = useCallback(() => {
    const targetProjectId =
      effectiveListScopeRef.current === "project"
        ? resolvedProjectIdRef.current
        : activeNodeProjectIdRef.current ?? resolvedProjectIdRef.current;
    if (targetProjectId) setCreateWorktreeProjectId(targetProjectId);
  }, [setCreateWorktreeProjectId]);

  const handleDialSearchChar = useCallback(
    (ch: string) => {
      const prevQuery = searchQueryRef.current;
      const nextQuery = prevQuery ? `${prevQuery}${ch}` : ch;
      setSearchQuery(nextQuery);
      const inputEl = document.querySelector<HTMLInputElement>(
        "[data-jjdr-dispatch-search]"
      );
      if (inputEl) {
        inputEl.focus();
        scheduleRaf(() => {
          if (document.activeElement === inputEl) {
            const end = inputEl.value.length;
            inputEl.setSelectionRange(end, end);
          }
        });
      }
      applyLiveSearchMatch(nextQuery);
    },
    [scheduleRaf, applyLiveSearchMatch]
  );

  const handleReshuffle = useCallback(() => {
    playZenLeverSfx(sfxEnabled);
    updatePrefs((prev) => ({
      ...prev,
      seed: ((prev.seed * 1664525 + 1013904223) >>> 0) || 1,
    }));
  }, [sfxEnabled, updatePrefs]);

  const handleToggleMotion = useCallback(() => {
    updatePrefs((prev) => ({ ...prev, motionEnabled: !prev.motionEnabled }));
  }, [updatePrefs]);

  const handleToggleRapidFire = useCallback(() => {
    updatePrefs((prev) => ({ ...prev, rapidFire: !prev.rapidFire }));
  }, [updatePrefs]);

  const handleToggleIncludeRunning = useCallback(() => {
    setIncludeRunning((prev) => !prev);
  }, []);

  const handleOpenNewProject = useCallback(
    () => setProjectModalProject("new"),
    [setProjectModalProject]
  );

  const handleDismissHiring = useCallback(
    () => setZenHiringState(null),
    [setZenHiringState]
  );

  const handleBackFromSolo = useCallback(() => {
    clearZenHiredSolo();
    setDrawerEngaged(false);
    handlePersistDrawerOpen(false);
    closeTerminalDrawer();
  }, [clearZenHiredSolo, handlePersistDrawerOpen, closeTerminalDrawer]);

  useZenDispatchShortcuts({
    hasHiringState: Boolean(zenHiringState),
    isAwaitingHireConfirm,
    isSolo,
    zenSkipNonce,
    zenPrevNonce,
    zenApproveNonce,
    enableListArrowNav: dispatchViewMode === "list",
    onConfirmHire: handleConfirmHire,
    onStepWorker: handleStepWorker,
    onWakeDormantAi: handleWakeDormantAi,
    onDialSearchChar: handleDialSearchChar,
    onMoveListCursor: handleMoveListCursor,
    onConfirmListSelection: handleConfirmListSelection,
  });

  if (zenHiringState) {
    return (
      <ZenHiringStage
        hiring={zenHiringState}
        onDismissWaiting={handleDismissHiring}
      />
    );
  }

  if (clusters.length === 0 || !activeCluster) {
    return <ZenDispatchEmptyProjects onAddProject={handleOpenNewProject} />;
  }

  if (displaySolo) {
    return (
      <ZenDispatchSoloReveal
        worker={displaySolo}
        styleMode={styleMode}
        isLaunching={Boolean(launchingCard || dispatchedWorkerPending)}
        stampLabel={stampLabel}
        thumpActive={thumpActive}
        launchingAi={wakingCardKey === displaySolo.cardKey}
        awaitingHireConfirm={isAwaitingHireConfirm}
        awaitingTrustSetup={isAwaitingTrustSetup}
        floatNotice={floatNotice}
        onBackToDispatch={handleBackFromSolo}
        onConfirmHire={handleConfirmHire}
        onWakeAi={handleWakeSolo}
        onEdit={handleEditSolo}
        onDiff={handleDiffSolo}
        onTeardown={!displaySolo.worktree.is_main ? handleTeardownSolo : undefined}
      />
    );
  }

  const stageSelectedCardKey = drawerEngaged
    ? activeNode?.cardKey ?? null
    : activeCardKey;
  const stageLaunchingCardKey =
    launchingCard?.cardKey ?? dispatchedWorkerPending?.cardKey ?? null;

  return (
    <div className="flex-1 min-h-0 flex flex-col relative">
      {floatNotice && (
        <div
          key={floatNotice.id}
          className="zen-float-pop pointer-events-none absolute top-12 right-6 z-40 font-mono-code text-sm font-black"
          style={{ color: floatNotice.color }}
        >
          {floatNotice.text}
        </div>
      )}

      {dispatchViewMode === "list" ? (
        <ZenDispatchFormalStage
          clusters={clusters}
          listScope={effectiveListScope}
          activeProjectId={resolvedProjectId}
          listData={formalListData}
          selectedCardKey={stageSelectedCardKey}
          launchingCardKey={stageLaunchingCardKey}
          wakingCardKey={wakingCardKey}
          rapidFire={prefs.rapidFire}
          includeRunning={includeRunning}
          filter={filter}
          searchQuery={searchQuery}
          onSelectScope={handleSelectProjectScope}
          onSelectNode={handleSelectNode}
          onActivateProject={handleActivateProject}
          onHireNew={handleHireNewForCurrentScope}
          onToggleRapidFire={handleToggleRapidFire}
          onToggleIncludeRunning={handleToggleIncludeRunning}
          onChangeFilter={setFilter}
          onChangeSearchQuery={handleFormalSearchChange}
          onReturnToTerminal={handleReturnToTerminal}
          onReviewFix={handleReviewFixNode}
          onWakeAi={handleWakeNode}
          onEditNode={handleEditNode}
          onDiffNode={handleDiffNode}
          onTeardownNode={handleTeardownNode}
        />
      ) : (
        <ZenDispatchCosmosStage
          clusters={clusters}
          activeCluster={activeCluster}
          filteredActiveNodes={filteredActiveNodes}
          selectedCardKey={stageSelectedCardKey}
          launchingCardKey={stageLaunchingCardKey}
          wakingCardKey={wakingCardKey}
          seed={prefs.seed}
          motionEnabled={prefs.motionEnabled}
          rapidFire={prefs.rapidFire}
          includeRunning={includeRunning}
          filter={filter}
          searchQuery={searchQuery}
          dispatchTrailEvent={dispatchTrailEvent}
          onSelectNode={handleSelectNode}
          onActivateProject={handleActivateProject}
          onHireNew={setCreateWorktreeProjectId}
          onAddProject={handleOpenNewProject}
          onReshuffle={handleReshuffle}
          onToggleMotion={handleToggleMotion}
          onToggleRapidFire={handleToggleRapidFire}
          onToggleIncludeRunning={handleToggleIncludeRunning}
          onChangeFilter={setFilter}
          onChangeSearchQuery={setSearchQuery}
          onReturnToTerminal={handleReturnToTerminal}
          onReviewFix={handleReviewFixNode}
          onWakeAi={handleWakeNode}
          onEditNode={handleEditNode}
          onDiffNode={handleDiffNode}
          onTeardownNode={handleTeardownNode}
        />
      )}
    </div>
  );
});
