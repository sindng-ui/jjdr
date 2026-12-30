import type { ReviewModelTier, TerminalInfo } from "../types/domain";
import type {
  FlowAutopilotPauseReason,
  FlowPromptKind,
  FlowStageId,
  FlowStageStatus,
  FlowState,
} from "../types/flow";
import {
  FLOW_STAGE_NOTE_CREATING_PR,
  FLOW_STAGE_NOTE_NO_CHANGES,
} from "../types/flow";
import {
  getEffectiveFlowPipeline,
  getFlowStageDescriptor,
  getNextActiveStage,
} from "./flowRegistry";
import { normalizeGithubHandle } from "./teamReviews";
import { MAX_TRACKED_BUCKETS, setLruEntry } from "./flowSyncHelpers";
import { isPlainShellTerminal, normalizePath } from "../workers/dashboardLogic";

export const MAX_AUTOPILOT_SELF_REVIEW_FIXES = 2;
export const AUTOPILOT_STAGE_HANDOFF_DELAY_MS = 5_000;
export const AUTOPILOT_DISPATCH_BARRIER_MS = 8_000;
export const AUTOPILOT_NO_RESPONSE_TIMEOUT_MS = 18_000;
export const AUTOPILOT_PERMISSION_GRACE_MS = 4_000;
export const AUTOPILOT_SESSION_LOST_GRACE_MS = 3_500;

// Bounded per-worktree background dispatch barrier so `useFlowSync` does not
// falsely evaluate an ActionGate turn complete during the 0.3~3s herdr working lag.
const autopilotDispatchBarrierByWt = new Map<string, number>();

export function markFlowAutopilotDispatchBarrier(
  normWt: string,
  durationMs = AUTOPILOT_DISPATCH_BARRIER_MS,
  nowMs = Date.now()
): void {
  if (!normWt) return;
  setLruEntry(
    autopilotDispatchBarrierByWt,
    normWt,
    nowMs + Math.max(0, durationMs),
    MAX_TRACKED_BUCKETS
  );
}

export function isFlowAutopilotDispatchBarrierActive(
  normWt: string,
  nowMs = Date.now()
): boolean {
  const until = autopilotDispatchBarrierByWt.get(normWt);
  if (until === undefined) return false;
  if (nowMs >= until) {
    autopilotDispatchBarrierByWt.delete(normWt);
    return false;
  }
  return true;
}

export function clearFlowAutopilotDispatchBarrier(normWt: string): void {
  autopilotDispatchBarrierByWt.delete(normWt);
}

// Lightweight callback bus for "[지금 진행]" during the 5-second countdown
const immediateAdvanceListeners = new Map<string, () => void>();
const manualResumeSeqByWt = new Map<string, number>();
let manualResumeCounter = 0;

export function markAutopilotManualResume(normWt: string): number {
  if (!normWt) return 0;
  manualResumeCounter += 1;
  setLruEntry(manualResumeSeqByWt, normWt, manualResumeCounter, MAX_TRACKED_BUCKETS);
  return manualResumeCounter;
}

export function getAutopilotManualResumeSeq(normWt: string): number {
  return manualResumeSeqByWt.get(normWt) ?? 0;
}

export function buildAutopilotSelfReviewNudgeKey(
  flow: Pick<FlowState, "id" | "stages" | "autopilot">
): string {
  const rev = flow.stages?.self_review?.doc_revision ?? 0;
  const fixAttempts = flow.autopilot?.self_review_fix_attempts ?? 0;
  return `${flow.id}::self_review::rev=${rev}::fix=${fixAttempts}`;
}

export function registerAutopilotImmediateAdvance(
  normWt: string,
  cb: () => void
): void {
  if (!normWt) return;
  setLruEntry(immediateAdvanceListeners, normWt, cb, MAX_TRACKED_BUCKETS);
}

export function unregisterAutopilotImmediateAdvance(normWt: string): void {
  immediateAdvanceListeners.delete(normWt);
}

export function triggerAutopilotImmediateAdvance(normWt: string): boolean {
  const cb = immediateAdvanceListeners.get(normWt);
  if (!cb) return false;
  cb();
  return true;
}

export function isFlowAutopilotEnabled(
  flow: Pick<FlowState, "autopilot"> | null | undefined
): boolean {
  return Boolean(flow?.autopilot?.enabled);
}

export function isFlowAutopilotRunning(
  flow: Pick<FlowState, "autopilot"> | null | undefined
): boolean {
  return Boolean(
    flow?.autopilot?.enabled && flow.autopilot.status === "running"
  );
}

