import React from "react";
import { ChevronLeft, ChevronRight, Users } from "lucide-react";

interface ZenWorkerDeckNavProps {
  currentIndex: number;
  totalCount: number;
  onPrev: () => void;
  onNext: () => void;
}

/**
 * Distinct worker-deck pager shown beside the Assign Worker card in Zen
 * Dispatch mode. Replaces the red slot-machine lever so browsing standby
 * workers feels clearly different from stamping/approving completed tasks.
 */
export const ZenWorkerDeckNav = React.memo(function ZenWorkerDeckNav({
  currentIndex,
  totalCount,
  onPrev,
  onNext,
}: ZenWorkerDeckNavProps) {
  const canNavigate = totalCount > 1;
  const safeIndex = totalCount > 0 ? Math.min(currentIndex + 1, totalCount) : 0;

  return (
    <div
      className="flex flex-col items-center gap-2 shrink-0 select-none"
      aria-label="대기 일꾼 넘기기"
    >
      <div
        className="flex flex-col items-center gap-1.5 p-1.5 rounded-[22px]"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <button
          type="button"
          onClick={onPrev}
          disabled={!canNavigate}
          title={
            canNavigate
              ? `이전 일꾼 보기 (${totalCount}명 대기 · Ctrl+Left)`
              : "대기 중인 다른 일꾼이 없습니다"
          }
          className="w-10 h-8 rounded-xl flex items-center justify-center cursor-pointer transition-transform active:scale-95 disabled:opacity-30 disabled:cursor-not-allowed hover:bg-white/[0.06]"
          style={{
            color: "var(--text-secondary)",
          }}
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onNext}
          disabled={!canNavigate}
          title={
            canNavigate
              ? `다음 일꾼 보기 (${totalCount}명 대기 · Ctrl+N / Ctrl+Right)`
              : "대기 중인 다른 일꾼이 없습니다"
          }
          className="w-10 h-14 rounded-2xl flex flex-col items-center justify-center gap-0.5 cursor-pointer transition-transform active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed"
          style={{
            background: canNavigate
              ? "var(--ready-soft, var(--accent-soft))"
              : "var(--input-bg)",
            border: canNavigate
              ? "1px solid var(--ready-border, var(--accent-border))"
              : "1px solid var(--divider)",
            color: canNavigate
              ? "var(--ready-fg, var(--accent))"
              : "var(--text-muted)",
          }}
        >
          <ChevronRight className="w-5 h-5" />
          <span className="text-[9px] font-extrabold tracking-wider leading-none">
            NEXT
          </span>
        </button>

        <div
          className="flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-mono-code font-bold"
          style={{ color: "var(--text-muted)" }}
        >
          <Users className="w-3 h-3 opacity-80" />
          <span>
            {safeIndex}/{totalCount}
          </span>
        </div>
      </div>

      <span
        className="text-[10px] font-bold tracking-wide"
        style={{ color: "var(--text-muted)" }}
      >
        다음 일꾼
      </span>
    </div>
  );
});
