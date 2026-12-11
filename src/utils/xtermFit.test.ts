import { describe, expect, it } from "vitest";
import {
  computeSafeTerminalDimensions,
  MIN_SCROLLBAR_RESERVE_PX,
  RIGHT_SAFETY_MARGIN_PX,
} from "./xtermFit";

describe("computeSafeTerminalDimensions", () => {
  it("computes safe cols and rows reserving scrollbar and right safety margin", () => {
    const res = computeSafeTerminalDimensions({
      containerWidth: 800,
      containerHeight: 400,
      cellWidth: 8,
      cellHeight: 16,
      scrollBarWidth: 6,
      hasScrollback: true,
    });
    expect(res).not.toBeNull();
    // Reserved right = max(6, 8) + 6 = 14px -> availWidth = 786 -> floor(786 / 8) = 98
    expect(res!.cols).toBe(98);
    expect(res!.rows).toBe(25);
    expect(
      res!.cols * 8 + MIN_SCROLLBAR_RESERVE_PX + RIGHT_SAFETY_MARGIN_PX
    ).toBeLessThanOrEqual(800);
  });

  it("reserves minimum scrollbar width even when browser reports 0px overlay scrollbar", () => {
    const res = computeSafeTerminalDimensions({
      containerWidth: 640,
      containerHeight: 320,
      cellWidth: 8,
      cellHeight: 16,
      scrollBarWidth: 0,
      hasScrollback: true,
    });
    expect(res).not.toBeNull();
    // 640 - 8 - 6 = 626 -> floor(626 / 8) = 78 (not 80)
    expect(res!.cols).toBe(78);
    expect(res!.cols * 8 + 14).toBeLessThanOrEqual(640);
  });

  it("omits scrollbar reserve when scrollback is disabled but keeps right safety margin", () => {
    const res = computeSafeTerminalDimensions({
      containerWidth: 640,
      containerHeight: 320,
      cellWidth: 8,
      cellHeight: 16,
      scrollBarWidth: 12,
      hasScrollback: false,
    });
    expect(res).not.toBeNull();
    // 640 - 6 = 634 -> floor(634 / 8) = 79
    expect(res!.cols).toBe(79);
  });

  it("handles fractional cell widths from Windows DPI scaling without overflowing", () => {
    const cellWidth = 7.8125;
    const containerWidth = 795;
    const res = computeSafeTerminalDimensions({
      containerWidth,
      containerHeight: 500,
      cellWidth,
      cellHeight: 17.5,
      scrollBarWidth: 6,
      hasScrollback: true,
    });
    expect(res).not.toBeNull();
    expect(res!.cols * cellWidth + 14).toBeLessThanOrEqual(containerWidth);
  });

  it("returns null for hidden or invalid containers and clamps tiny valid ones", () => {
    expect(
      computeSafeTerminalDimensions({
        containerWidth: 20,
        containerHeight: 300,
        cellWidth: 8,
        cellHeight: 16,
        scrollBarWidth: 6,
        hasScrollback: true,
      })
    ).toBeNull();

    const tiny = computeSafeTerminalDimensions({
      containerWidth: 40,
      containerHeight: 40,
      cellWidth: 25,
      cellHeight: 50,
      scrollBarWidth: 6,
      hasScrollback: true,
    });
    expect(tiny).toEqual({ cols: 2, rows: 1 });
  });
});
