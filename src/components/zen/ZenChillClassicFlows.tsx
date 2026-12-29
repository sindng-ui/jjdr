import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Compass, Plus } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import type {
  ChillFlowItem,
  ZenChillFlowsSummary,
} from "../../utils/zenChillFlows";
import type { TeamReviewsSummary } from "../../utils/zenReviews";
import { ZenChillClassicFlowRow } from "./ZenChillClassicFlowRow";

export const CHILL_CLASSIC_FLOW_VISIBLE_LIMIT = 8;

interface ZenChillClassicFlowsProps {
  summary: ZenChillFlowsSummary;
  nowMs: number;
  reviewMinuteNowMs: number;
  showReviewsEntry?: boolean;
  reviewSummary?: TeamReviewsSummary | null;
  onPeekSession: (session: EnrichedSession) => void;
  onOpenReviews?: () => void;
  onOpenManualReview?: () => void;
}

/**
 * Quiet Lounge hairline section rendering all persistent active Flow worktrees
 * for Default Time to Chill.
 * - Splits into 2 Whisper groups (`액션 필요` / `진행 · 대기`) only when both exist.
 * - Passes 15s `nowMs` only to actively working Flow rows and 1-min `reviewMinuteNowMs`
 *   to idle/review Flow rows to avoid unnecessary 15s re-renders.
 * - Consolidates `+ 요청 · Reviews ›` when no separate non-Flow Outgoing section exists.
 */
