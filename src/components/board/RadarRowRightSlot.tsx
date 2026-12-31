import React from "react";
import { Check, MoreHorizontal, Terminal } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import type { AutoReviewRowStatus } from "../../utils/radarAutoReview";
import { getAutoReviewPillStyle } from "../../utils/radarRowHelpers";
import { formatElapsed } from "../../utils/format";

interface RadarRowRightSlotProps {
  session: EnrichedSession | null;
  isSelected: boolean;
  isAttached: boolean;
  isNeedsYou: boolean;
  isReady: boolean;
  isRunning: boolean;
  canQuickApprove: boolean;
  autoReviewStatus: AutoReviewRowStatus | null;
  isAutoReviewCleaning: boolean;
  canCleanupOrphanAutoReview: boolean;
  cleaningOrphan: boolean;
  onCleanupOrphan: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onApprove: (address: string) => void;
  onOpenOrLaunch: () => void;
  onAcknowledgeReady: (session: EnrichedSession) => void;
  onOpenMenu: (x: number, y: number) => void;
}

function renderAutoReviewStatusPill(status: AutoReviewRowStatus) {
  const palette = getAutoReviewPillStyle(status.tone);
  return (
    <span
      title={status.tooltip}
      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold shrink-0"
      style={{
        background: palette.bg,
        border: palette.border,
        color: palette.fg,
      }}
    >
      {status.spinning && (
        <span className="jjdr-run-spinner shrink-0" aria-hidden="true" />
      )}
      <span>{status.label}</span>
    </span>
  );
}

/**
 * Right-side action/status slot of `RadarWorktreeRow` with `@container/wt-row`
 * progressive yielding:
 * - Action CTAs (`승인`, `확인`/`질문`/`오류`, `완료`, `정리`) are NEVER hidden.
 * - Below `290px`, idle overflow `⋯` yields its 28px box unless hovered (right-click always works).
 * - Below `245px`, `agentLabel · ` hides to keep elapsed; below `210px`, elapsed yields to protect the worktree name.
 * Zero-Blur, `React.memo`.
 */
