import type {
  DashboardCounts,
  DashboardWorkerResult,
  EnrichedSession,
  MatrixProjectLane,
  MatrixWorktreeCell,
  ProjectConfig,
  TerminalInfo,
  WorktreeInfo,
} from "../types/domain";
import { formatElapsed } from "./format";

function countsEqual(a: DashboardCounts, b: DashboardCounts): boolean {
  return (
    a.needsYou === b.needsYou &&
    a.ready === b.ready &&
    a.running === b.running &&
    a.idle === b.idle &&
    a.total === b.total
  );
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function recordsEqual(
  a: Record<string, string>,
  b: Record<string, string>
): boolean {
  if (a === b) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (a[k] !== b[k]) return false;
  }
  return true;
}

function terminalVisuallyEqual(a: TerminalInfo, b: TerminalInfo): boolean {
  if (a === b) return true;
  return (
    a.address === b.address &&
    a.name === b.name &&
    a.state === b.state &&
    a.turn === b.turn &&
    a.status_ms === b.status_ms &&
    a.created_ms === b.created_ms &&
    a.finished_ms === b.finished_ms &&
    a.exit_code === b.exit_code &&
    a.title === b.title &&
    a.cwd === b.cwd &&
    a.template === b.template &&
    a.status?.state === b.status?.state &&
    a.status?.kind === b.status?.kind &&
    a.status?.msg === b.status?.msg &&
    a.status?.app === b.status?.app &&
    a.status?.progress === b.status?.progress &&
    a.foreground?.name === b.foreground?.name &&
    a.foreground?.cwd === b.foreground?.cwd &&
    recordsEqual(a.labels, b.labels)
  );
}

function worktreeEqual(a: WorktreeInfo | null, b: WorktreeInfo | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.path === b.path &&
    a.head === b.head &&
    a.branch === b.branch &&
    a.is_main === b.is_main &&
    a.is_bare === b.is_bare &&
    a.is_detached === b.is_detached &&
    a.is_merged === b.is_merged &&
    (a.rebase_branch ?? null) === (b.rebase_branch ?? null) &&
    a.dirty_count === b.dirty_count &&
    a.added_lines === b.added_lines &&
    a.deleted_lines === b.deleted_lines &&
    stringArraysEqual(a.changed_files, b.changed_files) &&
    stringArraysEqual(a.overlap_files, b.overlap_files)
  );
}

function projectEqual(a: ProjectConfig, b: ProjectConfig): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.repo_path === b.repo_path &&
    a.color === b.color &&
    a.default_branch === b.default_branch &&
    a.default_agent === b.default_agent &&
    a.verify_command === b.verify_command &&
    a.group === b.group
  );
}

function sessionEqual(a: EnrichedSession, b: EnrichedSession): boolean {
  if (a === b) return true;
  return (
    a.address === b.address &&
    a.bucket === b.bucket &&
    a.isStuck === b.isStuck &&
    a.stuckMinutes === b.stuckMinutes &&
    a.unackedDone === b.unackedDone &&
    a.projectId === b.projectId &&
    a.projectName === b.projectName &&
    a.projectColor === b.projectColor &&
    a.projectGroup === b.projectGroup &&
    a.worktreePath === b.worktreePath &&
    a.branch === b.branch &&
    a.queuedCount === b.queuedCount &&
    a.agentLabel === b.agentLabel &&
    a.worktreeSessionCount === b.worktreeSessionCount &&
    formatElapsed(a.elapsedMs) === formatElapsed(b.elapsedMs) &&
    a.liveDigest === b.liveDigest &&
    (a.liveDigestStage ?? null) === (b.liveDigestStage ?? null) &&
    stringArraysEqual(a.previewLines, b.previewLines) &&
    worktreeEqual(a.worktree, b.worktree) &&
    terminalVisuallyEqual(a.terminal, b.terminal)
  );
}

function reuseArrayIfIdentical<T>(prev: T[], next: T[]): T[] {
  if (prev.length !== next.length) return next;
  for (let i = 0; i < prev.length; i++) {
    if (prev[i] !== next[i]) return next;
  }
  return prev;
}

/**
 * Reconciles a freshly structured-cloned `DashboardWorkerResult` against the previous
 * store snapshot so unchanged lanes, cells, sessions, counts, and groups keep identical
 * JS object references — preserving `React.memo` across the entire board.
 */
