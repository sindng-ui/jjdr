import type {
  DashboardWorkerResult,
  EnrichedSession,
  MatrixProjectLane,
  MatrixWorktreeCell,
  TerminalPreview,
} from "../types/domain";
import { formatElapsed } from "../utils/format";
import {
  extractLiveActivityDetail,
  resolveHeldLiveDigest,
  type LiveActivityStage,
  type LiveDigestHoldEntry,
} from "../utils/liveDigest";
import {
  classifyBucket,
  computeDashboard,
  computeSessionDigest,
  type DashboardComputeInput,
} from "./dashboardLogic";

export interface PreviewDeltaEntry {
  previewLines: string[];
  liveDigest: string | null;
  liveDigestStage?: LiveActivityStage | null;
}

export interface ElapsedDeltaEntry {
  elapsedMs: number;
  isStuck: boolean;
  stuckMinutes: number;
}

export type DashboardWorkerMessage =
  | { id: number; kind?: "full"; payload: DashboardComputeInput }
  | {
      id: number;
      kind: "compute_delta";
      patch: Partial<DashboardComputeInput>;
      changedPreviews?: Record<string, TerminalPreview>;
      removedPreviewAddresses?: string[];
      nowMs: number;
    }
  | {
      id: number;
      kind: "patch_previews";
      changedPreviews: Record<string, TerminalPreview>;
      removedAddresses?: string[];
      nowMs: number;
    }
  | {
      id: number;
      kind: "tick_elapsed";
      nowMs: number;
    };

export type DashboardWorkerResponse =
  | { id: number; kind: "full"; result: DashboardWorkerResult }
  | {
      id: number;
      kind: "preview_delta";
      updates: Record<string, PreviewDeltaEntry>;
    }
  | {
      id: number;
      kind: "elapsed_delta";
      updates: Record<string, ElapsedDeltaEntry>;
    }
  | { id: number; kind: "noop" };

interface PreviewPatchOutcome {
  result: DashboardWorkerResult;
  updates: Record<string, PreviewDeltaEntry>;
}

function remapResultSessions(
  prevResult: DashboardWorkerResult,
  updatedByAddr: Map<string, EnrichedSession>
): DashboardWorkerResult {
  if (updatedByAddr.size === 0) return prevResult;

  const mapSession = (s: EnrichedSession): EnrichedSession => {
    const patched = updatedByAddr.get(s.address);
    if (!patched) return s;
    return s.worktreeSessionCount !== undefined
      ? { ...patched, worktreeSessionCount: s.worktreeSessionCount }
      : patched;
  };

  const mapList = (list: EnrichedSession[]): EnrichedSession[] => {
    let changed = false;
    const next = list.map((s) => {
      const m = mapSession(s);
      if (m !== s) changed = true;
      return m;
    });
    return changed ? next : list;
  };

  const allSessions = mapList(prevResult.allSessions);
  const sessions = mapList(prevResult.sessions);
  const unassignedSessions = mapList(prevResult.unassignedSessions);
  const globalRunning = mapList(prevResult.globalRunning);

  const byBucket = {
    needs_you: mapList(prevResult.byBucket.needs_you),
    ready: mapList(prevResult.byBucket.ready),
    running: mapList(prevResult.byBucket.running),
    idle: mapList(prevResult.byBucket.idle),
  };

  let lanesChanged = false;
  const matrixLanes: MatrixProjectLane[] = prevResult.matrixLanes.map((lane) => {
    let cellsChanged = false;
    const nextCells: MatrixWorktreeCell[] = lane.cells.map((cell) => {
      const nextSessions = mapList(cell.sessions);
      if (nextSessions === cell.sessions) return cell;
      cellsChanged = true;
      return { ...cell, sessions: nextSessions };
    });
    if (!cellsChanged) return lane;
    lanesChanged = true;
    return { ...lane, cells: nextCells };
  });

  return {
    allSessions,
    sessions,
    byBucket,
    globalRunning,
    matrixLanes: lanesChanged ? matrixLanes : prevResult.matrixLanes,
    unassignedSessions,
    counts: prevResult.counts,
    globalCounts: prevResult.globalCounts,
    groups: prevResult.groups,
  };
}