export function isFlowAutopilotPaused(
  flow: Pick<FlowState, "autopilot"> | null | undefined
): boolean {
  return Boolean(
    flow?.autopilot?.enabled && flow.autopilot.status === "paused"
  );
}

export function isFlowAutopilotWatchable(
  flow: Pick<FlowState, "autopilot"> | null | undefined
): boolean {
  const ap = flow?.autopilot;
  if (!ap?.enabled) return false;
  return ap.status === "running" || (ap.status === "paused" && Boolean(ap.auto_resumable));
}

/**
 * Returns true when an Autopilot-running Flow was already sitting at an actionable
 * handoff state BEFORE this app session booted (`updated_ms < bootedAtMs`), so
 * Autopilot pauses once with `app_restarted` instead of auto-advancing unexpectedly.
 */
export function shouldPauseAutopilotOnAppRestart(
  flow: FlowState,
  isAiRunning: boolean,
  bootedAtMs: number
): boolean {
  if (!isFlowAutopilotRunning(flow) || isAiRunning) return false;
  if (flow.updated_ms >= bootedAtMs) return false;
  const curStatus = flow.stages?.[flow.current_stage]?.status;
  return (
    curStatus === "awaiting_approval" ||
    (curStatus === "pending" && flow.current_stage !== "plan")
  );
}

/**
 * Single O(T) pass indexing the primary live non-shell AI terminal address per normalized
 * worktree path (deterministic earliest `created_ms`, then `address.localeCompare`).
 */
export function buildLiveAiAddressByWorktree(
  terminals: Record<string, TerminalInfo>
): Map<string, string> {
  const bestByWt = new Map<string, TerminalInfo>();
  for (const addr in terminals) {
    const term = terminals[addr];
    if (!term || term.state !== "live") continue;
    if (term.labels?.["jjdr.role"] === "standalone_shell") continue;
    if (isPlainShellTerminal(term)) continue;
    const rawWt = term.labels?.["jjdr.worktree"] || term.cwd;
    if (!rawWt) continue;
    const normWt = normalizePath(rawWt);
    if (!normWt) continue;
    const prev = bestByWt.get(normWt);
    if (!prev) {
      bestByWt.set(normWt, term);
      continue;
    }
    const diff = (term.created_ms || 0) - (prev.created_ms || 0);
    if (diff < 0 || (diff === 0 && term.address.localeCompare(prev.address) < 0)) {
      bestByWt.set(normWt, term);
    }
  }
  const out = new Map<string, string>();
  for (const [normWt, term] of bestByWt.entries()) {
    out.set(normWt, term.address);
  }
  return out;
}

export function getAutopilotGoalStage(
  flow: Pick<FlowState, "pipeline" | "custom_stages">
): FlowStageId {
  const pipeline = getEffectiveFlowPipeline(flow);
  if (pipeline.includes("code_review")) return "code_review";
  if (pipeline.includes("pr")) return "pr";
  return pipeline[pipeline.length - 1] ?? "code_review";
}

export function isStageAfterAutopilotGoal(
  flow: Pick<FlowState, "pipeline" | "custom_stages">,
  stage: FlowStageId
): boolean {
  const pipeline = getEffectiveFlowPipeline(flow);
  const goalStage = getAutopilotGoalStage(flow);
  const stageIdx = pipeline.indexOf(stage);
  const goalIdx = pipeline.indexOf(goalStage);
  if (stageIdx < 0 || goalIdx < 0) return false;
  return stageIdx > goalIdx;
}

export interface AutopilotFavoriteReviewersSelection {
  reviewerIds: string[];
  reviewerTiers: Record<string, ReviewModelTier>;
  backupHandles: string[];
  shortageNote: string | null;
}

/**
 * Selects up to 2 favorite GitHub reviewers for Flow Autopilot:
 * - 1st eligible favorite -> `high` (고급)
 * - 2nd eligible favorite -> `medium` (중급)
 * Strictly excludes self (`myGithubId`), PR author, already-requested reviewers, and explicit `excludeIds`.
 * Any remaining eligible favorites are returned in `backupHandles` for 1-shot 422 fallback replenishment.
 */
