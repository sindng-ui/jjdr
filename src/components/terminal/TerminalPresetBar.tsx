import React, { useCallback, useMemo, useState } from "react";
import { Settings2, Sparkles } from "lucide-react";
import type { PromptPreset } from "../../types/domain";
import {
  sendTerminalText,
  submitAiTerminalEnter,
  writeTerminalInput,
} from "../../services/tauriBridge";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { isCodexTerminalInfo } from "../../utils/xtermImeBridge";
import { ensureAiPromptSubmitted } from "../../utils/aiSubmitGuard";
import {
  buildTerminalPastePayload,
  isAiCliTerminal,
} from "../../utils/xtermPaste";

interface TerminalPresetBarProps {
  presets: PromptPreset[];
  targetAddress: string;
  getActiveChannel: () => number | null;
  onFocusTerminal: () => void;
  onOpenSettings: () => void;
}

/**
 * Reliable prompt dispatch for interactive AI CLIs (Claude Code, Gemini CLI, Codex) and shells.
 * Writes text first, then sends `\r` after a brief tick so TUI input buffers never swallow the submit key.
 */
async function dispatchPresetToTerminal(
  address: string,
  channel: number | null,
  getActiveChannel: () => number | null,
  prompt: string
): Promise<void> {
  const clean = prompt.replace(/\r\n/g, "\n").trim();
  if (!clean) return;

  const appBefore = useAppStore.getState();
  const term = appBefore.terminals[address];
  const prePreview = appBefore.previews[address];
  const guardOpts = {
    preDispatchPreviewUpdatedMs: prePreview?.updated_ms ?? 0,
    preDispatchPreviewLines: prePreview?.lines ?? null,
  };
  const isAi = isAiCliTerminal(term);
  const isCodex = isCodexTerminalInfo(term);
  const submitDelayMs = isAi ? 160 : 90;

  const prevTurn = term?.turn ?? 0;
  if (channel !== null) {
    // Wrap AI CLI single/multiline presets consistently in bracketed paste so TUI input buffers handle bursts cleanly
    const built = buildTerminalPastePayload(clean, {
      bracketedPasteMode: false,
      isAiCli: isAi,
    });
    if (!built.payload) return;
    await writeTerminalInput(channel, built.payload);
    let submittedViaChannel = false;
    try {
      if (isCodex) {
        // Flush Codex Windows ConPTY PasteBurst via Right (\x1b[C) before Enter (\r)
        await new Promise<void>((resolve) => setTimeout(resolve, 220));
        if (getActiveChannel() === channel) {
          await writeTerminalInput(channel, "\x1b[C");
          await new Promise<void>((resolve) => setTimeout(resolve, 120));
          if (getActiveChannel() === channel) {
            await writeTerminalInput(channel, "\r");
            submittedViaChannel = true;
          }
        }
      } else {
        await new Promise<void>((resolve) => setTimeout(resolve, submitDelayMs));
        if (getActiveChannel() === channel) {
          await writeTerminalInput(channel, "\r");
          submittedViaChannel = true;
        }
      }
    } catch {
      submittedViaChannel = false;
    }
    if (!submittedViaChannel) {
      // User switched worktrees or channel detached mid-sleep: submit via backend fallback
      await submitAiTerminalEnter(address, isCodex).catch(() => {});
    }
    if (isAi) {
      void ensureAiPromptSubmitted(address, clean, prevTurn, guardOpts).catch(
        () => {}
      );
    }
    return;
  }

  // Fallback when stream channel is still attaching: send via `terminal.send` + background AI submit guard
  await sendTerminalText(address, clean, true);
  void ensureAiPromptSubmitted(address, clean, prevTurn, guardOpts).catch(
    () => {}
  );
}

export const TerminalPresetBar = React.memo(function TerminalPresetBar({
  presets,
  targetAddress,
  getActiveChannel,
  onFocusTerminal,
  onOpenSettings,
}: TerminalPresetBarProps) {
  const [sendingId, setSendingId] = useState<string | null>(null);
  const showToast = useUiStore((s) => s.showToast);

  const validPresets = useMemo(
    () => presets.filter((p) => p.label.trim() && p.prompt.trim()),
    [presets]
  );

  const handleSend = useCallback(
    async (preset: PromptPreset) => {
      if (sendingId) return;
      const text = preset.prompt.trim();
      if (!text) return;
      setSendingId(preset.id);
      try {
        const ch = getActiveChannel();
        await dispatchPresetToTerminal(targetAddress, ch, getActiveChannel, text);
        useUiStore.getState().recordTerminalSubmit(targetAddress);
        useAppStore.getState().recordTerminalPromptMission(targetAddress, text);
        const term = useAppStore.getState().terminals[targetAddress];
        if (term) {
          useAppStore.getState().acknowledgeTurn(targetAddress, term.turn);
        }
        onFocusTerminal();
        showToast(`프리셋 전송: ${preset.label}`, "success", 1200);
      } catch (err) {
        showToast(`프리셋 전송 실패: ${String(err)}`, "error");
      } finally {
        setSendingId(null);
      }
    },
    [sendingId, getActiveChannel, targetAddress, onFocusTerminal, showToast]
  );

  if (validPresets.length === 0) return null;

  return (
    <div
      className="px-3 py-1 flex items-center gap-1.5 overflow-x-auto shrink-0 select-none"
      style={{
        background: "rgba(255, 255, 255, 0.018)",
        borderBottom: "1px solid rgba(255, 255, 255, 0.05)",
      }}
    >
      <Sparkles className="w-3 h-3 text-slate-500 shrink-0" />
      <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto">
        {validPresets.slice(0, 10).map((preset) => {
          const busy = sendingId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={sendingId !== null}
              onClick={() => void handleSend(preset)}
              title={`${preset.label}: ${preset.prompt}`}
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-white/6 hover:bg-white/15 text-slate-200 hover:text-white border border-white/8 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
            >
              <span>{busy ? "전송 중..." : preset.label}</span>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        onClick={onOpenSettings}
        title="프롬프트 프리셋 편집 (Settings > AI & Terminal)"
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
      >
        <Settings2 className="w-3 h-3" />
        <span className="hidden lg:inline">Edit</span>
      </button>
    </div>
  );
});
