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
import { getWorkerPersona } from "../../utils/workerPersona";
import { recordZenRecapEvent } from "../../utils/zenRecap";
import {
  playZenDeploySfx,
  playZenLeverSfx,
  playZenStampSfx,
  playZenWarpSfx,
} from "../../utils/zenSound";
import { useZenDispatchShortcuts } from "../../hooks/useZenDispatchShortcuts";
import { useZenDispatchMonitor } from "../../hooks/useZenDispatchMonitor";
import { useZenDispatchActions } from "../../hooks/useZenDispatchActions";
import { ZenHiringStage } from "./ZenDispatchPicker";
import {
  resolveSoloHiredWorker,
  ZenDispatchEmptyProjects,
  ZenDispatchSoloReveal,
} from "./ZenDispatchSoloReveal";
import {
  ZenDispatchCosmosStage,
  type CosmosDispatchTrailEvent,
} from "./ZenDispatchCosmosStage";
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
  const returnToZenInbox = useUiStore((s) => s.returnToZenInbox);
  const confirmZenHiredSolo = useUiStore((s) => s.confirmZenHiredSolo);
  const clearZenHiredSolo = useUiStore((s) => s.clearZenHiredSolo);
  const setZenHiringState = useUiStore((s) => s.setZenHiringState);
  const setSelectedCardKey = useUiStore((s) => s.setSelectedCardKey);
  const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
  const setAttachedAddress = useUiStore((s) => s.setAttachedAddress);
  const detachToEmptyDrawer = useUiStore((s) => s.detachToEmptyDrawer);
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
  const [launchingCard, setLaunchingCard] = useState<ZenDispatchWorker | null>(
    null
  );
  const [dispatchTrailEvent, setDispatchTrailEvent] =
    useState<CosmosDispatchTrailEvent | null>(null);
  const [stampLabel, setStampLabel] = useState<string | null>(null);
  const [thumpActive, setThumpActive] = useState(false);
  const [floatNotice, setFloatNotice] = useState<{
    id: number;
    text: string;
    color: string;
  } | null>(null);

  const animatingRef = useRef(false);
  const lastSyncRef = useRef<string | null>(null);
  const activeCardKeyRef = useRef<string | null>(null);
  activeCardKeyRef.current = activeCardKey;
  const drawerEngagedRef = useRef(false);
  drawerEngagedRef.current = drawerEngaged;
  const selectedWhileRunningKeyRef = useRef<string | null>(null);
  const didMountPrefsRef = useRef(false);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const rafsRef = useRef<Set<number>>(new Set());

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
    const rafs = rafsRef.current;
    return () => {
      for (const id of timers) clearTimeout(id);
      timers.clear();
      for (const id of rafs) cancelAnimationFrame(id);
      rafs.clear();
      animatingRef.current = false;
    };
  }, []);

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

  const resolvedProjectId = useMemo(
    () =>
      pickInitialCosmosProjectId(
        clusters,
        hiredSolo?.projectId ?? zenDispatchProjectId,
        prefs.lastProjectId
      ),
    [clusters, hiredSolo?.projectId, zenDispatchProjectId, prefs.lastProjectId]
  );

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
      selectedWhileRunningKeyRef.current === activeNode.cardKey
    ) {
      selectedWhileRunningKeyRef.current = null;
    }
  }, [activeNode]);

  // Keep monitoring a node selected while idle even after it transitions to `running` at 80ms
  // so `includeRunning` ON never cancels the 650ms DISPATCHED! confirmation timer.
  const monitoredWorker =
    !isSolo && !drawerEngaged
      ? null
      : !isSolo &&
        activeNode?.state === "running" &&
        selectedWhileRunningKeyRef.current === activeNode.cardKey
      ? null
      : effectiveWorker;

  const triggerFloat = useCallback((text: string, color: string) => {
    setFloatNotice({ id: Date.now(), text, color });
  }, []);

  const { isAwaitingTrustSetup, dispatchedWorkerPending, resetTracking } =
    useZenDispatchMonitor({
      step: "browse_worker",
      hasHiringState: Boolean(zenHiringState),
      isAwaitingHireConfirm,
      isAnimatingOrLaunching: animatingRef.current || Boolean(launchingCard),
      selectedLane,
      deck: activeDeck,
      effectiveWorker: monitoredWorker,
      hiredSolo,
      attachedAddress,
      lastTerminalSubmit,
    });

  const displaySolo = useMemo(
    () =>
      isSolo && soloWorker
        ? launchingCard ?? dispatchedWorkerPending ?? soloWorker
        : null,
    [isSolo, soloWorker, launchingCard, dispatchedWorkerPending]
  );

  const handleBeforeWake = useCallback((cardKey: string) => {
    selectedWhileRunningKeyRef.current = null;
    setDrawerEngaged(true);
    setActiveCardKey(cardKey);
  }, []);

  const {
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
  } = useZenDispatchActions({
    projects,
    matrixLanes,
    commentFixTemplate,
    effectiveWorker,
    displaySolo,
    onBeforeWake: handleBeforeWake,
    triggerFloat,
  });

  const handleConfirmHire = useCallback(() => {
    if (!hiredSolo || hiredSolo.confirmed || animatingRef.current || !soloWorker) {
      return;
    }
    animatingRef.current = true;
    (document.activeElement as HTMLElement | null)?.blur();
    const persona = getWorkerPersona(soloWorker.normWtPath);
    setStampLabel("HIRED!");
    setThumpActive(true);
    playZenStampSfx(sfxEnabled);
    triggerFloat(`${persona.name} joined!`, "var(--ready-fg)");
    scheduleTimeout(() => {
      setThumpActive(false);
      setStampLabel(null);
      animatingRef.current = false;
      confirmZenHiredSolo();
    }, 360);
  }, [hiredSolo, soloWorker, sfxEnabled, triggerFloat, confirmZenHiredSolo, scheduleTimeout]);

  const triggerDispatched = useCallback(
    (worker: ZenDispatchWorker) => {
      if (animatingRef.current) return;
      animatingRef.current = true;
      resetTracking(null);
      setLaunchingCard(worker);
      setStampLabel("DISPATCHED!");
      setThumpActive(true);
      setDispatchTrailEvent({ id: Date.now(), cardKey: worker.cardKey });
      playZenDeploySfx(sfxEnabled);
      const meta = worktreeMeta[worker.normWtPath];
      const displayLabel = meta?.display_name?.trim() || worker.worktree.branch;
      triggerFloat(`${displayLabel} 출동!`, "var(--ready-fg)");

      recordZenRecapEvent({
        kind: "dispatched",
        cardKey: worker.cardKey,
        worktreePath: worker.worktree.path,
        projectId: worker.project.id,
        projectName: worker.project.name,
        projectColor: worker.project.color,
        branch: worker.worktree.branch,
        displayName: meta?.display_name ?? undefined,
        note: meta?.note ?? undefined,
        addedLines: worker.worktree.added_lines,
        deletedLines: worker.worktree.deleted_lines,
        isMerged: worker.worktree.is_merged,
        summary:
          worker.aiSession?.terminal.status?.msg ||
          worker.aiSession?.previewLines.slice(-1)[0] ||
          "",
      });

      scheduleTimeout(() => {
        setThumpActive(false);
        setStampLabel(null);
        setLaunchingCard(null);
        animatingRef.current = false;

        if (prefsRef.current.rapidFire && !hiredSolo) {
          const latestCluster = activeClusterRef.current;
          const latestFilter = filterRef.current;
          const nextCandidate =
            latestCluster?.nodes.find(
              (n) =>
                n.cardKey !== worker.cardKey &&
                n.state !== "running" &&
                passesCosmosFilter(n, latestFilter, false)
            ) ?? null;
          if (nextCandidate) {
            selectedWhileRunningKeyRef.current = null;
            resetTracking(nextCandidate.worker);
            setActiveCardKey(nextCandidate.cardKey);
            showToast(
              `연속배정: ${nextCandidate.prNumber ? `#${nextCandidate.prNumber} ` : ""}${nextCandidate.label} 대기 중`,
              "info",
              2200
            );
          } else {
            selectedWhileRunningKeyRef.current = null;
            setActiveCardKey(null);
            setDrawerEngaged(false);
            closeTerminalDrawer();
            showToast("현재 프로젝트에 대기 중인 워크트리가 없습니다", "info", 2400);
          }
        } else {
          returnToZenInbox();
        }
      }, 480);
    },
    [
      sfxEnabled,
      worktreeMeta,
      hiredSolo,
      resetTracking,
      triggerFloat,
      closeTerminalDrawer,
      returnToZenInbox,
      showToast,
      scheduleTimeout,
    ]
  );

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
      wakingCardKeyRef.current = null;
      const ui = useUiStore.getState();
      if (ui.terminalDrawerOpen || ui.attachedAddress) closeTerminalDrawer();
    }
  }, [zenHiringState, isAwaitingHireConfirm, clusters.length, closeTerminalDrawer]);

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
        wakingCardKeyRef.current = null;
      }
      const syncKey = `${effectiveWorker.cardKey}::${targetAddr}`;
      if (lastSyncRef.current !== syncKey) {
        lastSyncRef.current = syncKey;
        setSelectedCardKey(effectiveWorker.cardKey);
        setSelectedAddress(targetAddr);
        setAttachedAddress(targetAddr);
        requestTerminalFocus();
      }
      return;
    }

    if (wakingCardKeyRef.current === effectiveWorker.cardKey) return;
    const emptySyncKey = `${effectiveWorker.cardKey}::empty`;
    if (lastSyncRef.current !== emptySyncKey) {
      lastSyncRef.current = emptySyncKey;
      setSelectedCardKey(effectiveWorker.cardKey);
      setSelectedAddress(null);
      detachToEmptyDrawer();
    }
  }, [
    drawerEngaged,
    zenHiringState,
    isAwaitingHireConfirm,
    hiredSolo,
    effectiveWorker,
    launchingCard,
    dispatchedWorkerPending,
    setSelectedCardKey,
    setSelectedAddress,
    setAttachedAddress,
    detachToEmptyDrawer,
    requestTerminalFocus,
  ]);

  const handleReturnToTerminal = useCallback(() => {
    const id = requestAnimationFrame(() => {
      rafsRef.current.delete(id);
      const latestUi = useUiStore.getState();
      if (latestUi.terminalDrawerOpen || latestUi.attachedAddress) {
        requestTerminalFocus();
      }
    });
    rafsRef.current.add(id);
  }, [requestTerminalFocus]);

  const handleSelectNode = useCallback(
    (node: CosmosWorkerNode, opts?: { engageDrawer?: boolean }) => {
      if (animatingRef.current) return;
      const shouldEngage = opts?.engageDrawer ?? true;
      selectedWhileRunningKeyRef.current =
        node.state === "running" ? node.cardKey : null;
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
              setSelectedCardKey(node.cardKey);
              setSelectedAddress(addr);
              setAttachedAddress(addr);
            }
            requestTerminalFocus();
          } else if (!ui.terminalDrawerOpen) {
            lastSyncRef.current = `${node.cardKey}::empty`;
            setSelectedCardKey(node.cardKey);
            setSelectedAddress(null);
            detachToEmptyDrawer();
          }
        }
        return;
      }
      resetTracking(node.worker);
      setActiveCardKey(node.cardKey);
    },
    [
      resetTracking,
      requestTerminalFocus,
      setSelectedCardKey,
      setSelectedAddress,
      setAttachedAddress,
      detachToEmptyDrawer,
    ]
  );

  const handleActivateProject = useCallback(
    (
      targetProjectId: string,
      focusCardKey: string | null = null,
      opts?: { engageDrawer?: boolean }
    ) => {
      if (animatingRef.current) return;
      if (targetProjectId !== resolvedProjectId) playZenWarpSfx(sfxEnabled);
      clearZenHiredSolo();
      setZenDispatchProjectId(targetProjectId);
      updatePrefs((prev) => ({ ...prev, lastProjectId: targetProjectId }));
      const targetCluster = clusters.find((c) => c.project.id === targetProjectId);
      const nextNode = focusCardKey
        ? targetCluster?.nodes.find((n) => n.cardKey === focusCardKey) ?? null
        : targetCluster?.nodes.find((n) =>
            passesCosmosFilter(n, filter, includeRunning)
          ) ??
          targetCluster?.nodes[0] ??
          null;
      selectedWhileRunningKeyRef.current =
        nextNode?.state === "running" ? nextNode.cardKey : null;
      if (opts?.engageDrawer === true) {
        lastSyncRef.current = null;
        setDrawerEngaged(true);
      }
      resetTracking(nextNode?.worker ?? null);
      setActiveCardKey(nextNode?.cardKey ?? null);
    },
    [
      resolvedProjectId,
      sfxEnabled,
      clearZenHiredSolo,
      setZenDispatchProjectId,
      updatePrefs,
      clusters,
      filter,
      includeRunning,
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
      if (!drawerEngagedRef.current) {
        const first = filteredActiveNodes[0];
        if (!first) return;
        playZenLeverSfx(sfxEnabled);
        selectedWhileRunningKeyRef.current =
          first.state === "running" ? first.cardKey : null;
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
      selectedWhileRunningKeyRef.current =
        nextNode.state === "running" ? nextNode.cardKey : null;
      resetTracking(nextNode.worker);
      setActiveCardKey(nextNode.cardKey);
    },
    [zenHiringState, hiredSolo, filteredActiveNodes, activeNode, sfxEnabled, triggerFloat, resetTracking]
  );

  const handleDialSearchChar = useCallback(
    (ch: string) => {
      const nextQuery = searchQuery ? `${searchQuery}${ch}` : ch;
      setSearchQuery(nextQuery);
      const inputEl = document.querySelector<HTMLInputElement>(
        "[data-jjdr-dispatch-search]"
      );
      if (inputEl) {
        inputEl.focus();
        const rafId = requestAnimationFrame(() => {
          rafsRef.current.delete(rafId);
          inputEl.setSelectionRange(nextQuery.length, nextQuery.length);
        });
        rafsRef.current.add(rafId);
      }
      const warpMatch = findCrossProjectWarpMatch(
        clusters,
        resolvedProjectId,
        nextQuery,
        filter,
        includeRunning
      );
      if (warpMatch?.isCrossProject && warpMatch.shouldAutoWarp) {
        handleActivateProject(warpMatch.projectId, warpMatch.cardKey, {
          engageDrawer: false,
        });
      } else if (warpMatch && !warpMatch.isCrossProject && warpMatch.exactPr) {
        handleSelectNode(warpMatch.node, { engageDrawer: false });
      }
    },
    [searchQuery, clusters, resolvedProjectId, filter, includeRunning, handleActivateProject, handleSelectNode]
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
