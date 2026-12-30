import type { StatusInfo } from "../types/domain";
import type { FlowStageId, FlowState } from "../types/flow";
import {
  getEffectiveFlowPipeline,
  getFlowStageDescriptor,
} from "./flowRegistry";
import { isTrustFolderPromptVisible } from "./flowWorkspace";

export const AUTO_NUDGE_MIN_STAGE_ELAPSED_MS = 5_000;

const CHROME_LINE_RE =
  /^(?:[─━═\-_*·•]{3,}|[>❯›$]\s*$|\?\s*for\s+shortcuts\b|shift\+tab\b|ctrl\+[a-z]\b|esc\s+to\s+cancel\b|press\s+enter\b)/i;

const URL_QUERY_RE = /https?:\/\/\S*\?\S*/gi;

const CLARIFYING_QUESTION_PHRASE_RE =
  /(?:알려\s*주|선택해\s*주|확인해\s*주|어느\s*쪽|어떤\s*방식|진행할까요|할까요\??|원하시나요|여쭤|질문\s*:|please\s+clarify|could\s+you\s+confirm|which\s+option|which\s+approach|would\s+you\s+like\s+me\s+to|before\s+i\s+write|let\s+me\s+know\s+which|clarifying\s+questions?)/i;

const STRONG_HEADING_RE =
  /^(?:#{1,4}\s+\S|(?:\*\*|__)?(?:구현\s*계획|작업\s*계획|실행\s*계획|수정\s*계획|대상\s*파일|변경\s*대상|구현\s*단계|검증\s*전략|리스크|자체\s*리뷰|Implementation\s+Plan|Implementation\s+Steps|Scope\s*&\s*Target|Target\s+Files|Verification\s+Strategy|Risks\s*&\s*Edge|Verdict\s*:\s*(?:CLEAN|NEEDS_FIX)|Plan\s*:))/i;

const STEP_LIST_LINE_RE = /^\s*(?:\d+[.)]|[-*•]\s+(?:\[[ xX]\]\s+)?)\S/;

const SUMMARY_KEYWORD_RE =
  /(?:계획|단계|수정|구현|검토|리뷰|검증|plan|steps|verdict|findings|target\s+files|implementation)/i;

const BLOCKED_TERMINAL_STATES = new Set([
  "blocked",
  "waiting",
  "input",
  "needs_input",
  "error",
]);

const BLOCKED_TERMINAL_KINDS = new Set(["permission", "question"]);

function stripUrls(line: string): string {
  URL_QUERY_RE.lastIndex = 0;
  return line.replace(URL_QUERY_RE, "");
}

