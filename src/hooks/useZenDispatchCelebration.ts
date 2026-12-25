import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import { useUiStore, type ZenHiredSoloState } from "../store/useUiStore";
import type { ZenDispatchWorker } from "../utils/zenDispatch";
import {
  passesCosmosFilter,
  type CosmosFilterMode,
  type CosmosProjectCluster,
  type CosmosWorkerNode,
  type ZenDispatchCosmosPrefs,
} from "../utils/zenDispatchCosmos";
import { getWorkerPersona } from "../utils/workerPersona";
import { recordZenRecapEvent } from "../utils/zenRecap";
import { extractLiveActivityDigest } from "../utils/liveDigest";
import { playZenDeploySfx, playZenStampSfx } from "../utils/zenSound";
import type { CosmosDispatchTrailEvent } from "../components/zen/ZenDispatchCosmosStage";

interface UseZenDispatchCelebrationParams {
  sfxEnabled: boolean;
  hiredSolo: ZenHiredSoloState | null;
  soloWorker: ZenDispatchWorker | null;
  prefsRef: React.RefObject<ZenDispatchCosmosPrefs>;
  activeClusterRef: React.RefObject<CosmosProjectCluster | null>;
  filterRef: React.RefObject<CosmosFilterMode>;
  pickNextRapidFireCandidateRef?: React.RefObject<
    (dispatchedCardKey: string) => CosmosWorkerNode | null
  >;
  resetTracking: (nextWorker?: ZenDispatchWorker | null) => void;
  onRapidFireAdvance: (nextCandidate: CosmosWorkerNode | null) => void;
}

/**
 * Manages Zen Dispatch HIRED! / DISPATCHED! stamp animations, float notices,
 * recap event logging, rapid-fire next-candidate handoff, and timer/rAF cleanup.
 */
export function useZenDispatchCelebration({
  sfxEnabled,
  hiredSolo,
  soloWorker,
  prefsRef,
  activeClusterRef,
  filterRef,
  pickNextRapidFireCandidateRef,
  resetTracking,
  onRapidFireAdvance,
}: UseZenDispatchCelebrationParams) {
  const confirmZenHiredSolo = useUiStore((s) => s.confirmZenHiredSolo);
  const returnToZenInbox = useUiStore((s) => s.returnToZenInbox);
  const requestTerminalFocus = useUiStore((s) => s.requestTerminalFocus);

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
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const rafsRef = useRef<Set<number>>(new Set());

  const scheduleTimeout = useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);

  const scheduleRaf = useCallback((fn: () => void) => {
    const id = requestAnimationFrame(() => {
      rafsRef.current.delete(id);
      fn();
    });
    rafsRef.current.add(id);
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

  const triggerFloat = useCallback((text: string, color: string) => {
    setFloatNotice({ id: Date.now(), text, color });
  }, []);

  const handleReturnToTerminal = useCallback(() => {
    scheduleRaf(() => {
      const latestUi = useUiStore.getState();
      if (latestUi.terminalDrawerOpen || latestUi.attachedAddress) {
        requestTerminalFocus();
      }
    });
  }, [scheduleRaf, requestTerminalFocus]);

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
  }, [
    hiredSolo,
    soloWorker,
    sfxEnabled,
    triggerFloat,
    confirmZenHiredSolo,
    scheduleTimeout,
  ]);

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
      const meta = useAppStore.getState().worktreeMeta[worker.normWtPath];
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
          (worker.aiSession
            ? worker.aiSession.liveDigest !== undefined
              ? worker.aiSession.liveDigest
              : extractLiveActivityDigest(
                  worker.aiSession.previewLines,
                  worker.aiSession.terminal.status?.msg
                )
            : null) || "",
      });

      scheduleTimeout(() => {
        setThumpActive(false);
        setStampLabel(null);
        setLaunchingCard(null);
        setDispatchTrailEvent(null);
        animatingRef.current = false;

        if (prefsRef.current.rapidFire && !hiredSolo) {
          const customPicker = pickNextRapidFireCandidateRef?.current;
          const nextCandidate = customPicker
            ? customPicker(worker.cardKey)
            : activeClusterRef.current?.nodes.find(
                (n) =>
                  n.cardKey !== worker.cardKey &&
                  n.state !== "running" &&
                  passesCosmosFilter(n, filterRef.current, false)
              ) ?? null;
          onRapidFireAdvance(nextCandidate);
        } else {
          returnToZenInbox();
        }
      }, 480);
    },
    [
      sfxEnabled,
      hiredSolo,
      prefsRef,
      activeClusterRef,
      filterRef,
      pickNextRapidFireCandidateRef,
      resetTracking,
      triggerFloat,
      onRapidFireAdvance,
      returnToZenInbox,
      scheduleTimeout,
    ]
  );

  return {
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
  };
}