function applyDigestHoldToResult(
  result: DashboardWorkerResult,
  holdMap: Map<string, LiveDigestHoldEntry>,
  nowMs: number
): DashboardWorkerResult {
  const activeAddrs = new Set<string>();
  const updatedByAddr = new Map<string, EnrichedSession>();

  for (const s of result.allSessions) {
    activeAddrs.add(s.address);
    const rawDigest = s.liveDigest !== undefined ? s.liveDigest : null;
    const rawStage = s.liveDigestStage !== undefined ? s.liveDigestStage : null;
    const effective = resolveHeldLiveDigest(
      holdMap,
      s.address,
      { digest: rawDigest, stage: rawStage },
      {
        isLive: s.terminal.state === "live",
        bucket: s.bucket,
        turn: s.terminal.turn,
        nowMs,
      }
    );
    if (effective.digest !== rawDigest || effective.stage !== rawStage) {
      updatedByAddr.set(s.address, {
        ...s,
        liveDigest: effective.digest,
        liveDigestStage: effective.stage,
      });
    }
  }

  for (const addr of holdMap.keys()) {
    if (!activeAddrs.has(addr)) {
      holdMap.delete(addr);
    }
  }

  return remapResultSessions(result, updatedByAddr);
}

function patchDashboardPreviewsDetailed(
  prevResult: DashboardWorkerResult,
  cachedInput: DashboardComputeInput,
  changedPreviews: Record<string, TerminalPreview>,
  removedAddresses: string[] = [],
  nowMs = Date.now(),
  holdMap?: Map<string, LiveDigestHoldEntry>
): PreviewPatchOutcome | null {
  const dirtyAddrs = new Set<string>(Object.keys(changedPreviews));
  for (const addr of removedAddresses) {
    dirtyAddrs.add(addr);
    holdMap?.delete(addr);
  }
  if (dirtyAddrs.size === 0) return { result: prevResult, updates: {} };

  const termByAddr = new Map<string, DashboardComputeInput["terminals"][number]>();
  for (const t of cachedInput.terminals) {
    termByAddr.set(t.address, t);
  }

  const updatedByAddr = new Map<string, EnrichedSession>();
  const deltaUpdates: Record<string, PreviewDeltaEntry> = {};
  for (const s of prevResult.allSessions) {
    if (!dirtyAddrs.has(s.address)) continue;
    const term = termByAddr.get(s.address) ?? s.terminal;
    const nextLines = cachedInput.previews[s.address]?.lines ?? [];
    if (
      s.previewLines.length === nextLines.length &&
      s.previewLines.every((line, idx) => line === nextLines[idx])
    ) {
      continue;
    }

    const ackTurn = cachedInput.ackTurns[s.address] ?? 0;
    const ackedSnapshot = cachedInput.ackedSnapshots?.[s.address];
    const digest = computeSessionDigest(term, nextLines);
    const nextClass = classifyBucket(
      term,
      ackTurn,
      cachedInput.stuckMinutesThreshold,
      nowMs,
      ackedSnapshot,
      digest,
      nextLines
    );

    // If preview text caused a bucket/stuck/unacked transition (e.g. Auto-Review Trust cleared),
    // trigger a full recomputation so priority sorting, counts, and buckets stay exact.
    if (
      nextClass.bucket !== s.bucket ||
      nextClass.isStuck !== s.isStuck ||
      nextClass.unackedDone !== s.unackedDone
    ) {
      return null;
    }

    const rawActivity = extractLiveActivityDetail(nextLines, term.status?.msg);
    const effective = holdMap
      ? resolveHeldLiveDigest(holdMap, s.address, rawActivity, {
          isLive: term.state === "live",
          bucket: nextClass.bucket,
          turn: term.turn,
          nowMs,
        })
      : rawActivity;

    deltaUpdates[s.address] = {
      previewLines: nextLines,
      liveDigest: effective.digest,
      liveDigestStage: effective.stage,
    };
    updatedByAddr.set(s.address, {
      ...s,
      previewLines: nextLines,
      liveDigest: effective.digest,
      liveDigestStage: effective.stage,
    });
  }

  if (updatedByAddr.size === 0) {
    return { result: prevResult, updates: {} };
  }

  return {
    result: remapResultSessions(prevResult, updatedByAddr),
    updates: deltaUpdates,
  };
}

/**
 * Incrementally patches `previewLines` & `liveDigest` inside an existing `DashboardWorkerResult`
 * when ONLY `previews` changed. Returns `null` if any session's bucket/stuck/unackedDone
 * state changed so the caller can fall back to a full `computeDashboard` pass.
 */
