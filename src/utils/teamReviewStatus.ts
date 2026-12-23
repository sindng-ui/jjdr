import type {
  AutoReviewJob,
  ReviewAssignmentStatus,
  ReviewAssignmentView,
  ReviewRequestWithAssignments,
} from "../types/domain";
import { formatCompactElapsed } from "./format";

export type ReviewAssignmentTimingFields =
  | ReviewAssignmentView
  | Pick<ReviewAssignmentView, "status" | "updated_ms" | "requested_at_ms">;

/** Threshold (1 hour) after which an unanswered Outgoing `Requested` reviewer shows a gentle delay hint. */
export const REQUESTED_STALE_WARN_MS = 60 * 60 * 1000;

/**
 * Returns true when an Outgoing reviewer assignment has remained in `requested` state
 * for at least `REQUESTED_STALE_WARN_MS`, signalling possible reviewer PC lock/offline/transient error.
 */
export function isRequestedAssignmentStale(
  a: ReviewAssignmentTimingFields,
  nowMs: number,
  fallbackMs?: number
): boolean {
  if (a.status !== "requested") return false;
  const reqMs = resolveAssignmentRequestedMs(a, fallbackMs);
  if (reqMs <= 0) return false;
  return nowMs - reqMs >= REQUESTED_STALE_WARN_MS;
}

/**
 * Formats the remaining wait time until a backoff-deferred auto-review job retries automatically.
 */
export function formatRetryCountdown(
  nextRetryMs: number,
  nowMs: number
): string {
  const remainingMs = nextRetryMs - nowMs;
  if (remainingMs <= 15_000) return "곧 자동 재시도";
  const mins = Math.ceil(remainingMs / 60_000);
  if (mins <= 1) return "약 1분 후 자동 재시도";
  return `약 ${mins}분 후 자동 재시도`;
}

/** Resolve when a specific reviewer was last requested via jjdr (epoch ms). */
export function resolveAssignmentRequestedMs(
  a: ReviewAssignmentTimingFields,
  fallbackMs?: number
): number {
  if (a.requested_at_ms && a.requested_at_ms > 0) return a.requested_at_ms;
  if (a.updated_ms > 0) return a.updated_ms;
  return fallbackMs ?? 0;
}

/** Resolve the latest jjdr review request timestamp (epoch ms) for an authored PR. */
export function resolvePrLatestRequestedMs(
  item: ReviewRequestWithAssignments
): number {
  if (item.request.requested_at_ms && item.request.requested_at_ms > 0) {
    return item.request.requested_at_ms;
  }
  let maxAssignmentReq = 0;
  for (const a of item.assignments) {
    if (a.requested_at_ms && a.requested_at_ms > maxAssignmentReq) {
      maxAssignmentReq = a.requested_at_ms;
    }
  }
  if (maxAssignmentReq > 0) return maxAssignmentReq;
  return item.request.updated_ms ?? item.request.created_ms;
}

/**
 * Status-aware elapsed anchor for a single reviewer assignment:
 * - `requested`: when the review was requested (`requested_at_ms`)
 * - completed (`commented`/`approved`/`changes_requested`/`dismissed`): when the reviewer responded (`updated_ms`)
 */
export function resolveAssignmentDisplayMs(
  a: ReviewAssignmentTimingFields,
  fallbackMs?: number
): number {
  if (a.status === "requested") {
    return resolveAssignmentRequestedMs(a, fallbackMs);
  }
  if (a.updated_ms > 0) return a.updated_ms;
  return resolveAssignmentRequestedMs(a, fallbackMs);
}

/**
 * Latest real activity timestamp (epoch ms) for an authored PR, considering both
 * PR metadata (`updated_ms`/`requested_at_ms`) and all reviewer verdict/comment timestamps.
 */
export function resolvePrLatestActivityMs(
  item: ReviewRequestWithAssignments
): number {
  let latest = Math.max(
    item.request.updated_ms ?? 0,
    item.request.requested_at_ms ?? 0
  );
  for (const a of item.assignments) {
    if (a.updated_ms > latest) latest = a.updated_ms;
    if (a.requested_at_ms && a.requested_at_ms > latest) {
      latest = a.requested_at_ms;
    }
  }
  return latest > 0 ? latest : item.request.created_ms;
}

/**
 * Status-aware PR-level elapsed anchor for Outgoing rows/cards:
 * uses the latest activity timestamp when any reviewer has responded, or the
 * latest request timestamp while all reviewers are still waiting.
 */
export function resolvePrDisplayActivityMs(
  item: ReviewRequestWithAssignments
): number {
  const hasResponse = item.assignments.some(
    (a) => a.status !== "requested" && a.updated_ms > 0
  );
  if (hasResponse) {
    return resolvePrLatestActivityMs(item);
  }
  return resolvePrLatestRequestedMs(item);
}

function assignmentStatusActionKo(status: ReviewAssignmentStatus): string {
  switch (status) {
    case "approved":
      return "승인";
    case "changes_requested":
      return "수정요청";
    case "commented":
      return "코멘트";
    case "dismissed":
      return "해제";
    default:
      return "요청";
  }
}

