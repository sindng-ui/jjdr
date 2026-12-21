import type {
  AutoReviewJob,
  MatrixProjectLane,
  MatrixWorktreeCell,
  ProjectConfig,
} from "../types/domain";
import { normalizePath } from "../workers/dashboardLogic";

export const AUTO_REVIEW_NEST_ID = "__auto_review__";

const AUTO_REVIEW_WT_BASENAME_RE = /-rev-pr(\d+)-[a-z0-9]+$/i;

/**
 * Mirrors Rust `is_auto_review_worktree_dir` (`<repo>-rev-pr<num>-<short_id>`).
 */
export function isAutoReviewWorktreePath(path: string | null | undefined): boolean {
  if (!path) return false;
  const trimmed = path.replace(/[\\/]+$/, "");
  const base = trimmed.split(/[\\/]/).pop() ?? "";
  return AUTO_REVIEW_WT_BASENAME_RE.test(base);
}

/**
 * Extracts PR number from an ephemeral auto-review worktree path (`...-rev-pr<N>-<short_id>`).
 */
export function extractAutoReviewPrNumberFromPath(
  path: string | null | undefined
): number | null {
  if (!path) return null;
  const trimmed = path.replace(/[\\/]+$/, "");
  const base = trimmed.split(/[\\/]/).pop() ?? "";
  const match = AUTO_REVIEW_WT_BASENAME_RE.exec(base);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export interface RadarAutoReviewItem {
  project: ProjectConfig;
  cell: MatrixWorktreeCell;
  job: AutoReviewJob | null;
}

export interface AutoReviewRowStatus {
  label: string;
  tone: "run" | "warn" | "action" | "muted";
  spinning: boolean;
  tooltip: string;
  /** True when the row is actively cleaning up / removing and should hide the `[완료]` CTA. */
  isCleaning: boolean;
}

/**
 * Resolves a clear Korean status badge explaining what an auto-review worktree row is doing
 * during preparation, cleanup/deletion, lock-retry, missing GitHub comment, or transient sync.
 */
export function resolveAutoReviewRowStatus(
  job: AutoReviewJob | null,
  isOptimisticAcking: boolean,
  hasLiveSession = false
): AutoReviewRowStatus | null {
  const stage = job?.cleanup_stage ?? null;

  if (stage === "deleting_worktree") {
    return {
      label: "Worktree 삭제 중",
      tone: "warn",
      spinning: true,
      tooltip: "리뷰 완료 후 임시 Worktree를 삭제하고 있습니다",
      isCleaning: true,
    };
  }
  if (stage === "retrying_delete") {
    return {
      label: "삭제 재시도 중",
      tone: "warn",
      spinning: true,
      tooltip: "파일 잠금 해제 대기 후 임시 Worktree 삭제를 자동으로 재시도 중입니다",
      isCleaning: true,
    };
  }
  if (stage === "delete_failed") {
    return {
      label: "삭제 실패",
      tone: "action",
      spinning: false,
      tooltip:
        "자동 삭제에 실패했습니다 — 우클릭 메뉴에서 수동 삭제하거나 열린 프로세스/폴더를 확인하세요",
      isCleaning: true,
    };
  }
  if (stage === "stopping_session" || job?.phase === "cleaning_up" || isOptimisticAcking) {
    return {
      label: "세션 종료 중",
      tone: "muted",
      spinning: true,
      tooltip: "자동 리뷰 AI 세션을 종료하고 임시 Worktree 정리를 준비 중입니다",
      isCleaning: true,
    };
  }
  if (job?.phase === "acked") {
    return {
      label: "정리 동기화 중",
      tone: "muted",
      spinning: true,
      tooltip: "Worktree 정리 완료 후 목록을 동기화하고 있습니다",
      isCleaning: true,
    };
  }
  if (job?.phase === "failed" && job.completion_evidence === "gh_missing") {
    return {
      label: "GH 미등록",
      tone: "action",
      spinning: false,
      tooltip:
        job.last_error ||
        "GitHub PR 코멘트가 등록되지 않아 완료 처리되지 않았으며 Worktree가 보존되었습니다",
      isCleaning: false,
    };
  }
  if (job?.phase === "creating_wt") {
    return {
      label: "워크트리 준비 중",
      tone: "run",
      spinning: true,
      tooltip: "PR 자동 리뷰용 임시 Worktree를 준비하고 있습니다",
      isCleaning: false,
    };
  }
  if (job?.phase === "queued") {
    return {
      label: "리뷰 대기 중",
      tone: "muted",
      spinning: false,
      tooltip: "동시 실행 상한에 따라 자동 리뷰 순서를 대기 중입니다",
      isCleaning: false,
    };
  }
  if (job === null && !hasLiveSession) {
    return {
      label: "정리 대기 중",
      tone: "muted",
      spinning: false,
      tooltip: "임시 자동 리뷰 Worktree가 남아 있습니다 — 동기화 중이거나 우클릭으로 삭제할 수 있습니다",
      isCleaning: false,
    };
  }
  return null;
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
        // Keep auto-review worktree visible continuously through `cleaning_up` / `acked`
        // until the worktree is actually removed from `worktreesByProject` (zero disappear/reappear blink).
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
