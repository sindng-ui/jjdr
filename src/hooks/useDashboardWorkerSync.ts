import { useEffect, useRef } from "react";
import { isTauriRuntime, saveUiState } from "../services/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import type { TerminalPreview } from "../types/domain";
import type {
  DashboardWorkerMessage,
  DashboardWorkerResponse,
} from "../workers/dashboardIncremental";
import type { DashboardComputeInput } from "../workers/dashboardLogic";
import {
  isPerfHudActive,
  recordWorkerBackpressureCoalesced,
  recordWorkerRoundTrip,
} from "../utils/perfMetrics";

const STRUCTURAL_THROTTLE_MS = 80;
const BG_STRUCTURAL_THROTTLE_MS = 1_000;
const PREVIEW_ONLY_THROTTLE_MS = 280;
const WORKER_INFLIGHT_STALE_MS = 5_000;
const MANUAL_ACK_SAVE_DEBOUNCE_MS = 250;
const UI_STATE_SAVE_DEBOUNCE_MS = 2_000;

interface SentWorkerSnapshot {
  terminals: Record<string, unknown>;
  previews: Record<string, TerminalPreview>;
  projects: unknown;
  worktreesByProject: unknown;
  ackTurns: unknown;
  ackedSnapshots: unknown;
  queuedPrompts: unknown;
  worktreeMeta: unknown;
  worktreeOrderByProject: unknown;
  stuckMinutes: number;
  searchQuery: string;
  activeGroup: string;
  selectedProjectId: string | null;
}

function buildUiPersistPayload(
  app: ReturnType<typeof useAppStore.getState>,
  ui: ReturnType<typeof useUiStore.getState>
) {
  return {
    view_mode: ui.viewMode,
    selected_terminal: ui.selectedAddress,
    attached_terminal: ui.attachedAddress,
    active_group: ui.activeGroup,
    ack_turns: app.ackTurns,
    acked_snapshots: app.ackedSnapshots,
    queued_prompts: app.queuedPrompts,
    last_agent_by_worktree: app.lastAgentByWorktree,
    terminal_width_px: ui.terminalWidthPx,
    worktree_meta: app.worktreeMeta,
    worktree_order_by_project: app.worktreeOrderByProject,
  };
}

/**
 * Owns the `dashboardWorker` lifecycle, 2-tier throttling (`80ms` structural delta
 * vs `280ms` preview-only incremental patch), and deduplicated UI state persistence.
 * Uses imperative Zustand subscriptions (`subscribe`) so `AppSyncControllers` never re-renders.
 */
