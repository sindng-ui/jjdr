import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, GitPullRequest, Plus } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import type { ChillOutgoingSummary } from "../../utils/zenChillOverview";
import { splitChillOutgoingStages } from "../../utils/zenChillOutgoing";
import type { TeamReviewsSummary } from "../../utils/zenReviews";
import type { RunningPrWorktreeMatch } from "../../utils/prWorkingStatus";
import { ZenChillClassicReviewRow } from "./ZenChillClassicReviewRow";

interface ZenChillClassicReviewsProps {
  summary: ChillOutgoingSummary;
  reviewSummary?: TeamReviewsSummary | null;
  flowLinkedOutgoingCount?: number;
  nowMs?: number;
  onPeekSession: (session: EnrichedSession) => void;
  onOpenReviews?: () => void;
  onOpenManualReview?: () => void;
}

/**
 * Quiet Lounge hairline list of Outgoing PR reviews for Default Time to Chill.
 * Consolidates review actions (+ 요청, Reviews dashboard entry) in one header,
 * splits PRs into 2 Whisper stages ("확인 · 액션" / "리뷰 받는 중"), and delegates
 * each row to a memoized `ZenChillClassicReviewRow`.
 */
export const ZenChillClassicReviews = React.memo(function ZenChillClassicReviews({
  summary,
  reviewSummary = null,
  flowLinkedOutgoingCount = 0,
  nowMs,
  onPeekSession,
  onOpenReviews,
  onOpenManualReview,
}: ZenChillClassicReviewsProps) {
  const [openRequestId, setOpenRequestId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const effectiveNowMs = nowMs ?? Date.now();

  const activeOpenRequestId =
    openRequestId &&
    summary.items.some((item) => item.review.request.request_id === openRequestId)
      ? openRequestId
      : null;

  const handleToggleOpen = useCallback((requestId: string) => {
    setOpenRequestId((prev) => (prev === requestId ? null : requestId));
  }, []);

  const handleClosePopover = useCallback(() => setOpenRequestId(null), []);
  const handleOpenWorkingTerminal = useCallback(
    (match: RunningPrWorktreeMatch) => {
      onPeekSession(match.session);
    },
    [onPeekSession]
  );

  useEffect(() => {
    if (!activeOpenRequestId) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenRequestId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenRequestId(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [activeOpenRequestId]);

  const stageSplit = useMemo(
    () => splitChillOutgoingStages(summary.items),
    [summary.items]
  );

  const hasMultipleRepos = useMemo(() => {
    const repos = new Set<string>();
    for (const item of summary.items) {
      repos.add(item.repoShort);
      if (repos.size > 1) return true;
    }
    return false;
  }, [summary.items]);

  if (summary.totalCount === 0) return null;

  const incomingCount =
    (reviewSummary?.incomingReady ?? 0) + (reviewSummary?.incomingActive ?? 0);
  const singleStageGroup =
    !stageSplit.hasBothGroups && stageSplit.groups.length === 1
      ? stageSplit.groups[0]
      : null;

  return (
    <section ref={rootRef} className="w-full text-left">
      {/* Minimal Section Header with Consolidated Review Entry */}
      <div className="flex items-center justify-between gap-2 px-1 mb-1.5">
        <div
          className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold"
          style={{ color: "var(--text-muted)" }}
        >
          <GitPullRequest className="w-3 h-3 opacity-80" />
          <span>요청한 리뷰</span>
          <span
            className="font-mono-code text-[11px] tabular-nums"
            style={{ color: "var(--text-faint)" }}
          >
            {summary.totalCount}
          </span>
          {flowLinkedOutgoingCount > 0 && (
            <span
              className="text-[10.5px] font-normal"
              style={{ color: "var(--text-faint)" }}
              title="Flow 워크트리에 연결된 PR 리뷰는 상단 Flows 섹션에 통합 표시됩니다"
            >
              · 외 Flow {flowLinkedOutgoingCount}건
            </span>
          )}
          {singleStageGroup && (
            <>
              <span style={{ color: "var(--text-faint)", opacity: 0.55 }}>·</span>
              <span
                className="text-[10.5px] font-medium"
                style={{
                  color:
                    singleStageGroup.key === "ready_for_action"
                      ? "var(--text-secondary)"
                      : "var(--text-faint)",
                }}
              >
                {singleStageGroup.label}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          {onOpenManualReview && (
            <button
              type="button"
              onClick={onOpenManualReview}
              title="새 PR 자동 리뷰 요청하기"
              className="inline-flex items-center gap-0.5 font-medium cursor-pointer transition-opacity opacity-75 hover:opacity-100"
              style={{ color: "var(--text-secondary)" }}
            >
              <Plus className="w-3 h-3" />
              <span>요청</span>
            </button>
          )}
          {onOpenManualReview && onOpenReviews && (
            <span style={{ color: "var(--text-faint)", opacity: 0.45 }}>·</span>
          )}
          {onOpenReviews && (
            <button
              type="button"
              onClick={onOpenReviews}
              title="Team PR Reviews Dashboard (Ctrl+4 / Ctrl+Shift+R)"
              className="inline-flex items-center gap-0.5 font-medium cursor-pointer transition-opacity opacity-80 hover:opacity-100"
              style={{
                color: reviewSummary?.hasAttention
                  ? "var(--warn-fg)"
                  : "var(--text-secondary)",
              }}
            >
              <span>Reviews</span>
              {incomingCount > 0 && (
                <span
                  className="font-mono-code text-[10px] px-1.5 py-0.2 rounded-full tabular-nums ml-0.5"
                  style={{
                    background: reviewSummary?.hasAttention
                      ? "var(--warn-soft)"
                      : "var(--pill-bg)",
                    color: reviewSummary?.hasAttention
                      ? "var(--warn-fg)"
                      : "var(--text-secondary)",
                  }}
                >
                  {incomingCount}
                </span>
              )}
              <ChevronRight className="w-3 h-3 opacity-70" />
            </button>
          )}
        </div>
      </div>

      {/* Hairline Grouped List (overflow-visible so action popover never clips) */}
      <div
        className="rounded-2xl"
        style={{
          background: "var(--card-idle-bg)",
          border: "1px solid var(--divider)",
        }}
      >
        {stageSplit.groups.map((group, groupIdx) => {
          const isLastGroup = groupIdx === stageSplit.groups.length - 1;
          return (
            <React.Fragment key={group.key}>
              {stageSplit.hasBothGroups && (
                <div
                  className={`px-4 py-1.5 flex items-center gap-1.5 text-[10.5px] font-semibold select-none ${
                    groupIdx === 0 ? "rounded-t-2xl" : ""
                  }`}
                  style={{
                    borderTop:
                      groupIdx > 0 ? "1px solid var(--card-border)" : undefined,
                    color:
                      group.key === "ready_for_action"
                        ? "var(--text-secondary)"
                        : "var(--text-muted)",
                  }}
                >
                  <span>{group.label}</span>
                  <span className="font-mono-code text-[10px] tabular-nums opacity-70">
                    {group.items.length}
                  </span>
                </div>
              )}

              {group.items.map((item, itemIdx) => (
                <ZenChillClassicReviewRow
                  key={item.review.request.request_id}
                  item={item}
                  isOpen={activeOpenRequestId === item.review.request.request_id}
                  isVeryFirstRow={
                    !stageSplit.hasBothGroups && groupIdx === 0 && itemIdx === 0
                  }
                  isVeryLastRow={
                    isLastGroup && itemIdx === group.items.length - 1
                  }
                  hasTopDivider={stageSplit.hasBothGroups ? true : itemIdx > 0}
                  isQuietWaiting={
                    stageSplit.hasBothGroups && group.key === "waiting"
                  }
                  hasMultipleRepos={hasMultipleRepos}
                  effectiveNowMs={effectiveNowMs}
                  onToggleOpen={handleToggleOpen}
                  onClosePopover={handleClosePopover}
                  onOpenWorkingTerminal={handleOpenWorkingTerminal}
                  onPeekSession={onPeekSession}
                  onOpenReviews={onOpenReviews}
                />
              ))}
            </React.Fragment>
          );
        })}
      </div>
    </section>
  );
});
