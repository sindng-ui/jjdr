import { describe, expect, it, vi } from "vitest";
import type { Terminal as XTerm } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import {
  computeSafeTerminalDimensions,
  fitXtermSafely,
  MIN_SCROLLBAR_RESERVE_PX,
  RIGHT_SAFETY_MARGIN_PX,
  XTERM_V6_DEFAULT_SCROLLBAR_PX,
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

  it("reserves xterm v6 default 14px scrollbar when _core.viewport.scrollBarWidth is absent", () => {
    const resize = vi.fn();
    const clear = vi.fn();
    const fakeTerm = {
      cols: 80,
      rows: 24,
      element: null,
      options: { scrollback: 20000 },
      resize,
      _core: {
        _renderService: {
          dimensions: { css: { cell: { width: 8, height: 16 } } },
          clear,
        },
      },
    } as unknown as XTerm;
    const fakeFitAddon = { proposeDimensions: vi.fn() } as unknown as FitAddon;
    const fakeHost = { clientWidth: 800, clientHeight: 400 } as HTMLElement;

    const dims = fitXtermSafely(fakeTerm, fakeFitAddon, fakeHost);
    // 800 - 14 (v6 scrollbar) - 6 (safety) = 780 -> floor(780 / 8) = 97
    expect(XTERM_V6_DEFAULT_SCROLLBAR_PX).toBe(14);
    expect(dims).toEqual({ cols: 97, rows: 25 });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(resize).toHaveBeenCalledWith(97, 25);
  });
});
