import { sendTerminalKeys, sendTerminalText } from "../services/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import { ensureAiPromptSubmitted } from "./aiSubmitGuard";
export {
  detectLiveActivityStage,
  extractLiveActivityDetail,
  extractLiveActivityDigest,
  formatLiveDigestForStage,
  LIVE_ACTIVITY_STAGE_META,
  type LiveActivityDetail,
  type LiveActivityStage,
} from "./liveDigest";
export {
  extractSmartReplyChips,
  type SmartReplyChip,
  type SmartReplyChipKind,
  type SmartReplyChipTone,
} from "./smartReplyChips";

/**
 * Dispatches a zero-terminal quick reply directly to herdr-core without mounting
 * xterm.js, then verifies AI CLI submission (guarding against Codex PasteBurst
 * and Gemini/Claude/Agy Ink newline-swallowed Enter) and updates local turn acks.
 */
export async function dispatchQuickReply(
  address: string,
  text?: string,
  keys?: string[]
): Promise<void> {
  const clean = text?.replace(/\r\n/g, "\n").trim() ?? "";

  let submittedPrevTurn: number | null = null;
  let preDispatchPreviewUpdatedMs = 0;
  let preDispatchPreviewLines: readonly string[] | null = null;
  if (clean.length > 0) {
    const appBefore = useAppStore.getState();
    submittedPrevTurn = appBefore.terminals[address]?.turn ?? 0;
    const prePreview = appBefore.previews[address];
    preDispatchPreviewUpdatedMs = prePreview?.updated_ms ?? 0;
    preDispatchPreviewLines = prePreview?.lines ?? null;
    await sendTerminalText(address, clean, true);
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
  if (submittedPrevTurn !== null) {
    void ensureAiPromptSubmitted(address, clean, submittedPrevTurn, {
      preDispatchPreviewUpdatedMs,
      preDispatchPreviewLines,
    }).catch(() => {});
  }
}
