import type { TerminalInfo } from "../types/domain";
import * as tauriBridge from "../services/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import {
  isExplicitSecurityWarning,
  isPermissionApprovalPending,
  isPlainShellTerminal,
} from "../workers/dashboardLogic";
import { isCodexTerminalInfo } from "./xtermImeBridge";
import { isTrustFolderPromptVisible } from "./flowWorkspace";

export const CODEX_SUBMIT_SETTLE_MS = 520;
export const DEFAULT_AI_SUBMIT_SETTLE_MS = 280;
export const SECOND_SUBMIT_CHECK_DELAY_MS = 700;
const MAX_SUBMIT_GUARD_ADDRS = 128;

const latestGuardGenByAddr = new Map<string, number>();

function nextSubmitGuardGen(address: string): number {
  const prev = latestGuardGenByAddr.get(address) ?? 0;
  const next = prev + 1;
  latestGuardGenByAddr.delete(address);
  latestGuardGenByAddr.set(address, next);
  if (latestGuardGenByAddr.size > MAX_SUBMIT_GUARD_ADDRS) {
    const oldest = latestGuardGenByAddr.keys().next().value;
    if (oldest !== undefined) latestGuardGenByAddr.delete(oldest);
  }
  return next;
}

const EMPTY_COMPOSER_LINE_RE = /^[\s│┃║]*[›>❯]\s*[│┃║]*$/;

const BLOCKED_OR_ACTIVE_STATES = new Set([
  "working",
  "running",
  "blocked",
  "error",
  "waiting",
  "input",
  "needs_input",
]);

