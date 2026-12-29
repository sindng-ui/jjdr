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
  AppSettings,
  AutoReviewJob,
  DashboardWorkerResult,
  EnrichedSession,
  HerdrHealth,
  MatrixProjectLane,
  MatrixWorktreeCell,
  MyAuthoredOpenPr,
  PromptPreset,
  ReviewRequestWithAssignments,
  TeamStatusSnapshot,
  WorktreeCardMeta,
} from "../types/domain";
import type {
  ElapsedDeltaEntry,
  PreviewDeltaEntry,
} from "../workers/dashboardIncremental";
import {
  createDefaultTeamSettings,
  normalizeTeamSettings,
} from "../utils/teamSettings";
import {
  normalizeMissionKind,
  normalizePrNumber,
  normalizePrUrl,
} from "../utils/missionDetector";
import {
  normalizeThemeId,
  readStoredTheme,
  applyThemeToDom,
  DEFAULT_RADAR_DENSITY,
  normalizeRadarDensity,
} from "../utils/themes";
import { normalizeShellFavorites } from "../utils/shellFavorites";
import { normalizeUpdateChannel } from "../utils/updatePolicy";
import { normalizeCodexYoloMode } from "../utils/agents";
import { normalizePath } from "../workers/dashboardLogic";

export function capRecordEntries<T>(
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

export function isSameTeamSnapshot(
  a: TeamStatusSnapshot | null,
  b: TeamStatusSnapshot | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.enabled === b.enabled &&
    a.state === b.state &&
    a.github_id === b.github_id &&
    a.watched_repos.length === b.watched_repos.length &&
    a.watched_repos.every((r, i) => r === b.watched_repos[i]) &&
    a.poll_interval_secs === b.poll_interval_secs &&
    a.etag_hit_count === b.etag_hit_count &&
    a.total_poll_requests === b.total_poll_requests &&
    a.rate_limit_remaining === b.rate_limit_remaining &&
    a.last_poll_ms === b.last_poll_ms &&
    a.last_error === b.last_error
  );
}

export function indexAutoReviewJobsByWorktree(
  jobs: readonly AutoReviewJob[]
): Record<string, AutoReviewJob> {
  const byWt: Record<string, AutoReviewJob> = {};
  const put = (rawPath: string | null | undefined, j: AutoReviewJob) => {
    if (!rawPath) return;
    const key = normalizePath(rawPath);
    const prev = byWt[key];
    if (!prev) {
      byWt[key] = j;
      return;
    }
    const prevAcked = prev.phase === "acked";
    const curAcked = j.phase === "acked";
    if (prevAcked && !curAcked) {
      byWt[key] = j;
    } else if (prevAcked === curAcked && j.updated_ms >= prev.updated_ms) {
      byWt[key] = j;
    }
  };
  for (const j of jobs) {
    put(j.worktree_path, j);
    if (!j.worktree_path && j.cleanup_worktree_path) {
      put(j.cleanup_worktree_path, j);
    }
  }
  return byWt;
}

export function isSameAutoReviewJobs(
  a: AutoReviewJob[],
  b: AutoReviewJob[]
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.request_id !== y.request_id ||
      x.phase !== y.phase ||
      x.updated_ms !== y.updated_ms ||
      x.worktree_path !== y.worktree_path ||
      x.terminal_address !== y.terminal_address ||
      x.report_path !== y.report_path ||
      x.last_error !== y.last_error ||
      x.resume_attempts !== y.resume_attempts ||
      x.completion_evidence !== y.completion_evidence ||
      x.fallback_used !== y.fallback_used ||
      x.requested_tier !== y.requested_tier ||
      x.cleanup_stage !== y.cleanup_stage ||
      x.cleanup_worktree_path !== y.cleanup_worktree_path ||
      x.retry_count !== y.retry_count ||
      x.next_retry_ms !== y.next_retry_ms ||
      (x.ready_for_ack_since_ms ?? null) !== (y.ready_for_ack_since_ms ?? null) ||
      (x.review_verified ?? null) !== (y.review_verified ?? null)
    ) {
      return false;
    }
  }
  return true;
}

