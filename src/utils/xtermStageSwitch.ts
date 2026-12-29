/**
 * Pure 2-Stage Instant Terminal Switch helpers:
 * - Adaptive switch debounce: 0ms on isolated switches / same-worktree tab switches,
 *   55ms only when flipping rapidly across cards within 140ms.
 * - Stage 1 fast history attach (350 lines) for <35ms first paint, with seamless
 *   Stage 2 upgrade to full configured history only when scrolling to the top of
 *   a truncated normal-buffer scrollback (never in alternate-screen TUIs).
 */

export const STAGE1_FAST_HISTORY_LINES = 350;
export const RAPID_SWITCH_WINDOW_MS = 140;
export const RAPID_SWITCH_DEBOUNCE_MS = 55;
export const MAX_XTERM_WRITE_QUEUE_BYTES = 4 * 1024 * 1024;

export function computeSwitchDebounceMs(
  sameWorktree: boolean,
  lastSwitchAtMs: number,
  nowMs: number
): number {
  if (sameWorktree || lastSwitchAtMs <= 0) return 0;
  return nowMs - lastSwitchAtMs <= RAPID_SWITCH_WINDOW_MS
    ? RAPID_SWITCH_DEBOUNCE_MS
    : 0;
}

export function resolveStage1HistoryLines(
  configuredHistory: number,
  fullRequested: boolean
): number {
  if (fullRequested || configuredHistory <= STAGE1_FAST_HISTORY_LINES) {
    return configuredHistory;
  }
  return STAGE1_FAST_HISTORY_LINES;
}

export interface FullHistoryUpgradeCheck {
  isStage1Truncated: boolean;
  bufferType: string;
  baseY: number;
  viewportY: number;
}

export function shouldAutoUpgradeFullHistory({
  isStage1Truncated,
  bufferType,
  baseY,
  viewportY,
}: FullHistoryUpgradeCheck): boolean {
  if (!isStage1Truncated) return false;
  if (bufferType !== "normal") return false;
  if (baseY < 200) return false;
  return viewportY <= 2;
}

/**
 * Schedules terminal stream attachment. When transitioning from Standby (`!prevAddr`) to
 * a Live stream with 0ms debounce, waits 1 animation frame so newly mounted chrome
 * (`TerminalPresetBar`, `TerminalSessionTabs`) commits its layout height before measuring
 * initial `cols`/`rows`, preventing a follow-up resize redraw.
 */
export function scheduleTerminalConnect(
  delayMs: number,
  waitForLayoutFrame: boolean,
  run: () => void
): () => void {
  if (waitForLayoutFrame && delayMs === 0 && typeof requestAnimationFrame === "function") {
    const rafId = requestAnimationFrame(() => run());
    return () => cancelAnimationFrame(rafId);
  }
  const timer = setTimeout(run, delayMs);
  return () => clearTimeout(timer);
}