export function patchDashboardPreviews(
  prevResult: DashboardWorkerResult,
  cachedInput: DashboardComputeInput,
  changedPreviews: Record<string, TerminalPreview>,
  removedAddresses: string[] = [],
  nowMs = Date.now()
): DashboardWorkerResult | null {
  const outcome = patchDashboardPreviewsDetailed(
    prevResult,
    cachedInput,
    changedPreviews,
    removedAddresses,
    nowMs
  );
  return outcome ? outcome.result : null;
}

function mergePreviewPatch(
  prevPreviews: Record<string, TerminalPreview>,
  changedPreviews?: Record<string, TerminalPreview>,
  removedAddresses?: string[]
): Record<string, TerminalPreview> {
  if (!changedPreviews && (!removedAddresses || removedAddresses.length === 0)) {
    return prevPreviews;
  }
  const nextPreviews = { ...prevPreviews };
  if (changedPreviews) {
    for (const [addr, preview] of Object.entries(changedPreviews)) {
      nextPreviews[addr] = preview;
    }
  }
  if (removedAddresses) {
    for (const addr of removedAddresses) {
      delete nextPreviews[addr];
    }
  }
  return nextPreviews;
}

/**
 * High-efficiency Worker dispatcher that returns compact `preview_delta` messages
 * for preview-only ticks (eliminating 4x structured clone of the entire dashboard tree)
 * and full results only when structure/buckets/counts actually change.
 */
export function createDashboardWorkerDispatcher() {
  let cachedInput: DashboardComputeInput | null = null;
  let lastResult: DashboardWorkerResult | null = null;
  const digestHoldByAddr = new Map<string, LiveDigestHoldEntry>();

  return (msg: DashboardWorkerMessage): DashboardWorkerResponse | null => {
    if (!msg.kind || msg.kind === "full") {
      cachedInput = msg.payload;
      lastResult = applyDigestHoldToResult(
        computeDashboard(cachedInput),
        digestHoldByAddr,
        cachedInput.nowMs
      );
      return { id: msg.id, kind: "full", result: lastResult };
    }

    if (msg.kind === "compute_delta") {
      if (!cachedInput) {
        return null;
      }
      const nextPreviews = msg.patch.previews
        ? msg.patch.previews
        : mergePreviewPatch(
            cachedInput.previews,
            msg.changedPreviews,
            msg.removedPreviewAddresses
          );
      cachedInput = {
        ...cachedInput,
        ...msg.patch,
        previews: nextPreviews,
        nowMs: msg.nowMs,
      };
      lastResult = applyDigestHoldToResult(
        computeDashboard(cachedInput),
        digestHoldByAddr,
        msg.nowMs
      );
      return { id: msg.id, kind: "full", result: lastResult };
    }

    if (msg.kind === "patch_previews") {
      if (!cachedInput || !lastResult) {
        return null;
      }
      const nextPreviews = mergePreviewPatch(
        cachedInput.previews,
        msg.changedPreviews,
        msg.removedAddresses
      );
      cachedInput = {
        ...cachedInput,
        previews: nextPreviews,
        nowMs: msg.nowMs,
      };
      const outcome = patchDashboardPreviewsDetailed(
        lastResult,
        cachedInput,
        msg.changedPreviews,
        msg.removedAddresses,
        msg.nowMs,
        digestHoldByAddr
      );
      if (outcome) {
        lastResult = outcome.result;
        return { id: msg.id, kind: "preview_delta", updates: outcome.updates };
      }
      lastResult = applyDigestHoldToResult(
        computeDashboard(cachedInput),
        digestHoldByAddr,
        msg.nowMs
      );
      return { id: msg.id, kind: "full", result: lastResult };
    }

    if (msg.kind === "tick_elapsed") {
      if (!cachedInput || !lastResult) {
        return null;
      }
      const updates: Record<string, ElapsedDeltaEntry> = {};
      let anyUpdate = false;
      const threshold = cachedInput.stuckMinutesThreshold;
      for (const s of lastResult.allSessions) {
        const t = s.terminal;
        const baseMs = t.status_ms || t.created_ms;
        const nextElapsedMs = Math.max(0, msg.nowMs - baseMs);
        const nextStuckMinutes = Math.floor(nextElapsedMs / 60_000);
        const nextIsStuck =
          t.state === "live" &&
          t.status?.state === "working" &&
          nextStuckMinutes >= threshold;
        if (
          formatElapsed(s.elapsedMs) !== formatElapsed(nextElapsedMs) ||
          s.isStuck !== nextIsStuck
        ) {
          updates[s.address] = {
            elapsedMs: nextElapsedMs,
            isStuck: nextIsStuck,
            stuckMinutes: nextStuckMinutes,
          };
          anyUpdate = true;
        }
      }
      if (!anyUpdate) {
        return { id: msg.id, kind: "noop" };
      }
      const patchedByAddr = new Map<string, EnrichedSession>();
      const patchSession = (s: EnrichedSession): EnrichedSession => {
        const u = updates[s.address];
        if (!u) return s;
        let next = patchedByAddr.get(s.address);
        if (!next) {
          next = {
            ...s,
            elapsedMs: u.elapsedMs,
            isStuck: u.isStuck,
            stuckMinutes: u.stuckMinutes,
          };
          patchedByAddr.set(s.address, next);
        }
        return next;
      };
      const mapList = (list: EnrichedSession[]): EnrichedSession[] => {
        let changed = false;
        const out = list.map((s) => {
          const next = patchSession(s);
          if (next !== s) changed = true;
          return next;
        });
        return changed ? out : list;
      };
      const allSessions = mapList(lastResult.allSessions);
      const sessions = mapList(lastResult.sessions);
      const byBucket = {
        needs_you: mapList(lastResult.byBucket.needs_you),
        ready: mapList(lastResult.byBucket.ready),
        running: mapList(lastResult.byBucket.running),
        idle: mapList(lastResult.byBucket.idle),
      };
      const globalRunning = mapList(lastResult.globalRunning);
      const unassignedSessions = mapList(lastResult.unassignedSessions);
      let lanesChanged = false;
      const matrixLanes: MatrixProjectLane[] = lastResult.matrixLanes.map(
        (lane) => {
          let cellsChanged = false;
          const nextCells: MatrixWorktreeCell[] = lane.cells.map((cell) => {
            const nextSessions = mapList(cell.sessions);
            if (nextSessions === cell.sessions) return cell;
            cellsChanged = true;
            return { ...cell, sessions: nextSessions };
          });
          if (!cellsChanged) return lane;
          lanesChanged = true;
          return { ...lane, cells: nextCells };
        }
      );
      lastResult = {
        ...lastResult,
        allSessions,
        sessions,
        byBucket,
        globalRunning,
        unassignedSessions,
        matrixLanes: lanesChanged ? matrixLanes : lastResult.matrixLanes,
      };
      return { id: msg.id, kind: "elapsed_delta", updates };
    }

    return null;
  };
}