export function isSameAuthoredReviews(
  a: ReviewRequestWithAssignments[],
  b: ReviewRequestWithAssignments[]
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.request.request_id !== y.request.request_id ||
      x.request.pr_number !== y.request.pr_number ||
      x.request.head_sha !== y.request.head_sha ||
      x.request.updated_ms !== y.request.updated_ms ||
      x.request.requested_at_ms !== y.request.requested_at_ms ||
      Boolean(x.request.has_unrequested_new_commit) !==
        Boolean(y.request.has_unrequested_new_commit) ||
      x.assignments.length !== y.assignments.length
    ) {
      return false;
    }
    for (let j = 0; j < x.assignments.length; j++) {
      const xa = x.assignments[j];
      const ya = y.assignments[j];
      if (
        xa.reviewer_id !== ya.reviewer_id ||
        xa.status !== ya.status ||
        xa.requested_tier !== ya.requested_tier ||
        xa.updated_ms !== ya.updated_ms ||
        xa.requested_at_ms !== ya.requested_at_ms ||
        xa.detail !== ya.detail
      ) {
        return false;
      }
    }
  }
  return true;
}

export function isSameHealth(a: HerdrHealth, b: HerdrHealth): boolean {
  return (
    a.connected === b.connected &&
    a.hc_found === b.hc_found &&
    a.version === b.version &&
    a.core_name === b.core_name &&
    a.error === b.error &&
    a.hint === b.hint
  );
}

export function isSameWorktreeMetaEntry(
  a: WorktreeCardMeta | null | undefined,
  b: WorktreeCardMeta | null | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    (a.display_name ?? null) === (b.display_name ?? null) &&
    (a.note ?? null) === (b.note ?? null) &&
    (a.mission_kind ?? null) === (b.mission_kind ?? null) &&
    (a.pr_number ?? null) === (b.pr_number ?? null) &&
    (a.pr_url ?? null) === (b.pr_url ?? null) &&
    (a.pr_badge_hidden ?? null) === (b.pr_badge_hidden ?? null)
  );
}

export function normalizeWorktreeMetaEntry(
  meta: WorktreeCardMeta | null | undefined
): WorktreeCardMeta | null {
  if (!meta) return null;
  const cleanedName = meta.display_name?.trim() || null;
  const cleanedNote = meta.note?.trim() || null;
  const cleanedKind = normalizeMissionKind(meta.mission_kind);
  const cleanedPr = normalizePrNumber(meta.pr_number);
  const cleanedUrl = normalizePrUrl(meta.pr_url);
  const cleanedHidden = cleanedPr === null && meta.pr_badge_hidden === true ? true : null;
  if (
    !cleanedName &&
    !cleanedNote &&
    !cleanedKind &&
    cleanedPr === null &&
    !cleanedUrl &&
    !cleanedHidden
  ) {
    return null;
  }
  return {
    display_name: cleanedName,
    note: cleanedNote,
    mission_kind: cleanedKind,
    pr_number: cleanedPr,
    pr_url: cleanedUrl,
    ...(cleanedHidden ? { pr_badge_hidden: true } : {}),
  };
}

export function indexAuthoredReviews(list: ReviewRequestWithAssignments[]): {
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

export function indexMyOpenPrs(
  list: MyAuthoredOpenPr[]
): Record<string, MyAuthoredOpenPr> {
  const map: Record<string, MyAuthoredOpenPr> = {};
  for (const item of list) {
    if (!item.head_branch) continue;
    for (const pid of item.project_ids) {
      const key = `${pid}::${item.head_branch}`;
      const prev = map[key];
      if (!prev || item.updated_ms > prev.updated_ms) {
        map[key] = item;
      }
    }
  }
  return map;
}

export function isSameMyOpenPrs(
  a: MyAuthoredOpenPr[],
  b: MyAuthoredOpenPr[]
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.repo_url !== y.repo_url ||
      x.pr_number !== y.pr_number ||
      x.head_branch !== y.head_branch ||
      x.updated_ms !== y.updated_ms ||
      x.project_ids.length !== y.project_ids.length
    ) {
      return false;
    }
  }
  return true;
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

export function normalizePromptPresets(presets?: PromptPreset[] | null): PromptPreset[] {
  if (!Array.isArray(presets)) return DEFAULT_PROMPT_PRESETS;
  return presets
    .filter((p): p is PromptPreset => Boolean(p && typeof p.id === "string"))
    .map((p) => ({
      id: p.id,
      label: typeof p.label === "string" ? p.label : "",
      prompt: typeof p.prompt === "string" ? p.prompt : "",
    }));
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: INITIAL_THEME,
  app_mode: "full",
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
  update_channel: "stable",
  codex_yolo_mode: "bypass",
  terminal_scrollback_lines: DEFAULT_TERMINAL_SCROLLBACK_LINES,
  terminal_attach_history_lines: DEFAULT_ATTACH_HISTORY_LINES,
  bg_power_save_enabled: true,
  low_power_animations: false,
  shell_favorites: [],
  worktree_root_dir: null,
  worktree_root_apply_to_auto_review: true,
  hdd_low_io_mode: true,
  team: createDefaultTeamSettings(),
};

