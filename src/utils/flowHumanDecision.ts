import type { StatusInfo, TerminalInfo } from "../types/domain";
import type {
  FlowAutopilotPauseReason,
  FlowStageId,
  FlowStageKind,
} from "../types/flow";
import {
  isExplicitSecurityWarning,
  isPermissionApprovalPending,
} from "../workers/dashboardLogic";
import { evaluateActionGateTurnOutcome } from "./flowBuildCompletion";
import { detectTerminalPlanOutputWithoutQuestion } from "./flowArtifactRecovery";
import { isTrustFolderPromptVisible } from "./flowWorkspace";

export type FlowHumanDecisionKind =
  | "none"
  | "permission"
  | "security_warning"
  | "question"
  | "error";

export interface FlowHumanDecisionResult {
  kind: FlowHumanDecisionKind;
  reason: FlowAutopilotPauseReason | null;
  detail: string | null;
  autoResumable: boolean;
}

const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

const FATAL_CLI_ERROR_RE =
  /(?:rate\s*limit\s*(?:exceeded|reached)|quota\s*(?:exceeded|exhausted)|usage\s*limit\s*reached|insufficient_quota|credit\s*balance\s*(?:is\s*)?too\s*low|authentication\s*(?:failed|error|required)|401\s+unauthorized|not\s+logged\s+(?:in|into)|please\s+(?:run\s+`?gh\s+auth\s+login`?|log\s*in\s+again)|fatal:\s*could\s+not\s+read\s+(?:username|password))/i;

const FORMAL_STAGE_HANDOFF_QUESTION_RE =
  /^(?:(?:계획서|문서|리뷰|구현|수정|변경)[^?？]{0,40}?(?:작성|완료|준비|반영|마쳤)[^?？]{0,30}?)?(?:이대로\s*(?:진행|구현|적용|승인)할까요|다음\s*단계로?\s*(?:진행|이동|넘어)갈까요|구현을?\s*시작할까요|승인해\s*주시겠|proceed\s+with\s+(?:this\s+plan|implementation|the\s+next\s+stage)\??|shall\s+i\s+(?:start|begin|proceed\s+with)\s+(?:implementation|building|the\s+next\s+stage)\??|ready\s+to\s+(?:implement|proceed)\??)\s*[?？]?\s*$/i;

const DOC_POST_CHOICE_RE =
  /^\s*(?:(?:\d+[.)]|[A-Da-d][.)]|[-*•])\s*(?:옵션|방안|선택|안|Option|Choice|Approach)\b|\[\s*[Yy]\/[Nn]\s*\]|\([Yy]\/[Nn]\))/;

const DOC_POST_POLITE_CLOSING_RE =
  /(?:추가(?:로)?\s*(?:수정|변경|확인|필요한|원하시는)|더\s*(?:필요한|수정할|확인할|도와드릴)|수정(?:이|할\s*부분이?)\s*필요하면|필요하시면\s*(?:말씀|알려)|궁금한\s*점이?\s*있으면|let\s+me\s+know\s+if\s+you\s+(?:need|want|'d\s+like|would\s+like)|if\s+you\s+(?:need|want|'d\s+like|would\s+like)\s+(?:any\s+)?(?:further|more|other|additional)|feel\s+free\s+to\s+(?:ask|let\s+me\s+know))/i;

const DOC_POST_EXPLICIT_DECISION_RE =
  /(?:어느\s*(?:방식|옵션|쪽|것|안)|선택해\s*주세요|답변해\s*주세요|결정해\s*주세요|알려\s*주세요|which\s+(?:option|approach|way|one|strategy)|please\s+(?:choose|decide|clarify|specify|confirm\s+which)|waiting\s+for\s+your\s+(?:decision|answer|choice|input)|before\s+i\s+(?:proceed|implement|continue|modify))/i;

function isLikelySummaryOrTestLine(line: string): boolean {
  return /^\s*(?:[✓✅✔•]|[-+*]\s+|\d+[.)]\s+|PASS\b|test\s+\S+\.\.\.\s*ok\b)/i.test(
    line
  );
}

function stripAnsiLine(raw: string): string {
  return raw
    .replace(ANSI_ESCAPE_RE, "")
    .replace(/^[\s│┃║]+|[\s│┃║]+$/g, "")
    .trim();
}

