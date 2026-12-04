import { describe, expect, it } from "vitest";
import {
  ATTACH_HISTORY_STEP,
  DEFAULT_ATTACH_HISTORY_LINES,
  DEFAULT_TERMINAL_SCROLLBACK_LINES,
  MAX_ATTACH_HISTORY_LINES,
  MAX_SPLIT_SCROLLBACK_LINES,
  MAX_TERMINAL_SCROLLBACK_LINES,
  MIN_ATTACH_HISTORY_LINES,
  MIN_SPLIT_SCROLLBACK_LINES,
  MIN_TERMINAL_SCROLLBACK_LINES,
  TERMINAL_SCROLLBACK_STEP,
  computeSplitScrollbackLines,
  normalizeAttachHistoryLines,
  normalizePerformanceSettings,
  normalizeScrollbackLines,
  stepAttachHistoryLines,
  stepScrollbackLines,
} from "./performanceSettings";

describe("performanceSettings", () => {
  it("normalizes scrollback lines with 20,000 default and [5,000..50,000] bounds", () => {
    expect(DEFAULT_TERMINAL_SCROLLBACK_LINES).toBe(20_000);
    expect(normalizeScrollbackLines()).toBe(20_000);
    expect(normalizeScrollbackLines(0)).toBe(20_000);
    expect(normalizeScrollbackLines(-10)).toBe(20_000);
    expect(normalizeScrollbackLines(Number.NaN)).toBe(20_000);
    expect(normalizeScrollbackLines(100)).toBe(MIN_TERMINAL_SCROLLBACK_LINES);
    expect(normalizeScrollbackLines(250_000)).toBe(MAX_TERMINAL_SCROLLBACK_LINES);
    expect(normalizeScrollbackLines(32_400)).toBe(32_400);
  });

  it("normalizes attach history lines with 10,000 default and [2,000..20,000] bounds", () => {
    expect(DEFAULT_ATTACH_HISTORY_LINES).toBe(10_000);
    expect(normalizeAttachHistoryLines()).toBe(10_000);
    expect(normalizeAttachHistoryLines(0)).toBe(10_000);
    expect(normalizeAttachHistoryLines(-5)).toBe(10_000);
    expect(normalizeAttachHistoryLines(Number.POSITIVE_INFINITY)).toBe(10_000);
    expect(normalizeAttachHistoryLines(500)).toBe(MIN_ATTACH_HISTORY_LINES);
    expect(normalizeAttachHistoryLines(80_000)).toBe(MAX_ATTACH_HISTORY_LINES);
    expect(normalizeAttachHistoryLines(14_000)).toBe(14_000);
  });

  it("scales split shell scrollback safely within [5,000..10,000]", () => {
    expect(computeSplitScrollbackLines(5_000)).toBe(MIN_SPLIT_SCROLLBACK_LINES);
    expect(computeSplitScrollbackLines(20_000)).toBe(10_000);
    expect(computeSplitScrollbackLines(50_000)).toBe(MAX_SPLIT_SCROLLBACK_LINES);
  });

  it("steps +/- cleanly and respects min/max caps", () => {
    expect(TERMINAL_SCROLLBACK_STEP).toBe(5_000);
    expect(ATTACH_HISTORY_STEP).toBe(2_000);

    expect(stepScrollbackLines(20_000, -1)).toBe(15_000);
    expect(stepScrollbackLines(20_000, 1)).toBe(25_000);
    expect(stepScrollbackLines(MIN_TERMINAL_SCROLLBACK_LINES, -1)).toBe(
      MIN_TERMINAL_SCROLLBACK_LINES
    );
    expect(stepScrollbackLines(MAX_TERMINAL_SCROLLBACK_LINES, 1)).toBe(
      MAX_TERMINAL_SCROLLBACK_LINES
    );

    expect(stepAttachHistoryLines(10_000, -1)).toBe(8_000);
    expect(stepAttachHistoryLines(10_000, 1)).toBe(12_000);
    expect(stepAttachHistoryLines(MIN_ATTACH_HISTORY_LINES, -1)).toBe(
      MIN_ATTACH_HISTORY_LINES
    );
    expect(stepAttachHistoryLines(MAX_ATTACH_HISTORY_LINES, 1)).toBe(
      MAX_ATTACH_HISTORY_LINES
    );
  });

  it("fills defaults and normalizes partial AppSettings cleanly", () => {
    expect(normalizePerformanceSettings(undefined)).toEqual({
      terminal_scrollback_lines: 20_000,
      terminal_attach_history_lines: 10_000,
      bg_power_save_enabled: true,
      low_power_animations: false,
    });
    expect(
      normalizePerformanceSettings({
        terminal_scrollback_lines: 999_999,
        terminal_attach_history_lines: 10,
        bg_power_save_enabled: false,
        low_power_animations: true,
      })
    ).toEqual({
      terminal_scrollback_lines: 50_000,
      terminal_attach_history_lines: 2_000,
      bg_power_save_enabled: false,
      low_power_animations: true,
    });
  });
});