/**
 * Builds a concise dual-timestamp tooltip string showing response time, request time,
 * and turnaround duration for completed reviewers (or request wait time for pending reviewers).
 */
export function formatAssignmentElapsedTooltip(
  a: ReviewAssignmentTimingFields,
  nowMs: number,
  fallbackMs?: number
): string {
  const reqMs = resolveAssignmentRequestedMs(a, fallbackMs);
  if (a.status === "requested") {
    return reqMs > 0 ? `요청 ${formatCompactElapsed(nowMs - reqMs)} 전` : "";
  }
  const respMs = resolveAssignmentDisplayMs(a, fallbackMs);
  if (respMs <= 0) return "";
  const parts: string[] = [
    `${assignmentStatusActionKo(a.status)} ${formatCompactElapsed(nowMs - respMs)} 전`,
  ];
  if (reqMs > 0 && Math.abs(respMs - reqMs) >= 60_000) {
    parts.push(`요청 ${formatCompactElapsed(nowMs - reqMs)} 전`);
    if (respMs > reqMs) {
      parts.push(`소요 ${formatCompactElapsed(respMs - reqMs)}`);
    }
  }
  return parts.join(" · ");
}

export interface OutgoingPrStatusSummary {
  shortLabel: string;
  tone: "action" | "run" | "ready" | "warn" | "muted";
  pendingCount: number;
  totalCount: number;
  hasChangesRequested: boolean;
  hasActionableComment: boolean;
}

/**
 * Computes a single traffic-light status summary for an authored open PR
 * used consistently across Companion Rail, Review-Only, and Living Pill.
 * Priority: waiting (`requested`) > `changes_requested` > `dismissed` > `approved` > `commented`.
 */
export function summarizeOutgoingPrStatus(
  assignments: readonly ReviewAssignmentView[]
): OutgoingPrStatusSummary {
  const totalCount = assignments.length;
  let pendingCount = 0;
  let changesCount = 0;
  let dismissedCount = 0;
  let approvedCount = 0;
  let commentedCount = 0;

  for (const a of assignments) {
    if (a.status === "requested") pendingCount += 1;
    else if (a.status === "changes_requested") changesCount += 1;
    else if (a.status === "dismissed") dismissedCount += 1;
    else if (a.status === "approved") approvedCount += 1;
    else if (a.status === "commented") commentedCount += 1;
  }

  const hasChangesRequested = changesCount > 0;
  const hasActionableComment = changesCount > 0 || commentedCount > 0;

  if (pendingCount > 0) {
    return {
      shortLabel: totalCount > 1 ? `대기 ${pendingCount}/${totalCount}` : "대기중",
      tone: "run",
      pendingCount,
      totalCount,
      hasChangesRequested,
      hasActionableComment,
    };
  }
  if (hasChangesRequested) {
    return {
      shortLabel: "수정요청",
      tone: "action",
      pendingCount,
      totalCount,
      hasChangesRequested,
      hasActionableComment,
    };
  }
  if (dismissedCount > 0) {
    return {
      shortLabel: "해제됨",
      tone: "warn",
      pendingCount,
      totalCount,
      hasChangesRequested,
      hasActionableComment,
    };
  }
  if (totalCount > 0 && approvedCount === totalCount) {
    return {
      shortLabel: "승인",
      tone: "ready",
      pendingCount,
      totalCount,
      hasChangesRequested,
      hasActionableComment,
    };
  }
  if (totalCount > 0 && (commentedCount > 0 || approvedCount > 0)) {
    return {
      shortLabel: "완료",
      tone: "ready",
      pendingCount,
      totalCount,
      hasChangesRequested,
      hasActionableComment,
    };
  }
  return {
    shortLabel: "미지정",
    tone: "muted",
    pendingCount,
    totalCount,
    hasChangesRequested,
    hasActionableComment,
  };
}

/** 10-minute grace window before verified `ready_for_ack` auto-reviews are automatically acked & cleaned up. */
export const READY_FOR_ACK_AUTO_ACK_DELAY_MS = 10 * 60 * 1000;

/**
 * Returns true when an auto-review job is eligible for 10-minute automatic ack & cleanup
 * (mirrors Rust `team::auto_ack::is_auto_ack_eligible`).
 */
export function isAutoAckCandidate(
  job: Pick<
    AutoReviewJob,
    "phase" | "review_verified" | "completion_evidence" | "cleanup_stage"
  >
): boolean {
  return (
    job.phase === "ready_for_ack" &&
    job.review_verified === true &&
    (job.completion_evidence === "gh_and_md" ||
      job.completion_evidence === "gh_only") &&
    !job.cleanup_stage
  );
}

/** Format remaining time until automatic ack & cleanup for a verified `ready_for_ack` card. */
export function formatAutoAckCountdown(
  readySinceMs: number,
  nowMs: number = Date.now()
): string {
  const remainingMs = readySinceMs + READY_FOR_ACK_AUTO_ACK_DELAY_MS - nowMs;
  if (remainingMs <= 0) {
    return "곧 자동 확인";
  }
  if (remainingMs < 60_000) {
    return "1분 이내 자동 확인";
  }
  const mins = Math.ceil(remainingMs / 60_000);
  return `약 ${mins}분 후 자동 확인`;
}
