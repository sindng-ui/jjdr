import type { WorktreeInfo } from "../types/domain";
import { normalizePath } from "../workers/dashboardLogic";

export const DEFAULT_PERIODIC_WORKTREE_POLL_MS = 45_000;
export const SLOW_SCAN_THRESHOLD_MS = 4_000;
export const VERY_SLOW_SCAN_THRESHOLD_MS = 10_000;
export const MAX_POST_SCAN_COOLDOWN_MS = 60_000;

/**
 * Filters out recently-removed ephemeral worktrees while pruning expired entries
 * from the 5s protection map in place.
 */
export function filterRecentlyRemovedWorktreesMap<T extends { path: string }>(
  map: Record<string, T[]>,
  removedMap: Map<string, number>,
  nowMs = Date.now()
): Record<string, T[]> {
  if (removedMap.size === 0) return map;
  for (const [k, exp] of removedMap.entries()) {
    if (exp <= nowMs) removedMap.delete(k);
  }
  if (removedMap.size === 0) return map;
  const filtered: Record<string, T[]> = {};
  for (const [pid, list] of Object.entries(map)) {
    filtered[pid] = list.filter((wt) => !removedMap.has(normalizePath(wt.path)));
  }
  return filtered;
}

/**
 * Computes a duration-aware cooldown after a worktree scan finishes so a slow
 * PC under heavy compiler/AV I/O never enters a zero-cooldown back-to-back
 * `git.exe` storm when events arrive mid-scan.
 */
export function computePostScanCooldownMs(
  durationMs: number,
  baseCooldownMs: number
): number {
  const safeDuration = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
  const scaled = Math.round(safeDuration * 2);
  return Math.max(baseCooldownMs, Math.min(scaled, MAX_POST_SCAN_COOLDOWN_MS));
}

/**
 * Adapts the periodic Git worktree poll interval based on the most recent scan
 * duration: 45s normal, 90s under slow I/O (>= 4s), 120s under severe load (>= 10s).
 */
export function computeNextPeriodicWorktreePollMs(lastDurationMs: number): number {
  const safeDuration = Number.isFinite(lastDurationMs)
    ? Math.max(0, lastDurationMs)
    : 0;
  if (safeDuration >= VERY_SLOW_SCAN_THRESHOLD_MS) {
    return 120_000;
  }
  if (safeDuration >= SLOW_SCAN_THRESHOLD_MS) {
    return 90_000;
  }
  return DEFAULT_PERIODIC_WORKTREE_POLL_MS;
}

/**
 * Lightweight O(N) structural signature for `worktreesByProject`, replacing
 * main-thread `JSON.stringify(map)` spikes during periodic worktree syncs.
 */
export function computeWorktreesMapSignature(
  map: Record<string, WorktreeInfo[]>
): string {
  const projectIds = Object.keys(map);
  if (projectIds.length === 0) return "";
  projectIds.sort();

  const parts: string[] = [];
  for (let i = 0; i < projectIds.length; i++) {
    const pid = projectIds[i];
    const list = map[pid];
    parts.push(`#${pid}:${list ? list.length : 0}`);
    if (!list) continue;
    for (let j = 0; j < list.length; j++) {
      const w = list[j];
      parts.push(
        `${w.path}|${w.head}|${w.branch}|${w.is_main ? 1 : 0}${w.is_bare ? 1 : 0}${w.is_detached ? 1 : 0}${w.is_merged ? 1 : 0}|${w.dirty_count}|${w.added_lines}|${w.deleted_lines}|${w.rebase_branch ?? ""}|${w.changed_files.length}:${w.changed_files.join(",")}|${w.overlap_files.length}:${w.overlap_files.join(",")}`
      );
    }
  }
  return parts.join("\n");
}