export const EMPTY_COMPUTED: DashboardWorkerResult = {
  allSessions: [],
  sessions: [],
  byBucket: { needs_you: [], ready: [], running: [], idle: [] },
  globalRunning: [],
  matrixLanes: [],
  unassignedSessions: [],
  counts: { needsYou: 0, ready: 0, running: 0, idle: 0, total: 0 },
  globalCounts: { needsYou: 0, ready: 0, running: 0, idle: 0, total: 0 },
  groups: ["All"],
};

export function normalizeAppSettings(
  settings: AppSettings,
  mergeDefaults = false
): AppSettings {
  return {
    ...(mergeDefaults ? DEFAULT_SETTINGS : {}),
    ...settings,
    app_mode: settings?.app_mode === "review_only" ? "review_only" : "full",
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
    update_channel: normalizeUpdateChannel(settings?.update_channel),
    codex_yolo_mode: normalizeCodexYoloMode(settings?.codex_yolo_mode),
    shell_favorites: normalizeShellFavorites(settings?.shell_favorites),
    worktree_root_dir: settings?.worktree_root_dir?.trim() || null,
    worktree_root_apply_to_auto_review:
      settings?.worktree_root_apply_to_auto_review ?? true,
    hdd_low_io_mode: settings?.hdd_low_io_mode ?? true,
    ...normalizePerformanceSettings(settings),
    team: normalizeTeamSettings(settings?.team),
  };
}

/**
 * Applies compact Worker `preview_delta` updates directly to the existing `DashboardWorkerResult`
 * in O(changed sessions) while preserving 100% object/array reference identity for all unchanged
 * lanes, cells, buckets, and cards.
 */
export function applyPreviewDeltaToComputed(
  prev: DashboardWorkerResult,
  updates: Record<string, PreviewDeltaEntry>
): DashboardWorkerResult {
  const dirtyKeys = Object.keys(updates);
  if (dirtyKeys.length === 0) return prev;

  const updatedByAddr = new Map<string, EnrichedSession>();
  for (const s of prev.allSessions) {
    const delta = updates[s.address];
    if (!delta) continue;
    const sameLines =
      s.previewLines.length === delta.previewLines.length &&
      s.previewLines.every((line, idx) => line === delta.previewLines[idx]);
    const nextStage =
      delta.liveDigestStage !== undefined
        ? delta.liveDigestStage
        : s.liveDigestStage;
    const sameStage = (s.liveDigestStage ?? null) === (nextStage ?? null);
    if (sameLines && s.liveDigest === delta.liveDigest && sameStage) {
      continue;
    }
    updatedByAddr.set(s.address, {
      ...s,
      previewLines: delta.previewLines,
      liveDigest: delta.liveDigest,
      liveDigestStage: nextStage,
    });
  }

  if (updatedByAddr.size === 0) return prev;

  const mapSession = (s: EnrichedSession): EnrichedSession => {
    const patched = updatedByAddr.get(s.address);
    if (!patched) return s;
    return s.worktreeSessionCount !== undefined
      ? { ...patched, worktreeSessionCount: s.worktreeSessionCount }
      : patched;
  };

  const mapList = (list: EnrichedSession[]): EnrichedSession[] => {
    let changed = false;
    const next = list.map((s) => {
      const m = mapSession(s);
      if (m !== s) changed = true;
      return m;
    });
    return changed ? next : list;
  };

  const allSessions = mapList(prev.allSessions);
  const sessions = mapList(prev.sessions);
  const unassignedSessions = mapList(prev.unassignedSessions);
  const globalRunning = mapList(prev.globalRunning);

  const byBucket = {
    needs_you: mapList(prev.byBucket.needs_you),
    ready: mapList(prev.byBucket.ready),
    running: mapList(prev.byBucket.running),
    idle: mapList(prev.byBucket.idle),
  };
  const sameByBucket =
    byBucket.needs_you === prev.byBucket.needs_you &&
    byBucket.ready === prev.byBucket.ready &&
    byBucket.running === prev.byBucket.running &&
    byBucket.idle === prev.byBucket.idle;

  let lanesChanged = false;
  const matrixLanes: MatrixProjectLane[] = prev.matrixLanes.map((lane) => {
    let cellsChanged = false;
    const nextCells: MatrixWorktreeCell[] = lane.cells.map((cell) => {
      const nextSessions = mapList(cell.sessions);
      if (nextSessions === cell.sessions) return cell;
      cellsChanged = true;
      return { ...cell, sessions: nextSessions };
    });
    if (!cellsChanged) return lane;
    lanesChanged = true;
    return { ...lane, cells: nextCells };
  });

  if (
    allSessions === prev.allSessions &&
    sessions === prev.sessions &&
    sameByBucket &&
    globalRunning === prev.globalRunning &&
    !lanesChanged &&
    unassignedSessions === prev.unassignedSessions
  ) {
    return prev;
  }

  return {
    allSessions,
    sessions,
    byBucket: sameByBucket ? prev.byBucket : byBucket,
    globalRunning,
    matrixLanes: lanesChanged ? matrixLanes : prev.matrixLanes,
    unassignedSessions,
    counts: prev.counts,
    globalCounts: prev.globalCounts,
    groups: prev.groups,
  };
}

