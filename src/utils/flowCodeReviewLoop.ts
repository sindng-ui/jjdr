import type { FlowReviewEvent, FlowStageId } from "../types/flow";
import type { FlowPrReviewState } from "../components/flow/FlowDecisionHeroCard";

/**
 * Current actionable phase inside the repeating Stage 5 (`code_review`) loop:
 * ① 리뷰 요청 (`request_review` / `waiting_review`)
 * → ② 지적사항 수정 (`needs_fix`)
 * → ③ 재리뷰 요청 (`ready_rerequest`) ↻
 * → 완료 (`approved`)
 */
export type CodeReviewLoopPhase =
  | "request_review"
  | "waiting_review"
  | "needs_fix"
  | "ready_rerequest"
  | "approved";

export interface ResolveCodeReviewLoopPhaseInput {
  assignmentCount: number;
  prReviewState: FlowPrReviewState;
  hasUnrequestedNewCommit: boolean;
  events?: readonly FlowReviewEvent[] | null;
}

export interface CodeReviewLoopPhaseInfo {
  phase: CodeReviewLoopPhase;
  /** Active step index in the 3-step repeating loop (1, 2, or 3; 0 when fully approved). */
  activeStep: 0 | 1 | 2 | 3;
  /** True when an AI fix was dispatched more recently than the latest feedback event, before push is detected. */
  awaitingPushAfterFix: boolean;
}

export function resolveCodeReviewLoopPhase(
  input: ResolveCodeReviewLoopPhaseInput
): CodeReviewLoopPhaseInfo {
  const { assignmentCount, prReviewState, hasUnrequestedNewCommit, events } = input;

  if (assignmentCount === 0) {
    return { phase: "request_review", activeStep: 1, awaitingPushAfterFix: false };
  }

  if (prReviewState === "approved" && !hasUnrequestedNewCommit) {
    return { phase: "approved", activeStep: 0, awaitingPushAfterFix: false };
  }

  if (hasUnrequestedNewCommit) {
    return { phase: "ready_rerequest", activeStep: 3, awaitingPushAfterFix: false };
  }

  if (prReviewState === "feedback") {
    let lastFixTs = 0;
    let lastFeedbackTs = 0;
    if (events && events.length > 0) {
      for (const ev of events) {
        if (ev.kind === "fix_dispatched" && ev.ts_ms > lastFixTs) {
          lastFixTs = ev.ts_ms;
        } else if (ev.kind === "feedback_received" && ev.ts_ms > lastFeedbackTs) {
          lastFeedbackTs = ev.ts_ms;
        }
      }
    }
    return {
      phase: "needs_fix",
      activeStep: 2,
      awaitingPushAfterFix: lastFixTs > 0 && lastFixTs >= lastFeedbackTs,
    };
  }

  return { phase: "waiting_review", activeStep: 1, awaitingPushAfterFix: false };
}

const FIX_INTENT_RE =
  /\b(fix|address|resolve|respond|apply|patch|feedback|comment|reply|remediate)\b|수정|반영|대응/i;
const REVIEWER_INTENT_RE =
  /(^|[\/_\-\s])(pr[\-_]?review|code[\-_]?review|self[\-_]?review|review[\-_]?pr|final[\-_]?check|audit)($|[\/_\-\s])/i;

/**
 * Non-blocking friendly check warning users when they accidentally register a *reviewing* skill
 * (like `/pr-review` or `/code-review`) in Stage 5 (`code_review`), where the registered skill is
 * actually executed to *fix/address* review feedback on their own PR.
 */
export function detectPossiblyMisconfiguredCodeReviewSkill(
  rawSkill: string | null | undefined
): string | null {
  const trimmed = (rawSkill ?? "").trim();
  if (!trimmed) return null;
  if (FIX_INTENT_RE.test(trimmed)) return null;
  if (REVIEWER_INTENT_RE.test(trimmed)) {
    return "이 칸은 리뷰 수행이 아니라 '내 PR 리뷰 지적사항 수정' 시 실행되는 스킬입니다. (예: /pr-fix)";
  }
  return null;
}

export function getStageSkillPlaceholder(stageId: FlowStageId): string {
  switch (stageId) {
    case "plan":
      return "계획 스킬 (예: /plan)";
    case "build":
      return "구현 스킬 (선택)";
    case "self_review":
      return "자체 리뷰 스킬 (예: /final-check)";
    case "pr":
      return "PR 생성 스킬 (선택)";
    case "code_review":
      return "지적사항 수정 스킬 (예: /pr-fix)";
    case "cleanup":
      return "회고 요약 스킬 (선택)";
    default:
      return "스킬명 (예: /company-skill)";
  }
}

export function getStageSkillRoleHint(stageId: FlowStageId): string | null {
  switch (stageId) {
    case "self_review":
      return "PR 전 자체 코드 점검 시 실행";
    case "code_review":
      return "내 PR 리뷰 지적사항 수정 시 실행";
    default:
      return null;
  }
}