export const ZenChillClassicFlows = React.memo(function ZenChillClassicFlows({
  summary,
  nowMs,
  reviewMinuteNowMs,
  showReviewsEntry = false,
  reviewSummary = null,
  onPeekSession,
  onOpenReviews,
  onOpenManualReview,
}: ZenChillClassicFlowsProps) {
  const [expanded, setExpanded] = useState(false);
  const [openRequestId, setOpenRequestId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const activeOpenRequestId =
    openRequestId &&
    summary.items.some(
      (item) => item.matchedOutgoing?.review.request.request_id === openRequestId
    )
      ? openRequestId
      : null;

  const handleToggleReviewPopover = useCallback((requestId: string) => {
    setOpenRequestId((prev) => (prev === requestId ? null : requestId));
  }, []);

  const handleClosePopover = useCallback(() => setOpenRequestId(null), []);

  useEffect(() => {
    if (!activeOpenRequestId) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("[data-jjdr-outgoing-popover='true']")) return;
      if (rootRef.current && !rootRef.current.contains(target as Node)) {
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

  const hasMultipleProjects = useMemo(() => {
    const ids = new Set<string>();
    for (const item of summary.items) {
      ids.add(item.projectId);
      if (ids.size > 1) return true;
    }
    return false;
  }, [summary.items]);

  const visibleModel = useMemo(() => {
    const showAll =
      expanded || summary.totalCount <= CHILL_CLASSIC_FLOW_VISIBLE_LIMIT;
    const visibleItems = showAll
      ? summary.items
      : summary.items.slice(0, CHILL_CLASSIC_FLOW_VISIBLE_LIMIT);
    const hiddenCount = Math.max(0, summary.totalCount - visibleItems.length);

    const actionVisible: ChillFlowItem[] = [];
    const activeWaitingVisible: ChillFlowItem[] = [];
    for (const item of visibleItems) {
      if (item.urgencyGroup === "action") {
        actionVisible.push(item);
      } else {
        activeWaitingVisible.push(item);
      }
    }

    const groups: Array<{
      key: "action" | "active_waiting";
      label: string;
      items: ChillFlowItem[];
    }> = [];
    if (actionVisible.length > 0) {
      groups.push({
        key: "action",
        label: "액션 필요",
        items: actionVisible,
      });
    }
    if (activeWaitingVisible.length > 0) {
      groups.push({
        key: "active_waiting",
        label: "진행 · 대기",
        items: activeWaitingVisible,
      });
    }

    return {
      showAll,
      hiddenCount,
      groups,
      hasBothVisibleGroups:
        actionVisible.length > 0 && activeWaitingVisible.length > 0,
    };
  }, [expanded, summary.items, summary.totalCount]);

  if (summary.totalCount === 0) return null;

  const incomingCount =
    (reviewSummary?.incomingReady ?? 0) + (reviewSummary?.incomingActive ?? 0);

  return (
    <section ref={rootRef} className="w-full text-left">
      {/* Minimal Section Header */}
      <div className="flex items-center justify-between gap-2 px-1 mb-1.5">
        <div
          className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold"
          style={{ color: "var(--text-muted)" }}
        >
          <Compass className="w-3 h-3 opacity-85" />
          <span>Flows</span>
          <span
            className="font-mono-code text-[11px] tabular-nums"
            style={{ color: "var(--text-faint)" }}
          >
            {summary.totalCount}
          </span>
          {summary.actionCount > 0 && (
            <>
              <span style={{ color: "var(--text-faint)", opacity: 0.55 }}>·</span>
              <span
                className="text-[10.5px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                액션 {summary.actionCount}
              </span>
            </>
          )}
          {summary.workingFlowCount > 0 && (
            <>
              <span style={{ color: "var(--text-faint)", opacity: 0.55 }}>·</span>
              <span
                className="inline-flex items-center gap-1 text-[10.5px] font-semibold"
                style={{ color: "var(--run-fg)" }}
              >
                <span
                  className="jjdr-run-spinner jjdr-run-spinner-xs"
                  aria-hidden="true"
                />
                <span>작업 중 {summary.workingFlowCount}</span>
              </span>
            </>
          )}
        </div>

        {showReviewsEntry && (onOpenManualReview || onOpenReviews) && (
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
        )}
      </div>

      {/* Hairline Grouped List (overflow-visible so review popover never clips) */}
      <div
        className="rounded-2xl"
        style={{
          background: "var(--card-idle-bg)",
          border: "1px solid var(--divider)",
        }}
      >
        {visibleModel.groups.map((group, groupIdx) => {
          const isLastGroup = groupIdx === visibleModel.groups.length - 1;
          return (
            <React.Fragment key={group.key}>
              {visibleModel.hasBothVisibleGroups && (
                <div
                  className={`px-4 py-1.5 flex items-center gap-1.5 text-[10.5px] font-semibold select-none ${
                    groupIdx === 0 ? "rounded-t-2xl" : ""
                  }`}
                  style={{
                    borderTop:
                      groupIdx > 0 ? "1px solid var(--card-border)" : undefined,
                    color:
                      group.key === "action"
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

              {group.items.map((item, itemIdx) => {
                const reqId =
                  item.matchedOutgoing?.review.request.request_id ?? null;
                const isLastOverall =
                  isLastGroup &&
                  itemIdx === group.items.length - 1 &&
                  summary.totalCount <= CHILL_CLASSIC_FLOW_VISIBLE_LIMIT;
                const isQuietWaiting =
                  (visibleModel.hasBothVisibleGroups ||
                    summary.workingFlowCount > 0) &&
                  group.key === "active_waiting" &&
                  !item.runningSession;
                return (
                  <ZenChillClassicFlowRow
                    key={item.normWorktreePath}
                    item={item}
                    isPopoverOpen={Boolean(
                      reqId && activeOpenRequestId === reqId
                    )}
                    isVeryFirstRow={
                      !visibleModel.hasBothVisibleGroups &&
                      groupIdx === 0 &&
                      itemIdx === 0
                    }
                    isVeryLastRow={isLastOverall}
                    hasTopDivider={
                      visibleModel.hasBothVisibleGroups ? true : itemIdx > 0
                    }
                    isQuietWaiting={isQuietWaiting}
                    hasMultipleProjects={hasMultipleProjects}
                    effectiveNowMs={
                      item.runningSession ? nowMs : reviewMinuteNowMs
                    }
                    onToggleReviewPopover={handleToggleReviewPopover}
                    onClosePopover={handleClosePopover}
                    onPeekSession={onPeekSession}
                    onOpenReviews={onOpenReviews}
                  />
                );
              })}
            </React.Fragment>
          );
        })}

        {summary.totalCount > CHILL_CLASSIC_FLOW_VISIBLE_LIMIT && (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="w-full py-2 text-center text-[11px] font-medium cursor-pointer rounded-b-2xl zen-chill-row"
            style={{
              borderTop: "1px solid var(--divider)",
              color: "var(--text-muted)",
            }}
          >
            {visibleModel.showAll
              ? "Show less"
              : `Show ${visibleModel.hiddenCount} more`}
          </button>
        )}
      </div>
    </section>
  );
});
