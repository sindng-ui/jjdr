import { describe, expect, it, vi } from "vitest";
import type { Terminal as XTerm } from "@xterm/xterm";
import type { WebglAddon } from "@xterm/addon-webgl";
import {
  BLANK_CHECK_NUDGE_DELAY_MS,
  BLANK_CHECK_VERIFY_DELAY_MS,
  hasUnclosedSyncUpdate,
  inspectWebglCanvasHealth,
  isXtermViewportBlank,
  recordWebglFailure,
  recoverXtermSurface,
  shouldAttemptBlankSelfHeal,
  shouldClearTextureAtlasOnRecover,
  shouldFlushLeadingEdgeWrite,
  shouldTriggerBlankStreamReset,
  WEBGL_MAX_CONSECUTIVE_FAILURES,
} from "./xtermRecovery";

function makeFakeTerm(lines: string[]): XTerm {
  return {
    rows: lines.length,
    buffer: {
      active: {
        viewportY: 0,
        getLine: (y: number) =>
          y < lines.length
            ? { translateToString: () => lines[y] }
            : undefined,
      },
    },
    clearTextureAtlas: vi.fn(),
    refresh: vi.fn(),
  } as unknown as XTerm;
}

describe("xtermRecovery", () => {
  it("detects blank vs populated viewports accurately", () => {
    expect(isXtermViewportBlank(makeFakeTerm(["", "   ", "\t"]))).toBe(true);
    expect(isXtermViewportBlank(makeFakeTerm(["", "› Ask Codex", ""]))).toBe(
      false
    );
  });

  it("inspects WebGL canvas health for zero-size and lost context", () => {
    const zeroHost = {
      querySelector: () => ({ width: 0, height: 0 }),
    } as unknown as HTMLElement;
    expect(inspectWebglCanvasHealth(zeroHost)).toBe("zero_size");

    const lostHost = {
      querySelector: () => ({
        width: 800,
        height: 400,
        getContext: () => ({ isContextLost: () => true }),
      }),
    } as unknown as HTMLElement;
    expect(inspectWebglCanvasHealth(lostHost)).toBe("context_lost");

    const healthyHost = {
      querySelector: () => ({
        width: 800,
        height: 400,
        getContext: () => ({ isContextLost: () => false }),
      }),
    } as unknown as HTMLElement;
    expect(inspectWebglCanvasHealth(healthyHost)).toBe("ok");
  });

  it("falls back to DOM renderer when WebGL context is silently lost on visible host", () => {
    const term = makeFakeTerm(["hello"]);
    const dispose = vi.fn();
    const webglAddonRef = {
      current: { dispose } as unknown as WebglAddon | null,
    };
    const fitNow = vi.fn();
    const onFallbackDom = vi.fn();
    const hostEl = {
      style: { opacity: "0" },
      clientWidth: 640,
      clientHeight: 400,
      querySelector: () => ({
        width: 640,
        height: 400,
        getContext: () => ({ isContextLost: () => true }),
      }),
    } as unknown as HTMLElement;

    const result = recoverXtermSurface({
      term,
      hostEl,
      webglAddonRef,
      fitNow,
      onFallbackDom,
    });

    expect(result).toBe("dom_fallback");
    expect(hostEl.style.opacity).toBe("1");
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(webglAddonRef.current).toBeNull();
    expect(onFallbackDom).toHaveBeenCalledTimes(1);
    expect(fitNow).toHaveBeenCalledTimes(1);
  });

  it("skips clearTextureAtlas on healthy WebGL repaint unless zoomChanged is true", () => {
    const term = makeFakeTerm(["hello"]);
    const webglAddonRef = {
      current: { dispose: vi.fn() } as unknown as WebglAddon | null,
    };
    const fitNow = vi.fn();
    const onFallbackDom = vi.fn();
    const hostEl = {
      style: { opacity: "0" },
      clientWidth: 640,
      clientHeight: 400,
      querySelector: () => ({
        width: 640,
        height: 400,
        getContext: () => ({ isContextLost: () => false }),
      }),
    } as unknown as HTMLElement;

    const result = recoverXtermSurface({
      term,
      hostEl,
      webglAddonRef,
      fitNow,
      onFallbackDom,
    });

    expect(result).toBe("repainted");
    expect(hostEl.style.opacity).toBe("1");
    expect(term.clearTextureAtlas).not.toHaveBeenCalled();
    expect(term.refresh).toHaveBeenCalledWith(0, 0);
    expect(onFallbackDom).not.toHaveBeenCalled();
    expect(fitNow).toHaveBeenCalledTimes(1);

    recoverXtermSurface({
      term,
      hostEl,
      webglAddonRef,
      fitNow,
      onFallbackDom,
      zoomChanged: true,
    });
    expect(term.clearTextureAtlas).toHaveBeenCalledTimes(1);
  });

  it("recovers zero-size WebGL canvas via fitNow before falling back to DOM", () => {
    const term = makeFakeTerm(["hello"]);
    const dispose = vi.fn();
    const webglAddonRef = {
      current: { dispose } as unknown as WebglAddon | null,
    };
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ isContextLost: () => false }),
    };
    const fitNow = vi.fn(() => {
      canvas.width = 640;
      canvas.height = 400;
    });
    const onFallbackDom = vi.fn();
    const hostEl = {
      style: { opacity: "0" },
      clientWidth: 640,
      clientHeight: 400,
      querySelector: () => canvas,
    } as unknown as HTMLElement;

    const result = recoverXtermSurface({
      term,
      hostEl,
      webglAddonRef,
      fitNow,
      onFallbackDom,
    });

    expect(result).toBe("repainted");
    expect(fitNow).toHaveBeenCalledTimes(1);
    expect(dispose).not.toHaveBeenCalled();
    expect(onFallbackDom).not.toHaveBeenCalled();
    expect(webglAddonRef.current).not.toBeNull();
  });

  it("falls back to DOM when WebGL canvas remains zero-size even after fitNow", () => {
    const term = makeFakeTerm(["hello"]);
    const dispose = vi.fn();
    const webglAddonRef = {
      current: { dispose } as unknown as WebglAddon | null,
    };
    const fitNow = vi.fn();
    const onFallbackDom = vi.fn();
    const hostEl = {
      style: { opacity: "0" },
      clientWidth: 640,
      clientHeight: 400,
      querySelector: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ isContextLost: () => false }),
      }),
    } as unknown as HTMLElement;

    const result = recoverXtermSurface({
      term,
      hostEl,
      webglAddonRef,
      fitNow,
      onFallbackDom,
    });

    expect(result).toBe("dom_fallback");
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(onFallbackDom).toHaveBeenCalledTimes(1);
    expect(webglAddonRef.current).toBeNull();
  });

  it("gates silent blank self-heal to live sessions with backend content once per address", () => {
    expect(
      shouldAttemptBlankSelfHeal({
        isLive: true,
        receivedBytes: false,
        isViewportBlank: true,
        hasBackendContent: true,
        alreadyAttempted: false,
      })
    ).toBe(true);

    expect(
      shouldAttemptBlankSelfHeal({
        isLive: true,
        receivedBytes: true,
        isViewportBlank: true,
        hasBackendContent: true,
        alreadyAttempted: false,
      })
    ).toBe(false);

    expect(
      shouldAttemptBlankSelfHeal({
        isLive: true,
        receivedBytes: false,
        isViewportBlank: true,
        hasBackendContent: true,
        alreadyAttempted: true,
      })
    ).toBe(false);

    expect(
      shouldAttemptBlankSelfHeal({
        isLive: true,
        receivedBytes: false,
        isViewportBlank: true,
        hasBackendContent: false,
        alreadyAttempted: false,
      })
    ).toBe(false);
  });

  it("uses relaxed blank-check delays, 3-strike WebGL fallback, and safe stream reset guards", () => {
    expect(BLANK_CHECK_NUDGE_DELAY_MS).toBeGreaterThanOrEqual(1_800);
    expect(BLANK_CHECK_VERIFY_DELAY_MS).toBeGreaterThanOrEqual(2_500);

    expect(recordWebglFailure(0)).toEqual({ nextFailures: 1, useSafeDom: false });
    expect(recordWebglFailure(1)).toEqual({ nextFailures: 2, useSafeDom: false });
    expect(recordWebglFailure(2)).toEqual({
      nextFailures: WEBGL_MAX_CONSECUTIVE_FAILURES,
      useSafeDom: true,
    });

    expect(shouldClearTextureAtlasOnRecover("ok", false)).toBe(false);
    expect(shouldClearTextureAtlasOnRecover("ok", true)).toBe(true);
    expect(shouldClearTextureAtlasOnRecover("no_canvas", false)).toBe(true);

    expect(
      shouldTriggerBlankStreamReset({
        receivedBytes: false,
        isVisible: true,
        isViewportBlank: true,
      })
    ).toBe(true);
    expect(
      shouldTriggerBlankStreamReset({
        receivedBytes: true,
        isVisible: true,
        isViewportBlank: true,
      })
    ).toBe(false);
    expect(
      shouldTriggerBlankStreamReset({
        receivedBytes: false,
        isVisible: false,
        isViewportBlank: true,
      })
    ).toBe(false);
  });

  it("detects unclosed DEC-2026 sync frames and defers leading-edge writes", () => {
    const enc = new TextEncoder();
    expect(hasUnclosedSyncUpdate(enc.encode("plain echo"))).toBe(false);
    expect(
      hasUnclosedSyncUpdate(enc.encode("\x1b[?2026hHello frame\x1b[?2026l"))
    ).toBe(false);
    expect(
      hasUnclosedSyncUpdate(enc.encode("\x1b[?2026hPartial top rows"))
    ).toBe(true);
    expect(
      hasUnclosedSyncUpdate(
        enc.encode("\x1b[?2026hFrame1\x1b[?2026l\x1b[?2026hFrame2")
      )
    ).toBe(true);

    expect(
      shouldFlushLeadingEdgeWrite({
        hidden: false,
        bgPaused: false,
        inFlightWrites: 0,
        wasEmpty: true,
        byteLength: 128,
        nowMs: 200,
        lastImmediateWriteMs: 0,
        hasUnclosedSync: true,
      })
    ).toBe(false);
  });
});
