import React from "react";
import {
  ArrowLeft,
  ExternalLink,
  FileDiff,
  GitPullRequest,
  RefreshCw,
  X,
} from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import type { TerminalHeaderPrBadge } from "../../utils/worktreeReviewStatus";
import { useUiStore } from "../../store/useUiStore";
import { DEFAULT_TERMINAL_FONT_SIZE } from "../../utils/terminalFont";
import { StatusBadge } from "../shared/StatusBadge";

interface TerminalDrawerHeaderProps {
  session: EnrichedSession | null;
  attachedAddress: string | null;
  displayName?: string;
  prBadge?: TerminalHeaderPrBadge | null;
  fallbackTitle?: string;
  fallbackBranch?: string;
  statusText: string;
  rendererMode?: "webgl" | "dom";
  isRadarMode?: boolean;
  isStage1Truncated?: boolean;
  onPrBadgeClick?: (rect: DOMRect) => void;
  onLoadFullHistory?: () => void;
  onForceRefresh?: () => void;
  onOpenDiff?: () => void;
  onPopout?: () => void;
  onClose: () => void;
}

export const TerminalDrawerHeader = React.memo(function TerminalDrawerHeader({
  session,
  attachedAddress,
  displayName,
  prBadge = null,
  fallbackTitle,
  fallbackBranch,
  statusText,
  rendererMode = "webgl",
  isRadarMode = false,
  isStage1Truncated = false,
  onPrBadgeClick,
  onLoadFullHistory,
  onForceRefresh,
  onOpenDiff,
  onPopout,
  onClose,
}: TerminalDrawerHeaderProps) {
  const projectLabel = session ? session.projectName : fallbackTitle || "Terminal";
  const branchLabel = session?.branch || fallbackBranch || "";
  const primaryTitle = displayName || branchLabel || projectLabel;
  const showProjectPrefix = primaryTitle !== projectLabel;
  const terminalFontSize = useUiStore((s) => s.terminalFontSize);
  const setTerminalFontSize = useUiStore((s) => s.setTerminalFontSize);

  return (
    <div
      className="h-12 px-4 flex items-center justify-between gap-3 shrink-0 select-none"
      style={{
        background: "var(--term-header-bg)",
        borderBottom: "1px solid rgba(255,255,255,0.06)",
      }}
    >
      <div
        className="flex items-center gap-2.5 min-w-0"
        title={
          attachedAddress
            ? `${projectLabel} / ${branchLabel || primaryTitle} (${attachedAddress} · ${statusText})`
            : `${projectLabel} / ${branchLabel || primaryTitle}`
        }
      >
        {session && (
          <StatusBadge
            bucket={session.bucket}
            status={session.terminal.status}
            compact
          />
        )}
        {prBadge && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPrBadgeClick?.(e.currentTarget.getBoundingClientRect());
            }}
            disabled={!onPrBadgeClick}
            title={prBadge.tooltip}
            className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-mono-code font-extrabold tracking-tight shrink-0 transition-opacity hover:opacity-90 cursor-pointer disabled:cursor-default"
            style={(() => {
              const tone = prBadge.reviewStatus?.tone;
              if (tone === "action") {
                return {
                  background: "var(--action-soft)",
                  border: "1px solid var(--action-border)",
                  color: "var(--action-fg)",
                };
              }
              if (tone === "run") {
                return {
                  background: "var(--run-soft)",
                  border: "1px solid var(--run-border)",
                  color: "var(--run-fg)",
                };
              }
              if (tone === "warn") {
                return {
                  background: "var(--warn-soft)",
                  border: "1px solid var(--warn-border)",
                  color: "var(--warn-fg)",
                };
              }
              if (tone === "ready") {
                return {
                  background: "var(--ready-soft)",
                  border: "1px solid var(--ready-border)",
                  color: "var(--ready-fg)",
                };
              }
              return {
                background: "var(--accent-soft)",
                border: "1px solid var(--accent-border)",
                color: "var(--accent)",
              };
            })()}
          >
            <GitPullRequest className="w-3.5 h-3.5 shrink-0" />
            <span>#{prBadge.prNumber}</span>
            {prBadge.isAutoReview ? (
              <span className="text-[9.5px] font-sans font-extrabold uppercase tracking-wider opacity-85">
                AUTO
              </span>
            ) : prBadge.reviewStatus ? (
              <>
                <span className="opacity-50">·</span>
                <span className="text-[10.5px] font-sans font-bold">
                  {prBadge.reviewStatus.compactChipLabel}
                </span>
              </>
            ) : null}
          </button>
        )}
        {showProjectPrefix && (
          <>
            <span className="text-xs font-semibold text-slate-400 truncate max-w-[140px]">
              {projectLabel}
            </span>
            <span className="text-slate-600">/</span>
          </>
        )}
        <span className="text-[14px] font-bold tracking-tight text-white truncate">
          {primaryTitle}
        </span>
        {displayName && branchLabel && displayName !== branchLabel && (
          <span className="hidden xl:inline text-[11px] font-mono-code text-slate-400 truncate max-w-[140px]">
            {branchLabel}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {attachedAddress && isStage1Truncated && onLoadFullHistory && (
          <button
            type="button"
            onClick={onLoadFullHistory}
            title="빠른 전환을 위해 최근 350줄만 먼저 불러왔습니다 · 클릭하거나 맨 위로 스크롤하면 전체 히스토리를 불러옵니다"
            className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-white/8 hover:bg-white/15 text-slate-300 hover:text-white transition-colors cursor-pointer"
          >
            +전체 히스토리
          </button>
        )}
        {attachedAddress && terminalFontSize !== DEFAULT_TERMINAL_FONT_SIZE && (
          <button
            type="button"
            onClick={() => setTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE)}
            title={`터미널 폰트 크기 기본값(${DEFAULT_TERMINAL_FONT_SIZE}px) 복원 (Ctrl+Shift+0)`}
            className="px-2 py-0.5 rounded-full text-[11px] font-mono-code font-semibold bg-white/10 hover:bg-white/18 text-slate-200 transition-colors cursor-pointer"
          >
            {terminalFontSize}px
          </button>
        )}
        {attachedAddress && onForceRefresh && (
          <button
            type="button"
            onClick={onForceRefresh}
            title={`터미널 화면 강제 복구 (현재: ${
              rendererMode === "dom" ? "DOM 안전모드" : "WebGL"
            } · 스트림 재연결)`}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium hover:bg-white/10 text-slate-300 hover:text-white transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">복구</span>
          </button>
        )}
        {onOpenDiff && (
          <button
            type="button"
            onClick={onOpenDiff}
            title="Git Diff 보기"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium hover:bg-white/10 text-slate-300 hover:text-white transition-colors cursor-pointer"
          >
            <FileDiff className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">Diff</span>
          </button>
        )}
        {attachedAddress && onPopout && (
          <button
            type="button"
            onClick={onPopout}
            title="외부 터미널 창으로 팝아웃"
            className="p-1.5 rounded-full hover:bg-white/10 text-slate-300 hover:text-white transition-colors cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          title={
            isRadarMode
              ? "Glance 브리핑으로 돌아가기 (Ctrl+`)"
              : "터미널 닫기 (Ctrl+`)"
          }
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-white/10 hover:bg-white/18 text-slate-100 transition-colors cursor-pointer"
        >
          {isRadarMode ? (
            <>
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Glance</span>
            </>
          ) : (
            <>
              <X className="w-3.5 h-3.5" />
              <kbd className="text-[10px] text-slate-300 font-mono-code">
                Ctrl+`
              </kbd>
            </>
          )}
        </button>
      </div>
    </div>
  );
});
