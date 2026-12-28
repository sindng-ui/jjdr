/**
 * Zero-cost runtime performance metrics collector for the built-in Perf Profiler HUD.
 * When `active` is false (default), every `record*` function returns immediately in O(1)
 * with zero allocations and zero timers.
 */

export type WorkerTickKind = "full" | "preview_delta" | "elapsed_delta" | "noop";

export interface PerfMetricsSnapshot {
  active: boolean;
  applyBatchTotal: number;
  applyBatchHz: number;
  workerFullCount: number;
  workerPreviewDeltaCount: number;
  workerElapsedDeltaCount: number;
  workerNoopCount: number;
  workerFullAvgMs: number;
  workerFullP95Ms: number;
  workerPreviewAvgMs: number;
  xtermActiveCount: number;
  xtermQueuedBytes: number;
  inpLastMs: number;
  inpP50Ms: number;
  inpP95Ms: number;
  inpCount: number;
  longFrameCount: number;
  maxFrameMs: number;
  jsHeapUsedMb: number | null;
  jsHeapLimitMb: number | null;
  lastWorktreeScanMs: number;
  worktreeScanCount: number;
  workerBackpressureCoalesced: number;
  xtermImmediateEchoCount: number;
}

const MAX_SAMPLES = 30;
const MAX_INP_SAMPLES = 64;
const HZ_WINDOW_MS = 5_000;

let active = false;
let applyBatchTotal = 0;
let batchTimestamps: number[] = [];

let workerFullCount = 0;
let workerPreviewDeltaCount = 0;
let workerElapsedDeltaCount = 0;
let workerNoopCount = 0;

let fullSamples: number[] = [];
let previewSamples: number[] = [];

let xtermActiveCount = 0;
let xtermQueuedBytes = 0;

let inpSamples: number[] = [];
let inpLastMs = 0;
let inpCount = 0;
let longFrameCount = 0;
let maxFrameMs = 0;

let lastWorktreeScanMs = 0;
let worktreeScanCount = 0;
let workerBackpressureCoalesced = 0;
let xtermImmediateEchoCount = 0;

export function isPerfHudActive(): boolean {
  return active;
}

export function setPerfHudActive(next: boolean): void {
  active = next;
  if (!next) {
    batchTimestamps = [];
  }
}

export function recordApplyBatch(nowMs = Date.now()): void {
  if (!active) return;
  applyBatchTotal += 1;
  batchTimestamps.push(nowMs);
  if (batchTimestamps.length > 256) {
    const cutoff = nowMs - HZ_WINDOW_MS;
    let firstValid = 0;
    while (firstValid < batchTimestamps.length && batchTimestamps[firstValid] < cutoff) {
      firstValid += 1;
    }
    if (firstValid > 0) {
      batchTimestamps.splice(0, firstValid);
    }
  }
}

export function recordWorkerRoundTrip(kind: WorkerTickKind, durationMs: number): void {
  if (!active) return;
  const clamped = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
  if (kind === "full") {
    workerFullCount += 1;
    fullSamples.push(clamped);
    if (fullSamples.length > MAX_SAMPLES) fullSamples.shift();
  } else if (kind === "preview_delta") {
    workerPreviewDeltaCount += 1;
    previewSamples.push(clamped);
    if (previewSamples.length > MAX_SAMPLES) previewSamples.shift();
  } else if (kind === "elapsed_delta") {
    workerElapsedDeltaCount += 1;
  } else {
    workerNoopCount += 1;
  }
}

export function recordXtermMetrics(activeCountDelta: number, queuedBytes?: number): void {
  if (activeCountDelta !== 0) {
    xtermActiveCount = Math.max(0, xtermActiveCount + activeCountDelta);
  }
  if (queuedBytes !== undefined) {
    xtermQueuedBytes = Math.max(0, queuedBytes);
  }
}