function endsWithQuestionMark(line: string): boolean {
  const cleaned = stripUrls(line).replace(/[`*_)"'\]\s]+$/g, "");
  if (!cleaned) return false;
  if (/\(\?\s*$/i.test(cleaned)) return false;
  return cleaned.endsWith("?") || cleaned.endsWith("？");
}

/**
 * Conservative pure detector identifying terminal output where an AI produced
 * a structured plan/review report in chat instead of asking clarifying questions.
 * Biased strongly toward returning `false` whenever any question signal appears
 * so Auto-Nudge never interrupts a genuine Q&A turn.
 */
export function detectTerminalPlanOutputWithoutQuestion(
  previewLines: readonly string[],
  _stage: FlowStageId
): boolean {
  if (!previewLines || previewLines.length === 0) return false;

  const tailRaw = previewLines.slice(-60);
  const substantive: string[] = [];
  for (const raw of tailRaw) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (CHROME_LINE_RE.test(trimmed)) continue;
    substantive.push(trimmed);
  }
  const windowLines = substantive.slice(-45);
  if (windowLines.length < 3) return false;

  // Negative question guard over the final 10 substantive lines
  const closingLines = windowLines.slice(-10);
  for (const line of closingLines) {
    if (CLARIFYING_QUESTION_PHRASE_RE.test(line)) {
      return false;
    }
  }
  for (const line of closingLines.slice(-8)) {
    if (endsWithQuestionMark(line)) {
      return false;
    }
  }

  // Positive structured plan/review signals
  let strongHeadingCount = 0;
  let stepLineCount = 0;
  let hasSummaryKeyword = false;

  for (const line of windowLines) {
    if (STRONG_HEADING_RE.test(line)) {
      strongHeadingCount += 1;
    }
    if (STEP_LIST_LINE_RE.test(line)) {
      stepLineCount += 1;
    }
    if (!hasSummaryKeyword && SUMMARY_KEYWORD_RE.test(line)) {
      hasSummaryKeyword = true;
    }
  }

  if (strongHeadingCount >= 1 && (stepLineCount >= 2 || strongHeadingCount >= 2)) {
    return true;
  }
  if (stepLineCount >= 3 && hasSummaryKeyword) {
    return true;
  }
  return false;
}

export interface AutoNudgeCheckInput {
  flow: FlowState;
  stage: FlowStageId;
  previewLines: readonly string[];
  terminalStatus?: StatusInfo | null;
  hasLiveAiSession: boolean;
  isAiRunning: boolean;
  dirtyCount: number;
  nowMs: number;
  alreadyNudgedKey: boolean;
}

/**
 * Pure safety gate deciding whether JJDR should automatically send a single
 * `sync_stage_doc` nudge after AI finished a `doc_gate` turn without writing
 * its required `.jjdr-flow/<doc>` artifact.
 */
export function shouldAutoNudgeMissingStageDoc(
  input: AutoNudgeCheckInput
): boolean {
  const {
    flow,
    stage,
    previewLines,
    terminalStatus,
    hasLiveAiSession,
    isAiRunning,
    dirtyCount,
    nowMs,
    alreadyNudgedKey,
  } = input;

  if (alreadyNudgedKey || !hasLiveAiSession || isAiRunning) return false;
  if (flow.current_stage !== stage) return false;
  const rec = flow.stages?.[stage];
  if (!rec || rec.status !== "active") return false;

  const desc = getFlowStageDescriptor(stage, flow);
  if (
    desc.kind !== "doc_gate" ||
    !desc.docFile ||
    !desc.capabilities.awaitsDocCreationWhileActive
  ) {
    return false;
  }
  if (desc.capabilities.supportsGoalEntry && !flow.goal.trim()) {
    return false;
  }

  const stageStartedMs = rec.started_ms ?? 0;
  if (
    stageStartedMs <= 0 ||
    nowMs - stageStartedMs < AUTO_NUDGE_MIN_STAGE_ELAPSED_MS
  ) {
    return false;
  }

  // Only pre-build read-only stages treat `dirtyCount > 0` as "user already moved on to coding".
  // `self_review` runs AFTER `build` while edits are intentionally uncommitted before Stage 4 (`pr`).
  const customSpec = flow.custom_stages?.find((c) => c.id === stage);
  const pipeline = getEffectiveFlowPipeline(flow);
  const buildIdx = pipeline.indexOf("build");
  const stageIdx = pipeline.indexOf(stage);
  const isReadOnlyPreBuildStage =
    stage === "plan" ||
    (customSpec?.allow_code_edits === false &&
      (buildIdx < 0 || (stageIdx >= 0 && stageIdx < buildIdx)));
  if (isReadOnlyPreBuildStage && dirtyCount > 0) {
    return false;
  }

  const st = (terminalStatus?.state ?? "").trim().toLowerCase();
  const kind = (terminalStatus?.kind ?? "").trim().toLowerCase();
  if (BLOCKED_TERMINAL_STATES.has(st) || BLOCKED_TERMINAL_KINDS.has(kind)) {
    return false;
  }
  if (isTrustFolderPromptVisible(previewLines, terminalStatus)) {
    return false;
  }

  return detectTerminalPlanOutputWithoutQuestion(previewLines, stage);
}