export function useDashboardWorkerSync(onComputedResult?: () => void) {
  const onComputedRef = useRef(onComputedResult);
  onComputedRef.current = onComputedResult;

  useEffect(() => {
    const worker = new Worker(
      new URL("../workers/dashboardWorker.ts", import.meta.url),
      { type: "module" }
    );

    let reqId = 0;
    let latestStructuralReqId = 0;
    let appliedStructuralReqId = 0;
    let inFlightReqId: number | null = null;
    let inFlightStartedAtMs = 0;
    let pendingStructural = false;
    let pendingPreview = false;
    let disposed = false;
    let lastReqStartMs = 0;
    let lastSent: SentWorkerSnapshot | null = null;
    let lastStructuralDispatchMs = 0;
    let lastPreviewDispatchMs = 0;
    let structuralTimer: ReturnType<typeof setTimeout> | null = null;
    let previewTimer: ReturnType<typeof setTimeout> | null = null;
    let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

    let lastSearchQuery = useUiStore.getState().searchQuery;
    let debouncedSearch = lastSearchQuery;
    let prevBgForPreviewDefer = useUiStore.getState().mainInBackground;
    let prevOverlayForPreviewDefer =
      useAppStore.getState().settings.bg_overlay_enabled ?? false;
    let prevReviewOnlyForPreviewDefer =
      (useAppStore.getState().settings.app_mode ?? "full") === "review_only";
    let prevCompanionForPreviewDefer = useUiStore.getState().companionMode;
    let deferredPreviewsWhileBg = false;

    const diffPreviews = (
      prevPreviews: Record<string, TerminalPreview>,
      curPreviews: Record<string, TerminalPreview>
    ) => {
      const changedPreviews: Record<string, TerminalPreview> = {};
      for (const [addr, p] of Object.entries(curPreviews)) {
        if (prevPreviews[addr] !== p) {
          changedPreviews[addr] = p;
        }
      }
      const removedAddresses: string[] = [];
      for (const addr of Object.keys(prevPreviews)) {
        if (!(addr in curPreviews)) {
          removedAddresses.push(addr);
        }
      }
      return { changedPreviews, removedAddresses };
    };

    const isWorkerBusy = () =>
      inFlightReqId !== null &&
      performance.now() - inFlightStartedAtMs < WORKER_INFLIGHT_STALE_MS;

    const markWorkerDispatched = (id: number) => {
      inFlightReqId = id;
      inFlightStartedAtMs = performance.now();
    };

    const scheduleCoalescedFollowUp = () => {
      if (disposed || (!pendingStructural && !pendingPreview)) return;
      pendingStructural = false;
      pendingPreview = false;
      queueMicrotask(() => {
        if (!disposed) {
          evaluateDashboardSync();
        }
      });
    };

    worker.onerror = () => {
      inFlightReqId = null;
      scheduleCoalescedFollowUp();
    };

    worker.onmessage = (e: MessageEvent<DashboardWorkerResponse>) => {
      const msg = e.data;
      if (inFlightReqId !== null && msg.id >= inFlightReqId) {
        inFlightReqId = null;
      }
      if (msg.kind === "noop") {
        scheduleCoalescedFollowUp();
        return;
      }
      if (msg.kind === "preview_delta" || msg.kind === "elapsed_delta") {
        // Ignore stale incremental deltas superseded by a newer structural request
        if (
          msg.id < latestStructuralReqId ||
          appliedStructuralReqId < latestStructuralReqId
        ) {
          scheduleCoalescedFollowUp();
          return;
        }
        if (isPerfHudActive() && lastReqStartMs > 0) {
          recordWorkerRoundTrip(msg.kind, performance.now() - lastReqStartMs);
        }
        if (msg.kind === "preview_delta") {
          useAppStore.getState().applyComputedPreviewDelta(msg.updates);
        } else {
          useAppStore.getState().applyComputedElapsedDelta(msg.updates);
        }
        onComputedRef.current?.();
        scheduleCoalescedFollowUp();
        return;
      }

      // Structural full/delta result: accept as long as no newer structural request exists
      // (so a 30s tick_elapsed never silently drops a structural recompute).
      if (msg.id < latestStructuralReqId) {
        scheduleCoalescedFollowUp();
        return;
      }
      appliedStructuralReqId = msg.id;
      if (isPerfHudActive() && lastReqStartMs > 0) {
        recordWorkerRoundTrip(msg.kind, performance.now() - lastReqStartMs);
      }
      useAppStore.getState().setComputed(msg.result);
      onComputedRef.current?.();
      scheduleCoalescedFollowUp();
    };

    const dispatchFullOrDelta = (overrideSearchQuery?: string) => {
      if (isWorkerBusy()) {
        pendingStructural = true;
        recordWorkerBackpressureCoalesced();
        return;
      }
      const app = useAppStore.getState();
      const ui = useUiStore.getState();
      const effectiveSearch = overrideSearchQuery ?? debouncedSearch;
      const nowMs = Date.now();
      lastStructuralDispatchMs = nowMs;
      lastPreviewDispatchMs = nowMs;

      const id = ++reqId;
      latestStructuralReqId = id;
      if (isPerfHudActive()) lastReqStartMs = performance.now();
      const prev = lastSent;

      if (!prev) {
        const payload: DashboardComputeInput = {
          terminals: Object.values(app.terminals),
          previews: app.previews,
          projects: app.projects,
          worktreesByProject: app.worktreesByProject,
          ackTurns: app.ackTurns,
          ackedSnapshots: app.ackedSnapshots,
          queuedPrompts: app.queuedPrompts,
          worktreeMeta: app.worktreeMeta,
          worktreeOrderByProject: app.worktreeOrderByProject,
          stuckMinutesThreshold: app.settings.stuck_minutes,
          searchQuery: effectiveSearch,
          activeGroup: ui.activeGroup,
          selectedProjectId: ui.selectedProjectId,
          nowMs,
        };
        lastSent = {
          terminals: app.terminals,
          previews: app.previews,
          projects: app.projects,
          worktreesByProject: app.worktreesByProject,
          ackTurns: app.ackTurns,
          ackedSnapshots: app.ackedSnapshots,
          queuedPrompts: app.queuedPrompts,
          worktreeMeta: app.worktreeMeta,
          worktreeOrderByProject: app.worktreeOrderByProject,
          stuckMinutes: app.settings.stuck_minutes,
          searchQuery: effectiveSearch,
          activeGroup: ui.activeGroup,
          selectedProjectId: ui.selectedProjectId,
        };
        const msg: DashboardWorkerMessage = { id, kind: "full", payload };
        markWorkerDispatched(id);
        worker.postMessage(msg);
        return;
      }

      const patch: Partial<DashboardComputeInput> = {};
      if (prev.terminals !== app.terminals) patch.terminals = Object.values(app.terminals);
      let changedPreviews: Record<string, TerminalPreview> | undefined;
      let removedPreviewAddresses: string[] | undefined;
      if (prev.previews !== app.previews) {
        const diff = diffPreviews(prev.previews, app.previews);
        if (Object.keys(diff.changedPreviews).length > 0) {
          changedPreviews = diff.changedPreviews;
        }
        if (diff.removedAddresses.length > 0) {
          removedPreviewAddresses = diff.removedAddresses;
        }
      }
      if (prev.projects !== app.projects) patch.projects = app.projects;
      if (prev.worktreesByProject !== app.worktreesByProject) {
        patch.worktreesByProject = app.worktreesByProject;
      }
      if (prev.ackTurns !== app.ackTurns) patch.ackTurns = app.ackTurns;
      if (prev.ackedSnapshots !== app.ackedSnapshots) {
        patch.ackedSnapshots = app.ackedSnapshots;
      }
      if (prev.queuedPrompts !== app.queuedPrompts) patch.queuedPrompts = app.queuedPrompts;
      if (prev.worktreeMeta !== app.worktreeMeta) patch.worktreeMeta = app.worktreeMeta;
      if (prev.worktreeOrderByProject !== app.worktreeOrderByProject) {
        patch.worktreeOrderByProject = app.worktreeOrderByProject;
      }
      if (prev.stuckMinutes !== app.settings.stuck_minutes) {
        patch.stuckMinutesThreshold = app.settings.stuck_minutes;
      }
      if (prev.searchQuery !== effectiveSearch) patch.searchQuery = effectiveSearch;
      if (prev.activeGroup !== ui.activeGroup) patch.activeGroup = ui.activeGroup;
      if (prev.selectedProjectId !== ui.selectedProjectId) {
        patch.selectedProjectId = ui.selectedProjectId;
      }

      lastSent = {
        terminals: app.terminals,
        previews: app.previews,
        projects: app.projects,
        worktreesByProject: app.worktreesByProject,
        ackTurns: app.ackTurns,
        ackedSnapshots: app.ackedSnapshots,
        queuedPrompts: app.queuedPrompts,
        worktreeMeta: app.worktreeMeta,
        worktreeOrderByProject: app.worktreeOrderByProject,
        stuckMinutes: app.settings.stuck_minutes,
        searchQuery: effectiveSearch,
        activeGroup: ui.activeGroup,
        selectedProjectId: ui.selectedProjectId,
      };

      deferredPreviewsWhileBg = false;
      const msg: DashboardWorkerMessage = {
        id,
        kind: "compute_delta",
        patch,
        changedPreviews,
        removedPreviewAddresses,
        nowMs,
      };
      markWorkerDispatched(id);
      worker.postMessage(msg);
    };

    const dispatchPreviewsPatch = () => {
      if (isWorkerBusy()) {
        pendingPreview = true;
        recordWorkerBackpressureCoalesced();
        return;
      }
      const prev = lastSent;
      if (!prev) {
        dispatchFullOrDelta(debouncedSearch);
        return;
      }

      const curPreviews = useAppStore.getState().previews;
      const prevPreviews = prev.previews;
      if (curPreviews === prevPreviews) return;

      const { changedPreviews, removedAddresses } = diffPreviews(
        prevPreviews,
        curPreviews
      );

      prev.previews = curPreviews;
      deferredPreviewsWhileBg = false;
      if (Object.keys(changedPreviews).length === 0 && removedAddresses.length === 0) {
        return;
      }

      const nowMs = Date.now();
      lastPreviewDispatchMs = nowMs;
      const id = ++reqId;
      if (isPerfHudActive()) lastReqStartMs = performance.now();
      const msg: DashboardWorkerMessage = {
        id,
        kind: "patch_previews",
        changedPreviews,
        removedAddresses,
        nowMs,
      };
      markWorkerDispatched(id);
      worker.postMessage(msg);
    };

    const evaluateDashboardSync = () => {
      const app = useAppStore.getState();
      const ui = useUiStore.getState();
      const prev = lastSent;
      const structuralChanged =
        !prev ||
        prev.terminals !== app.terminals ||
        prev.projects !== app.projects ||
        prev.worktreesByProject !== app.worktreesByProject ||
        prev.ackTurns !== app.ackTurns ||
        prev.ackedSnapshots !== app.ackedSnapshots ||
        prev.queuedPrompts !== app.queuedPrompts ||
        prev.worktreeMeta !== app.worktreeMeta ||
        prev.worktreeOrderByProject !== app.worktreeOrderByProject ||
        prev.stuckMinutes !== app.settings.stuck_minutes ||
        prev.searchQuery !== debouncedSearch ||
        prev.activeGroup !== ui.activeGroup ||
        prev.selectedProjectId !== ui.selectedProjectId;

      const overlayEnabled = app.settings.bg_overlay_enabled ?? false;
      const bgPowerSave = app.settings.bg_power_save_enabled ?? true;
      const companionVisiblyPinned =
        ui.companionMode && !document.hidden && ui.alwaysOnTop;
      const isBgPowerThrottled =
        bgPowerSave && ui.mainInBackground && !overlayEnabled && !companionVisiblyPinned;

      const userFilterChanged =
        Boolean(prev) &&
        (prev!.selectedProjectId !== ui.selectedProjectId ||
          prev!.activeGroup !== ui.activeGroup ||
          (prev!.searchQuery !== debouncedSearch && debouncedSearch === ""));

      if (structuralChanged) {
        if (previewTimer) {
          clearTimeout(previewTimer);
          previewTimer = null;
        }
        if (structuralTimer) {
          clearTimeout(structuralTimer);
          structuralTimer = null;
        }
        const effectiveStructuralThrottle = userFilterChanged
          ? 0
          : prev && isBgPowerThrottled
          ? BG_STRUCTURAL_THROTTLE_MS
          : STRUCTURAL_THROTTLE_MS;
        const elapsed = Date.now() - lastStructuralDispatchMs;
        if (elapsed >= effectiveStructuralThrottle) {
          dispatchFullOrDelta(debouncedSearch);
        } else {
          structuralTimer = setTimeout(() => {
            structuralTimer = null;
            dispatchFullOrDelta(debouncedSearch);
          }, effectiveStructuralThrottle - elapsed);
        }
        return;
      }

      if (prev && prev.previews !== app.previews) {
        // Skip preview-only worker ticks while hidden/background with Living Pill OFF,
        // or in Review-Only Mode (which subscribes directly to per-row previews[addr]).
        if (
          isBgPowerThrottled ||
          (app.settings.app_mode ?? "full") === "review_only"
        ) {
          deferredPreviewsWhileBg = true;
          if (previewTimer) {
            clearTimeout(previewTimer);
            previewTimer = null;
          }
          return;
        }
        if (structuralTimer) {
          // Structural compute is already pending and will pick up latest previews together
          return;
        }
        if (previewTimer) {
          clearTimeout(previewTimer);
          previewTimer = null;
        }
        const elapsed = Date.now() - lastPreviewDispatchMs;
        if (elapsed >= PREVIEW_ONLY_THROTTLE_MS) {
          dispatchPreviewsPatch();
        } else {
          previewTimer = setTimeout(() => {
            previewTimer = null;
            dispatchPreviewsPatch();
          }, PREVIEW_ONLY_THROTTLE_MS - elapsed);
        }
      }
    };

    // UI state persistence (debounced 2s, JSON.stringify deferred until timer fires)
    let uiSaveTimer: ReturnType<typeof setTimeout> | null = null;
    let lastSavedUiJson = "";
    const initApp = useAppStore.getState();
    const initUi = useUiStore.getState();
    let prevHydrated = initApp.hydrated;
    if (prevHydrated && isTauriRuntime()) {
      lastSavedUiJson = JSON.stringify(buildUiPersistPayload(initApp, initUi));
    }

    let prevUiPersistRefs = {
      viewMode: initUi.viewMode,
      selectedAddress: initUi.selectedAddress,
      attachedAddress: initUi.attachedAddress,
      activeGroup: initUi.activeGroup,
      terminalWidthPx: initUi.terminalWidthPx,
      ackTurns: initApp.ackTurns,
      ackedSnapshots: initApp.ackedSnapshots,
      manualAckSeq: initApp.manualAckSeq,
      queuedPrompts: initApp.queuedPrompts,
      lastAgentByWorktree: initApp.lastAgentByWorktree,
      worktreeMeta: initApp.worktreeMeta,
      worktreeOrderByProject: initApp.worktreeOrderByProject,
    };

    const scheduleUiPersistIfChanged = () => {
      if (!isTauriRuntime()) return;
      const app = useAppStore.getState();
      const ui = useUiStore.getState();
      if (!app.hydrated) return;

      if (!prevHydrated) {
        prevHydrated = true;
        lastSavedUiJson = JSON.stringify(buildUiPersistPayload(app, ui));
        prevUiPersistRefs = {
          viewMode: ui.viewMode,
          selectedAddress: ui.selectedAddress,
          attachedAddress: ui.attachedAddress,
          activeGroup: ui.activeGroup,
          terminalWidthPx: ui.terminalWidthPx,
          ackTurns: app.ackTurns,
          ackedSnapshots: app.ackedSnapshots,
          manualAckSeq: app.manualAckSeq,
          queuedPrompts: app.queuedPrompts,
          lastAgentByWorktree: app.lastAgentByWorktree,
          worktreeMeta: app.worktreeMeta,
          worktreeOrderByProject: app.worktreeOrderByProject,
        };
        return;
      }

      const manualAckChanged = prevUiPersistRefs.manualAckSeq !== app.manualAckSeq;
      const ackChanged =
        manualAckChanged ||
        prevUiPersistRefs.ackTurns !== app.ackTurns ||
        prevUiPersistRefs.ackedSnapshots !== app.ackedSnapshots;
      const changed =
        prevUiPersistRefs.viewMode !== ui.viewMode ||
        prevUiPersistRefs.selectedAddress !== ui.selectedAddress ||
        prevUiPersistRefs.attachedAddress !== ui.attachedAddress ||
        prevUiPersistRefs.activeGroup !== ui.activeGroup ||
        prevUiPersistRefs.terminalWidthPx !== ui.terminalWidthPx ||
        ackChanged ||
        prevUiPersistRefs.queuedPrompts !== app.queuedPrompts ||
        prevUiPersistRefs.lastAgentByWorktree !== app.lastAgentByWorktree ||
        prevUiPersistRefs.worktreeMeta !== app.worktreeMeta ||
        prevUiPersistRefs.worktreeOrderByProject !== app.worktreeOrderByProject;

      if (!changed) return;

      prevUiPersistRefs = {
        viewMode: ui.viewMode,
        selectedAddress: ui.selectedAddress,
        attachedAddress: ui.attachedAddress,
        activeGroup: ui.activeGroup,
        terminalWidthPx: ui.terminalWidthPx,
        ackTurns: app.ackTurns,
        ackedSnapshots: app.ackedSnapshots,
        manualAckSeq: app.manualAckSeq,
        queuedPrompts: app.queuedPrompts,
        lastAgentByWorktree: app.lastAgentByWorktree,
        worktreeMeta: app.worktreeMeta,
        worktreeOrderByProject: app.worktreeOrderByProject,
      };

      const flushNow = () => {
        if (uiSaveTimer) {
          clearTimeout(uiSaveTimer);
          uiSaveTimer = null;
        }
        const curApp = useAppStore.getState();
        const curUi = useUiStore.getState();
        if (!curApp.hydrated) return;
        const payload = buildUiPersistPayload(curApp, curUi);
        const sig = JSON.stringify(payload);
        if (sig === lastSavedUiJson) return;
        lastSavedUiJson = sig;
        void saveUiState(payload).catch(() => {});
      };

      // Use 250ms debounce for explicit user acks (keeps Zen stamp frames 0ms-blocked)
      // and 2000ms debounce for automatic working-transition prunes / general UI state.
      const delayMs =
        manualAckChanged && !ui.mainInBackground && !document.hidden
          ? MANUAL_ACK_SAVE_DEBOUNCE_MS
          : UI_STATE_SAVE_DEBOUNCE_MS;

      if (uiSaveTimer) {
        clearTimeout(uiSaveTimer);
      }
      uiSaveTimer = setTimeout(flushNow, delayMs);
    };

    // Initial computation on mount
    dispatchFullOrDelta(debouncedSearch);

    const unsubApp = useAppStore.subscribe((state, prev) => {
      const relevantChanged =
        state.terminals !== prev.terminals ||
        state.previews !== prev.previews ||
        state.projects !== prev.projects ||
        state.worktreesByProject !== prev.worktreesByProject ||
        state.ackTurns !== prev.ackTurns ||
        state.ackedSnapshots !== prev.ackedSnapshots ||
        state.manualAckSeq !== prev.manualAckSeq ||
        state.queuedPrompts !== prev.queuedPrompts ||
        state.lastAgentByWorktree !== prev.lastAgentByWorktree ||
        state.worktreeMeta !== prev.worktreeMeta ||
        state.worktreeOrderByProject !== prev.worktreeOrderByProject ||
        state.settings !== prev.settings ||
        state.hydrated !== prev.hydrated;
      if (!relevantChanged) return;

      const overlayEnabled = state.settings.bg_overlay_enabled ?? false;
      if (overlayEnabled !== prevOverlayForPreviewDefer) {
        prevOverlayForPreviewDefer = overlayEnabled;
        if (overlayEnabled && deferredPreviewsWhileBg) {
          deferredPreviewsWhileBg = false;
          dispatchPreviewsPatch();
        }
      }
      const isReviewOnlyNow = (state.settings.app_mode ?? "full") === "review_only";
      if (isReviewOnlyNow !== prevReviewOnlyForPreviewDefer) {
        prevReviewOnlyForPreviewDefer = isReviewOnlyNow;
        if (!isReviewOnlyNow && deferredPreviewsWhileBg) {
          deferredPreviewsWhileBg = false;
          dispatchFullOrDelta(debouncedSearch);
          scheduleUiPersistIfChanged();
          return;
        }
      }
      evaluateDashboardSync();
      scheduleUiPersistIfChanged();
    });

    const unsubUi = useUiStore.subscribe((ui, prev) => {
      const relevantChanged =
        ui.companionMode !== prev.companionMode ||
        ui.mainInBackground !== prev.mainInBackground ||
        ui.searchQuery !== prev.searchQuery ||
        ui.activeGroup !== prev.activeGroup ||
        ui.selectedProjectId !== prev.selectedProjectId ||
        ui.viewMode !== prev.viewMode ||
        ui.selectedAddress !== prev.selectedAddress ||
        ui.attachedAddress !== prev.attachedAddress ||
        ui.terminalWidthPx !== prev.terminalWidthPx;
      if (!relevantChanged) return;

      if (ui.companionMode !== prevCompanionForPreviewDefer) {
        prevCompanionForPreviewDefer = ui.companionMode;
        if (ui.companionMode && deferredPreviewsWhileBg) {
          deferredPreviewsWhileBg = false;
          dispatchPreviewsPatch();
        }
      }
      if (ui.mainInBackground !== prevBgForPreviewDefer) {
        prevBgForPreviewDefer = ui.mainInBackground;
        if (!ui.mainInBackground && deferredPreviewsWhileBg) {
          deferredPreviewsWhileBg = false;
          dispatchPreviewsPatch();
        }
      }
      if (ui.searchQuery !== lastSearchQuery) {
        lastSearchQuery = ui.searchQuery;
        if (searchDebounceTimer) {
          clearTimeout(searchDebounceTimer);
          searchDebounceTimer = null;
        }
        if (lastSearchQuery === "") {
          debouncedSearch = "";
          evaluateDashboardSync();
        } else {
          searchDebounceTimer = setTimeout(() => {
            searchDebounceTimer = null;
            debouncedSearch = lastSearchQuery;
            evaluateDashboardSync();
          }, 120);
        }
      } else {
        evaluateDashboardSync();
      }
      scheduleUiPersistIfChanged();
    });

    // Dedicated 30s elapsed / stuck refresh timer (lightweight elapsed_delta, skips when hidden/background, review_only, empty, or structural compute in-flight)
    const tick = setInterval(() => {
      if (document.hidden || useUiStore.getState().mainInBackground) return;
      if ((useAppStore.getState().settings.app_mode ?? "full") === "review_only") {
        return;
      }
      if (appliedStructuralReqId < latestStructuralReqId || isWorkerBusy()) return;
      if (Object.keys(useAppStore.getState().terminals).length === 0) return;
      if (!lastSent) {
        dispatchFullOrDelta(debouncedSearch);
        return;
      }
      const id = ++reqId;
      const msg: DashboardWorkerMessage = {
        id,
        kind: "tick_elapsed",
        nowMs: Date.now(),
      };
      markWorkerDispatched(id);
      worker.postMessage(msg);
    }, 30_000);

    const onBeforeUnload = () => {
      if (!uiSaveTimer) return;
      clearTimeout(uiSaveTimer);
      uiSaveTimer = null;
      const curApp = useAppStore.getState();
      const curUi = useUiStore.getState();
      if (!curApp.hydrated) return;
      const payload = buildUiPersistPayload(curApp, curUi);
      const sig = JSON.stringify(payload);
      if (sig === lastSavedUiJson) return;
      lastSavedUiJson = sig;
      void saveUiState(payload).catch(() => {});
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    return () => {
      disposed = true;
      inFlightReqId = null;
      pendingStructural = false;
      pendingPreview = false;
      window.removeEventListener("beforeunload", onBeforeUnload);
      unsubApp();
      unsubUi();
      clearInterval(tick);
      if (structuralTimer) clearTimeout(structuralTimer);
      if (previewTimer) clearTimeout(previewTimer);
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
      if (uiSaveTimer) clearTimeout(uiSaveTimer);
      worker.terminate();
    };
  }, []);
}