export const RadarRowRightSlot = React.memo(function RadarRowRightSlot({
  session,
  isSelected,
  isAttached,
  isNeedsYou,
  isReady,
  isRunning,
  canQuickApprove,
  autoReviewStatus,
  isAutoReviewCleaning,
  canCleanupOrphanAutoReview,
  cleaningOrphan,
  onCleanupOrphan,
  onApprove,
  onOpenOrLaunch,
  onAcknowledgeReady,
  onOpenMenu,
}: RadarRowRightSlotProps) {
  return (
    <div
      data-no-drag="true"
      className="flex items-center gap-1.5 @max-[300px]/wt-row:gap-1 shrink-0"
    >
      {autoReviewStatus && isAutoReviewCleaning ? (
        <>
          {renderAutoReviewStatusPill(autoReviewStatus)}
          {canCleanupOrphanAutoReview && (
            <button
              type="button"
              disabled={cleaningOrphan}
              onClick={onCleanupOrphan}
              title="임시 자동 리뷰 Worktree 즉시 정리"
              className="px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0 cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-50"
              style={{
                background: "var(--action-fg)",
                color: "#ffffff",
              }}
            >
              {cleaningOrphan ? "정리 중" : "정리"}
            </button>
          )}
        </>
      ) : canQuickApprove && session ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onApprove(session.address);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          title={
            session.terminal.status?.msg
              ? `승인 (Enter) · ${session.terminal.status.msg}`
              : "승인 (Enter)"
          }
          className="inline-flex items-center gap-1 px-3 @max-[250px]/wt-row:px-2 py-1 rounded-full text-xs font-bold cursor-pointer transition-opacity hover:opacity-90"
          style={{
            background: "var(--action-fg)",
            color: "#ffffff",
          }}
        >
          <Check className="w-3.5 h-3.5" />
          <span>승인</span>
        </button>
      ) : isNeedsYou && session ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenOrLaunch();
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          title={
            session.terminal.status?.msg
              ? `Ctrl+N 점프 대상 · ${session.terminal.status.msg}`
              : "확인이 필요한 작업 (Ctrl+N 점프 대상)"
          }
          className="inline-flex items-center gap-1 px-2.5 @max-[250px]/wt-row:px-2 py-1 rounded-full text-xs font-extrabold cursor-pointer transition-opacity hover:opacity-90"
          style={{
            background: "var(--action-fg)",
            color: "#ffffff",
          }}
        >
          <span>
            {session.terminal.status?.state === "error"
              ? "오류"
              : session.terminal.status?.kind === "question"
              ? "질문"
              : "확인"}
          </span>
        </button>
      ) : autoReviewStatus && autoReviewStatus.tone === "action" ? (
        renderAutoReviewStatusPill(autoReviewStatus)
      ) : isReady && session ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onAcknowledgeReady(session);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          title={`완료 확인 (Zen 도장 찍기와 동일하게 처리) · ${session.agentLabel} · ${formatElapsed(
            session.elapsedMs
          )}`}
          className="inline-flex items-center gap-1 px-2.5 @max-[250px]/wt-row:px-2 py-1 rounded-full text-xs font-extrabold cursor-pointer transition-opacity hover:opacity-90"
          style={{
            background: "var(--ready-fg)",
            color: "#091712",
          }}
        >
          <Check className="w-3.5 h-3.5" />
          <span>완료</span>
        </button>
      ) : session ? (
        <span
          className="hidden @[210px]/wt-row:inline text-xs font-mono-code tabular-nums"
          title={`${session.agentLabel} · ${formatElapsed(session.elapsedMs)}`}
          style={{
            color: isRunning ? "var(--run-fg)" : "var(--text-muted)",
          }}
        >
          <span className="hidden @[245px]/wt-row:inline">
            {session.agentLabel} ·{" "}
          </span>
          {formatElapsed(session.elapsedMs)}
        </span>
      ) : autoReviewStatus ? (
        <>
          {renderAutoReviewStatusPill(autoReviewStatus)}
          {canCleanupOrphanAutoReview && (
            <button
              type="button"
              disabled={cleaningOrphan}
              onClick={onCleanupOrphan}
              title="남아있는 임시 자동 리뷰 Worktree 즉시 정리"
              className="px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0 cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-50"
              style={{
                background: "var(--pill-bg)",
                border: "1px solid var(--pill-border)",
                color: "var(--text-primary)",
              }}
            >
              {cleaningOrphan ? "정리 중" : "정리"}
            </button>
          )}
        </>
      ) : null}

      {isAttached && (
        <Terminal
          className="w-3.5 h-3.5 shrink-0"
          style={{ color: "var(--accent)" }}
        />
      )}

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          onOpenMenu(r.left, r.bottom + 4);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        title="메뉴 열기 (우클릭 / Alt+Enter)"
        className={`hidden group-hover:inline-flex absolute right-1.5 top-1/2 -translate-y-1/2 z-10 bg-[var(--stage-solid)] border border-[var(--card-border)] @[290px]/wt-row:static @[290px]/wt-row:translate-y-0 @[290px]/wt-row:inline-flex @[290px]/wt-row:bg-transparent @[290px]/wt-row:border-transparent p-1 rounded-full hover:bg-black/15 transition-opacity cursor-pointer ${
          isSelected
            ? "opacity-90 @[290px]/wt-row:opacity-75 hover:opacity-100"
            : "opacity-0 group-hover:opacity-95 @[290px]/wt-row:group-hover:opacity-80 hover:!opacity-100"
        }`}
        style={{ color: "var(--text-secondary)" }}
      >
        <MoreHorizontal className="w-4 h-4" />
      </button>
    </div>
  );
});
