import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import type {
  MyAuthoredOpenPr,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import type { ZenCardStyle } from "../../utils/zenQueue";
import {
  stepDispatchIndex,
  type ZenDispatchWorker,
} from "../../utils/zenDispatch";
import {
  enrichDispatchWorkersWithPr,
  findCrossProjectWarpMatch,
  passesCosmosFilter,
  pickInitialCosmosProjectId,
  readStoredDispatchCosmosPrefs,
  writeStoredDispatchCosmosPrefs,
  type CosmosFilterMode,
  type CosmosWorkerNode,
  type ZenDispatchCosmosPrefs,
} from "../../utils/zenDispatchCosmos";
import { playZenLeverSfx, playZenWarpSfx } from "../../utils/zenSound";
import { useZenDispatchShortcuts } from "../../hooks/useZenDispatchShortcuts";
import { useZenDispatchMonitor } from "../../hooks/useZenDispatchMonitor";
import { useZenDispatchActions } from "../../hooks/useZenDispatchActions";
import { useZenDispatchCelebration } from "../../hooks/useZenDispatchCelebration";
import { ZenHiringStage } from "./ZenDispatchPicker";
import {
  resolveSoloHiredWorker,
  ZenDispatchEmptyProjects,
  ZenDispatchSoloReveal,
} from "./ZenDispatchSoloReveal";
import { ZenDispatchCosmosStage } from "./ZenDispatchCosmosStage";
import { computeDispatchLanesSig } from "./ZenModeView";

const EMPTY_OPEN_PRS: MyAuthoredOpenPr[] = [];
const EMPTY_OPEN_PR_MAP: Record<string, MyAuthoredOpenPr> = {};
const EMPTY_REVIEWS_BY_BRANCH: Record<string, ReviewRequestWithAssignments[]> = {};
const EMPTY_REVIEWS_BY_PR: Record<number, ReviewRequestWithAssignments[]> = {};

interface ZenDispatchViewProps {
  styleMode: ZenCardStyle;
  sfxEnabled: boolean;
}

export const ZenDispatchView = React.memo(function ZenDispatchView({
  styleMode,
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
  const setCreateWorktreeProjectId = useUiStore(
    (s) => s.setCreateWorktreeProjectId
  );
  const setProjectModalProject = useUiStore((s) => s.setProjectModalProject);
  const showToast = useUiStore((s) => s.showToast);

  const [prefs, setPrefs] = useState<ZenDispatchCosmosPrefs>(() =>
    readStoredDispatchCosmosPrefs()
  );
  const [filter, setFilter] = useState<CosmosFilterMode>("all");
  const [includeRunning, setIncludeRunning] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCardKey, setActiveCardKey] = useState<string | null>(null);
  const [drawerEngaged, setDrawerEngaged] = useState(false);
  const [selectedWhileRunningKey, setSelectedWhileRunningKey] = useState<
    string | null
  >(null);

  const lastSyncRef = useRef<string | null>(null);
  const activeCardKeyRef = useRef<string | null>(null);
  activeCardKeyRef.current = activeCardKey;
  const drawerEngagedRef = useRef(false);
  drawerEngagedRef.current = drawerEngaged;
  const didMountPrefsRef = useRef(false);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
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
    writeStoredDispatchCosmosPrefs(prefs);
  }, [prefs]);

  const updatePrefs = useCallback(
    (updater: (prev: ZenDispatchCosmosPrefs) => ZenDispatchCosmosPrefs) => {
      setPrefs(updater);
    },
    []
  );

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
      activeCluster
        ? activeCluster.nodes.filter((n) =>
            passesCosmosFilter(n, filter, includeRunning)
          )
        : [],
    [activeCluster, filter, includeRunning]
  );

  const activeNode = useMemo<CosmosWorkerNode | null>(() => {
    if (filteredActiveNodes.length === 0) return null;
    if (activeCardKey) {
      const exact = filteredActiveNodes.find(
        (n) => n.cardKey === activeCardKey
      );
      if (exact) return exact;
    }
    return filteredActiveNodes[0] ?? null;
  }, [filteredActiveNodes, activeCardKey]);

  const activeDeck = useMemo(
    () => filteredActiveNodes.map((n) => n.worker),
    [filteredActiveNodes]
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

  // Sync external drawer close (`×`, `Ctrl+\`, `Alt+Esc`) back to full-width switchboard
  const prevDrawerOpenRef = useRef(terminalDrawerOpen);
  useEffect(() => {
    const wasOpen = prevDrawerOpenRef.current;
    prevDrawerOpenRef.current = terminalDrawerOpen;
    if (wasOpen && !terminalDrawerOpen && drawerEngagedRef.current && !isSolo) {
      lastSyncRef.current = null;
      setDrawerEngaged(false);
    }
  }, [terminalDrawerOpen, isSolo]);

  // Keep monitoring a node selected while idle even after it transitions to `running` at 80ms
  // so `includeRunning` ON never cancels the 650ms DISPATCHED! confirmation timer.
  const isObservingRunning =
    !isSolo &&
    (!drawerEngaged ||
      (activeNode?.state === "running" &&
        selectedWhileRunningKey === activeNode.cardKey));
  const monitoredWorker = isObservingRunning ? null : effectiveWorker;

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
        showToast("현재 프로젝트에 대기 중인 워크트리가 없습니다", "info", 2400);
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

  const handleBeforeWake = useCallback((cardKey: string) => {
    setSelectedWhileRunningKey(null);
    setDrawerEngaged(true);
    setActiveCardKey(cardKey);
  }, []);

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

  useEffect(() => {
    if (zenHiringState || isAwaitingHireConfirm || clusters.length === 0) {
      lastSyncRef.current = null;
      clearPendingWake();
      const ui = useUiStore.getState();
      if (ui.terminalDrawerOpen || ui.attachedAddress) closeTerminalDrawer();
    }
  }, [
    zenHiringState,
    isAwaitingHireConfirm,
    clusters.length,
    clearPendingWake,
    closeTerminalDrawer,
  ]);

  useEffect(() => {
    if (
      (!drawerEngaged && !hiredSolo?.confirmed) ||
      zenHiringState ||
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
        selectCardAndAttach({
          cardKey: effectiveWorker.cardKey,
          address: targetAddr,
          attach: true,
          focusTerminal: true,
        });
      }
      return;
    }

    if (wakingCardKeyRef.current === effectiveWorker.cardKey) return;
    const emptySyncKey = `${effectiveWorker.cardKey}::empty`;
    if (lastSyncRef.current !== emptySyncKey) {
      lastSyncRef.current = emptySyncKey;
      selectCardAndAttach({
        cardKey: effectiveWorker.cardKey,
        address: null,
        detachToEmpty: true,
      });
    }
  }, [
    drawerEngaged,
    zenHiringState,
    isAwaitingHireConfirm,
    hiredSolo,
    effectiveWorker,
    launchingCard,
    dispatchedWorkerPending,
    wakingCardKeyRef,
    clearPendingWake,
    selectCardAndAttach,
  ]);

  const handleSelectNode = useCallback(
    (node: CosmosWorkerNode, opts?: { engageDrawer?: boolean }) => {
      if (animatingRef.current) return;
      const shouldEngage = opts?.engageDrawer ?? true;
      setSelectedWhileRunningKey(
        node.state === "running" ? node.cardKey : null
      );
      if (wakingCardKeyRef.current && wakingCardKeyRef.current !== node.cardKey) {
        clearPendingWake();
      }
      if (shouldEngage && !drawerEngagedRef.current) {
        lastSyncRef.current = null;
        setDrawerEngaged(true);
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
      wakingCardKeyRef,
      clearPendingWake,
      resetTracking,
      selectCardAndAttach,
      requestTerminalFocus,
    ]
  );

  const handleActivateProject = useCallback(
    (
      targetProjectId: string,
      focusCardKey: string | null = null,
      opts?: { engageDrawer?: boolean }
    ) => {
      if (animatingRef.current) return;
      if (targetProjectId !== resolvedProjectIdRef.current) {
        playZenWarpSfx(sfxEnabled);
      }
      clearPendingWake();
      clearZenHiredSolo();
      setZenDispatchProjectId(targetProjectId);
      updatePrefs((prev) => ({ ...prev, lastProjectId: targetProjectId }));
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
        lastSyncRef.current = null;
        setDrawerEngaged(true);
      }
      resetTracking(nextNode?.worker ?? null);
      setActiveCardKey(nextNode?.cardKey ?? null);
    },
    [
      sfxEnabled,
      clearPendingWake,
      clearZenHiredSolo,
      setZenDispatchProjectId,
      updatePrefs,
      resetTracking,
    ]
  );

  const handleStepWorker = useCallback(
    (delta: number) => {
      if (
        zenHiringState ||
        hiredSolo ||
        animatingRef.current ||
        filteredActiveNodes.length === 0
      ) {
        return;
      }
      clearPendingWake();
      if (!drawerEngagedRef.current) {
        const first = filteredActiveNodes[0];
        if (!first) return;
        playZenLeverSfx(sfxEnabled);
        setSelectedWhileRunningKey(
          first.state === "running" ? first.cardKey : null
        );
        lastSyncRef.current = null;
        setDrawerEngaged(true);
        resetTracking(first.worker);
        setActiveCardKey(first.cardKey);
        return;
      }
      if (filteredActiveNodes.length <= 1) {
        triggerFloat("현재 프로젝트의 유일한 대기 일꾼", "var(--text-secondary)");
        return;
      }
      playZenLeverSfx(sfxEnabled);
      const curIdx = activeNode
        ? filteredActiveNodes.findIndex((n) => n.cardKey === activeNode.cardKey)
        : 0;
      const nextIdx = stepDispatchIndex(
        Math.max(0, curIdx),
        filteredActiveNodes.length,
        delta
      );
      const nextNode = filteredActiveNodes[nextIdx];
      if (!nextNode) return;
      setSelectedWhileRunningKey(
        nextNode.state === "running" ? nextNode.cardKey : null
      );
      resetTracking(nextNode.worker);
      setActiveCardKey(nextNode.cardKey);
    },
    [
      zenHiringState,
      hiredSolo,
      filteredActiveNodes,
      activeNode,
      sfxEnabled,
      clearPendingWake,
      triggerFloat,
      resetTracking,
    ]
  );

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
      const warpMatch = findCrossProjectWarpMatch(
        clustersRef.current,
        resolvedProjectIdRef.current,
        nextQuery,
        filterRef.current,
        includeRunningRef.current
      );
      if (warpMatch?.isCrossProject && warpMatch.shouldAutoWarp) {
        handleActivateProject(warpMatch.projectId, warpMatch.cardKey, {
          engageDrawer: false,
        });
      } else if (warpMatch && !warpMatch.isCrossProject && warpMatch.exactPr) {
        handleSelectNode(warpMatch.node, { engageDrawer: false });
      }
    },
    [scheduleRaf, handleActivateProject, handleSelectNode]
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
    closeTerminalDrawer();
  }, [clearZenHiredSolo, closeTerminalDrawer]);

  useZenDispatchShortcuts({
    hasHiringState: Boolean(zenHiringState),
    isAwaitingHireConfirm,
    isSolo,
    zenSkipNonce,
    zenPrevNonce,
    zenApproveNonce,
    onConfirmHire: handleConfirmHire,
    onStepWorker: handleStepWorker,
    onWakeDormantAi: handleWakeDormantAi,
    onDialSearchChar: handleDialSearchChar,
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

      <ZenDispatchCosmosStage
        clusters={clusters}
        activeCluster={activeCluster}
        filteredActiveNodes={filteredActiveNodes}
        selectedCardKey={drawerEngaged ? activeNode?.cardKey ?? null : activeCardKey}
        launchingCardKey={
          launchingCard?.cardKey ?? dispatchedWorkerPending?.cardKey ?? null
        }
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
    </div>
  );
});
