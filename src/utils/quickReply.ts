import { sendTerminalKeys, sendTerminalText } from "../services/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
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
 * xterm.js, then updates local turn acknowledgement & mission metadata.
 * `herdr-core`'s `terminal.send` (`sendTerminalText`) already pastes text and submits
 * Enter using the target program's current keyboard modes (including `win32-input-mode`),
 * so we must NOT follow up with a duplicate `terminal.keys(["enter"])` call.
 */
export async function dispatchQuickReply(
  address: string,
  text?: string,
  keys?: string[]
): Promise<void> {
  const clean = text?.replace(/\r\n/g, "\n").trim() ?? "";

  if (clean.length > 0) {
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
}