/** Stateful processor returning full `DashboardWorkerResult` (preserved for backwards-compatible tests). */
export function createDashboardWorkerSession() {
  let cachedInput: DashboardComputeInput | null = null;
  let lastResult: DashboardWorkerResult | null = null;
  const digestHoldByAddr = new Map<string, LiveDigestHoldEntry>();

  return (msg: DashboardWorkerMessage): DashboardWorkerResult | null => {
    if (!msg.kind || msg.kind === "full") {
      cachedInput = msg.payload;
      lastResult = applyDigestHoldToResult(
        computeDashboard(cachedInput),
        digestHoldByAddr,
        cachedInput.nowMs
      );
      return lastResult;
    }

    if (msg.kind === "compute_delta") {
      if (!cachedInput) {
        return null;
      }
      const nextPreviews = msg.patch.previews
        ? msg.patch.previews
        : mergePreviewPatch(
            cachedInput.previews,
            msg.changedPreviews,
            msg.removedPreviewAddresses
          );
      cachedInput = {
        ...cachedInput,
        ...msg.patch,
        previews: nextPreviews,
        nowMs: msg.nowMs,
      };
      lastResult = applyDigestHoldToResult(
        computeDashboard(cachedInput),
        digestHoldByAddr,
        msg.nowMs
      );
      return lastResult;
    }

    if (msg.kind === "patch_previews") {
      if (!cachedInput || !lastResult) {
        return null;
      }
      const nextPreviews = mergePreviewPatch(
        cachedInput.previews,
        msg.changedPreviews,
        msg.removedAddresses
      );
      cachedInput = {
        ...cachedInput,
        previews: nextPreviews,
        nowMs: msg.nowMs,
      };
      const outcome = patchDashboardPreviewsDetailed(
        lastResult,
        cachedInput,
        msg.changedPreviews,
        msg.removedAddresses,
        msg.nowMs,
        digestHoldByAddr
      );
      if (outcome) {
        lastResult = outcome.result;
        return lastResult;
      }
      lastResult = applyDigestHoldToResult(
        computeDashboard(cachedInput),
        digestHoldByAddr,
        msg.nowMs
      );
      return lastResult;
    }

    return null;
  };
}
