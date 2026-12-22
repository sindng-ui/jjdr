import { create } from "zustand";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauriRuntime } from "../services/tauriBridge";
import { useAppStore } from "./useAppStore";

export type WorktreeCreatePhase =
  | "git_worktree"
  | "bootstrap"
  | "launching_ai"
  | "syncing";

export interface PendingWorktreeCreation {
  id: string;
  projectId: string;
  branchName: string;
  baseBranch?: string;
  agentLabel?: string;
  prNumber?: number | null;
  phase: WorktreeCreatePhase;
  startedAt: number;
  status: "creating" | "failed";
  errorMessage?: string;
  exiting?: boolean;
}

export interface StartPendingWorktreeCreationInput {
  projectId: string;
  branchName: string;
  baseBranch?: string;
  agentLabel?: string;
  prNumber?: number | null;
}

interface WorktreeCreateProgressPayload {
  request_id: string;
  project_id: string;
  phase: string;
}

export const WORKTREE_CREATE_PHASE_LABEL: Record<WorktreeCreatePhase, string> = {
  git_worktree: "Worktree 생성 중",
  bootstrap: "환경 초기화 중",
  launching_ai: "AI 실행 중",
  syncing: "목록 반영 중",
};

export const EMPTY_PENDING_CREATIONS: readonly PendingWorktreeCreation[] =
  Object.freeze([]);

const MAX_TOTAL_PENDING_CREATIONS = 20;
const FAILURE_DISPLAY_MS = 1800;
const FAILURE_EXIT_ANIM_MS = 250;

let seqCounter = 0;
let progressUnlisten: UnlistenFn | null = null;
let listenerGeneration = 0;
let listenerAttachedOrPending = false;
const failureTimers = new Map<
  string,
  { hideTimer?: ReturnType<typeof setTimeout>; removeTimer?: ReturnType<typeof setTimeout> }
>();

function isValidPhase(raw: string): raw is WorktreeCreatePhase {
  return (
    raw === "git_worktree" ||
    raw === "bootstrap" ||
    raw === "launching_ai" ||
    raw === "syncing"
  );
}

function clearTimersFor(id: string): void {
  const entry = failureTimers.get(id);
  if (!entry) return;
  if (entry.hideTimer !== undefined) clearTimeout(entry.hideTimer);
  if (entry.removeTimer !== undefined) clearTimeout(entry.removeTimer);
  failureTimers.delete(id);
}

function countActiveCreating(
  byProjectId: Record<string, PendingWorktreeCreation[]>
): number {
  let count = 0;
  for (const list of Object.values(byProjectId)) {
    for (const item of list) {
      if (item.status === "creating") count += 1;
    }
  }
  return count;
}

function syncProgressListener(): void {
  const activeCount = countActiveCreating(
    usePendingWorktreeCreateStore.getState().byProjectId
  );
  if (activeCount <= 0) {
    listenerGeneration += 1;
    listenerAttachedOrPending = false;
    if (progressUnlisten) {
      try {
        progressUnlisten();
      } catch {
        // ignore unlisten errors
      }
      progressUnlisten = null;
    }
    return;
  }

  if (listenerAttachedOrPending || !isTauriRuntime()) return;
  listenerAttachedOrPending = true;
  const gen = ++listenerGeneration;

  void listen<WorktreeCreateProgressPayload>(
    "jjdr:worktree-create-progress",
    (event) => {
      const payload = event.payload;
      if (!payload || !payload.request_id || !isValidPhase(payload.phase)) {
        return;
      }
      usePendingWorktreeCreateStore
        .getState()
        .updatePhase(payload.request_id, payload.phase);
    }
  )
    .then((unlisten) => {
      if (gen !== listenerGeneration) {
        try {
          unlisten();
        } catch {
          // ignore stale unlisten
        }
        return;
      }
      progressUnlisten = unlisten;
    })
    .catch(() => {
      if (gen === listenerGeneration) {
        listenerAttachedOrPending = false;
      }
    });
}

function trimConciseError(raw?: string): string | undefined {
  if (!raw) return undefined;
  const firstLine = raw.trim().split(/\r?\n/)[0]?.trim();
  if (!firstLine) return undefined;
  return firstLine.length > 140 ? `${firstLine.slice(0, 137)}...` : firstLine;
}

function enforceGlobalCap(
  byProjectId: Record<string, PendingWorktreeCreation[]>
): {
  nextByProjectId: Record<string, PendingWorktreeCreation[]>;
  droppedIds: string[];
} {
  const all: Array<{ projectId: string; id: string; startedAt: number }> = [];
  for (const [projectId, list] of Object.entries(byProjectId)) {
    for (const item of list) {
      all.push({ projectId, id: item.id, startedAt: item.startedAt });
    }
  }
  if (all.length <= MAX_TOTAL_PENDING_CREATIONS) {
    return { nextByProjectId: byProjectId, droppedIds: [] };
  }

  all.sort((a, b) => a.startedAt - b.startedAt);
  const dropCount = all.length - MAX_TOTAL_PENDING_CREATIONS;
  const dropIdSet = new Set<string>();
  const droppedIds: string[] = [];
  for (let i = 0; i < dropCount; i++) {
    dropIdSet.add(all[i].id);
    droppedIds.push(all[i].id);
  }

  const nextByProjectId: Record<string, PendingWorktreeCreation[]> = {};
  for (const [projectId, list] of Object.entries(byProjectId)) {
    const filtered = list.filter((item) => !dropIdSet.has(item.id));
    if (filtered.length > 0) {
      nextByProjectId[projectId] = filtered;
    }
  }
  return { nextByProjectId, droppedIds };
}

