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

/**
 * Separates incoming PR auto-review worktrees out of user project lanes so Radar can render
 * them in a dedicated top-level group above user projects (hidden when 0 items exist).
 */
export function partitionRadarLanesForAutoReview(
  lanes: MatrixProjectLane[],
  autoReviewJobsByWorktree: Record<string, AutoReviewJob>,
  removingWorktreePaths: Record<string, true>
): PartitionedRadarLanes {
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

    // Preserve original `lane` object reference when unchanged so `React.memo(RadarProjectNest)`
    // skips re-rendering untouched projects on every 280ms preview tick.
    userLanes.push(
      laneModified
        ? {
            ...lane,
            cells: remainingCells,
          }
        : lane
    );
  }

  autoReviewItems.sort((a, b) => {
    const pa = bucketPriority(a.cell);
    const pb = bucketPriority(b.cell);
    if (pa !== pb) return pa - pb;
    const ta = a.job?.updated_ms ?? 0;
    const tb = b.job?.updated_ms ?? 0;
    return tb - ta;
  });

  return {
    autoReviewItems:
      autoReviewItems.length === 0 ? EMPTY_AUTO_REVIEW_ITEMS : autoReviewItems,
    userLanes,
  };
}
