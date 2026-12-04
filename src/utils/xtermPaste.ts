import type { TerminalInfo } from "../types/domain";
import { isPlainShellTerminal } from "../workers/dashboardLogic";

export const BRACKETED_PASTE_START = "\x1b[200~";
export const BRACKETED_PASTE_END = "\x1b[201~";

export interface PastePayloadOptions {
  bracketedPasteMode: boolean;
  isAiCli: boolean;
}

export interface BuiltPastePayload {
  payload: string;
  lineCount: number;
  bracketed: boolean;
  sanitizedText: string;
}

/**
 * True when the terminal is an interactive AI CLI (Claude/Gemini/Codex/etc.) rather than
 * a plain shell (PowerShell/cmd/bash).
 */
export function isAiCliTerminal(t: TerminalInfo | null | undefined): boolean {
  if (!t) return false;
  return !isPlainShellTerminal(t);
}

/**
 * Builds a fast, injection-safe terminal paste payload.
 * For AI CLIs (where `term.reset()` or `herdr-core` attach resets `?2004h`), multiline or
 * large (>= 120 chars) pastes are wrapped in Bracketed Paste (`\x1b[200~...\x1b[201~]`)
 * so Ink/React TUIs collapse 200+ lines in <100ms instead of redrawing 200 times.
 */
export function buildTerminalPastePayload(
  rawText: string,
  opts: PastePayloadOptions
): BuiltPastePayload {
  if (!rawText) {
    return { payload: "", lineCount: 0, bracketed: false, sanitizedText: "" };
  }

  // Strip embedded bracketed-paste control sequences (paste-injection guard)
  const sanitized = rawText
    .replace(/\x1b\[200~/g, "")
    .replace(/\x1b\[201~/g, "");

  // Normalize CRLF / LF -> CR for PTY input
  const normalized = sanitized.replace(/\r\n/g, "\r").replace(/\n/g, "\r");

  let lineCount = 1;
  for (let i = 0; i < normalized.length; i++) {
    if (normalized.charCodeAt(i) === 0x0d) lineCount++;
  }

  const shouldBracket =
    opts.bracketedPasteMode ||
    (opts.isAiCli && (lineCount > 1 || normalized.length >= 120));

  const payload = shouldBracket
    ? `${BRACKETED_PASTE_START}${normalized}${BRACKETED_PASTE_END}`
    : normalized;

  return {
    payload,
    lineCount,
    bracketed: shouldBracket,
    sanitizedText: sanitized,
  };
}