interface PendingWorktreeCreateStoreState {
  byProjectId: Record<string, PendingWorktreeCreation[]>;
  startCreation: (input: StartPendingWorktreeCreationInput) => string;
  updatePhase: (id: string, phase: WorktreeCreatePhase) => void;
  failCreation: (
    id: string,
    errorMessage?: string,
    opts?: { immediate?: boolean }
  ) => void;
  removeCreation: (id: string) => void;
  resetForTests: () => void;
}

export const usePendingWorktreeCreateStore =
  create<PendingWorktreeCreateStoreState>((set, get) => ({
    byProjectId: {},

    startCreation: (input) => {
      seqCounter += 1;
      const id = `wtc-${Date.now()}-${seqCounter}`;
      const entry: PendingWorktreeCreation = {
        id,
        projectId: input.projectId,
        branchName: input.branchName,
        baseBranch: input.baseBranch,
        agentLabel: input.agentLabel,
        prNumber: input.prNumber ?? null,
        phase: "git_worktree",
        startedAt: Date.now(),
        status: "creating",
      };

      let droppedIds: string[] = [];
      set((state) => {
        const prevList = state.byProjectId[input.projectId] ?? [];
        const updated: Record<string, PendingWorktreeCreation[]> = {
          ...state.byProjectId,
          [input.projectId]: [entry, ...prevList],
        };
        const capped = enforceGlobalCap(updated);
        droppedIds = capped.droppedIds;
        return { byProjectId: capped.nextByProjectId };
      });
      for (const droppedId of droppedIds) {
        clearTimersFor(droppedId);
      }
      syncProgressListener();
      return id;
    },

    updatePhase: (id, phase) => {
      set((state) => {
        for (const [projectId, list] of Object.entries(state.byProjectId)) {
          const idx = list.findIndex((item) => item.id === id);
          if (idx < 0) continue;
          const target = list[idx];
          if (target.status !== "creating" || target.phase === phase) {
            return state;
          }
          const nextList = list.slice();
          nextList[idx] = { ...target, phase };
          return {
            byProjectId: {
              ...state.byProjectId,
              [projectId]: nextList,
            },
          };
        }
        return state;
      });
    },

    failCreation: (id, errorMessage, opts) => {
      let found = false;
      const concise = trimConciseError(errorMessage);
      set((state) => {
        for (const [projectId, list] of Object.entries(state.byProjectId)) {
          const idx = list.findIndex((item) => item.id === id);
          if (idx < 0) continue;
          found = true;
          const nextList = list.slice();
          nextList[idx] = {
            ...list[idx],
            status: "failed",
            exiting: false,
            errorMessage: concise,
          };
          return {
            byProjectId: {
              ...state.byProjectId,
              [projectId]: nextList,
            },
          };
        }
        return state;
      });
      syncProgressListener();
      if (!found) return;

      clearTimersFor(id);
      const lowPower =
        opts?.immediate ||
        (useAppStore.getState().settings.low_power_animations ?? false);

      const hideTimer = setTimeout(() => {
        if (lowPower) {
          get().removeCreation(id);
          return;
        }
        set((state) => {
          for (const [projectId, list] of Object.entries(state.byProjectId)) {
            const idx = list.findIndex((item) => item.id === id);
            if (idx < 0) continue;
            const nextList = list.slice();
            nextList[idx] = { ...list[idx], exiting: true };
            return {
              byProjectId: {
                ...state.byProjectId,
                [projectId]: nextList,
              },
            };
          }
          return state;
        });
        const removeTimer = setTimeout(() => {
          get().removeCreation(id);
        }, FAILURE_EXIT_ANIM_MS);
        const cur = failureTimers.get(id);
        if (cur) cur.removeTimer = removeTimer;
        else failureTimers.set(id, { removeTimer });
      }, FAILURE_DISPLAY_MS);

      failureTimers.set(id, { hideTimer });
    },

    removeCreation: (id) => {
      clearTimersFor(id);
      set((state) => {
        for (const [projectId, list] of Object.entries(state.byProjectId)) {
          if (!list.some((item) => item.id === id)) continue;
          const remaining = list.filter((item) => item.id !== id);
          const nextMap = { ...state.byProjectId };
          if (remaining.length > 0) {
            nextMap[projectId] = remaining;
          } else {
            delete nextMap[projectId];
          }
          return { byProjectId: nextMap };
        }
        return state;
      });
      syncProgressListener();
    },

    resetForTests: () => {
      for (const id of Array.from(failureTimers.keys())) {
        clearTimersFor(id);
      }
      seqCounter = 0;
      set({ byProjectId: {} });
      syncProgressListener();
    },
  }));
