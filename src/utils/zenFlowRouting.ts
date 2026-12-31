import type {
  EnrichedSession,
  ReviewRequestWithAssignments,
  TerminalInfo,
} from "../types/domain";
import type { FlowState } from "../types/flow";
import type { FlowPrReviewState } from "../components/flow/FlowDecisionHeroCard";
import { useAppStore } from "../store/useAppStore";
import { acknowledgeGeminiSession } from "../services/tauriBridge";
import {
  computeSessionDigest,
  isPermissionApprovalPending,
  isPlainShellTerminal,
  normalizePath,
} from "../workers/dashboardLogic";
import { acknowledgeReadySession } from "./sessionAck";
import { resolveCodeReviewLoopPhase } from "./flowCodeReviewLoop";
import { terminalBelongsToWorktree } from "./flowLiveness";

const MAX_FLOW_DISPATCH_ENTRIES = 200;
export const FLOW_DISPATCH_ZEN_GRACE_MS = 6_000;

const lastFlowDispatchAtByWt = new Map<string, number>();

export function markFlowDispatched(worktreePath: string, nowMs = Date.now()): void {
  const normWt = normalizePath(worktreePath);
  if (!normWt) return;
  if (lastFlowDispatchAtByWt.has(normWt)) {
    lastFlowDispatchAtByWt.delete(normWt);
  }
  lastFlowDispatchAtByWt.set(normWt, nowMs);
  if (lastFlowDispatchAtByWt.size > MAX_FLOW_DISPATCH_ENTRIES) {
    const oldest = lastFlowDispatchAtByWt.keys().next().value;
    if (oldest !== undefined) lastFlowDispatchAtByWt.delete(oldest);
  }
}

export function isFlowRecentlyDispatched(
  worktreePath: string,
  nowMs = Date.now()
): boolean {
  const normWt = normalizePath(worktreePath);
  if (!normWt) return false;
  const ts = lastFlowDispatchAtByWt.get(normWt);
  if (ts === undefined) return false;
  if (nowMs - ts < FLOW_DISPATCH_ZEN_GRACE_MS) {
    return true;
  }
  lastFlowDispatchAtByWt.delete(normWt);
  return false;
}

export function clearFlowDispatched(worktreePath: string): void {
  const normWt = normalizePath(worktreePath);
  if (!normWt) return;
  lastFlowDispatchAtByWt.delete(normWt);
}

export function resetFlowDispatchedForTests(): void {
  lastFlowDispatchAtByWt.clear();
}

export interface PartitionedZenInboxSessions {
  quickNeedsYou: EnrichedSession[];
  quickReady: EnrichedSession[];
  flowNeedsYou: EnrichedSession[];
  flowReady: EnrichedSession[];
}

/**
 * Splits Zen Inbox sessions into Quick (non-Flow) cards eligible for `ZenHeroCard`
 * Pebble Slip stamps vs Flow worktree sessions that must NEVER render a stamp card
 * and instead open the Flow workspace directly when user confirmation is needed.
 */
export function partitionZenInboxSessions(
  needsYou: readonly EnrichedSession[],
  ready: readonly EnrichedSession[],
  flowsByWorktree: Readonly<Record<string, FlowState | undefined>>
): PartitionedZenInboxSessions {
  const quickNeedsYou: EnrichedSession[] = [];
  const flowNeedsYou: EnrichedSession[] = [];
  const quickReady: EnrichedSession[] = [];
  const flowReady: EnrichedSession[] = [];

  for (const sess of needsYou) {
    const normWt = normalizePath(sess.worktreePath);
    if (normWt && flowsByWorktree[normWt]) {
      flowNeedsYou.push(sess);
    } else {
      quickNeedsYou.push(sess);
    }
  }

  for (const sess of ready) {
    const normWt = normalizePath(sess.worktreePath);
    if (normWt && flowsByWorktree[normWt]) {
      flowReady.push(sess);
    } else {
      quickReady.push(sess);
    }
  }

  return { quickNeedsYou, quickReady, flowNeedsYou, flowReady };
}

function computePrReviewStateForRouting(
  authoredReview: ReviewRequestWithAssignments | null | undefined
): FlowPrReviewState {
  const assignments = authoredReview?.assignments ?? [];
  if (assignments.length === 0) return "none";
  if (
    assignments.some(
      (a) => a.status === "changes_requested" || a.status === "commented"
    )
  ) {
    return "feedback";
  }
  if (assignments.every((a) => a.status === "approved")) {
    return "approved";
  }
  return "waiting";
}

export interface ShouldFlowAutoOpenInZenInput {
  session: EnrichedSession;
  flow: FlowState | null;
  authoredReview?: ReviewRequestWithAssignments | null;
  teamEnabled?: boolean;
  trackOutgoing?: boolean;
  isDispatchActive?: boolean;
  isAutopilotBarrierActive?: boolean;
  isRecentlyDispatched?: boolean;
}

/**
 * Pure decision gate for whether a Flow worktree session in Zen Mode actually
 * requires user attention in the Flow workspace (`Alt+W`).
 * - Permission/question/error (`needs_you`) ALWAYS opens Flow mode directly (zero Pebble Slip stamp).
 * - Suppresses Autopilot `running`, post-dispatch grace windows, freshly created `plan(pending)`,
 *   `code_review` while `waiting_review` (including Autopilot `completed`), and `cleanup(done)`.
 */
