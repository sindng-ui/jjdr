import type { EnrichedSession } from "../types/domain";
import {
  FLOW_STAGE_NOTE_DRAFTING_PR,
  type FlowReviewEventKind,
  type FlowState,
} from "../types/flow";
import { getFlowStageDescriptor } from "./flowRegistry";

export const MAX_TRACKED_BUCKETS = 400;

export function setLruEntry<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  limit: number
): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  if (map.size <= limit) return;
  const drop = map.size - limit;
  let i = 0;
  for (const k of map.keys()) {
    map.delete(k);
    i += 1;
    if (i >= drop) break;
  }
}

const BUCKET_PRIORITY: Record<string, number> = {
  needs_you: 3,
  ready: 2,
  running: 1,
  idle: 0,
};

export function computeWorktreeTopBucket(
  sessions: readonly EnrichedSession[]
): string {
  let best = "idle";
  let bestRank = 0;
  for (const sess of sessions) {
    const rank = BUCKET_PRIORITY[sess.bucket] ?? 0;
    if (rank > bestRank) {
      bestRank = rank;
      best = sess.bucket;
      if (bestRank === 3) break;
    }
  }
  return best;
}

/**
 * Returns true when the user is still on a goal-entry stage without a submitted goal.
 */
export function isEnteringFlowGoal(flow: FlowState | null): boolean {
  if (!flow) return false;
  const desc = getFlowStageDescriptor(flow.current_stage, flow);
  if (!desc.capabilities.supportsGoalEntry) return false;
  return !flow.goal.trim() || flow.stages[flow.current_stage]?.status === "pending";
}

/**
 * Capability-driven decision for whether an AI bucket edge transition should trigger
 * `flowCheckStageDoc` for the Flow's current stage.
 */
export function shouldCheckFlowStageDoc(input: {
  flow: FlowState;
  prevBucket: string | undefined;
  curBucket: string;
  hasLiveAiInWt: boolean;
}): boolean {
  const { flow, prevBucket, curBucket, hasLiveAiInWt } = input;
  const stage = flow.current_stage;
  const desc = getFlowStageDescriptor(stage, flow);
  const stageRec = flow.stages[stage];

  if (!stageRec) return false;
  if (stageRec.status !== "active" && stageRec.status !== "awaiting_approval") {
    return false;
  }
  if (!desc.capabilities.supportsDocCheckOnAiIdle) {
    return false;
  }
  if (desc.docRole === "summary") {
    // Summary docs (e.g. cleanup 05-summary.md) are checked by the active Flow pane, not passive background edges.
    return false;
  }
  if (desc.docRole === "optional_draft") {
    if (flow.pr_number != null || stageRec.note !== FLOW_STAGE_NOTE_DRAFTING_PR) {
      return false;
    }
  }
  if (desc.capabilities.supportsGoalEntry && !flow.goal.trim()) {
    return false;
  }
  // ActionGate stages (e.g., Build) require a live AI session so a crashed/killed terminal
  // triggers `isFlowStageInterrupted` recovery instead of falsely marking completion.
  if (desc.capabilities.requiresLiveAiForCompletion && !hasLiveAiInWt) {
    return false;
  }

  const finishedRunning =
    desc.kind === "action_gate"
      ? (prevBucket === "running" &&
          (curBucket === "ready" || curBucket === "idle")) ||
        (prevBucket !== undefined &&
          prevBucket !== "ready" &&
          curBucket === "ready")
      : ((prevBucket === "running" || prevBucket === "needs_you") &&
          (curBucket === "ready" || curBucket === "idle")) ||
        (prevBucket !== undefined &&
          prevBucket !== "ready" &&
          curBucket === "ready") ||
        (prevBucket === undefined &&
          !desc.capabilities.requiresLiveAiForCompletion &&
          curBucket === "ready");

  return finishedRunning;
}

/**
 * Strict edge predicate for allowing `flow_check_stage_doc` to mark `waiting_for_answer = true`
 * (or trigger the 800ms NTFS flush-grace recheck + conservative Auto-Nudge).
 * Only fires on confirmed live-AI `running -> ready|idle` transitions — never on `needs_you`
 * permission dismissals, passive reads, or startup scans.
 */
export function shouldMarkWaitingForAnswerOnEdge(input: {
  flow: FlowState;
  prevBucket: string | undefined;
  curBucket: string;
  hasLiveAiInWt: boolean;
}): boolean {
  const { flow, prevBucket, curBucket, hasLiveAiInWt } = input;
  if (!hasLiveAiInWt) return false;
  if (prevBucket !== "running") return false;
  if (curBucket !== "ready" && curBucket !== "idle") return false;
  const stage = flow.current_stage;
  const rec = flow.stages?.[stage];
  if (!rec || rec.status !== "active") return false;
  const desc = getFlowStageDescriptor(stage, flow);
  if (desc.capabilities.supportsGoalEntry && !flow.goal.trim()) return false;
  return Boolean(
    desc.capabilities.supportsWaitingForAnswer ||
      (desc.kind === "doc_gate" && desc.capabilities.awaitsDocCreationWhileActive)
  );
}

/**
 * Returns true when a Flow carries a stale `waiting_for_answer` flag while its
 * worktree AI session is actively running again.
 */
export function shouldClearStaleWaitingForAnswer(
  flow: Pick<FlowState, "waiting_for_answer">,
  curBucket: string
): boolean {
  return Boolean(flow.waiting_for_answer && curBucket === "running");
}

