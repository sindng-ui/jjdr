import { describe, expect, it } from "vitest";
import {
  computeCodexSubmitGapMs,
  createCodexSubmitTracker,
} from "./xtermInteraction";
import { createTerminalInputQueue } from "./xtermInputQueue";

describe("computeCodexSubmitGapMs", () => {
  it("returns 0ms for normal single-character typing before Enter", () => {
    expect(
      computeCodexSubmitGapMs({
        sinceLastSendMs: 10,
        prevWasPaste: false,
        prevLen: 1,
        burstCount: 1,
      })
    ).toBe(0);
    expect(
      computeCodexSubmitGapMs({
        sinceLastSendMs: 20,
        prevWasPaste: false,
        prevLen: 1,
        burstCount: 2,
      })
    ).toBe(0);
  });

  it("applies the 55ms settle gap for pastes, multi-char chunks, and rapid bursts", () => {
    expect(
      computeCodexSubmitGapMs({
        sinceLastSendMs: 10,
        prevWasPaste: true,
        prevLen: 1,
        burstCount: 1,
      })
    ).toBe(45);
    expect(
      computeCodexSubmitGapMs({
        sinceLastSendMs: 15,
        prevWasPaste: false,
        prevLen: 4,
        burstCount: 1,
      })
    ).toBe(40);
    expect(
      computeCodexSubmitGapMs({
        sinceLastSendMs: 10,
        prevWasPaste: false,
        prevLen: 1,
        burstCount: 3,
      })
    ).toBe(45);
  });

  it("returns 0ms once enough time has already elapsed", () => {
    expect(
      computeCodexSubmitGapMs({
        sinceLastSendMs: 65,
        prevWasPaste: true,
        prevLen: 100,
        burstCount: 10,
      })
    ).toBe(0);
    expect(
      computeCodexSubmitGapMs({
        sinceLastSendMs: 53,
        prevWasPaste: true,
        prevLen: 10,
        burstCount: 5,
      })
    ).toBe(0);
  });

  it("preserves burst metadata across async queue drain and isolates channels via createCodexSubmitTracker", async () => {
    const tracker = createCodexSubmitTracker();
    const observedGaps: number[] = [];
    const sent: string[] = [];

    let releaseFirst = () => {};
    const queue = createTerminalInputQueue(
      async (_ch, chunk) => {
        sent.push(chunk);
        if (sent.length === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
      },
      {
        getSubmitGapMs: (ch, prevChunk, nextChunk, sinceLastSendMs) => {
          const gap = tracker.consumeEnterGapMs(
            ch,
            prevChunk,
            nextChunk,
            sinceLastSendMs,
            true
          );
          if (nextChunk === "\r") observedGaps.push(gap);
          return gap;
        },
      }
    );

    const enqueue = (ch: number, data: string, nowMs?: number) => {
      tracker.recordInput(ch, data, nowMs);
      queue.enqueue(ch, data);
    };

    // Rapid 3-char burst followed immediately by Enter while first IPC is in-flight
    enqueue(1, "a", 100);
    enqueue(1, "b", 120);
    enqueue(1, "c", 140);
    enqueue(1, "\r", 150);
    releaseFirst();
    await new Promise((r) => setTimeout(r, 90));

    // Burst Enter must have received > 0ms settle gap
    expect(observedGaps.length).toBe(1);
    expect(observedGaps[0]).toBeGreaterThan(0);

    // Next isolated single-char prompt + Enter after reset must have 0ms gap
    enqueue(1, "x", 500);
    enqueue(1, "\r", 510);
    await new Promise((r) => setTimeout(r, 30));
    expect(observedGaps[1]).toBe(0);

    // Cross-channel isolation: burst on ch 1 must NOT bleed into a single char on ch 2
    tracker.recordInput(1, "a", 1000);
    tracker.recordInput(1, "b", 1010);
    tracker.recordInput(1, "c", 1020);
    tracker.recordInput(2, "z", 1030);
    expect(tracker.consumeEnterGapMs(2, "z", "\r", 10, true)).toBe(0);

    queue.dispose();
  });
});