export function shouldFlowSessionAutoOpenInZen(
  input: ShouldFlowAutoOpenInZenInput
): boolean {
  const {
    session,
    flow,
    authoredReview,
    isDispatchActive = false,
    isAutopilotBarrierActive = false,
    isRecentlyDispatched = false,
  } = input;

  if (!flow || !session.projectId) return false;
  if (flow.autopilot?.enabled && flow.autopilot.status === "running") {
    return false;
  }
  if (isDispatchActive || isAutopilotBarrierActive || isRecentlyDispatched) {
    return false;
  }

  if (session.bucket === "needs_you") {
    return true;
  }

  if (session.bucket !== "ready") {
    return false;
  }

  if (flow.current_stage === "plan" && flow.stages.plan?.status === "pending") {
    return false;
  }

  if (flow.current_stage === "cleanup" && flow.stages.cleanup?.status === "done") {
    return false;
  }

  if (flow.current_stage === "code_review") {
    const assignments = authoredReview?.assignments ?? [];
    const prReviewState = computePrReviewStateForRouting(authoredReview);
    const hasUnrequestedNewCommit = Boolean(
      authoredReview?.request.has_unrequested_new_commit
    );
    const loopInfo = resolveCodeReviewLoopPhase({
      assignmentCount: assignments.length,
      prReviewState,
      hasUnrequestedNewCommit,
      events: flow.review_tracker?.events,
    });
    if (loopInfo.phase === "waiting_review") {
      return false;
    }
    if (
      flow.autopilot?.enabled &&
      flow.autopilot.status === "completed" &&
      assignments.length === 0 &&
      flow.autopilot.review_requested_pr != null &&
      flow.autopilot.review_requested_pr === flow.pr_number
    ) {
      return false;
    }
  }

  return true;
}

export interface AcknowledgeWorktreeFlowSessionsOptions {
  address?: string | null;
  playSfx?: boolean;
  incrementDailyCount?: boolean;
  includeNonPermNeedsYou?: boolean;
}

/**
 * Acknowledges all unacked `ready` (and optionally non-permission `needs_you`)
 * AI sessions belonging to a Flow worktree, including raw `terminals` not yet
 * reflected in the 80ms dashboard worker tick. Prevents double-confirmation
 * stamps in Zen and stale green "완료" badges in Radar/Queue after Flow actions.
 */
export function acknowledgeWorktreeFlowSessions(
  worktreePath: string,
  opts: AcknowledgeWorktreeFlowSessionsOptions = {}
): number {
  const normWt = normalizePath(worktreePath);
  if (!normWt) return 0;

  const app = useAppStore.getState();
  const allSessions = app.computed.allSessions;
  const worktreeAiSessions = allSessions.filter(
    (s) =>
      normalizePath(s.worktreePath) === normWt &&
      !isPlainShellTerminal(s.terminal)
  );

  const toAck: EnrichedSession[] = [];
  const seenAddrs = new Set<string>();

  for (const s of worktreeAiSessions) {
    const isEligibleReady = s.bucket === "ready";
    const isEligibleNeedsYou =
      Boolean(opts.includeNonPermNeedsYou) &&
      s.bucket === "needs_you" &&
      !isPermissionApprovalPending(s.terminal);
    if ((isEligibleReady || isEligibleNeedsYou) && !seenAddrs.has(s.address)) {
      seenAddrs.add(s.address);
      toAck.push(s);
    }
  }

  if (opts.address && !seenAddrs.has(opts.address)) {
    const explicit = allSessions.find(
      (s) =>
        s.address === opts.address &&
        !isPlainShellTerminal(s.terminal) &&
        normalizePath(s.worktreePath) === normWt
    );
    if (explicit) {
      seenAddrs.add(explicit.address);
      toAck.push(explicit);
    }
  }

  toAck.forEach((sess, idx) => {
    acknowledgeReadySession(sess, {
      playSfx: idx === 0 && Boolean(opts.playSfx),
      incrementDailyCount: idx === 0 && Boolean(opts.incrementDailyCount),
      showFeedbackToast: false,
    });
  });

  // Also cover raw `terminals` map entries that completed during the 80ms worker lag window
  let rawAcked = 0;
  const latestApp = useAppStore.getState();
  for (const addr in latestApp.terminals) {
    if (seenAddrs.has(addr)) continue;
    const t: TerminalInfo | undefined = latestApp.terminals[addr];
    if (!t || t.state !== "live" || isPlainShellTerminal(t)) continue;
    if (!terminalBelongsToWorktree(t, normWt)) continue;
    const st = (t.status?.state ?? "").trim().toLowerCase();
    const ackTurn = latestApp.ackTurns[addr] ?? 0;
    const previewLines = latestApp.previews[addr]?.lines ?? [];
    const digest = computeSessionDigest(t, previewLines);
    const ackedByTurn = t.turn > 0 && ackTurn >= t.turn;
    const ackedSnap = latestApp.ackedSnapshots[addr];
    const ackedBySnapshot = Boolean(
      ackedSnap &&
        t.turn <= ackedSnap.turn &&
        (t.turn === 0 || !ackedSnap.digest || digest === ackedSnap.digest)
    );
    if (ackedByTurn || ackedBySnapshot) continue;
    const isUnackedDone = st === "done" || (t.turn > 0 && t.turn > ackTurn);
    if (!isUnackedDone) continue;
    latestApp.acknowledgeSession(addr, t.turn, digest);
    void acknowledgeGeminiSession(addr).catch(() => {});
    seenAddrs.add(addr);
    rawAcked += 1;
  }

  return toAck.length + rawAcked;
}