export function selectAutopilotFavoriteReviewers(input: {
  favoriteHandles: readonly string[];
  myGithubId?: string | null;
  prAuthorId?: string | null;
  alreadyRequestedIds?: readonly string[];
  excludeIds?: readonly string[];
}): AutopilotFavoriteReviewersSelection {
  const excluded = new Set<string>();
  const addExcl = (raw?: string | null) => {
    const norm = normalizeGithubHandle(raw);
    if (norm) excluded.add(norm);
  };
  addExcl(input.myGithubId);
  addExcl(input.prAuthorId);
  for (const id of input.alreadyRequestedIds ?? []) addExcl(id);
  for (const id of input.excludeIds ?? []) addExcl(id);

  const eligible: string[] = [];
  const seen = new Set<string>();
  for (const raw of input.favoriteHandles) {
    const norm = normalizeGithubHandle(raw);
    if (!norm || excluded.has(norm) || seen.has(norm)) continue;
    seen.add(norm);
    eligible.push(norm);
  }

  if (eligible.length === 0) {
    return {
      reviewerIds: [],
      reviewerTiers: {},
      backupHandles: [],
      shortageNote: null,
    };
  }

  if (eligible.length === 1) {
    const first = eligible[0];
    return {
      reviewerIds: [first],
      reviewerTiers: { [first]: "high" },
      backupHandles: [],
      shortageNote: `즐겨찾기가 1명뿐이어서 @${first}(고급)에게만 리뷰를 요청했습니다.`,
    };
  }

  const first = eligible[0];
  const second = eligible[1];
  return {
    reviewerIds: [first, second],
    reviewerTiers: {
      [first]: "high",
      [second]: "medium",
    },
    backupHandles: eligible.slice(2),
    shortageNote: null,
  };
}

export type AutopilotNextStep =
  | { type: "wait" }
  | {
      type: "transition_stage";
      targetStage: FlowStageId;
      targetLabel: string;
      markCurrent: FlowStageStatus;
    }
  | {
      type: "dispatch_stage";
      kind: FlowPromptKind;
      targetStage: FlowStageId;
      targetLabel: string;
      markCurrent?: FlowStageStatus;
    }
  | {
      type: "dispatch_self_review_fix";
      targetStage: FlowStageId;
      targetLabel: string;
    }
  | { type: "detect_pr" }
  | { type: "request_favorite_reviewers" }
  | { type: "complete"; prNumber: number | null }
  | {
      type: "pause";
      reason: FlowAutopilotPauseReason;
      detail: string;
      autoResumable: boolean;
    };

export interface ResolveAutopilotStageStepInput {
  flow: FlowState;
  hasLiveAiSession: boolean;
  isAiRunning: boolean;
  isEditingDoc: boolean;
  selfReviewNeedsFix?: boolean;
  assignmentsCount: number;
  teamEnabled: boolean;
  trackOutgoing: boolean;
}

/**
 * Pure deterministic planner for the next Autopilot step given current Flow state.
 * Handles dynamic pipelines (including custom stages in any slot and hotfix skips).
 */
