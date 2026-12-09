import type { EnrichedSession } from "../types/domain";
import { cardKeyForSession } from "./worktreeSessions";

export type ZenCardStyle = "holo_stamp" | "desk_stamp";

const STYLE_STORAGE_KEY = "jjdr.zen_card_style";
const CLEARED_STORAGE_KEY = "jjdr.zen_cleared_today";

export function readStoredZenStyle(): ZenCardStyle {
  try {
    const raw = window.localStorage.getItem(STYLE_STORAGE_KEY);
    if (raw === "desk_stamp" || raw === "gacha_dial") return "desk_stamp";
    if (raw === "holo_stamp") return raw;
  } catch {
    // ignore storage errors
  }
  return "holo_stamp";
}

export function writeStoredZenStyle(style: ZenCardStyle) {
  try {
    window.localStorage.setItem(STYLE_STORAGE_KEY, style);
  } catch {
    // ignore storage errors
  }
}

function getLocalDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function readTodayClearedCount(now = new Date()): number {
  try {
    const raw = window.localStorage.getItem(CLEARED_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { date?: string; count?: number };
    if (parsed.date === getLocalDateKey(now) && typeof parsed.count === "number") {
      return Math.max(0, Math.floor(parsed.count));
    }
  } catch {
    // ignore
  }
  return 0;
}

export function incrementTodayClearedCount(now = new Date()): number {
  const next = readTodayClearedCount(now) + 1;
  try {
    window.localStorage.setItem(
      CLEARED_STORAGE_KEY,
      JSON.stringify({ date: getLocalDateKey(now), count: next })
    );
  } catch {
    // ignore
  }
  return next;
}

export interface ZenSelectionResult {
  /** Top actionable card currently in focus (null when All Clear) */
  activeCard: EnrichedSession | null;
  /** Number of other actionable cards waiting underneath (for subtle deck depth only) */
  remainingCount: number;
  /** True when the previously locked card was just resolved (left actionable buckets) */
  lockedCardResolved: boolean;
}

/**
 * Pure Z-axis Top-of-Stack selector for Zen (놈팽이) Mode:
 * - Actionable pool is strictly `needs_you` followed by `ready` (already worktree-deduplicated).
 * - Sticky Lock: if `lockedCardKey` is still actionable and not newly skipped, keep it locked on top
 *   so background status changes from other cards NEVER interrupt the user mid-task.
 * - Skipped keys are rotated to the back of the stack (if all actionable cards were skipped, wraps cleanly).
 */
export function selectZenTopCard(
  needsYou: EnrichedSession[],
  ready: EnrichedSession[],
  lockedCardKey: string | null,
  skippedKeys: string[]
): ZenSelectionResult {
  const pool: EnrichedSession[] = [...needsYou, ...ready];
  if (pool.length === 0) {
    return {
      activeCard: null,
      remainingCount: 0,
      lockedCardResolved: Boolean(lockedCardKey),
    };
  }

  const byKey = new Map<string, EnrichedSession>();
  for (const item of pool) {
    const k = cardKeyForSession(item);
    if (!byKey.has(k)) {
      byKey.set(k, item);
    }
  }

  // 1. Sticky Lock: keep showing the locked card while it remains actionable
  if (lockedCardKey && byKey.has(lockedCardKey)) {
    return {
      activeCard: byKey.get(lockedCardKey)!,
      remainingCount: Math.max(0, byKey.size - 1),
      lockedCardResolved: false,
    };
  }

  const lockedCardResolved = Boolean(lockedCardKey && !byKey.has(lockedCardKey));

  // 2. Prefer non-skipped cards in priority order; if all were skipped, rotate by oldest skip
  const skippedSet = new Set(skippedKeys);
  const unskipped = pool.find((item) => !skippedSet.has(cardKeyForSession(item)));
  if (unskipped) {
    return {
      activeCard: unskipped,
      remainingCount: Math.max(0, byKey.size - 1),
      lockedCardResolved,
    };
  }

  // All actionable cards are in skippedKeys -> pick the one skipped earliest
  for (const key of skippedKeys) {
    const match = byKey.get(key);
    if (match) {
      return {
        activeCard: match,
        remainingCount: Math.max(0, byKey.size - 1),
        lockedCardResolved,
      };
    }
  }

  return {
    activeCard: pool[0],
    remainingCount: Math.max(0, byKey.size - 1),
    lockedCardResolved,
  };
}

/**
 * Computes the next card key when the user manually skips/advances via Ctrl+N,
 * Arcade Lever pull, or Gacha Dial turn.
 */
export function computeNextSkippedOrder(
  pool: EnrichedSession[],
  currentKey: string,
  prevSkippedKeys: string[]
): { nextKey: string | null; nextSkippedKeys: string[] } {
  const validKeys = pool.map((s) => cardKeyForSession(s));
  if (validKeys.length <= 1) {
    return { nextKey: validKeys[0] ?? null, nextSkippedKeys: [] };
  }

  const validSet = new Set(validKeys);
  const cleaned = prevSkippedKeys.filter((k) => validSet.has(k) && k !== currentKey);
  const updated = [...cleaned, currentKey];

  // Find first key not in updated
  const updatedSet = new Set(updated);
  const firstFresh = validKeys.find((k) => !updatedSet.has(k));
  if (firstFresh) {
    return { nextKey: firstFresh, nextSkippedKeys: updated };
  }

  // Full cycle completed: reset skip history except keeping currentKey at the tail
  const firstOther = validKeys.find((k) => k !== currentKey) ?? validKeys[0];
  return { nextKey: firstOther, nextSkippedKeys: [currentKey] };
}

export interface RunningProgressVisual {
  percent: number;
  color: string;
  stage: "fresh" | "steady" | "deep" | "long";
}

/**
 * Computes a gently growing progress bar percentage and elapsed-duration color stage
 * for Running AI cards in Zen "Time to chill" briefing (zero heavy polling needed).
 * Reaches the 92% cap around ~30 minutes of real elapsed time.
 *
 * Color stages communicate duration at a glance:
 * - < 5m:    sky blue (#38bdf8)
 * - 5-12m:   teal mint (#2dd4bf)
 * - 12-22m:  amber gold (#f59e0b)
 * - 22m+:    coral rose (#fb7185)
 */
export function computeRunningProgressVisual(
  elapsedMs: number,
  explicitProgress?: number | null
): RunningProgressVisual {
  const safeMs = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);
  const mins = safeMs / 60_000;

  let color = "#38bdf8";
  let stage: RunningProgressVisual["stage"] = "fresh";
  if (mins >= 22) {
    color = "#fb7185";
    stage = "long";
  } else if (mins >= 12) {
    color = "#f59e0b";
    stage = "deep";
  } else if (mins >= 5) {
    color = "#2dd4bf";
    stage = "steady";
  }

  if (typeof explicitProgress === "number" && Number.isFinite(explicitProgress)) {
    return {
      percent: Math.max(4, Math.min(100, Math.round(explicitProgress))),
      color,
      stage,
    };
  }

  // Smooth concave growth over 30 minutes: 16% at 0m -> ~34% at 5m -> ~50% at 10m -> ~64% at 15m -> 92% at 30m
  const ratio = Math.min(1, mins / 30);
  const eased = 1 - Math.pow(1 - ratio, 1.45);
  const percent = Math.max(16, Math.min(92, Math.round(16 + 76 * eased)));
  return { percent, color, stage };
}
