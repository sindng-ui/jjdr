import React, { useCallback, useEffect, useMemo, useState } from "react";
import { SendHorizontal, Terminal } from "lucide-react";
import type { EnrichedSession, PromptPreset } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  dispatchQuickReply,
  extractSmartReplyChips,
  type SmartReplyChip,
} from "../../utils/quickReply";

const EMPTY_PRESETS: PromptPreset[] = [];

interface QuickReplyBarProps {
  session: EnrichedSession;
  compact?: boolean;
  variant?: "default" | "zen_pill";
  onSent?: () => void;
  onOpenTerminal?: () => void;
}

/**
 * Zero-terminal quick reply bar with contextual Smart Reply Chips and a 1-line
 * direct input. Dispatches straight to herdr-core without mounting xterm.js.
 */
export const QuickReplyBar = React.memo(function QuickReplyBar({
  session,
  compact = false,
  variant = "default",
  onSent,
  onOpenTerminal,
}: QuickReplyBarProps) {
  const presets = useAppStore((s) => s.settings.prompt_presets) ?? EMPTY_PRESETS;

  const [draft, setDraft] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  // Clear stale draft when switching to a different terminal card
  useEffect(() => {
    setDraft("");
  }, [session.address]);

  const statusState = session.terminal.status?.state ?? "";
  const statusKind = session.terminal.status?.kind ?? "";
  const statusMsg = session.terminal.status?.msg ?? "";
  const termState = session.terminal.state;
  const previewTailSig = session.previewLines.slice(-15).join("\n");

  const chips = useMemo(
    () => extractSmartReplyChips(session, presets),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      session.address,
      session.bucket,
      termState,
      statusState,
      statusKind,
      statusMsg,
      previewTailSig,
      presets,
    ]
  );

  const handleChipClick = useCallback(
    async (chip: SmartReplyChip) => {
      if (busyId) return;
      setBusyId(chip.id);
      try {
        await dispatchQuickReply(session.address, chip.text, chip.keys);
        useUiStore.getState().showToast(`전송됨: ${chip.label}`, "success", 1200);
        onSent?.();
      } catch (err) {
        useUiStore.getState().showToast(`전송 실패: ${String(err)}`, "error");
      } finally {
        setBusyId(null);
      }
    },
    [busyId, session.address, onSent]
  );

  const handleSubmit = useCallback(async () => {
    const clean = draft.trim();
    if (!clean || busyId) return;
    setBusyId("__input__");
    try {
      await dispatchQuickReply(session.address, clean);
      setDraft("");
      useUiStore.getState().showToast("지시 전송 완료", "success", 1100);
      onSent?.();
    } catch (err) {
      useUiStore.getState().showToast(`전송 실패: ${String(err)}`, "error");
    } finally {
      setBusyId(null);
    }
  }, [draft, busyId, session.address, onSent]);

  if (session.terminal.state !== "live") return null;

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className={`space-y-1.5 ${compact ? "pt-1" : "pt-1.5"}`}
    >
      {chips.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {chips.map((chip) => {
            const isBusy = busyId === chip.id;
            const style =
              chip.tone === "action"
                ? {
                    background: "var(--action-soft)",
                    border: "1px solid var(--action-border)",
                    color: "var(--action-fg)",
                  }
                : chip.tone === "ready"
                ? {
                    background: "var(--ready-soft)",
                    border: "1px solid var(--ready-border)",
                    color: "var(--ready-fg)",
                  }
                : {
                    background: "var(--pill-bg)",
                    border: "1px solid var(--pill-border)",
                    color: "var(--text-secondary)",
                  };

            return (
              <button
                key={chip.id}
                type="button"
                disabled={busyId !== null}
                onClick={() => void handleChipClick(chip)}
                title={chip.tooltip ?? chip.label}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-50"
                style={style}
              >
                <span>{isBusy ? "전송 중..." : chip.label}</span>
              </button>
            );
          })}
        </div>
      )}

      <div
        className={`flex items-center gap-1.5 ${
          variant === "zen_pill"
            ? "rounded-full px-3.5 py-1.5"
            : "rounded-xl px-2.5 py-1.5"
        }`}
        style={{
          background: "var(--input-bg)",
          border:
            variant === "zen_pill"
              ? "1px solid var(--card-border)"
              : "1px solid var(--divider)",
        }}
      >
        <input
          type="text"
          value={draft}
          disabled={busyId !== null}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder={
            compact
              ? "바로 답장 (Enter)..."
              : "터미널 열지 않고 바로 지시 (Enter)..."
          }
          className="flex-1 min-w-0 bg-transparent text-xs outline-none placeholder:opacity-60"
          style={{ color: "var(--text-primary)" }}
        />

        <button
          type="button"
          disabled={!draft.trim() || busyId !== null}
          onClick={() => void handleSubmit()}
          title="전송 (Enter)"
          className={`p-1 transition-opacity cursor-pointer disabled:opacity-35 hover:opacity-90 ${
            variant === "zen_pill" ? "rounded-full" : "rounded-lg"
          }`}
          style={{
            background: "var(--accent-soft)",
            color: "var(--accent)",
          }}
        >
          <SendHorizontal className="w-3.5 h-3.5" />
        </button>

        {onOpenTerminal && (
          <button
            type="button"
            onClick={onOpenTerminal}
            title="터미널 열기"
            className="p-1 rounded-lg transition-colors cursor-pointer hover:bg-black/15"
            style={{ color: "var(--text-muted)" }}
          >
            <Terminal className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
});
