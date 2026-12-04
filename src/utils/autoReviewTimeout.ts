import type { AutoReviewJob } from "../types/domain";

/** 1 hour threshold for notifying the reviewer that an active auto-review has not posted a comment yet. */
export const AUTO_REVIEW_TIMEOUT_MS = 60 * 60 * 1000;

export interface AutoReviewTimeoutAlert {
  id: string;
  requestId: string;
  projectId: string;
  repoUrl: string;
  prNumber: number;
  prTitle: string;
  prUrl: string;
  authorId: string;
  phase: AutoReviewJob["phase"];
  startedMs: number;
  elapsedMs: number;
  terminalAddress: string | null;
  worktreePath: string | null;
}

export function makeAutoReviewTimeoutKey(job: AutoReviewJob): string {
  return `${job.request_id}:${job.created_ms}`;
}

/**
 * True when an incoming auto-review job is still in progress or completed without posting
 * a GitHub comment (`md_only`), i.e. has NOT completed commenting on GitHub yet.
 */
export function isPendingCommentAutoReview(job: AutoReviewJob): boolean {
  if (job.phase === "creating_wt" || job.phase === "reviewing") {
    return true;
  }
  if (job.phase === "ready_for_ack" && job.completion_evidence === "md_only") {
    return true;
  }
  return false;
}

/**
 * Returns newly timed-out auto-review jobs that have exceeded `timeoutMs` (default 1 hour)
 * without completing GitHub commenting and have not yet been alerted.
 */
export function findTimedOutAutoReviewJobs(
  jobs: readonly AutoReviewJob[],
  notifiedKeys: ReadonlySet<string>,
  nowMs: number,
  timeoutMs = AUTO_REVIEW_TIMEOUT_MS
): AutoReviewTimeoutAlert[] {
  const alerts: AutoReviewTimeoutAlert[] = [];
  for (const job of jobs) {
    if (!isPendingCommentAutoReview(job)) continue;
    const key = makeAutoReviewTimeoutKey(job);
    if (notifiedKeys.has(key)) continue;
    const startedMs = job.created_ms;
    if (!startedMs || startedMs <= 0) continue;
    const elapsedMs = nowMs - startedMs;
    if (elapsedMs >= timeoutMs) {
      alerts.push({
        id: `timeout:${key}`,
        requestId: job.request_id,
        projectId: job.project_id,
        repoUrl: job.repo_url,
        prNumber: job.pr_number,
        prTitle: job.pr_title,
        prUrl: job.pr_url,
        authorId: job.author_id,
        phase: job.phase,
        startedMs,
        elapsedMs,
        terminalAddress: job.terminal_address ?? null,
        worktreePath: job.worktree_path ?? null,
      });
    }
  }
  return alerts;
}

/**
 * Computes the next timeout check delay (ms) for active pending-comment auto-reviews.
 * Returns `null` when there are 0 unnotified pending jobs (guarantees 0 idle timers!).
 */
export function computeNextTimeoutCheckDelayMs(
  jobs: readonly AutoReviewJob[],
  notifiedKeys: ReadonlySet<string>,
  nowMs: number,
  timeoutMs = AUTO_REVIEW_TIMEOUT_MS
): number | null {
  let minRemaining: number | null = null;
  for (const job of jobs) {
    if (!isPendingCommentAutoReview(job)) continue;
    const key = makeAutoReviewTimeoutKey(job);
    if (notifiedKeys.has(key)) continue;
    if (!job.created_ms || job.created_ms <= 0) continue;
    const remaining = job.created_ms + timeoutMs - nowMs;
    if (minRemaining === null || remaining < minRemaining) {
      minRemaining = remaining;
    }
  }
  if (minRemaining === null) return null;
  return Math.max(1_000, Math.min(minRemaining, 60_000));
}
