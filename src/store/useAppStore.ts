import { create } from "zustand";
import type {
  AckedSessionSnapshot,
  AppSettings,
  AutoMissionInfo,
  AutoReviewJob,
  DashboardWorkerResult,
  HerdrHealth,
  MyAuthoredOpenPr,
  ProjectConfig,
  ReviewRequestWithAssignments,
  StateBatchPayload,
  TeamStatusSnapshot,
  TemplateInfo,
  TerminalInfo,
  TerminalPreview,
  WorktreeCardMeta,
  WorktreeInfo,
} from "../types/domain";
import {
  mergeAutoMission,
  parseMissionFromText,
} from "../utils/missionDetector";
import { applyThemeToDom } from "../utils/themes";
import { recordApplyBatch } from "../utils/perfMetrics";
import { useUiStore } from "./useUiStore";
import { normalizePath } from "../workers/dashboardLogic";
import { reconcileDashboardResult } from "../utils/reconcileDashboard";
import type {
  ElapsedDeltaEntry,
  PreviewDeltaEntry,
} from "../workers/dashboardIncremental";
import {
  applyElapsedDeltaToComputed,
  applyPreviewDeltaToComputed,
  capRecordEntries,
  DEFAULT_PROMPT_PRESETS,
  DEFAULT_SETTINGS,
  EMPTY_COMPUTED,
  indexAuthoredReviews,
  indexAutoReviewJobsByWorktree,
  indexMyOpenPrs,
  isSameAuthoredReviews,
  isSameAutoReviewJobs,
  isSameHealth,
  isSameMyOpenPrs,
  isSameTeamSnapshot,
  isSameWorktreeMetaEntry,
  normalizeAppSettings,
  normalizeWorktreeMetaEntry,
  omitRecordKey,
} from "./appStoreHelpers";

export { DEFAULT_PROMPT_PRESETS };

// Bounded per-address signature & throttle caches so 30ms applyBatch skips redundant 10-regex mission scans
const lastMissionSampleByAddr = new Map<string, string>();
const lastMissionScanAtByAddr = new Map<string, number>();
const MAX_MISSION_SAMPLE_CACHE = 300;
const MISSION_PREVIEW_SCAN_THROTTLE_MS = 1_500;

interface AppStoreState {
  health: HerdrHealth;
  terminals: Record<string, TerminalInfo>;
  previews: Record<string, TerminalPreview>;
  projects: ProjectConfig[];
  worktreesByProject: Record<string, WorktreeInfo[]>;
  templates: TemplateInfo[];
  settings: AppSettings;
  ackTurns: Record<string, number>;
  ackedSnapshots: Record<string, AckedSessionSnapshot>;
  /** Incremented only on explicit user acknowledgements (never on automatic working-state prunes). */
  manualAckSeq: number;
  queuedPrompts: Record<string, string[]>;
  lastAgentByWorktree: Record<string, string[]>;
  worktreeMeta: Record<string, WorktreeCardMeta>;
  autoMissionByWorktree: Record<string, AutoMissionInfo>;
  worktreeOrderByProject: Record<string, string[]>;
  removingWorktreePaths: Record<string, true>;
  ackingAutoReviewPaths: Record<string, number>;
  computed: DashboardWorkerResult;
  /** Rotates ONLY on structural `setComputed` changes; stays identical on `preview_delta` / `elapsed_delta` ticks so `WeakMap` caches hit 100% O(1). */
  computedStructureToken: object;
  teamSnapshot: TeamStatusSnapshot | null;
  autoReviewJobs: AutoReviewJob[];
  autoReviewJobsByWorktree: Record<string, AutoReviewJob>;
  authoredReviews: ReviewRequestWithAssignments[];
  authoredReviewsByPr: Record<number, ReviewRequestWithAssignments[]>;
  authoredReviewsByBranch: Record<string, ReviewRequestWithAssignments[]>;
  authoredReviewsLoaded: boolean;
  myOpenPrs: MyAuthoredOpenPr[];
  myOpenPrByProjectBranch: Record<string, MyAuthoredOpenPr>;
  hydrated: boolean;
  seq: number;

