import { beforeEach, describe, expect, it } from "vitest";
import {
  COMPANION_ENTER_WIDTH_PX,
  COMPANION_EXIT_WIDTH_PX,
  COMPANION_MIN_HEIGHT_PX,
  COMPANION_MIN_WIDTH_PX,
  DEFAULT_FULL_WINDOW_HEIGHT,
  DEFAULT_FULL_WINDOW_WIDTH,
  clampCompanionWindowBounds,
  clampFullWindowSize,
  readSavedAlwaysOnTop,
  readSavedCompanionWindowBounds,
  readSavedFullWindowBounds,
  resolveCompanionMode,
  writeSavedAlwaysOnTop,
  writeSavedCompanionWindowBounds,
  writeSavedFullWindowBounds,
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

describe("window bounds & per-mode always-on-top persistence", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
        clear: () => store.clear(),
      },
      configurable: true,
      writable: true,
    });
  });

  it("clamps and persists companion window bounds", () => {
    expect(
      clampCompanionWindowBounds({ x: 1480.4, y: 12.6, width: 200, height: 300 })
    ).toEqual({
      x: 1480,
      y: 13,
      width: COMPANION_MIN_WIDTH_PX,
      height: COMPANION_MIN_HEIGHT_PX,
      maximized: false,
    });

    writeSavedCompanionWindowBounds({
      x: 1500,
      y: 40,
      width: 440,
      height: 920,
    });
    expect(readSavedCompanionWindowBounds()).toEqual({
      x: 1500,
      y: 40,
      width: 440,
      height: 920,
      maximized: false,
    });
  });

  it("preserves non-maximized full bounds when saving maximized state", () => {
    writeSavedFullWindowBounds({
      x: 120,
      y: 80,
      width: 1400,
      height: 880,
      maximized: false,
    });
    writeSavedFullWindowBounds({
      x: -8,
      y: -8,
      width: 1920,
      height: 1040,
      maximized: true,
    });
    expect(readSavedFullWindowBounds()).toEqual({
      x: 120,
      y: 80,
      width: 1400,
      height: 880,
      maximized: true,
    });
  });

  it("stores always-on-top independently for companion and full modes", () => {
    writeSavedAlwaysOnTop(true, true);
    writeSavedAlwaysOnTop(false, false);
    expect(readSavedAlwaysOnTop(true)).toBe(true);
    expect(readSavedAlwaysOnTop(false)).toBe(false);

    writeSavedAlwaysOnTop(true, false);
    expect(readSavedAlwaysOnTop(false)).toBe(true);
    expect(readSavedAlwaysOnTop(true)).toBe(true);
  });
});