export function resolveAutopilotStageStep(
  input: ResolveAutopilotStageStepInput
): AutopilotNextStep {
  const { flow } = input;
  if (!isFlowAutopilotRunning(flow)) {
    return { type: "wait" };
  }
  if (input.isEditingDoc) {
    return { type: "wait" };
  }

  const stage = flow.current_stage;
  if (isStageAfterAutopilotGoal(flow, stage)) {
    return { type: "complete", prNumber: flow.autopilot?.review_requested_pr ?? null };
  }

  const desc = getFlowStageDescriptor(stage, flow);
  const rec = flow.stages?.[stage];
  const status = rec?.status ?? "pending";

  // Goal not entered yet -> wait for user to submit initial Goal
  if (desc.capabilities.supportsGoalEntry && (!flow.goal.trim() || status === "pending")) {
    return { type: "wait" };
  }

  // Stage 5: Code Review -> auto-request favorite reviewers (GitHub API, does not require AI idle)
  if (stage === "code_review") {
    const prNumber = flow.pr_number ?? null;
    if (prNumber == null || !flow.pr_url) {
      return {
        type: "pause",
        reason: "pr_not_detected",
        detail: "PR 정보를 확인할 수 없어 자동 리뷰 요청을 진행할 수 없습니다.",
        autoResumable: false,
      };
    }
    const alreadyRequested =
      flow.autopilot?.review_requested_pr === prNumber ||
      (flow.review_tracker?.request_count ?? 0) > 0 ||
      input.assignmentsCount > 0;
    if (alreadyRequested) {
      return { type: "complete", prNumber };
    }
    if (!input.teamEnabled || !input.trackOutgoing) {
      return {
        type: "pause",
        reason: "team_review_disabled",
        detail: !input.teamEnabled
          ? "Team Reviews 기능이 꺼져 있어 리뷰를 자동 요청할 수 없습니다."
          : "현재 수신 전용 모드여서 리뷰를 자동 요청할 수 없습니다.",
        autoResumable: false,
      };
    }
    return { type: "request_favorite_reviewers" };
  }

  // Stages before code_review require a live AI session when not already completed
  if (input.isAiRunning) {
    return { type: "wait" };
  }
  if (!input.hasLiveAiSession) {
    return {
      type: "pause",
      reason: "session_interrupted",
      detail: "AI 세션이 종료되어 자동 진행을 일시정지했습니다.",
      autoResumable: false,
    };
  }

  // Waiting-for-answer flags raised by useFlowSync / Rust check
  if (flow.waiting_for_answer && status === "active") {
    if (rec?.note === FLOW_STAGE_NOTE_NO_CHANGES) {
      return {
        type: "pause",
        reason: "no_changes",
        detail: "코드 변경이 감지되지 않아 자동 진행을 일시정지했습니다. 터미널을 확인해 주세요.",
        autoResumable: true,
      };
    }
    return {
      type: "pause",
      reason: "human_decision",
      detail: "AI가 사람의 결정이나 답변을 기다리고 있습니다.",
      autoResumable: true,
    };
  }

  // Stage 4: PR creation
  if (stage === "pr") {
    if (flow.pr_number != null) {
      const next = getNextActiveStage(flow, "pr");
      if (!next || isStageAfterAutopilotGoal(flow, next)) {
        return { type: "complete", prNumber: flow.autopilot?.review_requested_pr ?? null };
      }
      const nextDesc = getFlowStageDescriptor(next, flow);
      if (next === "code_review") {
        return {
          type: "transition_stage",
          targetStage: "code_review",
          targetLabel: nextDesc.label,
          markCurrent: "done",
        };
      }
      return {
        type: "dispatch_stage",
        kind: nextDesc.capabilities.enterPromptKind ?? "custom_stage",
        targetStage: next,
        targetLabel: nextDesc.label,
        markCurrent: "done",
      };
    }
    if (status === "active" && rec?.note === FLOW_STAGE_NOTE_CREATING_PR) {
      return { type: "detect_pr" };
    }
    // PR pending or draft ready -> create normal PR immediately
    return {
      type: "dispatch_stage",
      kind: "pr_create",
      targetStage: "pr",
      targetLabel: desc.label,
    };
  }

  // Pending custom stage (for example right after PR creation before code_review)
  if (status === "pending" && desc.capabilities.enterPromptKind) {
    return {
      type: "dispatch_stage",
      kind: desc.capabilities.enterPromptKind,
      targetStage: stage,
      targetLabel: desc.label,
    };
  }

  // Self-review completion: auto-fix up to MAX_AUTOPILOT_SELF_REVIEW_FIXES, else advance
  if (stage === "self_review" && status === "awaiting_approval") {
    if (input.selfReviewNeedsFix) {
      const attempts = flow.autopilot?.self_review_fix_attempts ?? 0;
      if (attempts < MAX_AUTOPILOT_SELF_REVIEW_FIXES) {
        return {
          type: "dispatch_self_review_fix",
          targetStage: "self_review",
          targetLabel: `자체 리뷰 수정 (${attempts + 1}/${MAX_AUTOPILOT_SELF_REVIEW_FIXES})`,
        };
      }
      return {
        type: "pause",
        reason: "self_review_max_fixes",
        detail: `자체 리뷰 자동 수정을 ${MAX_AUTOPILOT_SELF_REVIEW_FIXES}회 진행했지만 지적사항이 남아 확인이 필요합니다.`,
        autoResumable: false,
      };
    }
  }

  // Completed doc_gate / action_gate (`awaiting_approval` or `done`) -> advance to next active stage
  if (status === "awaiting_approval" || status === "done") {
    const next = getNextActiveStage(flow, stage);
    if (!next || isStageAfterAutopilotGoal(flow, next)) {
      return { type: "complete", prNumber: flow.autopilot?.review_requested_pr ?? null };
    }
    const nextDesc = getFlowStageDescriptor(next, flow);
    if (next === "pr") {
      return {
        type: "dispatch_stage",
        kind: "pr_create",
        targetStage: "pr",
        targetLabel: "PR 생성",
        markCurrent: "done",
      };
    }
    if (next === "code_review") {
      return {
        type: "transition_stage",
        targetStage: "code_review",
        targetLabel: nextDesc.label,
        markCurrent: "done",
      };
    }
    const kind = nextDesc.capabilities.enterPromptKind;
    if (!kind) {
      return { type: "complete", prNumber: flow.autopilot?.review_requested_pr ?? null };
    }
    return {
      type: "dispatch_stage",
      kind,
      targetStage: next,
      targetLabel: nextDesc.label,
      markCurrent: "done",
    };
  }

  return { type: "wait" };
}