  applyBatch: (batch: StateBatchPayload) => void;
  setHealth: (health: HerdrHealth) => void;
  setTeamSnapshot: (snapshot: TeamStatusSnapshot | null) => void;
  setAutoReviewJobs: (jobs: AutoReviewJob[]) => void;
  setAuthoredReviews: (list: ReviewRequestWithAssignments[]) => void;
  setMyOpenPrs: (list: MyAuthoredOpenPr[]) => void;
  upsertAuthoredReview: (item: ReviewRequestWithAssignments) => void;
  setProjects: (projects: ProjectConfig[]) => void;
  setWorktreesByProject: (map: Record<string, WorktreeInfo[]>) => void;
  setProjectWorktrees: (projectId: string, list: WorktreeInfo[]) => void;
  markWorktreeRemoving: (projectId: string, normWorktreePath: string) => void;
  markWorktreesRemovingBatch: (
    items: Array<{ projectId: string; normWorktreePath: string }>
  ) => void;
  finishWorktreeRemoving: (
    projectId: string,
    normWorktreePath: string,
    latestWorktrees?: WorktreeInfo[] | null
  ) => void;
  finishWorktreesRemovingBatch: (
    normPaths: string[],
    worktreesByProject: Record<string, WorktreeInfo[]>
  ) => void;
  markAutoReviewAcking: (normWorktreePath: string) => void;
  clearAutoReviewAcking: (normWorktreePath: string) => void;
  removeWorktreeByPath: (projectId: string, normWorktreePath: string) => void;
  setTemplates: (templates: TemplateInfo[]) => void;
  setSettings: (settings: AppSettings) => void;
  setHydratedData: (data: {
    projects: ProjectConfig[];
    settings: AppSettings;
    ackTurns: Record<string, number>;
    ackedSnapshots?: Record<string, AckedSessionSnapshot>;
    queuedPrompts: Record<string, string[]>;
    lastAgentByWorktree: Record<string, string[]>;
    worktreeMeta: Record<string, WorktreeCardMeta>;
    worktreeOrderByProject: Record<string, string[]>;
  }) => void;
  syncIdleBaselineAckTurns: (terminals: TerminalInfo[]) => void;
  acknowledgeTurn: (address: string, turn: number) => void;
  acknowledgeSession: (address: string, turn: number, digest: string) => void;
  clearAckedSnapshot: (address: string) => void;
  enqueuePrompt: (address: string, prompt: string) => void;
  popQueuedPrompt: (address: string) => string | null;
  removeQueuedPrompt: (address: string, index: number) => void;
  recordLastAgent: (normWorktreePath: string, argv: string[]) => void;
  recordWorktreePromptMission: (normWorktreePath: string, promptText: string) => void;
  recordTerminalPromptMission: (address: string, promptText: string) => void;
  setWorktreeMeta: (normWorktreePath: string, meta: WorktreeCardMeta | null) => void;
  mergeWorktreeMeta: (entries: Record<string, WorktreeCardMeta>) => void;
  setProjectWorktreeOrder: (projectId: string, orderedNormPaths: string[]) => void;
  setComputed: (result: DashboardWorkerResult) => void;
  applyComputedPreviewDelta: (updates: Record<string, PreviewDeltaEntry>) => void;
  applyComputedElapsedDelta: (updates: Record<string, ElapsedDeltaEntry>) => void;
}

