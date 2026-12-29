import type { TerminalInfo } from "../types/domain";
import {
  requestPreviewRefresh,
  sendTerminalKeys,
} from "../services/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import {
  isExplicitSecurityWarning,
  isPermissionApprovalPending,
  isPlainShellTerminal,
} from "../workers/dashboardLogic";
import { isCodexTerminalInfo } from "./xtermImeBridge";
import { isTrustFolderPromptVisible } from "./flowWorkspace";

export const CODEX_SUBMIT_SETTLE_MS = 380;
export const DEFAULT_AI_SUBMIT_SETTLE_MS = 280;
export const SECOND_SUBMIT_CHECK_DELAY_MS = 550;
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

const LEADING_SPINNER_RE =
  /^[\s│┃║]*[\u2800-\u28ff◐◓◑◒◴◷◶◵\u22b6\u22b7]\s*\S/;

const FOOTER_STATUS_LINE_RE =
  /(?:\?\s*for\s+shortcuts|press\s+'i'\s+for\s+insert|\b\d+%\s*(?:left|context|ctx)\b)/i;

const COMPOSER_PLACEHOLDER_RE =
  /(?:ask\s+codex|type\s+your\s+message|write\s+tests|explain\s+this)/i;

const COMPOSER_PREFIX_RE = /^[\s│┃║]*[›>❯]\s+(.+?)\s*[│┃║]*$/;

const BOX_BORDER_ONLY_RE = /^[\s─━═╭╮╰╯┌┐└┘├┤┬┴┼│┃║]+$/;

const PERMISSION_PREVIEW_RE =
  /(?:allow\s+(?:once|always|this|edit|command|tool)|do\s+you\s+want\s+to\s+(?:proceed|allow|run|continue|make\s+this\s+edit)|approve\s+(?:this|command|tool)|\[\s*[Yy]\/[Nn]\s*\]|\([Yy]\/[Nn]\)|press\s+enter\s+to\s+(?:confirm|allow|approve))/i;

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
    if (FOOTER_STATUS_LINE_RE.test(low) || BOX_BORDER_ONLY_RE.test(line)) {
      continue;
    }
    if (EMPTY_COMPOSER_LINE_RE.test(line) || COMPOSER_PLACEHOLDER_RE.test(low)) {
      return true;
    }
    const match = COMPOSER_PREFIX_RE.exec(line);
    if (match) {
      const inner = match[1].trim();
      if (inner.length > 0 && !COMPOSER_PLACEHOLDER_RE.test(inner)) {
        return false;
      }
    }
  }
  return false;
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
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
 * (or non-placeholder text) sitting unsubmitted inside the CLI composer box.
 */
export function isPromptLikelyStillInComposer(
  previewLines: readonly string[],
  sentText: string
): boolean {
  const nonEmpty: string[] = [];
  for (let i = previewLines.length - 1; i >= 0 && nonEmpty.length < 10; i -= 1) {
    const trimmed = previewLines[i]?.trim();
    if (trimmed) nonEmpty.push(trimmed);
  }
  if (nonEmpty.length === 0) return false;

  const cleanSent = sentText.replace(/\s+/g, " ").trim().toLowerCase();
  const hasFlowMarker = cleanSent.includes(".jjdr-flow/prompt-latest.md");
  const headToken = cleanSent.slice(0, Math.min(24, cleanSent.length));

  for (const line of nonEmpty.slice(0, 8)) {
    const low = line.toLowerCase();
    // Skip bottom status footers (`? for shortcuts`, context %) and continue scanning into the composer box.
    if (FOOTER_STATUS_LINE_RE.test(low)) continue;
    // If an empty composer or placeholder appears BELOW any transcript echo, the prompt was already submitted.
    if (EMPTY_COMPOSER_LINE_RE.test(line) || COMPOSER_PLACEHOLDER_RE.test(low)) {
      return false;
    }
    if (hasFlowMarker && low.includes(".jjdr-flow/prompt-latest.md")) {
      return true;
    }
    if (headToken.length >= 10 && low.includes(headToken)) {
      return true;
    }
    const match = COMPOSER_PREFIX_RE.exec(line);
    if (match) {
      const inner = match[1].trim();
      if (inner.length >= 3 && !COMPOSER_PLACEHOLDER_RE.test(inner)) {
        return true;
      }
    }
  }
  return false;
}

