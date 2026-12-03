import type {
  DashboardWorkerResult,
  EnrichedSession,
  MatrixProjectLane,
  MatrixWorktreeCell,
  TerminalPreview,
} from "../types/domain";
import {
  classifyBucket,
  computeDashboard,
  computeSessionDigest,
  type DashboardComputeInput,
} from "./dashboardLogic";

export type DashboardWorkerMessage =
  | { id: number; kind?: "full"; payload: DashboardComputeInput }
  | { id: number; kind: "compute_delta"; patch: Partial<DashboardComputeInput>; nowMs: number }
  | {
      id: number;
      kind: "patch_previews";
      changedPreviews: Record<string, TerminalPreview>;
      removedAddresses?: string[];
      nowMs: number;
    };

/**
 * Incrementally patches `previewLines` inside an existing `DashboardWorkerResult`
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
  const dirtyAddrs = new Set<string>(Object.keys(changedPreviews));
  for (const addr of removedAddresses) dirtyAddrs.add(addr);
  if (dirtyAddrs.size === 0) return prevResult;

  const termByAddr = new Map<string, DashboardComputeInput["terminals"][number]>();
  for (const t of cachedInput.terminals) {
    termByAddr.set(t.address, t);
  }

  const updatedByAddr = new Map<string, EnrichedSession>();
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

    updatedByAddr.set(s.address, {
      ...s,
      previewLines: nextLines,
    });
  }

  if (updatedByAddr.size === 0) {
    return prevResult;
  }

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
    matrixLanes: lanesChanged ? matrixLanes : prevResult.matrixLanes,
    unassignedSessions,
    counts: prevResult.counts,
    globalCounts: prevResult.globalCounts,
    groups: prevResult.groups,
  };
}

/** Stateful processor used inside `dashboardWorker.ts` (and testable in Vitest). */
export function createDashboardWorkerSession() {
  let cachedInput: DashboardComputeInput | null = null;
  let lastResult: DashboardWorkerResult | null = null;

  return (msg: DashboardWorkerMessage): DashboardWorkerResult | null => {
    if (!msg.kind || msg.kind === "full") {
      cachedInput = msg.payload;
      lastResult = computeDashboard(cachedInput);
      return lastResult;
    }

    if (msg.kind === "compute_delta") {
      if (!cachedInput) {
        return null;
      }
      cachedInput = {
        ...cachedInput,
        ...msg.patch,
        nowMs: msg.nowMs,
      };
      lastResult = computeDashboard(cachedInput);
      return lastResult;
    }

    if (msg.kind === "patch_previews") {
      if (!cachedInput || !lastResult) {
        return null;
      }
      const nextPreviews = { ...cachedInput.previews };
      for (const [addr, preview] of Object.entries(msg.changedPreviews)) {
        nextPreviews[addr] = preview;
      }
      if (msg.removedAddresses) {
        for (const addr of msg.removedAddresses) {
          delete nextPreviews[addr];
        }
      }
      cachedInput = {
        ...cachedInput,
        previews: nextPreviews,
        nowMs: msg.nowMs,
      };
      const patched = patchDashboardPreviews(
        lastResult,
        cachedInput,
        msg.changedPreviews,
        msg.removedAddresses,
        msg.nowMs
      );
      if (patched) {
        lastResult = patched;
        return lastResult;
      }
      lastResult = computeDashboard(cachedInput);
      return lastResult;
    }

    return null;
  };
}
