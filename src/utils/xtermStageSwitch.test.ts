import { describe, expect, it } from "vitest";
import {
  computeSwitchDebounceMs,
  RAPID_SWITCH_DEBOUNCE_MS,
  RAPID_SWITCH_WINDOW_MS,
  resolveStage1HistoryLines,
  shouldAutoUpgradeFullHistory,
  STAGE1_FAST_HISTORY_LINES,
} from "./xtermStageSwitch";

describe("xtermStageSwitch", () => {
  it("uses 0ms debounce for first switch, same-worktree tab switch, and isolated switches", () => {
    expect(computeSwitchDebounceMs(false, 0, 1000)).toBe(0);
    expect(computeSwitchDebounceMs(true, 950, 1000)).toBe(0);
    expect(computeSwitchDebounceMs(false, 1000, 1000 + RAPID_SWITCH_WINDOW_MS + 1)).toBe(0);
  });

  it("applies 55ms adaptive debounce only when flipping rapidly across cards within window", () => {
    expect(computeSwitchDebounceMs(false, 1000, 1000 + RAPID_SWITCH_WINDOW_MS)).toBe(
      RAPID_SWITCH_DEBOUNCE_MS
    );
    expect(computeSwitchDebounceMs(false, 1000, 1050)).toBe(RAPID_SWITCH_DEBOUNCE_MS);
  });

  it("caps Stage 1 attach history to STAGE1_FAST_HISTORY_LINES unless full is requested or configured lower", () => {
    expect(resolveStage1HistoryLines(10_000, false)).toBe(STAGE1_FAST_HISTORY_LINES);
    expect(resolveStage1HistoryLines(10_000, true)).toBe(10_000);
    expect(resolveStage1HistoryLines(200, false)).toBe(200);
    expect(resolveStage1HistoryLines(STAGE1_FAST_HISTORY_LINES, false)).toBe(
      STAGE1_FAST_HISTORY_LINES
    );
  });

  it("auto-upgrades to full history only at top of truncated normal buffer with sufficient scrollback", () => {
    expect(
      shouldAutoUpgradeFullHistory({
        isStage1Truncated: true,
        bufferType: "normal",
        baseY: 250,
        viewportY: 0,
      })
    ).toBe(true);
    expect(
      shouldAutoUpgradeFullHistory({
        isStage1Truncated: true,
        bufferType: "normal",
        baseY: 200,
        viewportY: 2,
      })
    ).toBe(true);
    // Not truncated
    expect(
      shouldAutoUpgradeFullHistory({
        isStage1Truncated: false,
        bufferType: "normal",
        baseY: 300,
        viewportY: 0,
      })
    ).toBe(false);
    // Alternate screen TUI (e.g. vim/less/claude TUI) must never auto-upgrade
    expect(
      shouldAutoUpgradeFullHistory({
        isStage1Truncated: true,
        bufferType: "alternate",
        baseY: 300,
        viewportY: 0,
      })
    ).toBe(false);
    // Too little scrollback (baseY < 200)
    expect(
      shouldAutoUpgradeFullHistory({
        isStage1Truncated: true,
        bufferType: "normal",
        baseY: 120,
        viewportY: 0,
      })
    ).toBe(false);
    // Not near top of viewport
    expect(
      shouldAutoUpgradeFullHistory({
        isStage1Truncated: true,
        bufferType: "normal",
        baseY: 300,
        viewportY: 15,
      })
    ).toBe(false);
  });
});
