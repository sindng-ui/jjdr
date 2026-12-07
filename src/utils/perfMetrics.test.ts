import { beforeEach, describe, expect, it } from "vitest";
import {
  getPerfMetricsSnapshot,
  isPerfHudActive,
  recordApplyBatch,
  recordWorkerRoundTrip,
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
});
