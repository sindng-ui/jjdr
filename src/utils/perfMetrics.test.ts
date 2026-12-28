import { beforeEach, describe, expect, it } from "vitest";
import {
  getPerfMetricsSnapshot,
  isPerfHudActive,
  recordApplyBatch,
  recordLongFrame,
  recordShortcutInputToPaint,
  recordWorkerBackpressureCoalesced,
  recordWorkerRoundTrip,
  recordWorktreeScanDuration,
  recordXtermImmediateEcho,
  resetPerfMetrics,
  setPerfHudActive,
} from "./perfMetrics";

describe("perfMetrics", () => {
  beforeEach(() => {
    setPerfHudActive(false);
    resetPerfMetrics();
  });

  it("is zero-cost and ignores samples while inactive", () => {
    expect(isPerfHudActive()).toBe(false);
    recordApplyBatch(10_000);
    recordWorkerRoundTrip("full", 12.5);
    const snap = getPerfMetricsSnapshot(10_500);
    expect(snap.applyBatchTotal).toBe(0);
    expect(snap.workerFullCount).toBe(0);
  });

  it("records batch rate and worker latencies while active and resets cleanly", () => {
    setPerfHudActive(true);
    recordApplyBatch(10_000);
    recordApplyBatch(11_000);
    recordWorkerRoundTrip("full", 4.2);
    recordWorkerRoundTrip("full", 8.8);
    recordWorkerRoundTrip("preview_delta", 1.5);
    recordWorkerRoundTrip("noop", 0.1);

    const snap = getPerfMetricsSnapshot(12_000);
    expect(snap.applyBatchTotal).toBe(2);
    expect(snap.workerFullCount).toBe(2);
    expect(snap.workerPreviewDeltaCount).toBe(1);
    expect(snap.workerNoopCount).toBe(1);
    expect(snap.workerFullAvgMs).toBe(6.5);
    expect(snap.workerPreviewAvgMs).toBe(1.5);

    resetPerfMetrics();
    const afterReset = getPerfMetricsSnapshot(12_000);
    expect(afterReset.applyBatchTotal).toBe(0);
    expect(afterReset.workerFullCount).toBe(0);
  });

  it("ignores INP and long-frame samples while inactive", () => {
    expect(isPerfHudActive()).toBe(false);
    recordShortcutInputToPaint(24.5);
    recordLongFrame(82.3);
    const snap = getPerfMetricsSnapshot();
    expect(snap.inpCount).toBe(0);
    expect(snap.inpLastMs).toBe(0);
    expect(snap.inpP50Ms).toBe(0);
    expect(snap.inpP95Ms).toBe(0);
    expect(snap.longFrameCount).toBe(0);
    expect(snap.maxFrameMs).toBe(0);
  });

  it("computes INP p50/p95/last and long-frame stats with 64-sample cap and resets cleanly", () => {
    setPerfHudActive(true);
    // Push 70 samples: first 6 are huge outliers (500ms) that should age out of the 64-sample window
    for (let i = 0; i < 6; i++) {
      recordShortcutInputToPaint(500);
    }
    for (let i = 1; i <= 64; i++) {
      recordShortcutInputToPaint(i);
    }
    recordLongFrame(55.2);
    recordLongFrame(121.84);
    recordLongFrame(70.1);

    const snap = getPerfMetricsSnapshot();
    expect(snap.inpCount).toBe(70);
    expect(snap.inpLastMs).toBe(64);
    // Window contains 1..64 -> floor(64 * 0.5) = index 32 -> value 33; floor(64 * 0.95) = index 60 -> value 61
    expect(snap.inpP50Ms).toBe(33);
    expect(snap.inpP95Ms).toBe(61);
    expect(snap.longFrameCount).toBe(3);
    expect(snap.maxFrameMs).toBe(121.8);

    resetPerfMetrics();
    const cleared = getPerfMetricsSnapshot();
    expect(cleared.inpCount).toBe(0);
    expect(cleared.inpLastMs).toBe(0);
    expect(cleared.inpP50Ms).toBe(0);
    expect(cleared.inpP95Ms).toBe(0);
    expect(cleared.longFrameCount).toBe(0);
    expect(cleared.maxFrameMs).toBe(0);
  });

  it("tracks worktree scan duration, worker backpressure coalescing, and immediate echo counts", () => {
    // Worktree scan duration is scalar-recorded even when PerfHud is closed
    recordWorktreeScanDuration(1420.7);
    recordWorkerBackpressureCoalesced();
    recordXtermImmediateEcho();

    let snap = getPerfMetricsSnapshot();
    expect(snap.lastWorktreeScanMs).toBe(1421);
    expect(snap.worktreeScanCount).toBe(1);
    expect(snap.workerBackpressureCoalesced).toBe(0);
    expect(snap.xtermImmediateEchoCount).toBe(0);

    setPerfHudActive(true);
    recordWorkerBackpressureCoalesced();
    recordWorkerBackpressureCoalesced();
    recordXtermImmediateEcho();

    snap = getPerfMetricsSnapshot();
    expect(snap.workerBackpressureCoalesced).toBe(2);
    expect(snap.xtermImmediateEchoCount).toBe(1);

    resetPerfMetrics();
    const afterReset = getPerfMetricsSnapshot();
    expect(afterReset.lastWorktreeScanMs).toBe(0);
    expect(afterReset.worktreeScanCount).toBe(0);
    expect(afterReset.workerBackpressureCoalesced).toBe(0);
    expect(afterReset.xtermImmediateEchoCount).toBe(0);
  });
});
