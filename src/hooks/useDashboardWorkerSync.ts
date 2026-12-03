import { useCallback, useEffect, useRef, useState } from "react";
import { isTauriRuntime, saveUiState } from "../services/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import type { DashboardWorkerResult, TerminalPreview } from "../types/domain";
import type { DashboardWorkerMessage } from "../workers/dashboardIncremental";
import type { DashboardComputeInput } from "../workers/dashboardLogic";

const STRUCTURAL_THROTTLE_MS = 80;
const PREVIEW_ONLY_THROTTLE_MS = 280;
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

/**
 * Owns the `dashboardWorker` lifecycle, 2-tier throttling (`80ms` structural delta
 * vs `280ms` preview-only incremental patch), and deduplicated UI state persistence.
 */
export function useDashboardWorkerSync(onComputedResult?: () => void) {
  const workerRef = useRef<Worker | null>(null);
  const reqIdRef = useRef(0);
  const onComputedRef = useRef(onComputedResult);
  onComputedRef.current = onComputedResult;

  const lastSentRef = useRef<SentWorkerSnapshot | null>(null);
  const lastStructuralDispatchMsRef = useRef(0);
  const lastPreviewDispatchMsRef = useRef(0);
  const structuralTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedUiJsonRef = useRef<string>("");

  // 1. Initialize Web Worker once
  useEffect(() => {
    const worker = new Worker(
      new URL("../workers/dashboardWorker.ts", import.meta.url),
      { type: "module" }
    );
    worker.onmessage = (
      e: MessageEvent<{ id: number; result: DashboardWorkerResult }>
    ) => {
      if (e.data.id !== reqIdRef.current) return;
      useAppStore.getState().setComputed(e.data.result);
      onComputedRef.current?.();
    };
    workerRef.current = worker;
    return () => {
      worker.terminate();
      workerRef.current = null;
      lastSentRef.current = null;
    };
  }, []);

  const terminals = useAppStore((s) => s.terminals);
  const previews = useAppStore((s) => s.previews);
  const projects = useAppStore((s) => s.projects);
  const worktreesByProject = useAppStore((s) => s.worktreesByProject);
  const ackTurns = useAppStore((s) => s.ackTurns);
  const ackedSnapshots = useAppStore((s) => s.ackedSnapshots);
  const queuedPrompts = useAppStore((s) => s.queuedPrompts);
  const worktreeMeta = useAppStore((s) => s.worktreeMeta);
  const worktreeOrderByProject = useAppStore((s) => s.worktreeOrderByProject);
  const stuckMinutes = useAppStore((s) => s.settings.stuck_minutes);
  const searchQuery = useUiStore((s) => s.searchQuery);
  const activeGroup = useUiStore((s) => s.activeGroup);
  const selectedProjectId = useUiStore((s) => s.selectedProjectId);

  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(searchQuery);
  useEffect(() => {
    if (searchQuery === "") {
      setDebouncedSearchQuery("");
      return;
    }
    const timer = setTimeout(() => setDebouncedSearchQuery(searchQuery), 120);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const debouncedSearchRef = useRef(debouncedSearchQuery);
  debouncedSearchRef.current = debouncedSearchQuery;

  const dispatchFullOrDelta = useCallback((overrideSearchQuery?: string) => {
    const worker = workerRef.current;
    if (!worker) return;

    const app = useAppStore.getState();
    const ui = useUiStore.getState();
    const effectiveSearch = overrideSearchQuery ?? ui.searchQuery;
    const nowMs = Date.now();
    lastStructuralDispatchMsRef.current = nowMs;
    lastPreviewDispatchMsRef.current = nowMs;

    const id = ++reqIdRef.current;
    const prev = lastSentRef.current;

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
      lastSentRef.current = {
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
      worker.postMessage(msg);
      return;
    }

    const patch: Partial<DashboardComputeInput> = {};
    if (prev.terminals !== app.terminals) patch.terminals = Object.values(app.terminals);
    if (prev.previews !== app.previews) patch.previews = app.previews;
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

    lastSentRef.current = {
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

    const msg: DashboardWorkerMessage = { id, kind: "compute_delta", patch, nowMs };
    worker.postMessage(msg);
  }, []);

  const dispatchPreviewsPatch = useCallback(() => {
    const worker = workerRef.current;
    if (!worker) return;
    const prev = lastSentRef.current;
    if (!prev) {
      dispatchFullOrDelta(debouncedSearchRef.current);
      return;
    }

    const app = useAppStore.getState();
    const curPreviews = app.previews;
    const prevPreviews = prev.previews;
    if (curPreviews === prevPreviews) return;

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

    prev.previews = curPreviews;
    if (Object.keys(changedPreviews).length === 0 && removedAddresses.length === 0) {
      return;
    }

    const nowMs = Date.now();
    lastPreviewDispatchMsRef.current = nowMs;
    const id = ++reqIdRef.current;
    const msg: DashboardWorkerMessage = {
      id,
      kind: "patch_previews",
      changedPreviews,
      removedAddresses,
      nowMs,
    };
    worker.postMessage(msg);
  }, [dispatchFullOrDelta]);

  // 2. Dispatch to Worker: separate 280ms preview-only path from 80ms structural path
  useEffect(() => {
    const prev = lastSentRef.current;
    const structuralChanged =
      !prev ||
      prev.terminals !== terminals ||
      prev.projects !== projects ||
      prev.worktreesByProject !== worktreesByProject ||
      prev.ackTurns !== ackTurns ||
      prev.ackedSnapshots !== ackedSnapshots ||
      prev.queuedPrompts !== queuedPrompts ||
      prev.worktreeMeta !== worktreeMeta ||
      prev.worktreeOrderByProject !== worktreeOrderByProject ||
      prev.stuckMinutes !== stuckMinutes ||
      prev.searchQuery !== debouncedSearchQuery ||
      prev.activeGroup !== activeGroup ||
      prev.selectedProjectId !== selectedProjectId;

    if (structuralChanged) {
      if (previewTimerRef.current) {
        clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      if (structuralTimerRef.current) {
        clearTimeout(structuralTimerRef.current);
        structuralTimerRef.current = null;
      }
      const elapsed = Date.now() - lastStructuralDispatchMsRef.current;
      if (elapsed >= STRUCTURAL_THROTTLE_MS) {
        dispatchFullOrDelta(debouncedSearchQuery);
      } else {
        structuralTimerRef.current = setTimeout(() => {
          structuralTimerRef.current = null;
          dispatchFullOrDelta(debouncedSearchRef.current);
        }, STRUCTURAL_THROTTLE_MS - elapsed);
      }
      return;
    }

    if (prev && prev.previews !== previews) {
      if (structuralTimerRef.current) {
        // Structural compute is already pending and will pick up latest previews together
        return;
      }
      if (previewTimerRef.current) {
        clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      const elapsed = Date.now() - lastPreviewDispatchMsRef.current;
      if (elapsed >= PREVIEW_ONLY_THROTTLE_MS) {
        dispatchPreviewsPatch();
      } else {
        previewTimerRef.current = setTimeout(() => {
          previewTimerRef.current = null;
          dispatchPreviewsPatch();
        }, PREVIEW_ONLY_THROTTLE_MS - elapsed);
      }
    }
  }, [
    terminals,
    previews,
    projects,
    worktreesByProject,
    ackTurns,
    ackedSnapshots,
    queuedPrompts,
    worktreeMeta,
    worktreeOrderByProject,
    stuckMinutes,
    debouncedSearchQuery,
    activeGroup,
    selectedProjectId,
    dispatchFullOrDelta,
    dispatchPreviewsPatch,
  ]);

  useEffect(() => {
    return () => {
      if (structuralTimerRef.current) clearTimeout(structuralTimerRef.current);
      if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    };
  }, []);

  // 3. Dedicated 30s elapsed / stuck refresh timer (skips when hidden/background or empty)
  useEffect(() => {
    const tick = setInterval(() => {
      if (document.hidden || useUiStore.getState().mainInBackground) return;
      if (Object.keys(useAppStore.getState().terminals).length === 0) return;
      dispatchFullOrDelta();
    }, 30_000);
    return () => clearInterval(tick);
  }, [dispatchFullOrDelta]);

  // 4. Persist UI state (debounced 2s + JSON-deduped)
  const hydrated = useAppStore((s) => s.hydrated);
  const lastAgentByWorktree = useAppStore((s) => s.lastAgentByWorktree);
  const viewMode = useUiStore((s) => s.viewMode);
  const selectedAddress = useUiStore((s) => s.selectedAddress);
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const terminalWidthPx = useUiStore((s) => s.terminalWidthPx);

  useEffect(() => {
    if (!hydrated || !isTauriRuntime()) return;
    const payload = {
      view_mode: viewMode,
      selected_terminal: selectedAddress,
      attached_terminal: attachedAddress,
      active_group: activeGroup,
      ack_turns: ackTurns,
      queued_prompts: queuedPrompts,
      last_agent_by_worktree: lastAgentByWorktree,
      terminal_width_px: terminalWidthPx,
      worktree_meta: worktreeMeta,
      worktree_order_by_project: worktreeOrderByProject,
    };
    const sig = JSON.stringify(payload);
    if (sig === lastSavedUiJsonRef.current) return;

    const timer = setTimeout(() => {
      lastSavedUiJsonRef.current = sig;
      void saveUiState(payload).catch(() => {});
    }, UI_STATE_SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [
    hydrated,
    viewMode,
    selectedAddress,
    attachedAddress,
    terminalWidthPx,
    activeGroup,
    ackTurns,
    queuedPrompts,
    lastAgentByWorktree,
    worktreeMeta,
    worktreeOrderByProject,
  ]);
}