function collectSubstantiveTail(
  lines: readonly string[],
  maxLines = 12
): string[] {
  const out: string[] = [];
  for (let i = lines.length - 1; i >= 0 && out.length < maxLines; i -= 1) {
    const cleaned = stripAnsiLine(lines[i] ?? "");
    if (!cleaned || cleaned.length <= 1) continue;
    if (/^[─━═┄┅┈┉\-_•·│┃║╭╮╰╯┌┐└┘├┤┬┴┼\s]+$/.test(cleaned)) continue;
    if (/^[❯›>$#%]\s*$/.test(cleaned)) continue;
    if (/(?:\?\s*for\s+shortcuts|shift\+tab|\b\d+%\s*(?:left|context|ctx)\b|ask\s+codex|type\s+your\s+message)/i.test(cleaned)) {
      continue;
    }
    out.push(cleaned);
  }
  return out;
}

export interface EvaluateFlowHumanDecisionInput {
  stage: FlowStageId;
  stageKind: FlowStageKind;
  hasFreshDoc: boolean;
  terminal?: TerminalInfo | null;
  terminalStatus?: StatusInfo | null;
  previewLines?: readonly string[] | null;
  rawTailLines?: readonly string[] | null;
  isAutopilot?: boolean;
}

/**
 * Unified pure Human Decision detector shared across ALL Flow stages
 * (`plan`, `build`, `self_review`, `pr`, and custom `doc_gate` / `action_gate`).
 *
 * Priority order:
 * 1. Explicit security warning -> STOP (`security_warning`)
 * 2. Permission / approval prompt -> STOP (`permission_pending`)
 * 3. Fatal CLI / auth / quota error -> STOP (`terminal_error`, non-auto-resumable)
 * 4. Genuine AI question / decision request -> STOP (`human_decision`, auto-resumable)
 */
export function evaluateFlowHumanDecision(
  input: EvaluateFlowHumanDecisionInput
): FlowHumanDecisionResult {
  const status = input.terminalStatus ?? input.terminal?.status ?? null;
  const mergedLines =
    input.rawTailLines && input.rawTailLines.length > 0
      ? input.rawTailLines
      : input.previewLines ?? [];

  // 1. Explicit security warning must never be auto-bypassed
  if (isExplicitSecurityWarning(status?.msg ?? "", mergedLines)) {
    return {
      kind: "security_warning",
      reason: "security_warning",
      detail: "보안 경고가 감지되어 자동 진행을 정지했습니다. 터미널에서 직접 확인해 주세요.",
      autoResumable: true,
    };
  }

  // 2. Interactive permission / approval prompt (excluding Folder Trust which is handled on dispatch)
  const isTrustOnly =
    isTrustFolderPromptVisible(mergedLines, status) &&
    !isExplicitSecurityWarning(status?.msg ?? "", mergedLines);
  if (
    !isTrustOnly &&
    ((input.terminal && isPermissionApprovalPending(input.terminal)) ||
      ((status?.state ?? "").toLowerCase() === "blocked" &&
        (status?.kind ?? "").toLowerCase() === "permission"))
  ) {
    return {
      kind: "permission",
      reason: "permission_pending",
      detail: "AI가 도구/명령 실행 권한 승인을 기다리고 있습니다.",
      autoResumable: true,
    };
  }

  // 3. Fatal CLI / quota / auth errors
  const tail = collectSubstantiveTail(mergedLines, 12);
  const stateLow = (status?.state ?? "").toLowerCase();
  if (stateLow === "error") {
    return {
      kind: "error",
      reason: "terminal_error",
      detail: status?.msg?.trim() || "AI 터미널에서 오류가 발생해 자동 진행을 정지했습니다.",
      autoResumable: false,
    };
  }
  for (const line of tail.slice(0, 8)) {
    if (isLikelySummaryOrTestLine(line)) continue;
    if (FATAL_CLI_ERROR_RE.test(line)) {
      return {
        kind: "error",
        reason: "terminal_error",
        detail: `AI 터미널 오류 감지: ${line.slice(0, 120)}`,
        autoResumable: false,
      };
    }
  }

  // 4. Genuine question / human decision detection
  // Filter out formal stage-handoff confirmation lines when Autopilot is active
  // (e.g. "계획서를 작성했습니다. 이대로 구현을 진행할까요?") so stages advance smoothly.
  const filteredLines = input.isAutopilot
    ? mergedLines.filter(
        (raw) => !FORMAL_STAGE_HANDOFF_QUESTION_RE.test(stripAnsiLine(raw))
      )
    : mergedLines;

  if (input.stageKind === "doc_gate") {
    if (input.hasFreshDoc) {
      // Even when the stage doc exists, stop if the AI explicitly presented options
      // or a clear decision question at the tail of its final message.
      const filteredTail = collectSubstantiveTail(filteredLines, 8);
      let choiceCount = 0;
      for (const line of filteredTail) {
        if (DOC_POST_POLITE_CLOSING_RE.test(line)) continue;
        if (DOC_POST_EXPLICIT_DECISION_RE.test(line)) {
          return {
            kind: "question",
            reason: "human_decision",
            detail: "AI가 문서 작성 후 추가 결정을 요청하고 있습니다.",
            autoResumable: true,
          };
        }
        if (DOC_POST_CHOICE_RE.test(line)) {
          choiceCount += 1;
        }
      }
      if (choiceCount >= 2) {
        return {
          kind: "question",
          reason: "human_decision",
          detail: "AI가 선택지 결정을 기다리고 있습니다.",
          autoResumable: true,
        };
      }
      return { kind: "none", reason: null, detail: null, autoResumable: false };
    }

    // DocGate without a fresh stage document: distinguish Q&A from forgotten file write
    const turnEval = evaluateActionGateTurnOutcome({
      previewLines: filteredLines,
      terminalStatus: status,
    });
    if (turnEval.outcome === "waiting_question") {
      return {
        kind: "question",
        reason: "human_decision",
        detail: "AI가 다음 진행 전 사람의 결정이나 답변을 기다리고 있습니다.",
        autoResumable: true,
      };
    }
    if (
      tail.length > 0 &&
      !detectTerminalPlanOutputWithoutQuestion(filteredLines, input.stage)
    ) {
      for (const line of tail.slice(0, 6)) {
        if (/[?？]\s*$/.test(line) && !FORMAL_STAGE_HANDOFF_QUESTION_RE.test(line)) {
          return {
            kind: "question",
            reason: "human_decision",
            detail: "AI가 질문을 남기고 응답을 마쳤습니다.",
            autoResumable: true,
          };
        }
      }
    }
    return { kind: "none", reason: null, detail: null, autoResumable: false };
  }

  // ActionGate (`build` / custom action_gate) and ExternalAction (`pr`)
  const turnEval = evaluateActionGateTurnOutcome({
    previewLines: filteredLines,
    terminalStatus: status,
  });
  if (turnEval.outcome === "waiting_question") {
    return {
      kind: "question",
      reason: "human_decision",
      detail: "AI가 구현/진행 중 사람의 결정이나 확인을 기다리고 있습니다.",
      autoResumable: true,
    };
  }

  return { kind: "none", reason: null, detail: null, autoResumable: false };
}
