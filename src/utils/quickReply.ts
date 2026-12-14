import type { EnrichedSession, PromptPreset } from "../types/domain";
import { isPermissionApprovalPending } from "../workers/dashboardLogic";
import { sendTerminalKeys, sendTerminalText } from "../services/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import { isCodexTerminalInfo } from "./xtermImeBridge";
export { extractLiveActivityDigest } from "./liveDigest";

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

const CONFIRM_PROMPT_RE =
  /\(y\/n\)|\[y\/n\]|\[Y\/n\]|\[y\/N\]|\ballow\b.*\?|\bproceed\b.*\?|\bcontinue\b.*\?|\bapprove\b.*\?/i;
const NUMBERED_CHOICE_RE = /^\s*([1-4])[.)]\s+(.{2,})$/;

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
    const liveTerm = useAppStore.getState().terminals[address];
    const submitDelayMs =
      isCodexTerminalInfo(liveTerm) || clean.length > 200 ? 140 : 90;
    await sendTerminalText(address, clean, true);
    await new Promise<void>((resolve) => setTimeout(resolve, submitDelayMs));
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