export interface AutopilotPauseDisplayInfo {
  title: string;
  detail: string;
  showReviewerPickerAction?: boolean;
}

export function formatAutopilotPauseBanner(
  reason?: FlowAutopilotPauseReason | null,
  detail?: string | null
): AutopilotPauseDisplayInfo {
  const custom = detail?.trim();
  switch (reason) {
    case "human_decision":
      return {
        title: "사람 결정 대기",
        detail: custom || "AI가 질문을 남기고 답변을 기다리고 있습니다.",
      };
    case "permission_pending":
      return {
        title: "권한 승인 대기",
        detail: custom || "우측 터미널에서 명령/편집 권한 승인이 필요합니다.",
      };
    case "security_warning":
      return {
        title: "보안 경고 감지",
        detail: custom || "보안 경고가 감지되어 자동 진행을 멈췄습니다.",
      };
    case "no_changes":
      return {
        title: "코드 변경 없음",
        detail: custom || "구현 단계에서 코드 변경이 감지되지 않아 멈췄습니다.",
      };
    case "missing_doc":
      return {
        title: "단계 문서 미생성",
        detail: custom || "단계 산출물 마크다운 파일이 생성되지 않아 멈췄습니다.",
      };
    case "self_review_max_fixes":
      return {
        title: "자체 리뷰 수정 한도 도달",
        detail:
          custom ||
          `자체 리뷰 자동 수정(${MAX_AUTOPILOT_SELF_REVIEW_FIXES}회) 후에도 이슈가 남아 확인이 필요합니다.`,
      };
    case "pr_not_detected":
      return {
        title: "PR 미감지",
        detail: custom || "생성된 PR을 찾지 못했습니다. 터미널이나 GitHub에서 확인해 주세요.",
      };
    case "pr_is_draft":
      return {
        title: "Draft PR 정지",
        detail: custom || "Draft PR에는 자동 리뷰를 요청할 수 없습니다.",
      };
    case "no_favorite_reviewers":
      return {
        title: "즐겨찾기 리뷰어 없음",
        detail: custom || "이 레포에 등록된 즐겨찾기 리뷰어가 없어 수동 지정이 필요합니다.",
        showReviewerPickerAction: true,
      };
    case "team_review_disabled":
      return {
        title: "팀 리뷰 비활성",
        detail: custom || "Team Reviews가 꺼져 있거나 수신 전용 모드여서 리뷰 요청을 중단했습니다.",
      };
    case "review_request_failed":
      return {
        title: "리뷰 요청 실패",
        detail: custom || "자동 리뷰 요청 중 오류가 발생했습니다. 수동으로 지정해 주세요.",
        showReviewerPickerAction: true,
      };
    case "session_interrupted":
      return {
        title: "AI 세션 중단",
        detail: custom || "연결된 AI 세션이 종료되어 자동 진행을 멈췄습니다.",
      };
    case "dispatch_no_response":
      return {
        title: "AI 응답 없음",
        detail: custom || "다음 단계 지시 후 AI가 시작되지 않아 안전 정지했습니다.",
      };
    case "terminal_error":
      return {
        title: "터미널 오류",
        detail: custom || "AI 터미널에서 오류가 감지되어 자동 진행을 멈췄습니다.",
      };
    case "user_manual_jump":
      return {
        title: "수동 단계 이동",
        detail: custom || "단계를 수동으로 이동해 자동 진행을 일시정지했습니다.",
      };
    case "app_restarted":
      return {
        title: "앱 재시작 보류",
        detail:
          custom ||
          "앱 재시작 직후 안전을 위해 자동 진행을 일시정지했습니다.",
      };
    case "user_paused":
    default:
      return {
        title: "일시정지됨",
        detail: custom || "자동 진행이 일시정지되었습니다.",
      };
  }
}
