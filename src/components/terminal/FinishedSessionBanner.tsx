import React from "react";
import { ArrowLeft, Bot, RotateCw, Terminal } from "lucide-react";

interface FinishedSessionBannerProps {
  exitCode: number | null;
  defaultAgentLabel?: string;
  canLaunch: boolean;
  launching: boolean;
  isRadarMode: boolean;
  onRestartAi: () => void;
  onLaunchShell: () => void;
  onOpenGlance?: () => void;
}

/**
 * Compact Zero-Blur inline bar rendered above the retained XTerm screen when an
 * attached terminal exits (`state === "finished"`), letting users read the final
 * logs/errors and restart in 1 click without getting ejected back to Glance.
 */
export const FinishedSessionBanner = React.memo(function FinishedSessionBanner({
  exitCode,
  defaultAgentLabel,
  canLaunch,
  launching,
  isRadarMode,
  onRestartAi,
  onLaunchShell,
  onOpenGlance,
}: FinishedSessionBannerProps) {
  const isErrorExit = exitCode !== null && exitCode !== 0;

  return (
    <div
      className="px-4 py-2 flex items-center justify-between gap-3 shrink-0 select-none flex-wrap"
      style={{
        background: isErrorExit
          ? "rgba(239, 68, 68, 0.12)"
          : "rgba(148, 163, 184, 0.1)",
        borderBottom: isErrorExit
          ? "1px solid rgba(239, 68, 68, 0.28)"
          : "1px solid rgba(255, 255, 255, 0.08)",
      }}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          className="w-2 h-2 rounded-full shrink-0"
          style={{
            backgroundColor: isErrorExit
              ? "var(--action-fg)"
              : "var(--text-muted)",
          }}
        />
        <span className="text-xs font-semibold text-slate-100">
          세션이 종료되었습니다
        </span>
        {exitCode !== null && (
          <span
            className="px-1.5 py-0.5 rounded-full text-[10.5px] font-mono-code font-bold shrink-0"
            style={
              isErrorExit
                ? {
                    background: "rgba(239, 68, 68, 0.2)",
                    color: "#fca5a5",
                  }
                : {
                    background: "rgba(255, 255, 255, 0.08)",
                    color: "#cbd5e1",
                  }
            }
          >
            exit {exitCode}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {canLaunch && (
          <>
            <button
              type="button"
              disabled={launching}
              onClick={onRestartAi}
              className="jjdr-primary-btn inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {launching ? (
                <RotateCw className="w-3 h-3" />
              ) : (
                <Bot className="w-3.5 h-3.5" />
              )}
              <span>다시 시작 ({defaultAgentLabel || "agy"})</span>
            </button>
            <button
              type="button"
              disabled={launching}
              onClick={onLaunchShell}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-white/10 hover:bg-white/16 text-slate-100 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Terminal className="w-3.5 h-3.5" />
              <span>PowerShell</span>
            </button>
          </>
        )}
        {isRadarMode && onOpenGlance && (
          <button
            type="button"
            onClick={onOpenGlance}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-white/8 hover:bg-white/15 text-slate-300 hover:text-white transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3 h-3" />
            <span>브리핑</span>
          </button>
        )}
      </div>
    </div>
  );
});
