import type {
  AutoReviewJob,
  ReviewAssignmentView,
  ReviewRequestWithAssignments,
} from "../types/domain";

export interface AutoReturnDecision {
  shouldReturn: boolean;
  nextBaselineKeys: Set<string>;
  newlyArrivedKey: string | null;
}

/**
 * Edge-triggered auto-return detector for Zen Reviews tab.
 */
export function shouldAutoReturnFromReviews(
  baselineKeys: ReadonlySet<string>,
  currentInboxKeys: readonly string[]
): AutoReturnDecision {
  const currentSet = new Set(currentInboxKeys);
  let newlyArrivedKey: string | null = null;
  for (const key of currentInboxKeys) {
    if (!baselineKeys.has(key)) {
      newlyArrivedKey = key;
      break;
    }
  }
  const nextBaselineKeys = new Set<string>();
  for (const key of baselineKeys) {
    if (currentSet.has(key)) {
      nextBaselineKeys.add(key);
    }
  }
  return {
    shouldReturn: newlyArrivedKey !== null,
    nextBaselineKeys,
    newlyArrivedKey,
  };
}

export interface TeamReviewsSummary {
  outgoingTotal: number;
  outgoingActive: number;
  outgoingAttention: number;
  outgoingCompleted: number;
  incomingTotal: number;
  incomingReady: number;
  incomingActive: number;
  incomingFailed: number;
  totalBadgeCount: number;
  hasAttention: boolean;
}

function isAssignmentAttention(a: ReviewAssignmentView): boolean {
  return a.status === "changes_requested" || a.status === "dismissed";
}

function isAssignmentPending(a: ReviewAssignmentView): boolean {
  return a.status === "requested";
}

function isAssignmentCompleted(a: ReviewAssignmentView): boolean {
  return a.status === "approved" || a.status === "commented";
}

export function summarizeTeamReviews(
  authoredReviews: readonly ReviewRequestWithAssignments[],
  autoReviewJobs: readonly AutoReviewJob[]
): TeamReviewsSummary {
  let outgoingActive = 0;
  let outgoingAttention = 0;
  let outgoingCompleted = 0;

  for (const item of authoredReviews) {
    const active = item.assignments.some(isAssignmentPending);
    const attention = item.assignments.some(isAssignmentAttention);
    const allCompleted =
      item.assignments.length > 0 && item.assignments.every(isAssignmentCompleted);

    if (active) outgoingActive++;
    else if (attention) outgoingAttention++;
    if (allCompleted) outgoingCompleted++;
  }

  let incomingReady = 0;
  let incomingActive = 0;
  let incomingFailed = 0;

  for (const job of autoReviewJobs) {
    if (job.phase === "ready_for_ack") incomingReady++;
    else if (
      job.phase === "reviewing" ||
      job.phase === "creating_wt" ||
      job.phase === "queued"
    ) {
      incomingActive++;
    } else if (job.phase === "failed") {
      incomingFailed++;
    }
  }

  const totalBadgeCount =
    incomingReady + incomingActive + incomingFailed + outgoingActive + outgoingAttention;
  const hasAttention =
    incomingReady > 0 || incomingFailed > 0 || outgoingAttention > 0;

  return {
    outgoingTotal: authoredReviews.length,
    outgoingActive,
    outgoingAttention,
    outgoingCompleted,
    incomingTotal: autoReviewJobs.length,
    incomingReady,
    incomingActive,
    incomingFailed,
    totalBadgeCount,
    hasAttention,
  };
}

function outgoingPriority(item: ReviewRequestWithAssignments): number {
  if (item.assignments.some(isAssignmentAttention)) return 0;
  if (item.assignments.some(isAssignmentPending)) return 1;
  if (item.assignments.length === 0) return 2;
  if (item.assignments.some(isAssignmentCompleted)) return 3;
  return 4;
}

export function sortOutgoingReviews(
  reviews: readonly ReviewRequestWithAssignments[]
): ReviewRequestWithAssignments[] {
  return [...reviews].sort((a, b) => {
    const pa = outgoingPriority(a);
    const pb = outgoingPriority(b);
    if (pa !== pb) return pa - pb;
    return latestOutgoingTimestampMs(b) - latestOutgoingTimestampMs(a);
  });
}

function incomingPriority(job: AutoReviewJob): number {
  switch (job.phase) {
    case "ready_for_ack":
      return 0;
    case "reviewing":
      return 1;
    case "creating_wt":
      return 2;
    case "queued":
      return 3;
    case "failed":
      return 4;
    case "acked":
      return 5;
    default:
      return 6;
  }
}

export function sortIncomingAutoReviews(
  jobs: readonly AutoReviewJob[]
): AutoReviewJob[] {
  return [...jobs].sort((a, b) => {
    const pa = incomingPriority(a);
    const pb = incomingPriority(b);
    if (pa !== pb) return pa - pb;
    return b.updated_ms - a.updated_ms;
  });
}

