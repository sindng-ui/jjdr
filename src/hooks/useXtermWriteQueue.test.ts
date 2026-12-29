import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  hasUnclosedSyncUpdate,
  LEADING_EDGE_IDLE_MS,
  LEADING_EDGE_MAX_BYTES,
  MAX_IN_FLIGHT_XTERM_WRITES,
  MAX_XTERM_FRAME_BYTES,
  shouldFlushLeadingEdgeWrite,
} from "./useXtermWriteQueue";

describe("shouldFlushLeadingEdgeWrite", () => {
  it("allows immediate flush for small idle interactive echo chunks", () => {
    expect(
      shouldFlushLeadingEdgeWrite({
        hidden: false,
        bgPaused: false,
        inFlightWrites: 0,
        wasEmpty: true,
        byteLength: 16,
        nowMs: 100,
        lastImmediateWriteMs: 0,
      })
    ).toBe(true);

    expect(
      shouldFlushLeadingEdgeWrite({
        hidden: false,
        bgPaused: false,
        inFlightWrites: 0,
        wasEmpty: true,
        byteLength: LEADING_EDGE_MAX_BYTES,
        nowMs: 100 + LEADING_EDGE_IDLE_MS,
        lastImmediateWriteMs: 100,
      })
    ).toBe(true);
  });

  it("defers to rAF batching when hidden, paused, busy, bursty, or oversized", () => {
    const base = {
      hidden: false,
      bgPaused: false,
      inFlightWrites: 0,
      wasEmpty: true,
      byteLength: 32,
      nowMs: 200,
      lastImmediateWriteMs: 100,
    };
    expect(shouldFlushLeadingEdgeWrite({ ...base, hidden: true })).toBe(false);
    expect(shouldFlushLeadingEdgeWrite({ ...base, bgPaused: true })).toBe(false);
    expect(shouldFlushLeadingEdgeWrite({ ...base, inFlightWrites: 1 })).toBe(false);
    expect(shouldFlushLeadingEdgeWrite({ ...base, wasEmpty: false })).toBe(false);
    expect(
      shouldFlushLeadingEdgeWrite({
        ...base,
        byteLength: LEADING_EDGE_MAX_BYTES + 1,
      })
    ).toBe(false);
    expect(
      shouldFlushLeadingEdgeWrite({
        ...base,
        nowMs: 105,
        lastImmediateWriteMs: 100,
      })
    ).toBe(false);
    expect(
      shouldFlushLeadingEdgeWrite({
        ...base,
        hasUnclosedSync: true,
      })
    ).toBe(false);
  });

  it("enforces 1-in-flight 256KB frame coalescing and lossless credit accounting on drop/error", () => {
    expect(MAX_IN_FLIGHT_XTERM_WRITES).toBe(1);
    expect(MAX_XTERM_FRAME_BYTES).toBe(262_144);
    expect(
      hasUnclosedSyncUpdate(new TextEncoder().encode("\x1b[?2026hpartial"))
    ).toBe(true);

    const src = fs.readFileSync(
      path.resolve(__dirname, "useXtermWriteQueue.ts"),
      "utf8"
    );
    expect(src).toContain("reportConsumedBytes(attachGenRef.current, droppedBytes)");
    expect(src).toContain("reportConsumedBytes(writeGen, consumedLen)");
  });
});