export interface AiSubmitFollowupInput {
  term: TerminalInfo | null | undefined;
  previewLines: readonly string[];
  prevTurn: number;
  sentText: string;
  requirePreviewEvidence: boolean;
}

/**
 * Pure safety gate determining whether a follow-up Enter key should be sent
 * after `terminal.send` for an interactive AI CLI whose TUI PasteBurst / Ink
 * paste debounce swallowed the initial Enter as a newline.
 */
export function shouldSendAiSubmitFollowup(
  input: AiSubmitFollowupInput
): boolean {
  const { term, previewLines, prevTurn, sentText, requirePreviewEvidence } =
    input;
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
  if (hasActiveAiWorkingPreview(previewLines)) {
    return false;
  }
  if (requirePreviewEvidence) {
    return isPromptLikelyStillInComposer(previewLines, sentText);
  }
  if (previewLines.length > 0 && hasExplicitlyEmptyComposer(previewLines)) {
    return false;
  }
  return true;
}

/**
 * Verifies prompt submission for non-shell AI CLIs (Codex, Gemini, Claude, Agy, etc.)
 * after `sendTerminalText(address, clean, true)`.
 * - Plain shells or missing/dead terminals return immediately with 0 extra keys.
 * - Already running / incremented-turn / blocked terminals receive 0 extra keys.
 * - Sends at most 2 bounded follow-up Enter keys if the TUI swallowed Enter as newline.
 */
export async function ensureAiPromptSubmitted(
  address: string,
  sentText: string,
  prevTurn: number,
  opts?: {
    sleep?: (ms: number) => Promise<void>;
  }
): Promise<void> {
  const initialTerm = useAppStore.getState().terminals[address];
  if (
    !initialTerm ||
    initialTerm.state !== "live" ||
    isPlainShellTerminal(initialTerm)
  ) {
    return;
  }

  const myGen = nextSubmitGuardGen(address);
  const sleep = opts?.sleep ?? delay;
  const settleMs = isCodexTerminalInfo(initialTerm)
    ? CODEX_SUBMIT_SETTLE_MS
    : DEFAULT_AI_SUBMIT_SETTLE_MS;

  const firstHalf = Math.floor(settleMs / 2);
  await sleep(firstHalf);
  if (latestGuardGenByAddr.get(address) !== myGen) return;
  void requestPreviewRefresh(address).catch(() => {});
  await sleep(settleMs - firstHalf);
  if (latestGuardGenByAddr.get(address) !== myGen) return;

  const app1 = useAppStore.getState();
  const term1 = app1.terminals[address];
  const lines1 = app1.previews[address]?.lines ?? [];
  if (
    !shouldSendAiSubmitFollowup({
      term: term1,
      previewLines: lines1,
      prevTurn,
      sentText,
      requirePreviewEvidence: false,
    })
  ) {
    return;
  }

  try {
    await sendTerminalKeys(address, ["enter"]);
  } catch {
    return;
  }

  const secondPre = Math.max(100, SECOND_SUBMIT_CHECK_DELAY_MS - 200);
  await sleep(secondPre);
  if (latestGuardGenByAddr.get(address) !== myGen) return;
  void requestPreviewRefresh(address).catch(() => {});
  await sleep(SECOND_SUBMIT_CHECK_DELAY_MS - secondPre);
  if (latestGuardGenByAddr.get(address) !== myGen) return;

  const app2 = useAppStore.getState();
  const term2 = app2.terminals[address];
  const lines2 = app2.previews[address]?.lines ?? [];
  if (
    shouldSendAiSubmitFollowup({
      term: term2,
      previewLines: lines2,
      prevTurn,
      sentText,
      requirePreviewEvidence: true,
    })
  ) {
    try {
      await sendTerminalKeys(address, ["enter"]);
    } catch {
      // Terminal closed or detached mid-wait; original send already succeeded.
    }
  }
}