export const useAppStore = create<AppStoreState>((set, get) => ({
  health: {
    connected: false,
    hc_found: true,
    version: null,
    core_name: null,
    error: null,
    hint: null,
  },
  terminals: {},
  previews: {},
  projects: [],
  worktreesByProject: {},
  templates: [],
  settings: DEFAULT_SETTINGS,
  ackTurns: {},
  ackedSnapshots: {},
  manualAckSeq: 0,
  queuedPrompts: {},
  lastAgentByWorktree: {},
  worktreeMeta: {},
  autoMissionByWorktree: {},
  worktreeOrderByProject: {},
  removingWorktreePaths: {},
  ackingAutoReviewPaths: {},
  computed: EMPTY_COMPUTED,
  computedStructureToken: {},
  teamSnapshot: null,
  autoReviewJobs: [],
  autoReviewJobsByWorktree: {},
  authoredReviews: [],
  authoredReviewsByPr: {},
  authoredReviewsByBranch: {},
  authoredReviewsLoaded: false,
  myOpenPrs: [],
  myOpenPrByProjectBranch: {},
  hydrated: false,
  seq: 0,

  applyBatch: (batch) =>
    set((state) => {
      recordApplyBatch();
      const hasTermMutations =
        batch.full_sync ||
        batch.terminals.length > 0 ||
        batch.removed_addresses.length > 0;
      let nextTerminals = state.terminals;
      if (hasTermMutations) {
        nextTerminals = batch.full_sync ? {} : { ...state.terminals };
        for (const t of batch.terminals) {
          nextTerminals[t.address] = t;
        }
        for (const addr of batch.removed_addresses) {
          delete nextTerminals[addr];
        }
      }

      const hasPreviewMutations =
        batch.full_sync ||
        batch.previews.length > 0 ||
        batch.removed_addresses.length > 0;
      let nextPreviews = state.previews;
      if (hasPreviewMutations) {
        nextPreviews = batch.full_sync ? {} : { ...state.previews };
        for (const p of batch.previews) {
          nextPreviews[p.address] = p;
        }
        for (const addr of batch.removed_addresses) {
          delete nextPreviews[addr];
        }
      }

      // Fold ackedSnapshots clearing (working transitions + removed terminals) and prune queuedPrompts
      let nextAckedSnapshots = state.ackedSnapshots;
      let ackedChanged = false;
      for (const t of batch.terminals) {
        if (t.status?.state === "working" && t.address in nextAckedSnapshots) {
          if (!ackedChanged) {
            nextAckedSnapshots = { ...nextAckedSnapshots };
            ackedChanged = true;
          }
          delete nextAckedSnapshots[t.address];
        }
      }

      let nextQueuedPrompts = state.queuedPrompts;
      let queuedChanged = false;
      let nextAckTurns = state.ackTurns;
      let ackTurnsChanged = false;
      if (batch.removed_addresses.length > 0) {
        for (const addr of batch.removed_addresses) {
          if (addr in nextAckedSnapshots) {
            if (!ackedChanged) {
              nextAckedSnapshots = { ...nextAckedSnapshots };
              ackedChanged = true;
            }
            delete nextAckedSnapshots[addr];
          }
          if (addr in nextQueuedPrompts) {
            if (!queuedChanged) {
              nextQueuedPrompts = { ...nextQueuedPrompts };
              queuedChanged = true;
            }
            delete nextQueuedPrompts[addr];
          }
          if (addr in nextAckTurns) {
            if (!ackTurnsChanged) {
              nextAckTurns = { ...nextAckTurns };
              ackTurnsChanged = true;
            }
            delete nextAckTurns[addr];
          }
          lastMissionSampleByAddr.delete(addr);
          lastMissionScanAtByAddr.delete(addr);
        }
      }
      if (batch.full_sync) {
        for (const addr of lastMissionSampleByAddr.keys()) {
          if (!(addr in nextTerminals)) {
            lastMissionSampleByAddr.delete(addr);
            lastMissionScanAtByAddr.delete(addr);
          }
        }
      }
      if (ackTurnsChanged && Object.keys(nextAckTurns).length > 300) {
        nextAckTurns = capRecordEntries(nextAckTurns, 300);
      }

      // Opportunistically detect PR# / URL / mission kind from only the delta terminals & previews
      let nextAutoMission = state.autoMissionByWorktree;
      let autoChanged = false;
      const dirtyAddrs = new Set<string>();
      for (const t of batch.terminals) dirtyAddrs.add(t.address);
      for (const p of batch.previews) dirtyAddrs.add(p.address);

      if (dirtyAddrs.size > 0) {
        const now = Date.now();
        for (const addr of dirtyAddrs) {
          const term = nextTerminals[addr];
          if (!term || term.state !== "live") continue;
          const wtRaw = term.labels["jjdr.worktree"] || term.cwd;
          if (!wtRaw) continue;
          const normWt = normalizePath(wtRaw);
          const existingMission = nextAutoMission[normWt];
          // A complete prompt-sourced mission can never be overridden by preview signals.
          if (
            existingMission &&
            existingMission.source === "prompt" &&
            existingMission.kind &&
            existingMission.prNumber !== null &&
            existingMission.prUrl
          ) {
            continue;
          }
          const lastScanAt = lastMissionScanAtByAddr.get(addr) ?? 0;
          if (
            lastScanAt > 0 &&
            now - lastScanAt < MISSION_PREVIEW_SCAN_THROTTLE_MS
          ) {
            continue;
          }
          const preview = nextPreviews[addr];
          const sample = [
            term.status?.msg ?? "",
            ...(preview?.lines.slice(-6) ?? []),
          ]
            .filter(Boolean)
            .join("\n");
          if (!sample) continue;
          if (lastMissionSampleByAddr.get(addr) === sample) {
            continue;
          }
          if (lastMissionSampleByAddr.size >= MAX_MISSION_SAMPLE_CACHE) {
            const oldest = lastMissionSampleByAddr.keys().next().value;
            if (oldest !== undefined) {
              lastMissionSampleByAddr.delete(oldest);
              lastMissionScanAtByAddr.delete(oldest);
            }
          }
          lastMissionSampleByAddr.set(addr, sample);
          lastMissionScanAtByAddr.set(addr, now);
          const signal = parseMissionFromText(sample);
          if (!signal.kind && signal.prNumber === null && !signal.prUrl) {
            continue;
          }
          const merged = mergeAutoMission(
            existingMission,
            signal,
            "preview",
            now
          );
          if (merged) {
            if (!autoChanged) {
              nextAutoMission = { ...nextAutoMission };
              autoChanged = true;
            }
            nextAutoMission[normWt] = merged;
          }
        }
      }
      if (autoChanged && Object.keys(nextAutoMission).length > 150) {
        nextAutoMission = capRecordEntries(nextAutoMission, 150);
      }

      const nextHealth = isSameHealth(state.health, batch.health)
        ? state.health
        : batch.health;

      if (
        !hasTermMutations &&
        !hasPreviewMutations &&
        !ackedChanged &&
        !queuedChanged &&
        !ackTurnsChanged &&
        !autoChanged &&
        nextHealth === state.health
      ) {
        return state;
      }

      return {
        terminals: nextTerminals,
        previews: nextPreviews,
        ackTurns: nextAckTurns,
        ackedSnapshots: nextAckedSnapshots,
        queuedPrompts: nextQueuedPrompts,
        autoMissionByWorktree: nextAutoMission,
        health: nextHealth,
        seq: batch.seq,
      };
    }),

  setHealth: (health) =>
    set((state) => (isSameHealth(state.health, health) ? state : { health })),
  setMyOpenPrs: (list) =>
    set((state) =>
      isSameMyOpenPrs(state.myOpenPrs, list)
        ? state
        : { myOpenPrs: list, myOpenPrByProjectBranch: indexMyOpenPrs(list) }
    ),
  setProjects: (projects) => set({ projects }),
  setWorktreesByProject: (worktreesByProject) => {
    const prev = get().worktreesByProject;
    const removing = get().removingWorktreePaths;
    const added: string[] = [];
    if (Object.keys(prev).length > 0) {
      for (const [pid, list] of Object.entries(worktreesByProject)) {
        const prevList = prev[pid];
        if (!prevList) continue;
        const prevSet = new Set(prevList.map((w) => normalizePath(w.path)));
        for (const w of list) {
          if (w.is_main) continue;
          const norm = normalizePath(w.path);
          if (!prevSet.has(norm) && !removing[norm]) added.push(norm);
        }
      }
    }
    set((state) => {
      const rem = state.removingWorktreePaths;
      if (Object.keys(rem).length === 0) {
        return { worktreesByProject };
      }
      const filtered: Record<string, WorktreeInfo[]> = {};
      for (const [pid, list] of Object.entries(worktreesByProject)) {
        filtered[pid] = list.filter((w) => !rem[normalizePath(w.path)]);
      }
      return { worktreesByProject: filtered };
    });
    if (added.length > 0) {
      useUiStore.getState().markWorktreesRecentlyAdded(added);
    }
  },
  setProjectWorktrees: (projectId, list) => {
    const prevList = get().worktreesByProject[projectId];
    const removing = get().removingWorktreePaths;
    const added: string[] = [];
    if (prevList) {
      const prevSet = new Set(prevList.map((w) => normalizePath(w.path)));
      for (const w of list) {
        if (w.is_main) continue;
        const norm = normalizePath(w.path);
        if (!prevSet.has(norm) && !removing[norm]) added.push(norm);
      }
    }
    set((state) => {
      const rem = state.removingWorktreePaths;
      const nextList =
        Object.keys(rem).length === 0
          ? list
          : list.filter((w) => !rem[normalizePath(w.path)]);
      return {
        worktreesByProject: { ...state.worktreesByProject, [projectId]: nextList },
      };
    });
    if (added.length > 0) {
      useUiStore.getState().markWorktreesRecentlyAdded(added);
    }
  },
  markWorktreeRemoving: (projectId, normWorktreePath) =>
    set((state) => {
      const curList = state.worktreesByProject[projectId] ?? [];
      const nextList = curList.filter(
        (w) => normalizePath(w.path) !== normWorktreePath
      );
      return {
        removingWorktreePaths: {
          ...state.removingWorktreePaths,
          [normWorktreePath]: true,
        },
        worktreesByProject: {
          ...state.worktreesByProject,
          [projectId]: nextList,
        },
      };
    }),
  markWorktreesRemovingBatch: (items) =>
    set((state) => {
      if (items.length === 0) return state;
      const nextRemoving = { ...state.removingWorktreePaths };
      const byProj = new Map<string, Set<string>>();
      for (const it of items) {
        nextRemoving[it.normWorktreePath] = true;
        let s = byProj.get(it.projectId);
        if (!s) {
          s = new Set();
          byProj.set(it.projectId, s);
        }
        s.add(it.normWorktreePath);
      }
      const nextWtByProj = { ...state.worktreesByProject };
      for (const [projId, paths] of byProj.entries()) {
        const curList = nextWtByProj[projId] ?? [];
        nextWtByProj[projId] = curList.filter(
          (w) => !paths.has(normalizePath(w.path))
        );
      }
      return {
        removingWorktreePaths: nextRemoving,
        worktreesByProject: nextWtByProj,
      };
    }),
  finishWorktreesRemovingBatch: (normPaths, updatedByProj) => {
    useUiStore.getState().clearWorktreesExiting(normPaths);
    set((state) => {
      const nextRemoving = { ...state.removingWorktreePaths };
      let nextAutoMission = state.autoMissionByWorktree;
      let nextLastAgent = state.lastAgentByWorktree;
      let nextWorktreeMeta = state.worktreeMeta;
      for (const p of normPaths) {
        delete nextRemoving[p];
        if (p in nextAutoMission) {
          if (nextAutoMission === state.autoMissionByWorktree) {
            nextAutoMission = { ...nextAutoMission };
          }
          delete nextAutoMission[p];
        }
        if (p in nextLastAgent) {
          if (nextLastAgent === state.lastAgentByWorktree) {
            nextLastAgent = { ...nextLastAgent };
          }
          delete nextLastAgent[p];
        }
        if (p in nextWorktreeMeta) {
          if (nextWorktreeMeta === state.worktreeMeta) {
            nextWorktreeMeta = { ...nextWorktreeMeta };
          }
          delete nextWorktreeMeta[p];
        }
      }
      const nextWtByProj = { ...state.worktreesByProject };
      for (const [projId, list] of Object.entries(updatedByProj)) {
        nextWtByProj[projId] = list.filter(
          (w) => !nextRemoving[normalizePath(w.path)]
        );
      }
      return {
        removingWorktreePaths: nextRemoving,
        autoMissionByWorktree: nextAutoMission,
        lastAgentByWorktree: nextLastAgent,
        worktreeMeta: nextWorktreeMeta,
        worktreesByProject: nextWtByProj,
      };
    });
  },
  finishWorktreeRemoving: (projectId, normWorktreePath, latestWorktrees) => {
    useUiStore.getState().clearWorktreesExiting([normWorktreePath]);
    set((state) => {
      const nextRemoving = omitRecordKey(state.removingWorktreePaths, normWorktreePath);
      const nextAutoMission = omitRecordKey(state.autoMissionByWorktree, normWorktreePath);
      const nextLastAgent = omitRecordKey(state.lastAgentByWorktree, normWorktreePath);
      const nextWorktreeMeta = omitRecordKey(state.worktreeMeta, normWorktreePath);

      if (!latestWorktrees) {
        return {
          removingWorktreePaths: nextRemoving,
          autoMissionByWorktree: nextAutoMission,
          lastAgentByWorktree: nextLastAgent,
          worktreeMeta: nextWorktreeMeta,
        };
      }
      const filtered = latestWorktrees.filter(
        (w) => !nextRemoving[normalizePath(w.path)]
      );
      return {
        removingWorktreePaths: nextRemoving,
        autoMissionByWorktree: nextAutoMission,
        lastAgentByWorktree: nextLastAgent,
        worktreeMeta: nextWorktreeMeta,
        worktreesByProject: {
          ...state.worktreesByProject,
          [projectId]: filtered,
        },
      };
    });
  },
  markAutoReviewAcking: (normWorktreePath) =>
    set((state) => ({
      ackingAutoReviewPaths: capRecordEntries(
        { ...state.ackingAutoReviewPaths, [normWorktreePath]: Date.now() },
        64
      ),
    })),
  clearAutoReviewAcking: (normWorktreePath) =>
    set((state) => {
      const next = omitRecordKey(state.ackingAutoReviewPaths, normWorktreePath);
      return next === state.ackingAutoReviewPaths
        ? state
        : { ackingAutoReviewPaths: next };
    }),
  removeWorktreeByPath: (projectId, normWorktreePath) =>
    set((state) => {
      const curList = state.worktreesByProject[projectId];
      const nextList = curList
        ? curList.filter((w) => normalizePath(w.path) !== normWorktreePath)
        : curList;
      return {
        ackingAutoReviewPaths: omitRecordKey(state.ackingAutoReviewPaths, normWorktreePath),
        worktreeMeta: omitRecordKey(state.worktreeMeta, normWorktreePath),
        worktreesByProject:
          curList && nextList && nextList.length !== curList.length
            ? { ...state.worktreesByProject, [projectId]: nextList }
            : state.worktreesByProject,
      };
    }),
  setTemplates: (templates) => set({ templates }),
  setTeamSnapshot: (teamSnapshot) =>
    set((state) =>
      isSameTeamSnapshot(state.teamSnapshot, teamSnapshot)
        ? state
        : { teamSnapshot }
    ),
  setAutoReviewJobs: (jobs) =>
    set((state) => {
      if (isSameAutoReviewJobs(state.autoReviewJobs, jobs)) return state;
      return {
        autoReviewJobs: jobs,
        autoReviewJobsByWorktree: indexAutoReviewJobsByWorktree(jobs),
      };
    }),
  setAuthoredReviews: (authoredReviews) =>
    set((state) => {
      if (
        state.authoredReviewsLoaded &&
        isSameAuthoredReviews(state.authoredReviews, authoredReviews)
      ) {
        return state;
      }
      const { byPr, byBranch } = indexAuthoredReviews(authoredReviews);
      return {
        authoredReviews,
        authoredReviewsByPr: byPr,
        authoredReviewsByBranch: byBranch,
        authoredReviewsLoaded: true,
      };
    }),
  upsertAuthoredReview: (item) =>
    set((state) => {
      const idx = state.authoredReviews.findIndex(
        (r) => r.request.request_id === item.request.request_id
      );
      const next =
        idx >= 0
          ? state.authoredReviews.map((r, i) => (i === idx ? item : r))
          : [item, ...state.authoredReviews];
      const { byPr, byBranch } = indexAuthoredReviews(next);
      return {
        authoredReviews: next,
        authoredReviewsByPr: byPr,
        authoredReviewsByBranch: byBranch,
      };
    }),
  setSettings: (settings) => {
    const normalized = normalizeAppSettings(settings, false);
    applyThemeToDom(normalized.theme);
    set({ settings: normalized });
  },
  setHydratedData: ({
    projects,
    settings,
    ackTurns,
    ackedSnapshots,
    queuedPrompts,
    lastAgentByWorktree,
    worktreeMeta,
    worktreeOrderByProject,
  }) => {
    const normalizedSettings = normalizeAppSettings(settings, true);
    applyThemeToDom(normalizedSettings.theme);
    set({
      projects,
      settings: normalizedSettings,
      ackTurns: capRecordEntries(ackTurns, 300),
      ackedSnapshots: capRecordEntries(ackedSnapshots ?? {}, 300),
      queuedPrompts,
      lastAgentByWorktree,
      worktreeMeta,
      worktreeOrderByProject,
      hydrated: true,
    });
  },

  syncIdleBaselineAckTurns: (terminals) =>
    set((state) => {
      let nextAckTurns: Record<string, number> | null = null;
      for (const t of terminals) {
        if (t.state !== "live" || t.turn <= 0) continue;
        const st = (t.status?.state ?? "").trim().toLowerCase();
        // Only baseline sessions that are already calmly `idle` (or null status) at startup;
        // genuine `done` / `blocked` / `error` sessions must still surface for user stamping.
        if (st !== "" && st !== "idle") continue;
        const existing = (nextAckTurns ?? state.ackTurns)[t.address] ?? 0;
        if (t.turn > existing) {
          if (!nextAckTurns) nextAckTurns = { ...state.ackTurns };
          nextAckTurns[t.address] = t.turn;
        }
      }
      if (!nextAckTurns) return state;
      return { ackTurns: capRecordEntries(nextAckTurns, 300) };
    }),

  acknowledgeTurn: (address, turn) =>
    set((state) => ({
      ackTurns: capRecordEntries(
        { ...state.ackTurns, [address]: Math.max(state.ackTurns[address] ?? 0, turn) },
        300
      ),
      manualAckSeq: state.manualAckSeq + 1,
    })),

  acknowledgeSession: (address, turn, digest) =>
    set((state) => ({
      ackTurns:
        turn > 0
          ? capRecordEntries(
              { ...state.ackTurns, [address]: Math.max(state.ackTurns[address] ?? 0, turn) },
              300
            )
          : state.ackTurns,
      ackedSnapshots: capRecordEntries(
        {
          ...state.ackedSnapshots,
          [address]: { turn, digest },
        },
        300
      ),
      manualAckSeq: state.manualAckSeq + 1,
    })),

  clearAckedSnapshot: (address) =>
    set((state) => {
      if (!(address in state.ackedSnapshots)) return state;
      const next = { ...state.ackedSnapshots };
      delete next[address];
      return { ackedSnapshots: next };
    }),

  enqueuePrompt: (address, prompt) =>
    set((state) => {
      const cur = state.queuedPrompts[address] ?? [];
      const nextList = [...cur, prompt].slice(-20);
      return {
        queuedPrompts: capRecordEntries(
          { ...state.queuedPrompts, [address]: nextList },
          200
        ),
      };
    }),

  popQueuedPrompt: (address) => {
    const cur = get().queuedPrompts[address] ?? [];
    if (cur.length === 0) return null;
    const [head, ...rest] = cur;
    set((state) => {
      const next = { ...state.queuedPrompts };
      if (rest.length === 0) delete next[address];
      else next[address] = rest;
      return { queuedPrompts: next };
    });
    return head;
  },

  removeQueuedPrompt: (address, index) =>
    set((state) => {
      const cur = state.queuedPrompts[address] ?? [];
      const nextList = cur.filter((_, i) => i !== index);
      const next = { ...state.queuedPrompts };
      if (nextList.length === 0) delete next[address];
      else next[address] = nextList;
      return { queuedPrompts: next };
    }),

  recordLastAgent: (normWorktreePath, argv) =>
    set((state) => ({
      lastAgentByWorktree: capRecordEntries(
        {
          ...state.lastAgentByWorktree,
          [normWorktreePath]: argv,
        },
        200
      ),
    })),

  recordWorktreePromptMission: (normWorktreePath, promptText) =>
    set((state) => {
      if (!normWorktreePath || !promptText.trim()) return state;
      const signal = parseMissionFromText(promptText);
      const merged = mergeAutoMission(
        state.autoMissionByWorktree[normWorktreePath],
        signal,
        "prompt"
      );
      if (!merged) return state;
      return {
        autoMissionByWorktree: capRecordEntries(
          {
            ...state.autoMissionByWorktree,
            [normWorktreePath]: merged,
          },
          150
        ),
      };
    }),

  recordTerminalPromptMission: (address, promptText) => {
    const term = get().terminals[address];
    if (!term) return;
    const wtRaw = term.labels["jjdr.worktree"] || term.cwd;
    if (!wtRaw) return;
    get().recordWorktreePromptMission(normalizePath(wtRaw), promptText);
  },

  setWorktreeMeta: (normWorktreePath, meta) =>
    set((state) => {
      const normalized = normalizeWorktreeMetaEntry(meta);
      if (!normalized) {
        if (!(normWorktreePath in state.worktreeMeta)) return state;
        const next = { ...state.worktreeMeta };
        delete next[normWorktreePath];
        return { worktreeMeta: next };
      }
      if (isSameWorktreeMetaEntry(state.worktreeMeta[normWorktreePath], normalized)) {
        return state;
      }
      const next = { ...state.worktreeMeta, [normWorktreePath]: normalized };
      return { worktreeMeta: capRecordEntries(next, 400) };
    }),

  mergeWorktreeMeta: (entries) =>
    set((state) => {
      let next = state.worktreeMeta;
      let changed = false;
      for (const [k, v] of Object.entries(entries)) {
        const normalized = normalizeWorktreeMetaEntry(v);
        if (!normalized) {
          if (k in next) {
            if (!changed) {
              next = { ...next };
              changed = true;
            }
            delete next[k];
          }
        } else {
          if (isSameWorktreeMetaEntry(next[k], normalized)) {
            continue;
          }
          if (!changed) {
            next = { ...next };
            changed = true;
          }
          next[k] = normalized;
        }
      }
      return changed ? { worktreeMeta: capRecordEntries(next, 400) } : state;
    }),

  setProjectWorktreeOrder: (projectId, orderedNormPaths) =>
    set((state) => ({
      worktreeOrderByProject: capRecordEntries(
        {
          ...state.worktreeOrderByProject,
          [projectId]: orderedNormPaths,
        },
        100
      ),
    })),

  setComputed: (computed) =>
    set((state) => {
      const reconciled = reconcileDashboardResult(state.computed, computed);
      return reconciled === state.computed
        ? state
        : { computed: reconciled, computedStructureToken: {} };
    }),

  applyComputedPreviewDelta: (updates) =>
    set((state) => {
      const next = applyPreviewDeltaToComputed(state.computed, updates);
      return next === state.computed ? state : { computed: next };
    }),

  applyComputedElapsedDelta: (updates) =>
    set((state) => {
      const next = applyElapsedDeltaToComputed(state.computed, updates);
      return next === state.computed ? state : { computed: next };
    }),
}));
