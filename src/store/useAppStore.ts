import { create } from "zustand";
import {
  DEFAULT_BG_OVERLAY_DURATION_SECS,
  normalizeBgOverlayDurationSecs,
} from "../utils/bgOverlay";
import {
  DEFAULT_ATTACH_HISTORY_LINES,
  DEFAULT_TERMINAL_SCROLLBACK_LINES,
  normalizePerformanceSettings,
} from "../utils/performanceSettings";
import type {
  AckedSessionSnapshot,
  AppSettings,
  AutoMissionInfo,
  AutoReviewJob,
  DashboardWorkerResult,
  HerdrHealth,
  ProjectConfig,
  PromptPreset,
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
  createDefaultTeamSettings,
  normalizeTeamSettings,
} from "../utils/teamSettings";
import {
  mergeAutoMission,
  normalizeMissionKind,
  normalizePrNumber,
  normalizePrUrl,
  parseMissionFromText,
} from "../utils/missionDetector";
import {
  applyThemeToDom,
  DEFAULT_RADAR_DENSITY,
  normalizeRadarDensity,
  normalizeThemeId,
  readStoredTheme,
} from "../utils/themes";
import { normalizePath } from "../workers/dashboardLogic";
import { reconcileDashboardResult } from "../utils/reconcileDashboard";

function capRecordEntries<T>(
  map: Record<string, T>,
  maxEntries: number
): Record<string, T> {
  const keys = Object.keys(map);
  if (keys.length <= maxEntries) return map;
  const keepKeys = keys.slice(-maxEntries);
  const out: Record<string, T> = {};
  for (const k of keepKeys) {
    out[k] = map[k];
  }
  return out;
}

function isSameHealth(a: HerdrHealth, b: HerdrHealth): boolean {
  return (
    a.connected === b.connected &&
    a.hc_found === b.hc_found &&
    a.version === b.version &&
    a.core_name === b.core_name &&
    a.error === b.error &&
    a.hint === b.hint
  );
}

function normalizeWorktreeMetaEntry(
  meta: WorktreeCardMeta | null | undefined
): WorktreeCardMeta | null {
  if (!meta) return null;
  const cleanedName = meta.display_name?.trim() || null;
  const cleanedNote = meta.note?.trim() || null;
  const cleanedKind = normalizeMissionKind(meta.mission_kind);
  const cleanedPr = normalizePrNumber(meta.pr_number);
  const cleanedUrl = normalizePrUrl(meta.pr_url);
  if (!cleanedName && !cleanedNote && !cleanedKind && cleanedPr === null && !cleanedUrl) {
    return null;
  }
  return {
    display_name: cleanedName,
    note: cleanedNote,
    mission_kind: cleanedKind,
    pr_number: cleanedPr,
    pr_url: cleanedUrl,
  };
}

function indexAuthoredReviews(list: ReviewRequestWithAssignments[]): {
  byPr: Record<number, ReviewRequestWithAssignments[]>;
  byBranch: Record<string, ReviewRequestWithAssignments[]>;
} {
  const byPr: Record<number, ReviewRequestWithAssignments[]> = {};
  const byBranch: Record<string, ReviewRequestWithAssignments[]> = {};
  for (const item of list) {
    const pr = item.request.pr_number;
    if (typeof pr === "number" && Number.isFinite(pr)) {
      (byPr[pr] ??= []).push(item);
    }
    const branch = item.request.head_branch;
    if (branch) {
      (byBranch[branch] ??= []).push(item);
    }
  }
  return { byPr, byBranch };
}

const INITIAL_THEME = readStoredTheme();
applyThemeToDom(INITIAL_THEME);

export const DEFAULT_PROMPT_PRESETS: PromptPreset[] = [
  {
    id: "test",
    label: "Run Tests",
    prompt: "Run the test suite and fix any failures.",
  },
  {
    id: "review",
    label: "Self Review",
    prompt: "Review your diff carefully for edge cases, bugs, and performance regressions.",
  },
  {
    id: "lint",
    label: "Fix Lint",
    prompt: "Run lint and typecheck, and fix all warnings or errors.",
  },
  {
    id: "commit",
    label: "Prepare Commit",
    prompt: "Summarize all changes concisely and propose a clean commit message.",
  },
];

function normalizePromptPresets(presets?: PromptPreset[] | null): PromptPreset[] {
  if (!Array.isArray(presets)) return DEFAULT_PROMPT_PRESETS;
  return presets
    .filter((p): p is PromptPreset => Boolean(p && typeof p.id === "string"))
    .map((p) => ({
      id: p.id,
      label: typeof p.label === "string" ? p.label : "",
      prompt: typeof p.prompt === "string" ? p.prompt : "",
    }));
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: INITIAL_THEME,
  radar_density: DEFAULT_RADAR_DENSITY,
  root_card_mode: "header_chip",
  stuck_minutes: 5,
  notify_on_blocked: false,
  notify_on_done: false,
  show_merge_overlap: true,
  bg_overlay_enabled: false,
  bg_overlay_position: "top_center",
  bg_overlay_duration_secs: DEFAULT_BG_OVERLAY_DURATION_SECS,
  prompt_presets: DEFAULT_PROMPT_PRESETS,
  skipped_update_version: null,
  terminal_scrollback_lines: DEFAULT_TERMINAL_SCROLLBACK_LINES,
  terminal_attach_history_lines: DEFAULT_ATTACH_HISTORY_LINES,
  bg_power_save_enabled: true,
  low_power_animations: false,
  team: createDefaultTeamSettings(),
};