const ACTIVE_WORKING_PREVIEW_RE =
  /(?:esc\s+to\s+(?:interrupt|cancel)|ctrl\+c\s+to\s+cancel|\(\s*esc\s+to\s+(?:interrupt|cancel)|(?:working|thinking|analyzing|planning|generating)\s*(?:\.\.\.|…|\(\d+s))/i;

const STRICT_LIVE_WORKING_RE =
  /(?:esc\s+to\s+(?:interrupt|cancel)|ctrl\+c\s+to\s+cancel|\(\s*esc\s+to\s+(?:interrupt|cancel)|(?:working|thinking|analyzing|planning|generating)\s*\(\d+s)/i;

const LEADING_SPINNER_RE =
  /^[\s│┃║]*[\u2800-\u28ff◐◓◑◒◴◷◶◵\u22b6\u22b7]\s*\S/;

const FOOTER_STATUS_LINE_RE =
  /(?:\?\s*for\s+shortcuts|←\s*for\s+agents|press\s+'i'\s+for\s+insert|\b\d+%\s*(?:left|context|ctx)\b|tab\s+to\s+queue|ctrl\+o\s+to\s+expand|shift\+tab|no\s+sandbox|bypass\s+permissions|approve-for-me|workspace-write|full\s+access)/i;

const CODEX_MODEL_FOOTER_RE = /^(?:gpt-\d|o[134](?:-[a-z0-9]+)?\b)/i;

const UNCONDITIONAL_PLACEHOLDER_RE = /(?:ask\s+codex|type\s+your\s+message)/i;

const PREFIXED_PLACEHOLDER_RE =
  /^[\s│┃║]*[›>❯]\s*(?:ask\s+codex|type\s+your\s+message|write\s+tests\b|explain\s+this\b|improve\s+documentation\b|find\s+and\s+fix\b|summarize\s+recent\b|try\s+")/i;

const COMPOSER_PREFIX_RE = /^[\s│┃║]*[›>❯]\s+(.+?)\s*[│┃║]*$/;

const BOX_BORDER_ONLY_RE = /^[\s─━═╭╮╰╯┌┐└┘├┤┬┴┼│┃║]+$/;

const PERMISSION_PREVIEW_RE =
  /(?:allow\s+(?:once|always|this|edit|command|tool)|do\s+you\s+want\s+to\s+(?:proceed|allow|run|continue|make\s+this\s+edit)|approve\s+(?:this|command|tool)|\[\s*[Yy]\/[Nn]\s*\]|\([Yy]\/[Nn]\)|press\s+enter\s+to\s+(?:confirm|allow|approve))/i;

function isFooterStatusLine(line: string, low: string): boolean {
  if (FOOTER_STATUS_LINE_RE.test(low)) return true;
  return (
    !COMPOSER_PREFIX_RE.test(line) &&
    CODEX_MODEL_FOOTER_RE.test(line) &&
    line.includes("·")
  );
}

function isComposerPlaceholderLine(line: string, low: string): boolean {
  return (
    UNCONDITIONAL_PLACEHOLDER_RE.test(low) || PREFIXED_PLACEHOLDER_RE.test(line)
  );
}

/**
 * Returns true when the tail of the preview explicitly shows an empty or placeholder
 * composer box, indicating the dispatched prompt was already submitted and consumed.
 */
export function hasExplicitlyEmptyComposer(
  previewLines: readonly string[]
): boolean {
  const nonEmpty: string[] = [];
  for (let i = previewLines.length - 1; i >= 0 && nonEmpty.length < 10; i -= 1) {
    const trimmed = previewLines[i]?.trim();
    if (trimmed) nonEmpty.push(trimmed);
  }
  if (nonEmpty.length === 0) return false;

  for (const line of nonEmpty.slice(0, 8)) {
    const low = line.toLowerCase();
    if (isFooterStatusLine(line, low) || BOX_BORDER_ONLY_RE.test(line)) {
      continue;
    }
    if (
      EMPTY_COMPOSER_LINE_RE.test(line) ||
      isComposerPlaceholderLine(line, low)
    ) {
      return true;
    }
    const match = COMPOSER_PREFIX_RE.exec(line);
    if (match) {
      const inner = match[1].trim();
      if (inner.length > 0 && !isComposerPlaceholderLine(line, low)) {
        return false;
      }
    }
  }
  return false;
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function hasStrictLiveWorkingIndicator(
  previewLines: readonly string[]
): boolean {
  let checked = 0;
  for (let i = previewLines.length - 1; i >= 0 && checked < 10; i -= 1) {
    const line = previewLines[i]?.trim();
    if (!line) continue;
    checked += 1;
    if (STRICT_LIVE_WORKING_RE.test(line)) return true;
    if (LEADING_SPINNER_RE.test(line)) return true;
  }
  return false;
}

/**
 * Detects live execution indicators in terminal preview lines across
 * Codex, Gemini, Claude Code, and Agy CLIs.
 */
export function hasActiveAiWorkingPreview(
  previewLines: readonly string[]
): boolean {
  const tail = previewLines.slice(-14);
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const line = tail[i]?.trim();
    if (!line) continue;
    if (ACTIVE_WORKING_PREVIEW_RE.test(line)) return true;
    if (LEADING_SPINNER_RE.test(line)) return true;
  }
  return false;
}

/**
 * Returns true when the tail of the preview still shows the dispatched prompt
 * (or non-placeholder text) sitting unsubmitted inside the CLI composer box,
 * including prompts wrapped across multiple rows in narrow 50% split panes.
 */
export function isPromptLikelyStillInComposer(
  previewLines: readonly string[],
  sentText: string
): boolean {
  const nonEmpty: string[] = [];
  for (let i = previewLines.length - 1; i >= 0 && nonEmpty.length < 14; i -= 1) {
    const trimmed = previewLines[i]?.trim();
    if (trimmed) nonEmpty.push(trimmed);
  }
  if (nonEmpty.length === 0) return false;

  const cleanSent = sentText.replace(/\s+/g, " ").trim().toLowerCase();
  const hasFlowMarker = cleanSent.includes(".jjdr-flow/prompt-latest.md");
  const headToken = cleanSent.slice(0, Math.min(24, cleanSent.length));
  const headTokenNoSpace = headToken.replace(/\s+/g, "");

  const candidateReversed: string[] = [];
  let openerHasContent = false;

  for (const line of nonEmpty) {
    const low = line.toLowerCase();
    // Skip bottom status footers and decorative box dividers to reach the composer box.
    if (isFooterStatusLine(line, low) || BOX_BORDER_ONLY_RE.test(line)) {
      continue;
    }
    // If an empty composer or placeholder appears BELOW any prompt/transcript echo,
    // the prompt was already submitted.
    if (
      EMPTY_COMPOSER_LINE_RE.test(line) ||
      isComposerPlaceholderLine(line, low)
    ) {
      return false;
    }

    candidateReversed.push(line);

    const match = COMPOSER_PREFIX_RE.exec(line);
    if (match) {
      const inner = match[1].trim();
      if (inner.length >= 3 && !isComposerPlaceholderLine(line, low)) {
        openerHasContent = true;
      }
      // Stop scanning upward once we hit the composer's opening prompt line.
      break;
    }
    if (candidateReversed.length >= 8) {
      break;
    }
  }

  if (candidateReversed.length === 0) return false;

  const composerLines = candidateReversed.slice().reverse();
  const joinedWithSpace = composerLines
    .join(" ")
    .replace(/\s+/g, " ")
    .toLowerCase();
  const joinedNoSpace = composerLines
    .map((l) => l.replace(/^[│┃║\s›>❯]+|[│┃║\s]+$/g, ""))
    .join("")
    .replace(/\s+/g, "")
    .toLowerCase();

  if (
    hasFlowMarker &&
    (joinedWithSpace.includes(".jjdr-flow/prompt-latest.md") ||
      joinedNoSpace.includes(".jjdr-flow/prompt-latest.md"))
  ) {
    return true;
  }
  if (
    headToken.length >= 10 &&
    (joinedWithSpace.includes(headToken) ||
      (headTokenNoSpace.length >= 10 &&
        joinedNoSpace.includes(headTokenNoSpace)))
  ) {
    return true;
  }
  return openerHasContent;
}

export interface AiSubmitFollowupInput {
  term: TerminalInfo | null | undefined;
  previewLines: readonly string[];
  prevTurn: number;
  sentText: string;
  requirePreviewEvidence: boolean;
  /** False when `previewLines` is known to be a stale pre-dispatch cache snapshot. */
  previewIsFresh?: boolean;
}

/**
 * Pure safety gate determining whether a follow-up Enter key should be sent
 * after `terminal.send` for an interactive AI CLI whose TUI PasteBurst / Ink
 * paste debounce swallowed the initial Enter as a newline.
 */
export function shouldSendAiSubmitFollowup(
  input: AiSubmitFollowupInput
): boolean {
  const {
    term,
    previewLines,
    prevTurn,
    sentText,
    requirePreviewEvidence,
    previewIsFresh = true,
  } = input;
  if (!term || term.state !== "live" || isPlainShellTerminal(term)) {
    return false;
  }
  if ((term.turn ?? 0) > prevTurn) {
    return false;
  }
  const st = (term.status?.state ?? "").trim().toLowerCase();
  if (BLOCKED_OR_ACTIVE_STATES.has(st)) {
    return false;
  }
  if (isPermissionApprovalPending(term)) {
    return false;
  }
  if (isExplicitSecurityWarning(term.status?.msg ?? "", previewLines)) {
    return false;
  }
  if (isTrustFolderPromptVisible(previewLines, term.status ?? null)) {
    return false;
  }
  const tailForPerm = previewLines.slice(-10);
  for (let i = tailForPerm.length - 1; i >= 0; i -= 1) {
    if (PERMISSION_PREVIEW_RE.test(tailForPerm[i] ?? "")) {
      return false;
    }
  }

  // Never trust a stale pre-dispatch preview snapshot (which typically shows the
  // pre-send `› Ask Codex anything` empty prompt) to abort the 1st follow-up check.
  if (!previewIsFresh) {
    return !requirePreviewEvidence;
  }

  if (hasStrictLiveWorkingIndicator(previewLines)) {
    return false;
  }
  const stillInComposer = isPromptLikelyStillInComposer(previewLines, sentText);
  if (!stillInComposer && hasActiveAiWorkingPreview(previewLines)) {
    return false;
  }
  if (requirePreviewEvidence) {
    return stillInComposer;
  }
  if (previewLines.length > 0 && hasExplicitlyEmptyComposer(previewLines)) {
    return false;
  }
  return true;
}

async function sendRescueEnter(
  address: string,
  flushPasteBurst: boolean
): Promise<void> {
  let submitFn: typeof tauriBridge.submitAiTerminalEnter | null = null;
  try {
    const candidate = tauriBridge.submitAiTerminalEnter;
    if (typeof candidate === "function") {
      submitFn = candidate;
    }
  } catch {
    submitFn = null;
  }
  if (submitFn) {
    await submitFn(address, flushPasteBurst);
    return;
  }
  await tauriBridge.sendTerminalKeys(address, ["enter"]);
}

/**
 * Verifies prompt submission for non-shell AI CLIs (Codex, Gemini, Claude, Agy, etc.)
 * after `sendTerminalText(address, clean, true)`.
 * - Plain shells or missing/dead terminals return immediately with 0 extra keys.
 * - Already running / incremented-turn / blocked terminals receive 0 extra keys.
 * - Reads live raw screen tail on demand (bypassing preview cooldowns & chrome stripping)
 *   and guards against stale pre-dispatch previews so `› Ask Codex anything` never aborts rescue.
 * - Sends at most 2 bounded follow-up Enter keys if the TUI swallowed Enter as newline.
 */
export async function ensureAiPromptSubmitted(
  address: string,
  sentText: string,
  prevTurn: number,
  opts?: {
    sleep?: (ms: number) => Promise<void>;
    preDispatchPreviewUpdatedMs?: number;
    preDispatchPreviewLines?: readonly string[] | null;
    readScreenTail?: (address: string, lines?: number) => Promise<string[]>;
  }
): Promise<void> {
  const appStart = useAppStore.getState();
  const initialTerm = appStart.terminals[address];
  if (
    !initialTerm ||
    initialTerm.state !== "live" ||
    isPlainShellTerminal(initialTerm)
  ) {
    return;
  }

  const baseUpdatedMs = opts?.preDispatchPreviewUpdatedMs ?? 0;
  const baseLines = opts?.preDispatchPreviewLines ?? null;

  const defaultRawReader = (() => {
    try {
      const fn = tauriBridge.readTerminalScreenTail;
      return typeof fn === "function" ? fn : null;
    } catch {
      return null;
    }
  })();
  const rawReader = opts?.readScreenTail ?? defaultRawReader;

  const resolveFreshPreview = async (): Promise<{
    lines: readonly string[];
    isFresh: boolean;
  }> => {
    if (rawReader) {
      try {
        const rawLines = await rawReader(address, 28);
        if (Array.isArray(rawLines) && rawLines.length > 0) {
          return { lines: rawLines, isFresh: true };
        }
      } catch {
        // Fall back to cached preview with freshness verification.
      }
    }
    const p = useAppStore.getState().previews[address];
    if (!p || p.lines.length === 0) {
      return { lines: [], isFresh: true };
    }
    const isFresh =
      baseUpdatedMs === 0 ||
      p.updated_ms > baseUpdatedMs ||
      (baseLines !== null && p.lines !== baseLines);
    return { lines: p.lines, isFresh };
  };

  const myGen = nextSubmitGuardGen(address);
  const sleep = opts?.sleep ?? delay;
  const settleMs = isCodexTerminalInfo(initialTerm)
    ? CODEX_SUBMIT_SETTLE_MS
    : DEFAULT_AI_SUBMIT_SETTLE_MS;

  const firstHalf = Math.floor(settleMs / 2);
  await sleep(firstHalf);
  if (latestGuardGenByAddr.get(address) !== myGen) return;
  void tauriBridge.requestPreviewRefresh(address).catch(() => {});
  await sleep(settleMs - firstHalf);
  if (latestGuardGenByAddr.get(address) !== myGen) return;

  const check1 = await resolveFreshPreview();
  if (latestGuardGenByAddr.get(address) !== myGen) return;
  const term1 = useAppStore.getState().terminals[address];
  if (
    !shouldSendAiSubmitFollowup({
      term: term1,
      previewLines: check1.lines,
      prevTurn,
      sentText,
      requirePreviewEvidence: false,
      previewIsFresh: check1.isFresh,
    })
  ) {
    return;
  }

  try {
    await sendRescueEnter(address, isCodexTerminalInfo(term1 ?? initialTerm));
  } catch {
    return;
  }

  const secondPre = Math.max(100, SECOND_SUBMIT_CHECK_DELAY_MS - 200);
  await sleep(secondPre);
  if (latestGuardGenByAddr.get(address) !== myGen) return;
  void tauriBridge.requestPreviewRefresh(address).catch(() => {});
  await sleep(SECOND_SUBMIT_CHECK_DELAY_MS - secondPre);
  if (latestGuardGenByAddr.get(address) !== myGen) return;

  const check2 = await resolveFreshPreview();
  if (latestGuardGenByAddr.get(address) !== myGen) return;
  const term2 = useAppStore.getState().terminals[address];
  if (
    shouldSendAiSubmitFollowup({
      term: term2,
      previewLines: check2.lines,
      prevTurn,
      sentText,
      requirePreviewEvidence: true,
      previewIsFresh: check2.isFresh,
    })
  ) {
    try {
      await sendRescueEnter(address, isCodexTerminalInfo(term2 ?? initialTerm));
    } catch {
      // Terminal closed or detached mid-wait; original send already succeeded.
    }
  }
}
