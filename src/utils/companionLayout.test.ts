import { describe, expect, it } from "vitest";
import {
  COMPANION_ENTER_WIDTH_PX,
  COMPANION_EXIT_WIDTH_PX,
  DEFAULT_FULL_WINDOW_HEIGHT,
  DEFAULT_FULL_WINDOW_WIDTH,
  clampFullWindowSize,
  resolveCompanionMode,
} from "./companionLayout";

describe("resolveCompanionMode", () => {
  it("enters companion mode at or below enter threshold", () => {
    expect(resolveCompanionMode(COMPANION_ENTER_WIDTH_PX, false)).toBe(true);
    expect(resolveCompanionMode(420, false)).toBe(true);
  });

  it("exits companion mode strictly above exit threshold", () => {
    expect(resolveCompanionMode(COMPANION_EXIT_WIDTH_PX + 1, true)).toBe(false);
    expect(resolveCompanionMode(1280, true)).toBe(false);
  });

  it("preserves previous mode inside hysteresis band", () => {
    expect(resolveCompanionMode(590, true)).toBe(true);
    expect(resolveCompanionMode(590, false)).toBe(false);
    expect(resolveCompanionMode(COMPANION_EXIT_WIDTH_PX, true)).toBe(true);
  });
});

describe("clampFullWindowSize", () => {
  it("clamps too-small dimensions to full window minimums", () => {
    expect(clampFullWindowSize({ width: 420, height: 500 })).toEqual({
      width: 960,
      height: 620,
    });
  });

  it("falls back to defaults for invalid input", () => {
    expect(clampFullWindowSize(null)).toEqual({
      width: DEFAULT_FULL_WINDOW_WIDTH,
      height: DEFAULT_FULL_WINDOW_HEIGHT,
    });
  });
});
