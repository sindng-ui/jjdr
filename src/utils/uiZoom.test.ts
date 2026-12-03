import { describe, expect, it } from "vitest";
import {
  clampUiZoom,
  DEFAULT_UI_ZOOM,
  formatUiZoomPercent,
  MAX_UI_ZOOM,
  MIN_UI_ZOOM,
  stepUiZoom,
} from "./uiZoom";

describe("uiZoom", () => {
  it("clamps zoom factors safely within 70%~150%", () => {
    expect(clampUiZoom(0.2)).toBe(MIN_UI_ZOOM);
    expect(clampUiZoom(2.5)).toBe(MAX_UI_ZOOM);
    expect(clampUiZoom(Number.NaN)).toBe(DEFAULT_UI_ZOOM);
    expect(clampUiZoom(1.1)).toBe(1.1);
  });

  it("steps zoom cleanly in 10% increments without floating-point drift", () => {
    expect(stepUiZoom(1.0, 1)).toBe(1.1);
    expect(stepUiZoom(1.1, 1)).toBe(1.2);
    expect(stepUiZoom(1.0, -1)).toBe(0.9);
    expect(stepUiZoom(1.5, 1)).toBe(1.5);
    expect(stepUiZoom(0.7, -1)).toBe(0.7);
    expect(formatUiZoomPercent(1.2)).toBe("120%");
    expect(formatUiZoomPercent(0.8)).toBe("80%");
  });
});
