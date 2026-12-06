import type { EnrichedSession, PromptPreset } from "../types/domain";
import { isPermissionApprovalPending } from "../workers/dashboardLogic";
import { sendTerminalKeys, sendTerminalText } from "../services/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";

export type SmartReplyChipKind =
  | "approve"
  | "reject"
  | "choice"
  | "preset"
  | "action";

export type SmartReplyChipTone = "action" | "ready" | "neutral";

export interface SmartReplyChip {
  id: string;
  label: string;
  kind: SmartReplyChipKind;
  text?: string;
  keys?: string[];
  tone: SmartReplyChipTone;
  tooltip?: string;
}

const GENERIC_STATUS_MSGS = new Set([
  "working",
  "working...",
  "running",
  "running...",
  "idle",
  "ready",
  "done",
  "thinking",
  "thinking...",
]);

const DECORATIVE_LINE_RE = /^[─━═╭╰│┌└┐┘├┤┬┴┼\-=_*~·•\s]+$/;
const BARE_PROMPT_RE = /^[>$#❯➜%]\s*$/;
const HOTKEY_HINT_RE =
  /^(?:\?\s+for\s+|ctrl\+|esc\b|shift\+|tab\b|enter\b|alt\+|press\s+enter)/i;
const LEADING_SPINNER_RE = /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏●◐◓◑◒•▸▹►▶›\s]+/;
const CONFIRM_PROMPT_RE =
  /\(y\/n\)|\[y\/n\]|\[Y\/n\]|\[y\/N\]|\ballow\b.*\?|\bproceed\b.*\?|\bcontinue\b.*\?|\bapprove\b.*\?/i;
const NUMBERED_CHOICE_RE = /^\s*([1-4])[.)]\s+(.{2,})$/;

const MAX_DIGEST_LEN = 84;

function clampDigest(raw: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (cleaned.length <= MAX_DIGEST_LEN) return cleaned;
  return `${cleaned.slice(0, MAX_DIGEST_LEN - 1).trimEnd()}…`;
}

/**
 * Extracts a single meaningful live activity line from `statusMsg` or the tail
 * of `previewLines`, filtering AI TUI chrome, dividers, and hotkey footers.
 */
export function extractLiveActivityDigest(
  previewLines: string[],
  statusMsg?: string | null
): string | null {
  const trimmedStatus = statusMsg?.trim() ?? "";
  if (
    trimmedStatus.length > 0 &&
    !GENERIC_STATUS_MSGS.has(trimmedStatus.toLowerCase())
  ) {
    return clampDigest(trimmedStatus);
  }

  const tail = previewLines.slice(-15);
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const raw = tail[i]?.trim() ?? "";
    if (!raw) continue;
    if (DECORATIVE_LINE_RE.test(raw)) continue;
    if (BARE_PROMPT_RE.test(raw)) continue;
    if (HOTKEY_HINT_RE.test(raw)) continue;

    const stripped = raw.replace(LEADING_SPINNER_RE, "").trim();
    if (!stripped || stripped.length < 3) continue;
    if (DECORATIVE_LINE_RE.test(stripped)) continue;
    return clampDigest(stripped);
  }

  return null;
}

const DEFAULT_READY_CHIPS: SmartReplyChip[] = [
  {
    id: "default-test",
    label: "테스트 돌려줘",
    kind: "preset",
    text: "테스트를 실행하고 결과를 알려줘.",
    tone: "ready",
    tooltip: "테스트를 실행하고 결과를 알려줘.",
  },
  {
    id: "default-pr",
    label: "커밋 & PR 올려줘",
    kind: "preset",
    text: "변경 사항을 커밋하고 PR을 생성해줘.",
    tone: "ready",
    tooltip: "변경 사항을 커밋하고 PR을 생성해줘.",
  },
];

/**
 * Derives up to 4 contextual one-click reply chips from session state & preview
 * lines using zero-cost local heuristics.
 */
export function extractSmartReplyChips(
  session: EnrichedSession,
  presets: PromptPreset[] = []
): SmartReplyChip[] {
  if (session.terminal.state !== "live") return [];

  const tail15 = session.previewLines.slice(-15);
  const tail6 = tail15.slice(-6);
  const isPermPending = isPermissionApprovalPending(session.terminal);
  const hasConfirmPrompt = tail6.some((line) => CONFIRM_PROMPT_RE.test(line));

  if (isPermPending || hasConfirmPrompt) {
    return [
      {
        id: "approve",
        label: "✓ 승인",
        kind: "approve",
        keys: isPermPending ? ["enter"] : undefined,
        text: isPermPending ? undefined : "y",
        tone: "action",
        tooltip: isPermPending ? "Enter 키로 권한 승인" : "'y' 입력 후 Enter",
      },
      {
        id: "reject",
        label: "✕ 거절",
        kind: "reject",
        text: "n",
        tone: "neutral",
        tooltip: "'n' 입력 후 Enter",
      },
    ];
  }

  // Detect numbered choices (1. ... 2. ... or 1) ... 2) ...)
  const choiceMap = new Map<string, string>();
  for (const line of tail15) {
    const match = line.match(NUMBERED_CHOICE_RE);
    if (!match) continue;
    const num = match[1];
    const desc = match[2].trim();
    if (!choiceMap.has(num)) {
      choiceMap.set(num, desc);
    }
  }
  if (choiceMap.size >= 2) {
    const sortedNums = [...choiceMap.keys()].sort();
    return sortedNums.slice(0, 4).map((num) => ({
      id: `choice-${num}`,
      label: `${num}번`,
      kind: "choice" as const,
      text: num,
      tone: "action" as const,
      tooltip: `${num}. ${choiceMap.get(num) ?? ""}`,
    }));
  }

  if (session.bucket === "ready") {
    const validPresets = presets.filter(
      (p) => p.label.trim().length > 0 && p.prompt.trim().length > 0
    );
    if (validPresets.length > 0) {
      return validPresets.slice(0, 4).map((p) => ({
        id: `preset-${p.id}`,
        label: p.label.trim(),
        kind: "preset" as const,
        text: p.prompt.trim(),
        tone: "ready" as const,
        tooltip: p.prompt.trim(),
      }));
    }
    return DEFAULT_READY_CHIPS;
  }

  return [];
}

/**
 * Dispatches a zero-terminal quick reply directly to herdr-core without mounting
 * xterm.js, then updates local turn acknowledgement & mission metadata.
 */
export async function dispatchQuickReply(
  address: string,
  text?: string,
  keys?: string[]
): Promise<void> {
  const clean = text?.replace(/\r\n/g, "\n").trim() ?? "";

  if (clean.length > 0) {
    await sendTerminalText(address, clean, true);
    await new Promise<void>((resolve) => setTimeout(resolve, 90));
    await sendTerminalKeys(address, ["enter"]);
  } else if (keys && keys.length > 0) {
    await sendTerminalKeys(address, keys);
  } else {
    return;
  }

  useUiStore.getState().recordTerminalSubmit(address);
  if (clean.length > 0) {
    useAppStore.getState().recordTerminalPromptMission(address, clean);
  }
  const term = useAppStore.getState().terminals[address];
  if (term) {
    useAppStore.getState().acknowledgeTurn(address, term.turn);
  }
}