const EMPTY_COMPUTED: DashboardWorkerResult = {
  allSessions: [],
  sessions: [],
  byBucket: { needs_you: [], ready: [], running: [], idle: [] },
  matrixLanes: [],
  unassignedSessions: [],
  counts: { needsYou: 0, ready: 0, running: 0, idle: 0, total: 0 },
  globalCounts: { needsYou: 0, ready: 0, running: 0, idle: 0, total: 0 },
  groups: ["All"],
};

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
  queuedPrompts: Record<string, string[]>;
  lastAgentByWorktree: Record<string, string[]>;
  worktreeMeta: Record<string, WorktreeCardMeta>;
  autoMissionByWorktree: Record<string, AutoMissionInfo>;
  worktreeOrderByProject: Record<string, string[]>;
  removingWorktreePaths: Record<string, true>;
  computed: DashboardWorkerResult;
  teamSnapshot: TeamStatusSnapshot | null;
  autoReviewJobs: AutoReviewJob[];
  autoReviewJobsByWorktree: Record<string, AutoReviewJob>;
  authoredReviews: ReviewRequestWithAssignments[];
  authoredReviewsByPr: Record<number, ReviewRequestWithAssignments[]>;
  authoredReviewsByBranch: Record<string, ReviewRequestWithAssignments[]>;
  hydrated: boolean;
  seq: number;

  applyBatch: (batch: StateBatchPayload) => void;
  setHealth: (health: HerdrHealth) => void;
  setTeamSnapshot: (snapshot: TeamStatusSnapshot | null) => void;
  setAutoReviewJobs: (jobs: AutoReviewJob[]) => void;
  setAuthoredReviews: (list: ReviewRequestWithAssignments[]) => void;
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
  queuedPrompts: {},
  lastAgentByWorktree: {},
  worktreeMeta: {},
  autoMissionByWorktree: {},
  worktreeOrderByProject: {},
  removingWorktreePaths: {},
  computed: EMPTY_COMPUTED,
  teamSnapshot: null,
  autoReviewJobs: [],
  autoReviewJobsByWorktree: {},
  authoredReviews: [],
  authoredReviewsByPr: {},
  authoredReviewsByBranch: {},
  hydrated: false,
  seq: 0,

  applyBatch: (batch) =>
    set((state) => {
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
        }
      }
      if (Object.keys(nextAckTurns).length > 300) {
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
          const preview = nextPreviews[addr];
          const sample = [
            term.status?.msg ?? "",
            ...(preview?.lines.slice(-6) ?? []),
          ]
            .filter(Boolean)
            .join("\n");
          if (!sample) continue;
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
  setProjects: (projects) => set({ projects }),
  setWorktreesByProject: (worktreesByProject) =>
    set((state) => {
      const removing = state.removingWorktreePaths;
      if (Object.keys(removing).length === 0) {
        return { worktreesByProject };
      }
      const filtered: Record<string, WorktreeInfo[]> = {};
      for (const [pid, list] of Object.entries(worktreesByProject)) {
        filtered[pid] = list.filter((w) => !removing[normalizePath(w.path)]);
      }
      return { worktreesByProject: filtered };
    }),
  setProjectWorktrees: (projectId, list) =>
    set((state) => {
      const removing = state.removingWorktreePaths;
      const nextList =
        Object.keys(removing).length === 0
          ? list
          : list.filter((w) => !removing[normalizePath(w.path)]);
      return {
        worktreesByProject: { ...state.worktreesByProject, [projectId]: nextList },
      };
    }),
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
  finishWorktreesRemovingBatch: (normPaths, updatedByProj) =>
    set((state) => {
      const nextRemoving = { ...state.removingWorktreePaths };
      for (const p of normPaths) {
        delete nextRemoving[p];
      }
      const nextWtByProj = { ...state.worktreesByProject };
      for (const [projId, list] of Object.entries(updatedByProj)) {
        nextWtByProj[projId] = list.filter(
          (w) => !nextRemoving[normalizePath(w.path)]
        );
      }
      return {
        removingWorktreePaths: nextRemoving,
        worktreesByProject: nextWtByProj,
      };
    }),
  finishWorktreeRemoving: (projectId, normWorktreePath, latestWorktrees) =>
    set((state) => {
      const nextRemoving = { ...state.removingWorktreePaths };
      delete nextRemoving[normWorktreePath];

      let nextAutoMission = state.autoMissionByWorktree;
      if (normWorktreePath in state.autoMissionByWorktree) {
        nextAutoMission = { ...state.autoMissionByWorktree };
        delete nextAutoMission[normWorktreePath];
      }

      let nextLastAgent = state.lastAgentByWorktree;
      if (normWorktreePath in state.lastAgentByWorktree) {
        nextLastAgent = { ...state.lastAgentByWorktree };
        delete nextLastAgent[normWorktreePath];
      }

      if (!latestWorktrees) {
        return {
          removingWorktreePaths: nextRemoving,
          autoMissionByWorktree: nextAutoMission,
          lastAgentByWorktree: nextLastAgent,
        };
      }
      const filtered = latestWorktrees.filter(
        (w) => !nextRemoving[normalizePath(w.path)]
      );
      return {
        removingWorktreePaths: nextRemoving,
        autoMissionByWorktree: nextAutoMission,
        lastAgentByWorktree: nextLastAgent,
        worktreesByProject: {
          ...state.worktreesByProject,
          [projectId]: filtered,
        },
      };
    }),
  setTemplates: (templates) => set({ templates }),
  setTeamSnapshot: (teamSnapshot) => set({ teamSnapshot }),
  setAutoReviewJobs: (jobs) => {
    const byWt: Record<string, AutoReviewJob> = {};
    for (const j of jobs) {
      if (j.worktree_path) {
        byWt[normalizePath(j.worktree_path)] = j;
      }
    }
    set({ autoReviewJobs: jobs, autoReviewJobsByWorktree: byWt });
  },
  setAuthoredReviews: (authoredReviews) => {
    const { byPr, byBranch } = indexAuthoredReviews(authoredReviews);
    set({
      authoredReviews,
      authoredReviewsByPr: byPr,
      authoredReviewsByBranch: byBranch,
    });
  },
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
    const normalized: AppSettings = {
      ...settings,
      theme: normalizeThemeId(settings.theme),
      radar_density: normalizeRadarDensity(settings.radar_density),
      root_card_mode:
        settings.root_card_mode === "card" ||
        settings.root_card_mode === "hidden" ||
        settings.root_card_mode === "header_chip"
          ? settings.root_card_mode
          : "header_chip",
      bg_overlay_enabled: settings.bg_overlay_enabled ?? false,
      bg_overlay_position:
        settings.bg_overlay_position === "bottom_center" ||
        settings.bg_overlay_position === "bottom_right" ||
        settings.bg_overlay_position === "top_center"
          ? settings.bg_overlay_position
          : "top_center",
      bg_overlay_duration_secs: normalizeBgOverlayDurationSecs(
        settings.bg_overlay_duration_secs
      ),
      prompt_presets: normalizePromptPresets(settings.prompt_presets),
      ...normalizePerformanceSettings(settings),
      team: normalizeTeamSettings(settings.team),
    };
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
    const normalizedSettings: AppSettings = {
      ...DEFAULT_SETTINGS,
      ...settings,
      theme: normalizeThemeId(settings?.theme),
      radar_density: normalizeRadarDensity(settings?.radar_density),
      root_card_mode:
        settings?.root_card_mode === "card" ||
        settings?.root_card_mode === "hidden" ||
        settings?.root_card_mode === "header_chip"
          ? settings.root_card_mode
          : "header_chip",
      bg_overlay_enabled: settings?.bg_overlay_enabled ?? false,
      bg_overlay_position:
        settings?.bg_overlay_position === "bottom_center" ||
        settings?.bg_overlay_position === "bottom_right" ||
        settings?.bg_overlay_position === "top_center"
          ? settings.bg_overlay_position
          : "top_center",
      bg_overlay_duration_secs: normalizeBgOverlayDurationSecs(
        settings?.bg_overlay_duration_secs
      ),
      prompt_presets: normalizePromptPresets(settings?.prompt_presets),
      ...normalizePerformanceSettings(settings),
      team: normalizeTeamSettings(settings?.team),
    };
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
      return {
        queuedPrompts: { ...state.queuedPrompts, [address]: [...cur, prompt] },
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
      const next = { ...state.worktreeMeta };
      const normalized = normalizeWorktreeMetaEntry(meta);
      if (!normalized) {
        delete next[normWorktreePath];
      } else {
        next[normWorktreePath] = normalized;
      }
      return { worktreeMeta: next };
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
          if (!changed) {
            next = { ...next };
            changed = true;
          }
          next[k] = normalized;
        }
      }
      return changed ? { worktreeMeta: next } : state;
    }),

  setProjectWorktreeOrder: (projectId, orderedNormPaths) =>
    set((state) => ({
      worktreeOrderByProject: {
        ...state.worktreeOrderByProject,
        [projectId]: orderedNormPaths,
      },
    })),

  setComputed: (computed) =>
    set((state) => ({
      computed: reconcileDashboardResult(state.computed, computed),
    })),
}));
