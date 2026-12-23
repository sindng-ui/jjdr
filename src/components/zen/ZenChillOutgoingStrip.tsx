import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, GitPullRequest, MessageSquare, Plus } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import type { ChillOutgoingSummary } from "../../utils/zenChillOverview";
import {
  getChillReviewerChipStyle,
  getChillStripOuterBorder,
  resolveChillOutgoingRowKind,
  splitChillOutgoingStages,
} from "../../utils/zenChillOutgoing";
import { formatCompactElapsed } from "../../utils/format";
import type { RunningPrWorktreeMatch } from "../../utils/prWorkingStatus";
import { PrWorkingSpinnerBadge } from "../shared/PrWorkingSpinnerBadge";
import { ZenOutgoingPrPopover } from "./ZenOutgoingPrPopover";

interface ZenChillOutgoingStripProps {
  summary: ChillOutgoingSummary;
  nowMs?: number;
  variant: "scenic" | "classic";
  popoverDirection?: "down" | "up";
  onPeekSession: (session: EnrichedSession) => void;
  onOpenReviews?: () => void;
  onOpenManualReview?: () => void;
}

/**
 * Ultra-calm single-strip summary of Outgoing PR auto-review requests inside Scenic Time to Chill.
 * Displays core info (#PR + @reviewer status) with a shared Zero-Blur micro-popover for quick actions.
 */
export const ZenChillOutgoingStrip = React.memo(function ZenChillOutgoingStrip({
  summary,
  nowMs,
  variant,
  popoverDirection = "down",
  onPeekSession,
  onOpenReviews,
  onOpenManualReview,
}: ZenChillOutgoingStripProps) {
  const [openRequestId, setOpenRequestId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const effectiveNowMs = nowMs && nowMs > 0 ? nowMs : Date.now();

  const activeOpenRequestId =
    openRequestId &&
    summary.items.some((item) => item.review.request.request_id === openRequestId)
      ? openRequestId
      : null;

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

  const orderedItems = useMemo(() => {
    const split = splitChillOutgoingStages(summary.items);
    return [...split.actionItems, ...split.waitingItems];
  }, [summary.items]);

  if (summary.totalCount === 0) return null;

  const isScenic = variant === "scenic";
  const visibleItems = orderedItems;

  return (
    <div
      ref={rootRef}
      className={`relative w-full ${
        isScenic ? "max-w-[960px] mx-auto" : "text-left"
      }`}
    >
      <div
        className={`flex items-center gap-1.5 flex-wrap ${
          isScenic ? "justify-center px-2" : "px-1"
        }`}
      >
        {/* Strip Label */}
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-bold shrink-0"
          style={
            isScenic
              ? {
                  background: "rgba(10, 16, 30, 0.62)",
                  border: "1px solid rgba(255, 255, 255, 0.16)",
                  color: "#e2e8f0",
                }
              : {
                  background: "var(--input-bg)",
                  border: "1px solid var(--divider)",
                  color: "var(--text-secondary)",
                }
          }
        >
          <GitPullRequest className="w-3 h-3" />
          <span>요청한 리뷰</span>
          <span className="font-mono-code opacity-80">{summary.totalCount}</span>
        </span>

        {visibleItems.map((item) => {
          const isOpen = activeOpenRequestId === item.review.request.request_id;
          const rowKind = resolveChillOutgoingRowKind(item);
          const activityElapsed =
            item.displayActivityMs > 0
              ? formatCompactElapsed(effectiveNowMs - item.displayActivityMs)
              : "";
          const borderCol = getChillStripOuterBorder(
            rowKind,
            Boolean(item.workingInfo),
            isScenic
          );

          return (
            <div key={item.review.request.request_id} className="relative">
              <div
                role="button"
                tabIndex={0}
                onClick={() =>
                  setOpenRequestId((prev) =>
                    prev === item.review.request.request_id
                      ? null
                      : item.review.request.request_id
                  )
                }
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setOpenRequestId((prev) =>
                      prev === item.review.request.request_id
                        ? null
                        : item.review.request.request_id
                    );
                  }
                }}
                title={`${item.repoShort} · ${item.prTitle}${
                  item.workingInfo
                    ? ` · 수정 중 (${item.workingInfo.worktreeLabel})`
                    : ""
                }${activityElapsed ? ` · ${activityElapsed} 전` : ""} (클릭하여 상세/재요청)`}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] cursor-pointer transition-colors ${
                  isScenic ? "zen-chill-glass-card text-slate-100" : ""
                }`}
                style={{
                  background: isScenic ? undefined : "var(--input-bg)",
                  border: `1px solid ${borderCol}`,
                  color: isScenic ? undefined : "var(--text-primary)",
                }}
              >
                {rowKind === "changes_requested" && (
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      background: isScenic ? "#f87171" : "var(--action-fg)",
                    }}
                  />
                )}
                {item.workingInfo && (
                  <PrWorkingSpinnerBadge
                    match={item.workingInfo}
                    variant={isScenic ? "scenic" : "compact"}
                    onOpenTerminal={handleOpenWorkingTerminal}
                  />
                )}
                <span
                  className="font-mono-code font-extrabold"
                  style={{ color: isScenic ? "#7dd3fc" : "var(--accent)" }}
                >
                  #{item.prNumber}
                </span>
                {item.reviewers.map((r) => {
                  const chipStyle = getChillReviewerChipStyle(
                    r.status,
                    isScenic ? "scenic" : "popover"
                  );
                  return (
                    <span
                      key={r.reviewerId}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-mono-code font-semibold"
                      style={{
                        background: chipStyle.bg,
                        border: `1px solid ${chipStyle.border}`,
                        color: chipStyle.fg,
                      }}
                    >
                      <span>@{r.reviewerId}</span>
                      {chipStyle.icon === "check" && (
                        <Check
                          className="w-2.5 h-2.5 shrink-0"
                          strokeWidth={2.6}
                          aria-hidden="true"
                        />
                      )}
                      {chipStyle.icon === "comment" && (
                        <MessageSquare
                          className="w-2.5 h-2.5 shrink-0 opacity-85"
                          strokeWidth={2.2}
                          aria-hidden="true"
                        />
                      )}
                      <span className="font-sans">{r.koLabel}</span>
                    </span>
                  );
                })}
                {activityElapsed && (
                  <span
                    className="text-[10px] font-mono-code opacity-75 shrink-0"
                    style={{
                      color: isScenic ? "#cbd5e1" : "var(--text-faint)",
                    }}
                  >
                    {activityElapsed}
                  </span>
                )}
              </div>

              {isOpen && (
                <ZenOutgoingPrPopover
                  item={item}
                  effectiveNowMs={effectiveNowMs}
                  direction={popoverDirection}
                  align="left"
                  onClose={handleClosePopover}
                  onPeekSession={onPeekSession}
                  onOpenReviews={onOpenReviews}
                />
              )}
            </div>
          );
        })}

        {onOpenManualReview && (
          <button
            type="button"
            onClick={onOpenManualReview}
            title="새 PR 자동 리뷰 요청하기"
            className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer transition-opacity hover:opacity-90"
            style={
              isScenic
                ? {
                    background: "rgba(10, 16, 30, 0.58)",
                    border: "1px solid rgba(56, 189, 248, 0.4)",
                    color: "#bae6fd",
                  }
                : {
                    background: "var(--accent-soft)",
                    border: "1px solid var(--accent-border)",
                    color: "var(--accent)",
                  }
            }
          >
            <Plus className="w-3 h-3" />
            <span>요청</span>
          </button>
        )}
      </div>
    </div>
  );
});