/**
 * Applies a compact `elapsed_delta` patch from the 30s tick timer onto `prev`,
 * mutating only sessions whose visible `formatElapsed` or `isStuck` changed.
 */
export function applyElapsedDeltaToComputed(
  prev: DashboardWorkerResult,
  updates: Record<string, ElapsedDeltaEntry>
): DashboardWorkerResult {
  const keys = Object.keys(updates);
  if (keys.length === 0) return prev;

  const patchedByAddr = new Map<string, EnrichedSession>();
  const mapSession = (s: EnrichedSession): EnrichedSession => {
    const u = updates[s.address];
    if (!u) return s;
    const cached = patchedByAddr.get(s.address);
    if (cached) return cached;
    if (
      s.elapsedMs === u.elapsedMs &&
      s.isStuck === u.isStuck &&
      s.stuckMinutes === u.stuckMinutes
    ) {
      return s;
    }
    const next: EnrichedSession = {
      ...s,
      elapsedMs: u.elapsedMs,
      isStuck: u.isStuck,
      stuckMinutes: u.stuckMinutes,
    };
    patchedByAddr.set(s.address, next);
    return next;
  };

  const mapList = (list: EnrichedSession[]): EnrichedSession[] => {
    let changed = false;
    const out = list.map((s) => {
      const next = mapSession(s);
      if (next !== s) changed = true;
      return next;
    });
    return changed ? out : list;
  };

  const allSessions = mapList(prev.allSessions);
  const sessions = mapList(prev.sessions);
  const byBucket = {
    needs_you: mapList(prev.byBucket.needs_you),
    ready: mapList(prev.byBucket.ready),
    running: mapList(prev.byBucket.running),
    idle: mapList(prev.byBucket.idle),
  };
  const sameByBucket =
    byBucket.needs_you === prev.byBucket.needs_you &&
    byBucket.ready === prev.byBucket.ready &&
    byBucket.running === prev.byBucket.running &&
    byBucket.idle === prev.byBucket.idle;
  const globalRunning = mapList(prev.globalRunning);
  const unassignedSessions = mapList(prev.unassignedSessions);

  let lanesChanged = false;
  const matrixLanes: MatrixProjectLane[] = prev.matrixLanes.map((lane) => {
    let cellsChanged = false;
    const nextCells: MatrixWorktreeCell[] = lane.cells.map((cell) => {
      const nextSessions = mapList(cell.sessions);
      if (nextSessions === cell.sessions) return cell;
      cellsChanged = true;
      return { ...cell, sessions: nextSessions };
    });
    if (!cellsChanged) return lane;
    lanesChanged = true;
    return { ...lane, cells: nextCells };
  });

  if (
    allSessions === prev.allSessions &&
    sessions === prev.sessions &&
    sameByBucket &&
    globalRunning === prev.globalRunning &&
    !lanesChanged &&
    unassignedSessions === prev.unassignedSessions
  ) {
    return prev;
  }

  return {
    allSessions,
    sessions,
    byBucket: sameByBucket ? prev.byBucket : byBucket,
    globalRunning,
    matrixLanes: lanesChanged ? matrixLanes : prev.matrixLanes,
    unassignedSessions,
    counts: prev.counts,
    globalCounts: prev.globalCounts,
    groups: prev.groups,
  };
}

export function omitRecordKey<T>(
  record: Record<string, T>,
  key: string
): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}