export interface PartitionedOutgoingReviews {
  active: ReviewRequestWithAssignments[];
  completed: ReviewRequestWithAssignments[];
  completedTodayCount: number;
}

export interface PartitionedIncomingReviews {
  active: AutoReviewJob[];
  completed: AutoReviewJob[];
  completedTodayCount: number;
}

function getLocalStartOfTodayMs(nowMs = Date.now()): number {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function latestOutgoingTimestampMs(item: ReviewRequestWithAssignments): number {
  let latest = item.request.updated_ms ?? item.request.created_ms;
  for (const a of item.assignments) {
    if (a.updated_ms > latest) latest = a.updated_ms;
  }
  return latest;
}

/**
 * Splits outgoing PR reviews into Active/Attention (top focus zone) and Completed
 * (bottom collapsible history), sorted by priority and newest timestamp.
 */
export function partitionOutgoingReviews(
  reviews: readonly ReviewRequestWithAssignments[],
  nowMs = Date.now()
): PartitionedOutgoingReviews {
  const active: ReviewRequestWithAssignments[] = [];
  const completed: ReviewRequestWithAssignments[] = [];
  const startOfToday = getLocalStartOfTodayMs(nowMs);
  let completedTodayCount = 0;

  for (const item of reviews) {
    const allReviewed =
      item.assignments.length > 0 && item.assignments.every(isAssignmentCompleted);
    if (!allReviewed) {
      active.push(item);
    } else {
      completed.push(item);
      if (latestOutgoingTimestampMs(item) >= startOfToday) {
        completedTodayCount++;
      }
    }
  }

  return {
    active: sortOutgoingReviews(active),
    completed: completed.sort(
      (a, b) => latestOutgoingTimestampMs(b) - latestOutgoingTimestampMs(a)
    ),
    completedTodayCount,
  };
}

/**
 * Splits incoming auto-review jobs into Active/Actionable (top focus zone) and
 * Completed (`acked`, bottom collapsible history).
 */
export function partitionIncomingAutoReviews(
  jobs: readonly AutoReviewJob[],
  nowMs = Date.now()
): PartitionedIncomingReviews {
  const active: AutoReviewJob[] = [];
  const completed: AutoReviewJob[] = [];
  const startOfToday = getLocalStartOfTodayMs(nowMs);
  let completedTodayCount = 0;

  for (const job of jobs) {
    if (job.phase === "acked") {
      completed.push(job);
      if (job.updated_ms >= startOfToday) {
        completedTodayCount++;
      }
    } else {
      active.push(job);
    }
  }

  return {
    active: sortIncomingAutoReviews(active),
    completed: completed.sort((a, b) => b.updated_ms - a.updated_ms),
    completedTodayCount,
  };
}

const REVIEWS_HISTORY_OPEN_KEY = "jjdr.zen_reviews_history_open.v1";

export interface ReviewsHistoryOpenState {
  outgoing: boolean;
  incoming: boolean;
}

export function readReviewsHistoryOpen(): ReviewsHistoryOpenState {
  try {
    const raw = window.localStorage.getItem(REVIEWS_HISTORY_OPEN_KEY);
    if (!raw) return { outgoing: false, incoming: false };
    const parsed = JSON.parse(raw) as Partial<ReviewsHistoryOpenState>;
    return {
      outgoing: Boolean(parsed?.outgoing),
      incoming: Boolean(parsed?.incoming),
    };
  } catch {
    return { outgoing: false, incoming: false };
  }
}

export function writeReviewsHistoryOpen(state: ReviewsHistoryOpenState): void {
  try {
    window.localStorage.setItem(
      REVIEWS_HISTORY_OPEN_KEY,
      JSON.stringify({
        outgoing: Boolean(state.outgoing),
        incoming: Boolean(state.incoming),
      })
    );
  } catch {
    // ignore storage errors
  }
}

export type OutgoingReviewGroupKey = "waiting" | "action_needed" | "other";

export interface OutgoingReviewGroup {
  key: OutgoingReviewGroupKey;
  label: string;
  description: string;
  tone: "run" | "action" | "ready";
  items: ReviewRequestWithAssignments[];
}

export type OutgoingGroupsCollapsedState = Record<OutgoingReviewGroupKey, boolean>;

const OUTGOING_GROUPS_COLLAPSED_KEY = "jjdr.zen_outgoing_groups_collapsed.v1";
const DEFAULT_OUTGOING_GROUPS_COLLAPSED: OutgoingGroupsCollapsedState = {
  waiting: false,
  action_needed: false,
  other: false,
};

export function readOutgoingGroupsCollapsed(): OutgoingGroupsCollapsedState {
  try {
    const raw = window.localStorage.getItem(OUTGOING_GROUPS_COLLAPSED_KEY);
    if (!raw) return { ...DEFAULT_OUTGOING_GROUPS_COLLAPSED };
    const parsed = JSON.parse(raw) as Partial<OutgoingGroupsCollapsedState>;
    return {
      waiting: Boolean(parsed?.waiting),
      action_needed: Boolean(parsed?.action_needed),
      other: Boolean(parsed?.other),
    };
  } catch {
    return { ...DEFAULT_OUTGOING_GROUPS_COLLAPSED };
  }
}

export function writeOutgoingGroupsCollapsed(
  state: OutgoingGroupsCollapsedState
): void {
  try {
    window.localStorage.setItem(
      OUTGOING_GROUPS_COLLAPSED_KEY,
      JSON.stringify({
        waiting: Boolean(state.waiting),
        action_needed: Boolean(state.action_needed),
        other: Boolean(state.other),
      })
    );
  } catch {
    // ignore storage errors
  }
}

/**
 * Classifies an outgoing PR review into one of 3 priority stages:
 * 1. `waiting` ("리뷰 받는 중"): At least one requested reviewer has not responded yet.
 * 2. `action_needed` ("확인 · 수정 필요"): All reviewers responded, and at least one left
 *    `changes_requested`, `dismissed`, or `commented`.
 * 3. `other` ("승인 완료 · 기타"): All remaining PRs (all approved or empty assignments).
 */
export function classifyOutgoingReviewStage(
  item: ReviewRequestWithAssignments
): OutgoingReviewGroupKey {
  if (item.assignments.some((a) => a.status === "requested")) {
    return "waiting";
  }
  if (
    item.assignments.length > 0 &&
    item.assignments.some(
      (a) =>
        a.status === "changes_requested" ||
        a.status === "dismissed" ||
        a.status === "commented"
    )
  ) {
    return "action_needed";
  }
  return "other";
}

/**
 * Groups outgoing PR reviews into the 3 ordered priority buckets (omitting empty buckets).
 */
export function groupOutgoingReviewsByStage(
  reviews: readonly ReviewRequestWithAssignments[]
): OutgoingReviewGroup[] {
  const waiting: ReviewRequestWithAssignments[] = [];
  const actionNeeded: ReviewRequestWithAssignments[] = [];
  const other: ReviewRequestWithAssignments[] = [];

  for (const item of reviews) {
    const stage = classifyOutgoingReviewStage(item);
    if (stage === "waiting") waiting.push(item);
    else if (stage === "action_needed") actionNeeded.push(item);
    else other.push(item);
  }

  waiting.sort(
    (a, b) => latestOutgoingTimestampMs(b) - latestOutgoingTimestampMs(a)
  );
  actionNeeded.sort((a, b) => {
    const rank = (item: ReviewRequestWithAssignments) => {
      if (item.assignments.some((x) => x.status === "changes_requested")) return 0;
      if (item.assignments.some((x) => x.status === "dismissed")) return 1;
      return 2;
    };
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return latestOutgoingTimestampMs(b) - latestOutgoingTimestampMs(a);
  });
  other.sort(
    (a, b) => latestOutgoingTimestampMs(b) - latestOutgoingTimestampMs(a)
  );

  const groups: OutgoingReviewGroup[] = [];
  if (waiting.length > 0) {
    groups.push({
      key: "waiting",
      label: "리뷰 받는 중",
      description: "리뷰어 응답을 기다리고 있는 PR",
      tone: "run",
      items: waiting,
    });
  }
  if (actionNeeded.length > 0) {
    groups.push({
      key: "action_needed",
      label: "확인 · 수정 필요",
      description: "모든 리뷰어 응답 완료 — 코멘트/수정요청 확인 필요",
      tone: "action",
      items: actionNeeded,
    });
  }
  if (other.length > 0) {
    groups.push({
      key: "other",
      label: "승인 완료 · 기타",
      description: "승인 완료 또는 리뷰어 미배정 PR",
      tone: "ready",
      items: other,
    });
  }
  return groups;
}

/**
 * Parse a raw PR number (`"3"`, `"#3"`) or full GitHub/GHE PR URL into a positive PR number.
 */
export function parsePrNumberOrUrl(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const numMatch = trimmed.match(/^#?(\d{1,7})$/);
  if (numMatch) {
    const n = Number.parseInt(numMatch[1], 10);
    return Number.isInteger(n) && n > 0 ? n : null;
  }

  const urlMatch = trimmed.match(/\/(?:pull|pulls)\/(\d{1,7})(?:[/#?]|$)/i);
  if (urlMatch) {
    const n = Number.parseInt(urlMatch[1], 10);
    return Number.isInteger(n) && n > 0 ? n : null;
  }

  return null;
}
