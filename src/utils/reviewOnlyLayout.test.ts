import { describe, expect, it } from "vitest";
import {
  clampReviewOnlyBounds,
  formatCacheBytes,
  REVIEW_ONLY_DEFAULT_HEIGHT_PX,
  REVIEW_ONLY_DEFAULT_WIDTH_PX,
  REVIEW_ONLY_MAX_WIDTH_PX,
  REVIEW_ONLY_MIN_HEIGHT_PX,
  REVIEW_ONLY_MIN_WIDTH_PX,
} from "./reviewOnlyLayout";

describe("reviewOnlyLayout", () => {
  it("clamps width and height strictly within partial window bounds", () => {
    const def = clampReviewOnlyBounds(null);
    expect(def.width).toBe(REVIEW_ONLY_DEFAULT_WIDTH_PX);
    expect(def.height).toBe(REVIEW_ONLY_DEFAULT_HEIGHT_PX);
    expect(def.maximized).toBe(false);

    const tooWide = clampReviewOnlyBounds({ width: 1500, height: 300, x: 100.4, y: 50.6 });
    expect(tooWide.width).toBe(REVIEW_ONLY_MAX_WIDTH_PX);
    expect(tooWide.height).toBe(REVIEW_ONLY_MIN_HEIGHT_PX);
    expect(tooWide.x).toBe(100);
    expect(tooWide.y).toBe(51);

    const tooNarrow = clampReviewOnlyBounds({ width: 200, height: 700 });
    expect(tooNarrow.width).toBe(REVIEW_ONLY_MIN_WIDTH_PX);
    expect(tooNarrow.height).toBe(700);
  });

  it("formats cache byte counts readably", () => {
    expect(formatCacheBytes(0)).toBe("0 B");
    expect(formatCacheBytes(512)).toBe("512 B");
    expect(formatCacheBytes(2048)).toBe("2.0 KB");
    expect(formatCacheBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
