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
import { buildReviewFixQuickDispatchTargetFromPr } from "../../utils/prWorktreeActions";
import { getWorkerPersona } from "../../utils/workerPersona";
import { recordZenRecapEvent } from "../../utils/zenRecap";
import {
  playZenDeploySfx,
  playZenLeverSfx,
  playZenStampSfx,
  playZenWarpSfx,
} from "../../utils/zenSound";
import { launchSession } from "../../services/tauriBridge";
import { useZenDispatchShortcuts } from "../../hooks/useZenDispatchShortcuts";
import { useZenDispatchMonitor } from "../../hooks/useZenDispatchMonitor";
import { ZenHiringStage, ZenProjectPicker } from "./ZenDispatchPicker";
import {
  resolveSoloHiredWorker,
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
const EMPTY_PROJECT_SUMMARIES: never[] = [];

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
  const setEditWorktreeTarget = useUiStore((s) => s.setEditWorktreeTarget);
  const setDiffTarget = useUiStore((s) => s.setDiffTarget);
  const setTeardownTarget = useUiStore((s) => s.setTeardownTarget);
  const openQuickDispatch = useUiStore((s) => s.openQuickDispatch);
  const showToast = useUiStore((s) => s.showToast);

  const [prefs, setPrefs] = useState<ZenDispatchCosmosPrefs>(() =>
    readStoredDispatchCosmosPrefs()
  );
  const [filter, setFilter] = useState<CosmosFilterMode>("all");
  const [includeRunning, setIncludeRunning] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCardKey, setActiveCardKey] = useState<string | null>(null);
  const [launchingCard, setLaunchingCard] = useState<ZenDispatchWorker | null>(
    null
  );
  const [dispatchTrailEvent, setDispatchTrailEvent] =
    useState<CosmosDispatchTrailEvent | null>(null);
  const [stampLabel, setStampLabel] = useState<string | null>(null);
  const [thumpActive, setThumpActive] = useState(false);
  const [wakingCardKey, setWakingCardKey] = useState<string | null>(null);
  const [floatNotice, setFloatNotice] = useState<{
    id: number;
    text: string;
    color: string;
  } | null>(null);

  const animatingRef = useRef(false);
  const wakingCardKeyRef = useRef<string | null>(null);
  const lastSyncRef = useRef<string | null>(null);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const rafsRef = useRef<Set<number>>(new Set());

  const updatePrefs = useCallback(
    (updater: (prev: ZenDispatchCosmosPrefs) => ZenDispatchCosmosPrefs) => {
      setPrefs((prev) => {
        const next = updater(prev);
        writeStoredDispatchCosmosPrefs(next);
        return next;
      });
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
    if (!activeCluster) return null;
    if (activeCardKey) {
      const exact = activeCluster.nodes.find((n) => n.cardKey === activeCardKey);
      if (exact) return exact;
    }
    return filteredActiveNodes[0] ?? activeCluster.nodes[0] ?? null;
  }, [activeCluster, activeCardKey, filteredActiveNodes]);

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
  const monitoredWorker =
    !isSolo && activeNode?.state === "running" ? null : effectiveWorker;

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

        if (prefs.rapidFire && !hiredSolo) {
          const nextCandidate =
            activeCluster?.nodes.find(
              (n) =>
                n.cardKey !== worker.cardKey &&
                n.state !== "running" &&
                passesCosmosFilter(n, filter, false)
            ) ?? null;
          if (nextCandidate) {
            resetTracking(nextCandidate.worker);
            setActiveCardKey(nextCandidate.cardKey);
            showToast(
              `연속배정: ${nextCandidate.prNumber ? `#${nextCandidate.prNumber} ` : ""}${nextCandidate.label} 대기 중`,
              "info",
              2200
            );
          } else {
            setActiveCardKey(null);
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
      prefs.rapidFire,
      hiredSolo,
      activeCluster,
      filter,
      resetTracking,
      triggerFloat,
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
      requestTerminalFocus();
    });
    rafsRef.current.add(id);
  }, [requestTerminalFocus]);

  const handleSelectNode = useCallback(
    (node: CosmosWorkerNode) => {
      if (animatingRef.current) return;
      if (activeCardKey === node.cardKey) {
        if (node.worker.aiSession?.address) requestTerminalFocus();
        return;
      }
      resetTracking(node.worker);
      setActiveCardKey(node.cardKey);
    },
    [activeCardKey, resetTracking, requestTerminalFocus]
  );

  const handleActivateProject = useCallback(
    (targetProjectId: string, focusCardKey: string | null = null) => {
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
      resetTracking(nextNode.worker);
      setActiveCardKey(nextNode.cardKey);
    },
    [zenHiringState, hiredSolo, filteredActiveNodes, activeNode, sfxEnabled, triggerFloat, resetTracking]
  );

  const handleWakeWorker = useCallback(
    async (worker: ZenDispatchWorker) => {
      if (worker.aiSession || wakingCardKeyRef.current) return;
      const { project, worktree, cardKey, normWtPath } = worker;
      setActiveCardKey(cardKey);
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
    [setSelectedCardKey, setSelectedAddress, setAttachedAddress, requestTerminalFocus, triggerFloat, showToast]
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
      if (warpMatch?.isCrossProject) {
        handleActivateProject(warpMatch.projectId, warpMatch.cardKey);
      } else if (warpMatch?.exactPr) {
        handleSelectNode(warpMatch.node);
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

  const handleBackFromSolo = useCallback(() => {
    clearZenHiredSolo();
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
        onDismissWaiting={() => setZenHiringState(null)}
      />
    );
  }

  if (clusters.length === 0 || !activeCluster) {
    return (
      <ZenProjectPicker
        projectSummaries={EMPTY_PROJECT_SUMMARIES}
        onSelectProject={(pid) => handleActivateProject(pid, null)}
        onAddProject={() => setProjectModalProject("new")}
      />
    );
  }

  if (isSolo && soloWorker) {
    const displaySolo = launchingCard ?? dispatchedWorkerPending ?? soloWorker;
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
        onWakeAi={() => void handleWakeWorker(displaySolo)}
        onEdit={() => handleEditWorker(displaySolo)}
        onDiff={() => handleDiffWorker(displaySolo)}
        onTeardown={
          !displaySolo.worktree.is_main
            ? () => handleTeardownWorker(displaySolo)
            : undefined
        }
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
        selectedCardKey={activeNode?.cardKey ?? null}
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
        onAddProject={() => setProjectModalProject("new")}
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