/**
 * Returns true when an actively running AI session should heal stale Flow stage state:
 * - clears stale `waiting_for_answer`
 * - auto-reverts stale ActionGate `awaiting_approval` back to `active`
 */
export function shouldSyncRunningFlowStage(
  flow: Pick<
    FlowState,
    "waiting_for_answer" | "current_stage" | "stages" | "custom_stages" | "pr_number"
  > | null | undefined,
  curBucket: string
): boolean {
  if (!flow || curBucket !== "running") return false;
  if (flow.waiting_for_answer) return true;
  const desc = getFlowStageDescriptor(flow.current_stage, flow);
  return (
    desc.kind === "action_gate" &&
    flow.stages?.[flow.current_stage]?.status === "awaiting_approval"
  );
}

/**
 * Confirmation grace delay before flipping an ActionGate stage (e.g. `build`)
 * to `awaiting_approval` after a `running -> ready|idle` edge, preventing brief
 * boot or tool-use flickers from falsely marking implementation complete.
 */
export function computeActionGateConfirmDelayMs(
  curBucket: string,
  startedMs: number,
  nowMs: number
): number {
  const elapsed = Math.max(0, nowMs - startedMs);
  if (curBucket === "ready" && elapsed >= 2500) {
    return 250;
  }
  return Math.max(1200, 2500 - elapsed);
}

export interface PendingFlowReviewEventSpec {
  kind: FlowReviewEventKind;
  reviewers: string[];
  summary: string;
  dedupeKey: string;
  cacheKey: string;
}

/**
 * Pure diff collector for outgoing GitHub review assignments -> `flowRecordReviewEvent` items.
 */
export function collectPendingReviewEvents(input: {
  normWt: string;
  flow: FlowState;
  assignments: ReadonlyArray<{
    reviewer_id: string;
    status: string;
    updated_ms?: number | null;
    requested_at_ms?: number | null;
  }>;
  requestUpdatedMs?: number | null;
  requestCreatedMs?: number | null;
  recordedKeys: ReadonlyMap<string, true>;
}): PendingFlowReviewEventSpec[] {
  const { normWt, flow, assignments, requestUpdatedMs, requestCreatedMs, recordedKeys } =
    input;
  if (
    (flow.current_stage !== "code_review" && flow.pr_number == null) ||
    assignments.length === 0
  ) {
    return [];
  }

  const tracker = flow.review_tracker;
  const existingIds = new Set((tracker?.events ?? []).map((e) => e.id));
  let lastReqTs = 0;
  for (const ev of tracker?.events ?? []) {
    if (ev.kind === "requested" && ev.ts_ms > lastReqTs) {
      lastReqTs = ev.ts_ms;
    }
  }

  const pending: PendingFlowReviewEventSpec[] = [];
  const emittedCacheKeys = new Set<string>();

  for (const a of assignments) {
    const reviewer = a.reviewer_id;
    if (a.status === "changes_requested" || a.status === "commented") {
      const ts = a.updated_ms || requestUpdatedMs || 0;
      const dedupeKey = `fb:${reviewer.toLowerCase()}:${ts}`;
      const cacheKey = `${normWt}::${dedupeKey}`;
      if (
        ts > 0 &&
        !existingIds.has(dedupeKey) &&
        !recordedKeys.has(cacheKey) &&
        !emittedCacheKeys.has(cacheKey)
      ) {
        emittedCacheKeys.add(cacheKey);
        const label =
          a.status === "changes_requested"
            ? `@${reviewer} 수정 요청`
            : `@${reviewer} 코멘트 등록`;
        pending.push({
          kind: "feedback_received",
          reviewers: [reviewer],
          summary: label,
          dedupeKey,
          cacheKey,
        });
      }
    } else if (a.status === "approved") {
      const ts = a.updated_ms || requestUpdatedMs || 0;
      const dedupeKey = `app:${reviewer.toLowerCase()}:${ts}`;
      const cacheKey = `${normWt}::${dedupeKey}`;
      if (
        ts > 0 &&
        !existingIds.has(dedupeKey) &&
        !recordedKeys.has(cacheKey) &&
        !emittedCacheKeys.has(cacheKey)
      ) {
        emittedCacheKeys.add(cacheKey);
        pending.push({
          kind: "approved",
          reviewers: [reviewer],
          summary: `@${reviewer} 리뷰 승인`,
          dedupeKey,
          cacheKey,
        });
      }
    } else if (a.status === "requested") {
      const reqTs = a.requested_at_ms || requestCreatedMs || 0;
      const dedupeKey = `req_ext:${Math.floor(reqTs / 10_000)}`;
      const cacheKey = `${normWt}::${dedupeKey}`;
      const withinRecentLocalBatch =
        lastReqTs > 0 && Math.abs(reqTs - lastReqTs) <= 15_000;
      if (
        reqTs > 0 &&
        !withinRecentLocalBatch &&
        !existingIds.has(dedupeKey) &&
        !recordedKeys.has(cacheKey) &&
        !emittedCacheKeys.has(cacheKey)
      ) {
        emittedCacheKeys.add(cacheKey);
        const batchReviewers = assignments
          .filter((x) => x.status === "requested")
          .map((x) => x.reviewer_id);
        const text = batchReviewers.map((r) => `@${r}`).join(", ");
        pending.push({
          kind: "requested",
          reviewers: batchReviewers,
          summary: `${text} 리뷰 요청`,
          dedupeKey,
          cacheKey,
        });
      }
    }
  }

  return pending;
}
