import type {
  AutoReviewJob,
  MatrixProjectLane,
  MatrixWorktreeCell,
  ProjectConfig,
} from "../types/domain";
import { normalizePath } from "../workers/dashboardLogic";

export const AUTO_REVIEW_NEST_ID = "__auto_review__";

const AUTO_REVIEW_WT_BASENAME_RE = /-rev-pr\d+-[a-z0-9]+$/i;

/**
 * Mirrors Rust `is_auto_review_worktree_dir` (`<repo>-rev-pr<num>-<short_id>`).
 */
export function isAutoReviewWorktreePath(path: string | null | undefined): boolean {
  if (!path) return false;
  const trimmed = path.replace(/[\\/]+$/, "");
  const base = trimmed.split(/[\\/]/).pop() ?? "";
  return AUTO_REVIEW_WT_BASENAME_RE.test(base);
}

export interface RadarAutoReviewItem {
  project: ProjectConfig;
  cell: MatrixWorktreeCell;
  job: AutoReviewJob | null;
}

export interface PartitionedRadarLanes {
  autoReviewItems: RadarAutoReviewItem[];
  userLanes: MatrixProjectLane[];
}

function bucketPriority(cell: MatrixWorktreeCell): number {
  let best = 3;
  for (const s of cell.sessions) {
    if (s.bucket === "needs_you") return 0;
    if (s.bucket === "ready") best = Math.min(best, 1);
    else if (s.bucket === "running") best = Math.min(best, 2);
  }
  return best;
}

const EMPTY_AUTO_REVIEW_ITEMS: RadarAutoReviewItem[] = [];

interface PartitionMemoEntry {
  lanes: MatrixProjectLane[];
  autoReviewJobsByWorktree: Record<string, AutoReviewJob>;
  removingWorktreePaths: Record<string, true>;
  result: PartitionedRadarLanes;
}

let lastPartitionMemo: PartitionMemoEntry | null = null;

function sameAutoReviewItems(
  prev: RadarAutoReviewItem[],
  next: RadarAutoReviewItem[]
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (
      prev[i].project !== next[i].project ||
      prev[i].cell !== next[i].cell ||
      prev[i].job !== next[i].job
    ) {
      return false;
    }
  }
  return true;
}

function sameCellsArray(
  prev: MatrixWorktreeCell[],
  next: MatrixWorktreeCell[]
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (prev[i] !== next[i]) return false;
  }
  return true;
}

/**
 * Separates incoming PR auto-review worktrees out of user project lanes so Radar can render
 * them in a dedicated top-level group above user projects (hidden when 0 items exist).
 * Reuses prior unchanged `lane` and `autoReviewItems` references across 280ms preview ticks.
 */
export function partitionRadarLanesForAutoReview(
  lanes: MatrixProjectLane[],
  autoReviewJobsByWorktree: Record<string, AutoReviewJob>,
  removingWorktreePaths: Record<string, true>
): PartitionedRadarLanes {
  if (
    lastPartitionMemo &&
    lastPartitionMemo.lanes === lanes &&
    lastPartitionMemo.autoReviewJobsByWorktree === autoReviewJobsByWorktree &&
    lastPartitionMemo.removingWorktreePaths === removingWorktreePaths
  ) {
    return lastPartitionMemo.result;
  }

  const prevUserLaneById = new Map<string, MatrixProjectLane>();
  if (lastPartitionMemo) {
    for (const prevLane of lastPartitionMemo.result.userLanes) {
      prevUserLaneById.set(prevLane.project.id, prevLane);
    }
  }

  const autoReviewItems: RadarAutoReviewItem[] = [];
  const userLanes: MatrixProjectLane[] = [];

  for (const lane of lanes) {
    let laneModified = false;
    const remainingCells: MatrixWorktreeCell[] = [];
    for (const cell of lane.cells) {
      const normWt = normalizePath(cell.worktree.path);
      if (removingWorktreePaths[normWt]) {
        laneModified = true;
        continue;
      }
      const job = autoReviewJobsByWorktree[normWt] ?? null;
      const hasAutoReviewRole = cell.sessions.some(
        (s) => s.terminal.labels["jjdr.role"] === "auto_review"
      );
      const isAutoReview =
        Boolean(job) ||
        hasAutoReviewRole ||
        (!cell.worktree.is_main && isAutoReviewWorktreePath(cell.worktree.path));

      if (isAutoReview) {
        laneModified = true;
        if (job && (job.phase === "acked" || job.phase === "cleaning_up")) {
          continue;
        }
        autoReviewItems.push({
          project: lane.project,
          cell,
          job,
        });
      } else {
        remainingCells.push(cell);
      }
    }

    if (!laneModified) {
      userLanes.push(lane);
    } else {
      const prevLane = prevUserLaneById.get(lane.project.id);
      if (
        prevLane &&
        prevLane.project === lane.project &&
        sameCellsArray(prevLane.cells, remainingCells)
      ) {
        userLanes.push(prevLane);
      } else {
        userLanes.push({
          ...lane,
          cells: remainingCells,
        });
      }
    }
  }

  autoReviewItems.sort((a, b) => {
    const pa = bucketPriority(a.cell);
    const pb = bucketPriority(b.cell);
    if (pa !== pb) return pa - pb;
    const ta = a.job?.updated_ms ?? 0;
    const tb = b.job?.updated_ms ?? 0;
    return tb - ta;
  });

  let finalAutoReviewItems =
    autoReviewItems.length === 0 ? EMPTY_AUTO_REVIEW_ITEMS : autoReviewItems;
  if (
    lastPartitionMemo &&
    sameAutoReviewItems(
      lastPartitionMemo.result.autoReviewItems,
      finalAutoReviewItems
    )
  ) {
    finalAutoReviewItems = lastPartitionMemo.result.autoReviewItems;
  }

  const result: PartitionedRadarLanes = {
    autoReviewItems: finalAutoReviewItems,
    userLanes,
  };
  lastPartitionMemo = {
    lanes,
    autoReviewJobsByWorktree,
    removingWorktreePaths,
    result,
  };
  return result;
}
