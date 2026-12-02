import React, { useEffect, useRef } from "react";
import { ChevronDown, OctagonX, Terminal, X } from "lucide-react";
import { useXtermSession } from "../../hooks/useXtermSession";
import { interruptTerminal } from "../../services/tauriBridge";

interface SplitShellPaneProps {
  shellAddress: string;
  isFocused: boolean;
  label?: string;
  ratioKey: number;
  onFocusSlot: () => void;
  onHideSplit: () => void;
  onCloseShell: () => void;
  onUnavailable: () => void;
}

/**
 * Companion bottom PowerShell terminal mounted only while the active tab's
 * vertical split is open so idle tabs keep GPU/WebGL overhead at zero.
 */
export const SplitShellPane = React.memo(function SplitShellPane({
  shellAddress,
  isFocused,
  label = "Shell",
  ratioKey,
  onFocusSlot,
  onHideSplit,
  onCloseShell,
  onUnavailable,
}: SplitShellPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  const { statusText, fitNow } = useXtermSession(containerRef, shellAddress, {
    keepExisting: true,
    slot: "split",
    autoFocusOnAttach: true,
    onTerminalUnavailable: onUnavailable,
    onFocused: onFocusSlot,
  });

  useEffect(() => {
    const timer = setTimeout(() => fitNow(), 60);
    return () => clearTimeout(timer);
  }, [ratioKey, shellAddress, fitNow]);

  return (
    <div
      onMouseDown={onFocusSlot}
      className="flex-1 min-h-0 flex flex-col overflow-hidden"
      style={{
        background: "var(--term-bg)",
        borderTop: isFocused
          ? "2px solid var(--accent)"
          : "1px solid rgba(255,255,255,0.08)",
      }}
    >
      {/* Slim Companion Shell Bar */}
      <div
        className="h-8 px-3 flex items-center justify-between gap-2 shrink-0 select-none"
        style={{
          background: "var(--term-header-bg)",
          borderBottom: "1px solid rgba(255,255,255,0.05)",
        }}
      >
        <div
          className="flex items-center gap-2 min-w-0"
          title={`${shellAddress} · ${statusText}`}
        >
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{
              background: isFocused ? "var(--accent)" : "rgba(148,163,184,0.45)",
            }}
          />
          <Terminal className="w-3.5 h-3.5 text-slate-300 shrink-0" />
          <span className="text-xs font-semibold text-slate-100 truncate">
            {label}
          </span>
          <span className="hidden sm:inline text-[10px] font-mono-code text-slate-500">
            Alt+↑/↓
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void interruptTerminal(shellAddress);
            }}
            title="하단 Shell 중단 (Ctrl+C)"
            className="p-1 rounded-full hover:bg-amber-500/20 text-slate-400 hover:text-amber-300 transition-colors cursor-pointer"
          >
            <OctagonX className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onHideSplit();
            }}
            title="하단 Shell 접기 (세션은 유지 · Ctrl+Shift+S)"
            className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <ChevronDown className="w-3 h-3" />
            <span>접기</span>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onCloseShell();
            }}
            title="하단 Shell 종료"
            className="p-1 rounded-full hover:bg-rose-500/25 text-slate-400 hover:text-rose-200 transition-colors cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Companion XTerm Host */}
      <div className="flex-1 min-h-0 p-2 overflow-hidden">
        <div ref={containerRef} className="w-full h-full overflow-hidden" />
      </div>
    </div>
  );
});