export function reconcileDashboardResult(
  prev: DashboardWorkerResult,
  next: DashboardWorkerResult
): DashboardWorkerResult {
  const prevByAddr = new Map<string, EnrichedSession>();
  for (const s of prev.allSessions) {
    prevByAddr.set(s.address, s);
  }
  // Also index deduped card representatives that may carry `worktreeSessionCount`
  const prevQueueByAddr = new Map<string, EnrichedSession>();
  for (const s of prev.sessions) {
    prevQueueByAddr.set(s.address, s);
  }

  const mapSession = (
    s: EnrichedSession,
    preferredMap: Map<string, EnrichedSession>
  ): EnrichedSession => {
    const candidate = preferredMap.get(s.address) ?? prevByAddr.get(s.address);
    if (candidate && sessionEqual(candidate, s)) {
      return candidate;
    }
    return s;
  };

  const allSessionsRaw = next.allSessions.map((s) => mapSession(s, prevByAddr));
  const allSessions = reuseArrayIfIdentical(prev.allSessions, allSessionsRaw);

  // Build map of newly reconciled allSessions so lanes & queue share references
  const reconciledByAddr = new Map<string, EnrichedSession>();
  for (const s of allSessions) {
    reconciledByAddr.set(s.address, s);
  }

  const mapQueueSession = (s: EnrichedSession): EnrichedSession => {
    const prevQ = prevQueueByAddr.get(s.address);
    if (prevQ && sessionEqual(prevQ, s)) return prevQ;
    const fromAll = reconciledByAddr.get(s.address);
    if (fromAll && sessionEqual(fromAll, s)) return fromAll;
    return s;
  };

  const sessions = reuseArrayIfIdentical(
    prev.sessions,
    next.sessions.map(mapQueueSession)
  );
  const reconciledQueueByAddr = new Map<string, EnrichedSession>();
  for (const s of sessions) {
    reconciledQueueByAddr.set(s.address, s);
  }
  const reuseBucketSession = (s: EnrichedSession): EnrichedSession =>
    reconciledQueueByAddr.get(s.address) ?? mapQueueSession(s);

  const byBucket = {
    needs_you: reuseArrayIfIdentical(
      prev.byBucket.needs_you,
      next.byBucket.needs_you.map(reuseBucketSession)
    ),
    ready: reuseArrayIfIdentical(
      prev.byBucket.ready,
      next.byBucket.ready.map(reuseBucketSession)
    ),
    running: reuseArrayIfIdentical(
      prev.byBucket.running,
      next.byBucket.running.map(reuseBucketSession)
    ),
    idle: reuseArrayIfIdentical(
      prev.byBucket.idle,
      next.byBucket.idle.map(reuseBucketSession)
    ),
  };
  const sameByBucket =
    byBucket.needs_you === prev.byBucket.needs_you &&
    byBucket.ready === prev.byBucket.ready &&
    byBucket.running === prev.byBucket.running &&
    byBucket.idle === prev.byBucket.idle;

  const prevGlobalRunByAddr = new Map<string, EnrichedSession>();
  for (const s of prev.globalRunning) {
    prevGlobalRunByAddr.set(s.address, s);
  }
  const globalRunning = reuseArrayIfIdentical(
    prev.globalRunning,
    next.globalRunning.map((s) => {
      const prevG = prevGlobalRunByAddr.get(s.address);
      if (prevG && sessionEqual(prevG, s)) return prevG;
      const fromQ = reconciledQueueByAddr.get(s.address);
      if (fromQ && sessionEqual(fromQ, s)) return fromQ;
      const fromAll = reconciledByAddr.get(s.address);
      if (fromAll && sessionEqual(fromAll, s)) return fromAll;
      return s;
    })
  );

  const unassignedSessions = reuseArrayIfIdentical(
    prev.unassignedSessions,
    next.unassignedSessions.map((s) => mapSession(s, reconciledByAddr))
  );

  // Reconcile MatrixProjectLanes & cells
  const prevLaneByProj = new Map<string, MatrixProjectLane>();
  for (const lane of prev.matrixLanes) {
    prevLaneByProj.set(lane.project.id, lane);
  }

  const nextLanesRaw: MatrixProjectLane[] = next.matrixLanes.map((lane) => {
    const prevLane = prevLaneByProj.get(lane.project.id);
    const prevCellByPath = new Map<string, MatrixWorktreeCell>();
    if (prevLane) {
      for (const cell of prevLane.cells) {
        prevCellByPath.set(cell.worktree.path, cell);
      }
    }

    const nextCellsRaw: MatrixWorktreeCell[] = lane.cells.map((cell) => {
      const prevCell = prevCellByPath.get(cell.worktree.path);
      const cellSessions = cell.sessions.map(
        (s) => reconciledByAddr.get(s.address) ?? s
      );
      if (
        prevCell &&
        prevCell.topBucket === cell.topBucket &&
        worktreeEqual(prevCell.worktree, cell.worktree)
      ) {
        const reusedSessions = reuseArrayIfIdentical(
          prevCell.sessions,
          cellSessions
        );
        if (reusedSessions === prevCell.sessions) {
          return prevCell;
        }
        return {
          worktree: prevCell.worktree,
          sessions: reusedSessions,
          topBucket: cell.topBucket,
        };
      }
      return {
        worktree:
          prevCell && worktreeEqual(prevCell.worktree, cell.worktree)
            ? prevCell.worktree
            : cell.worktree,
        sessions: cellSessions,
        topBucket: cell.topBucket,
      };
    });

    if (prevLane && projectEqual(prevLane.project, lane.project)) {
      const reusedCells = reuseArrayIfIdentical(prevLane.cells, nextCellsRaw);
      if (reusedCells === prevLane.cells) {
        return prevLane;
      }
      return { project: prevLane.project, cells: reusedCells };
    }
    return { project: lane.project, cells: nextCellsRaw };
  });

  const matrixLanes = reuseArrayIfIdentical(prev.matrixLanes, nextLanesRaw);
  const counts = countsEqual(prev.counts, next.counts)
    ? prev.counts
    : next.counts;
  const globalCounts = countsEqual(prev.globalCounts, next.globalCounts)
    ? prev.globalCounts
    : next.globalCounts;
  const groups = stringArraysEqual(prev.groups, next.groups)
    ? prev.groups
    : next.groups;

  if (
    allSessions === prev.allSessions &&
    sessions === prev.sessions &&
    sameByBucket &&
    globalRunning === prev.globalRunning &&
    matrixLanes === prev.matrixLanes &&
    unassignedSessions === prev.unassignedSessions &&
    counts === prev.counts &&
    globalCounts === prev.globalCounts &&
    groups === prev.groups
  ) {
    return prev;
  }

  return {
    allSessions,
    sessions,
    byBucket: sameByBucket ? prev.byBucket : byBucket,
    globalRunning,
    matrixLanes,
    unassignedSessions,
    counts,
    globalCounts,
    groups,
  };
}
