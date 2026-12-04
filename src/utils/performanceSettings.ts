import type { AppSettings } from "../types/domain";

export const DEFAULT_TERMINAL_SCROLLBACK_LINES = 20_000;
export const MIN_TERMINAL_SCROLLBACK_LINES = 5_000;
export const MAX_TERMINAL_SCROLLBACK_LINES = 50_000;
export const TERMINAL_SCROLLBACK_STEP = 5_000;

export const DEFAULT_ATTACH_HISTORY_LINES = 10_000;
export const MIN_ATTACH_HISTORY_LINES = 2_000;
export const MAX_ATTACH_HISTORY_LINES = 20_000;
export const ATTACH_HISTORY_STEP = 2_000;

export const MIN_SPLIT_SCROLLBACK_LINES = 5_000;
export const MAX_SPLIT_SCROLLBACK_LINES = 10_000;

export function normalizeScrollbackLines(value?: number | null): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_TERMINAL_SCROLLBACK_LINES;
  }
  const rounded = Math.round(value);
  return Math.min(
    MAX_TERMINAL_SCROLLBACK_LINES,
    Math.max(MIN_TERMINAL_SCROLLBACK_LINES, rounded)
  );
}

export function computeSplitScrollbackLines(primaryScrollback: number): number {
  const half = Math.round(normalizeScrollbackLines(primaryScrollback) * 0.5);
  return Math.min(
    MAX_SPLIT_SCROLLBACK_LINES,
    Math.max(MIN_SPLIT_SCROLLBACK_LINES, half)
  );
}

export function normalizeAttachHistoryLines(value?: number | null): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_ATTACH_HISTORY_LINES;
  }
  const rounded = Math.round(value);
  return Math.min(
    MAX_ATTACH_HISTORY_LINES,
    Math.max(MIN_ATTACH_HISTORY_LINES, rounded)
  );
}

export function stepScrollbackLines(current: number, delta: -1 | 1): number {
  const norm = normalizeScrollbackLines(current);
  const next = norm + delta * TERMINAL_SCROLLBACK_STEP;
  return Math.min(
    MAX_TERMINAL_SCROLLBACK_LINES,
    Math.max(MIN_TERMINAL_SCROLLBACK_LINES, next)
  );
}

export function stepAttachHistoryLines(current: number, delta: -1 | 1): number {
  const norm = normalizeAttachHistoryLines(current);
  const next = norm + delta * ATTACH_HISTORY_STEP;
  return Math.min(
    MAX_ATTACH_HISTORY_LINES,
    Math.max(MIN_ATTACH_HISTORY_LINES, next)
  );
}

export function normalizePerformanceSettings(
  settings?: Partial<AppSettings> | null
): Pick<
  AppSettings,
  | "terminal_scrollback_lines"
  | "terminal_attach_history_lines"
  | "bg_power_save_enabled"
  | "low_power_animations"
> {
  return {
    terminal_scrollback_lines: normalizeScrollbackLines(
      settings?.terminal_scrollback_lines
    ),
    terminal_attach_history_lines: normalizeAttachHistoryLines(
      settings?.terminal_attach_history_lines
    ),
    bg_power_save_enabled: settings?.bg_power_save_enabled ?? true,
    low_power_animations: settings?.low_power_animations ?? false,
  };
}
