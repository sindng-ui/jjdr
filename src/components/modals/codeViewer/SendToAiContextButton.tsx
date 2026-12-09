import React, { useCallback } from "react";
import { Send } from "lucide-react";
import { useAppStore } from "../../../store/useAppStore";
import { useUiStore } from "../../../store/useUiStore";
import { sendTerminalText } from "../../../services/tauriBridge";
import type { OutlineSymbol } from "../../../types/domain";

interface SendToAiContextButtonProps {
  relativePath: string;
  activeLine: number;
  lines: string[];
  outlineSymbols: OutlineSymbol[];
}

export const SendToAiContextButton = React.memo(function SendToAiContextButton({
  relativePath,
  activeLine,
  lines,
  outlineSymbols,
}: SendToAiContextButtonProps) {
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const showToast = useUiStore((s) => s.showToast);

  const handleSend = useCallback(async () => {
    const selText = window.getSelection()?.toString().trim() ?? "";
    // Find enclosing symbol for activeLine
    const enclosing = outlineSymbols
      .filter((s) => s.line <= activeLine && activeLine <= (s.end_line ?? s.line))
      .sort((a, b) => b.line - a.line)[0];

    let startLine = activeLine;
    let endLine = activeLine;
    let snippet = selText;

    if (!snippet) {
      if (enclosing) {
        startLine = enclosing.line;
        endLine = Math.min(enclosing.end_line ?? enclosing.line + 25, enclosing.line + 60);
      } else {
        startLine = Math.max(1, activeLine - 5);
        endLine = Math.min(lines.length, activeLine + 15);
      }
      snippet = lines.slice(startLine - 1, endLine).join("\n");
    }

    const symLabel = enclosing
      ? ` (${enclosing.scope ? `${enclosing.scope}.` : ""}${enclosing.name})`
      : "";
    const payload = `\`${relativePath}:${startLine}-${endLine}\`${symLabel}\n\`\`\`\n${snippet.slice(0, 3200)}\n\`\`\`\n`;

    if (attachedAddress) {
      const term = useAppStore.getState().terminals[attachedAddress];
      if (term?.state === "live") {
        try {
          await sendTerminalText(attachedAddress, payload, false);
          useUiStore.getState().setTerminalDrawerOpen(true);
          useUiStore.getState().requestTerminalFocus();
          showToast(
            `AI 세션에 컨텍스트 주입됨 (${relativePath}:${startLine}-${endLine})`,
            "success",
            1800
          );
          return;
        } catch {
          // fallback to clipboard
        }
      }
    }

    await navigator.clipboard.writeText(payload).catch(() => {});
    showToast(
      `클립보드에 코드 컨텍스트 복사됨 (${relativePath}:${startLine}-${endLine})`,
      "info",
      1800
    );
  }, [attachedAddress, relativePath, activeLine, lines, outlineSymbols, showToast]);

  return (
    <button
      type="button"
      onClick={() => void handleSend()}
      title={
        attachedAddress
          ? "선택 코드 또는 현재 심볼을 연결된 AI 터미널에 바로 전송 (Enter 자동입력 없음)"
          : "선택 코드 또는 현재 심볼 컨텍스트를 클립보드에 복사"
      }
      className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer"
      style={{ color: "var(--accent)" }}
    >
      <Send className="w-3 h-3" />
      <span>AI 전송</span>
    </button>
  );
});
