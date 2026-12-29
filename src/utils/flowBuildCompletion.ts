import type { EnrichedSession, StatusInfo, TerminalInfo, TerminalPreview } from "../types/domain";
import { FLOW_STAGE_NOTE_WAITING_QUESTION } from "../types/flow";
import { isTrustFolderPromptVisible } from "./flowWorkspace";

export interface ActionGateTurnOutcome {
  outcome: "ready" | "waiting_question";
  reason: string | null;
}

const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const TUI_CHROME_LINE_RE =
  /^(?:[─━═─┄┅┈┉\-_•·│┃║╭╮╰╯┌┐└┘├┤┬┴┼\s]+|[❯›>$#%]\s*|(?:ctrl\+|alt\+|shift\+|esc|tab|enter)\b.*|\?\s*for\s+shortcuts.*|(?:bypass\s+permissions|auto\s+mode|accept\s+edits|plan\s+mode)\b.*|.*shift\+tab\s+to\s+cycle.*|ask\s+codex.*|type\s+your\s+message.*)$/i;
const CLOSING_OFFER_POLITENESS_RE =
  /(?:추가(?:로)?\s*(?:수정|변경|확인|필요한|원하시는)|더\s*(?:필요한|수정할|확인할|도와드릴)|수정할\s*부분이?\s*있으면|필요하시면\s*(?:말씀|알려)|궁금한\s*점이?\s*있으면|let\s+me\s+know\s+if\s+you\s+(?:need|want|'d\s+like|would\s+like)|if\s+you\s+(?:need|want|'d\s+like|would\s+like)\s+(?:any\s+)?(?:further|more|other|additional)|feel\s+free\s+to\s+(?:ask|let\s+me\s+know)|anything\s+else\s+(?:i\s+can\s+help|you(?:'d|\s+would)\s+like|you\s+need))/i;

const EXPLICIT_QUESTION_PHRASE_RE =
  /(?:어떻게\s*(?:할까요|진행할까요|처리할까요|해드릴까요|할지|하면\s*될까요)|진행할까요|계속할까요|계속\s*진행할까요|적용할까요|선택해\s*주세요|알려\s*주세요|확인해\s*주세요|답변해\s*주세요|어느\s*(?:방식|옵션|쪽|것)|which\s+(?:option|approach|way|one|branch|file|strategy)|how\s+would\s+you\s+like\s+(?:me\s+to|to\s+proceed)|would\s+you\s+like\s+me\s+to\b|should\s+i\s+(?:proceed|continue|keep|use|update|remove|overwrite|change|refactor|skip|add|create|delete)|do\s+you\s+want\s+me\s+to\b|please\s+(?:confirm|clarify|specify|choose|let\s+me\s+know\s+(?:which|how|whether))|before\s+i\s+(?:proceed|continue|modify|make\s+changes|edit|implement)|waiting\s+for\s+(?:your\s+)?(?:confirmation|input|answer|reply|choice))/i;

const CHOICE_OPTION_LINE_RE =
  /^\s*(?:(?:\d+[.)]|[A-Da-d][.)]|[-*•])\s*(?:옵션|방안|선택|안|Option|Choice|Approach)\b|\[\s*[Yy]\/[Nn]\s*\]|\([Yy]\/[Nn]\))/;

const CODE_OR_URL_QUESTION_RE =
  /(?:https?:\/\/\S*\?|\w+\?\.\w|\w+\s*\?\s*:|\?\?|[a-zA-Z0-9_]+\s*\?\s*["'`\w])/;

const STATUS_WAITING_WORDS_RE =
  /(?:question|clarif|confirm|approval|approve|permission|input|answer|waiting|blocked|trust|daybreak|choice|select|질문|확인|승인|선택|입력)/i;

function stripAnsi(line: string): string {
  return line
    .replace(ANSI_ESCAPE_RE, "")
    .replace(/^[\s│┃║]+|[\s│┃║]+$/g, "")
    .trim();
}

function isSubstantivePreviewLine(line: string): boolean {
  if (!line) return false;
  if (line.length <= 1) return false;
  if (TUI_CHROME_LINE_RE.test(line)) return false;
  // Ignore common bottom status bars (context/model/token meters)
  if (/\b\d+%\s*(?:left|context|ctx)\b/i.test(line)) return false;
  if (/^(?:gpt-|claude-|gemini-|o[134]-|codex\b)/i.test(line) && line.length < 64) {
    return false;
  }
  return true;
}

function endsWithNaturalQuestionMark(line: string): boolean {
  if (!/[?？]\s*$/.test(line)) return false;
  if (CLOSING_OFFER_POLITENESS_RE.test(line)) return false;
  if (CODE_OR_URL_QUESTION_RE.test(line)) return false;
  // Avoid matching diff/code lines or shell prompts
  if (/^[+\-]\s|^\s*(?:const|let|var|fn|pub|return|if|for|while|import|export)\b/.test(line)) {
    return false;
  }
  return true;
}

/**
 * Evaluates whether a freshly stopped AI turn during an ActionGate stage (`build` or custom action_gate)
 * genuinely finished implementation OR paused to ask the user a clarifying/confirmation question.
 *
 * Pure & deterministic — zero I/O, zero timers.
 */
export function evaluateActionGateTurnOutcome(input: {
  previewLines?: readonly string[] | null;
  terminalStatus?: StatusInfo | null;
}): ActionGateTurnOutcome {
  const status = input.terminalStatus ?? null;
  if (status) {
    const state = (status.state || "").toLowerCase();
    const kind = (status.kind || "").toLowerCase();
    const msg = (status.msg || "").toLowerCase();
    if (
      state === "blocked" ||
      state === "waiting" ||
      state === "error" ||
      kind === "permission" ||
      kind === "question" ||
      kind === "input" ||
      kind === "approval" ||
      kind === "daybreak" ||
      STATUS_WAITING_WORDS_RE.test(kind) ||
      (state !== "ready" && state !== "done" && STATUS_WAITING_WORDS_RE.test(msg))
    ) {
      return {
        outcome: "waiting_question",
        reason: FLOW_STAGE_NOTE_WAITING_QUESTION,
      };
    }
  }

  const rawLines = input.previewLines ?? [];
  if (rawLines.length === 0) {
    return { outcome: "ready", reason: null };
  }

  if (isTrustFolderPromptVisible(rawLines)) {
    return {
      outcome: "waiting_question",
      reason: FLOW_STAGE_NOTE_WAITING_QUESTION,
    };
  }

  const substantive: string[] = [];
  for (let i = rawLines.length - 1; i >= 0 && substantive.length < 12; i -= 1) {
    const cleaned = stripAnsi(rawLines[i] ?? "");
    if (isSubstantivePreviewLine(cleaned)) {
      substantive.push(cleaned);
    }
  }
  if (substantive.length === 0) {
    return { outcome: "ready", reason: null };
  }

  // Focus on the tail of the AI's final message (top 8 substantive lines from bottom)
  const tail = substantive.slice(0, 8);
  let choiceLineCount = 0;

  for (const line of tail) {
    if (CLOSING_OFFER_POLITENESS_RE.test(line)) {
      continue;
    }
    if (endsWithNaturalQuestionMark(line)) {
      return {
        outcome: "waiting_question",
        reason: FLOW_STAGE_NOTE_WAITING_QUESTION,
      };
    }
    if (EXPLICIT_QUESTION_PHRASE_RE.test(line)) {
      return {
        outcome: "waiting_question",
        reason: FLOW_STAGE_NOTE_WAITING_QUESTION,
      };
    }
    if (CHOICE_OPTION_LINE_RE.test(line)) {
      choiceLineCount += 1;
    }
  }

  if (choiceLineCount >= 2) {
    return {
      outcome: "waiting_question",
      reason: FLOW_STAGE_NOTE_WAITING_QUESTION,
    };
  }

  return { outcome: "ready", reason: null };
}

export function resolveActionGateWaitingReason(input: {
  liveAiSessions: readonly EnrichedSession[];
  attachedAddress: string | null;
  previews: Readonly<Record<string, TerminalPreview | undefined>>;
  terminals: Readonly<Record<string, TerminalInfo | undefined>>;
}): string | null {
  const primaryAi =
    input.liveAiSessions.find((s) => s.address === input.attachedAddress) ??
    input.liveAiSessions[0];
  if (!primaryAi) return null;
  const freshLines =
    input.previews[primaryAi.address]?.lines ?? primaryAi.previewLines;
  const status =
    input.terminals[primaryAi.address]?.status ??
    primaryAi.terminal.status ??
    null;
  return evaluateActionGateTurnOutcome({
    previewLines: freshLines,
    terminalStatus: status,
  }).reason;
}