export function recordShortcutInputToPaint(durationMs: number): void {
  if (!active) return;
  const clamped = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
  inpLastMs = Math.round(clamped * 10) / 10;
  inpCount += 1;
  inpSamples.push(clamped);
  if (inpSamples.length > MAX_INP_SAMPLES) {
    inpSamples.shift();
  }
}

export function recordLongFrame(frameMs: number): void {
  if (!active) return;
  const clamped = Math.max(0, Number.isFinite(frameMs) ? frameMs : 0);
  longFrameCount += 1;
  const rounded = Math.round(clamped * 10) / 10;
  if (rounded > maxFrameMs) {
    maxFrameMs = rounded;
  }
}

export function recordWorktreeScanDuration(durationMs: number): void {
  const clamped = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
  lastWorktreeScanMs = Math.round(clamped);
  worktreeScanCount += 1;
}

export function recordWorkerBackpressureCoalesced(): void {
  if (!active) return;
  workerBackpressureCoalesced += 1;
}

export function recordXtermImmediateEcho(): void {
  if (!active) return;
  xtermImmediateEchoCount += 1;
}

function avg(arr: number[]): number {
  if (arr.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < arr.length; i++) sum += arr[i];
  return Math.round((sum / arr.length) * 10) / 10;
}

function percentile(arr: number[], q: number): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * q));
  return Math.round(sorted[idx] * 10) / 10;
}

export function getPerfMetricsSnapshot(nowMs = Date.now()): PerfMetricsSnapshot {
  const cutoff = nowMs - HZ_WINDOW_MS;
  let recentCount = 0;
  for (let i = batchTimestamps.length - 1; i >= 0; i--) {
    if (batchTimestamps[i] >= cutoff) recentCount += 1;
    else break;
  }
  const applyBatchHz = Math.round((recentCount / (HZ_WINDOW_MS / 1000)) * 10) / 10;

  let jsHeapUsedMb: number | null = null;
  let jsHeapLimitMb: number | null = null;
  const perfMem = (
    performance as unknown as {
      memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number };
    }
  )?.memory;
  if (perfMem && typeof perfMem.usedJSHeapSize === "number") {
    jsHeapUsedMb = Math.round((perfMem.usedJSHeapSize / (1024 * 1024)) * 10) / 10;
    jsHeapLimitMb = Math.round((perfMem.jsHeapSizeLimit / (1024 * 1024)) * 10) / 10;
  }

  return {
    active,
    applyBatchTotal,
    applyBatchHz,
    workerFullCount,
    workerPreviewDeltaCount,
    workerElapsedDeltaCount,
    workerNoopCount,
    workerFullAvgMs: avg(fullSamples),
    workerFullP95Ms: percentile(fullSamples, 0.95),
    workerPreviewAvgMs: avg(previewSamples),
    xtermActiveCount,
    xtermQueuedBytes,
    inpLastMs,
    inpP50Ms: percentile(inpSamples, 0.5),
    inpP95Ms: percentile(inpSamples, 0.95),
    inpCount,
    longFrameCount,
    maxFrameMs,
    jsHeapUsedMb,
    jsHeapLimitMb,
    lastWorktreeScanMs,
    worktreeScanCount,
    workerBackpressureCoalesced,
    xtermImmediateEchoCount,
  };
}

export function resetPerfMetrics(): void {
  applyBatchTotal = 0;
  batchTimestamps = [];
  workerFullCount = 0;
  workerPreviewDeltaCount = 0;
  workerElapsedDeltaCount = 0;
  workerNoopCount = 0;
  fullSamples = [];
  previewSamples = [];
  xtermQueuedBytes = 0;
  inpSamples = [];
  inpLastMs = 0;
  inpCount = 0;
  longFrameCount = 0;
  maxFrameMs = 0;
  lastWorktreeScanMs = 0;
  worktreeScanCount = 0;
  workerBackpressureCoalesced = 0;
  xtermImmediateEchoCount = 0;
}
