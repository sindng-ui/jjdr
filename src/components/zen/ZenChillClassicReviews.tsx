import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, GitPullRequest, Plus } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import type {
  ChillOutgoingReviewerChip,
  ChillOutgoingSummary,
} from "../../utils/zenChillOverview";
import type { TeamReviewsSummary } from "../../utils/zenReviews";
import { formatCompactElapsed } from "../../utils/format";
import type { RunningPrWorktreeMatch } from "../../utils/prWorkingStatus";
import { PrWorkingSpinnerBadge } from "../shared/PrWorkingSpinnerBadge";
import { ZenOutgoingPrPopover } from "./ZenOutgoingPrPopover";

interface ZenChillClassicReviewsProps {
  summary: ChillOutgoingSummary;
  reviewSummary?: TeamReviewsSummary | null;
  nowMs?: number;
  onPeekSession: (session: EnrichedSession) => void;
  onOpenReviews?: () => void;
  onOpenManualReview?: () => void;
}

function reviewerPriority(r: ChillOutgoingReviewerChip): number {
  if (r.tone === "action") return 0;
  if (r.status === "requested") return 1;
  if (r.status === "commented") return 2;
  return 3;
}

/**
 * Quiet Lounge hairline list of Outgoing PR reviews for Default Time to Chill.
 * Consolidates review actions (+ 요청, Reviews dashboard entry) in one header,
 * renders every open PR with its title, and applies selective visual emphasis.
 */
export const ZenChillClassicReviews = React.memo(function ZenChillClassicReviews({
  summary,
  reviewSummary = null,
  nowMs,
  onPeekSession,
  onOpenReviews,
  onOpenManualReview,
}: ZenChillClassicReviewsProps) {
  const [openRequestId, setOpenRequestId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const effectiveNowMs = nowMs ?? Date.now();

  const handleClosePopover = useCallback(() => setOpenRequestId(null), []);
  const handleOpenWorkingTerminal = useCallback(
    (match: RunningPrWorktreeMatch) => {
      onPeekSession(match.session);
    },
    [onPeekSession]
  );

  useEffect(() => {
    if (!openRequestId) return;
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
  }, [openRequestId]);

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
        {summary.items.map((item, idx) => {
          const isOpen = openRequestId === item.review.request.request_id;
          const isFirst = idx === 0;
          const isLast = idx === summary.items.length - 1;
          const reqElapsed =
            item.requestedAtMs > 0
              ? formatCompactElapsed(effectiveNowMs - item.requestedAtMs)
              : "";

          const sortedReviewers =
            item.reviewers.length <= 1
              ? item.reviewers
              : [...item.reviewers].sort(
                  (a, b) => reviewerPriority(a) - reviewerPriority(b)
                );
          const visibleReviewers = sortedReviewers.slice(0, 2);
          const extraReviewerCount = Math.max(0, sortedReviewers.length - 2);

          const dotColor = item.hasAttention
            ? "var(--action-fg)"
            : item.isCompleted
            ? "var(--ready-fg)"
            : "var(--run-fg)";

          return (
            <div
              key={item.review.request.request_id}
              className="relative"
              style={{
                borderTop: idx > 0 ? "1px solid var(--divider)" : undefined,
              }}
            >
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
                }${reqElapsed ? ` · 요청 ${reqElapsed} 전` : ""} (클릭하여 상세/재요청)`}
                className={`relative w-full flex items-center justify-between gap-3 px-4 py-2.5 text-left cursor-pointer zen-chill-row ${
                  isFirst ? "rounded-t-2xl" : ""
                } ${isLast ? "rounded-b-2xl" : ""}`}
                style={{
                  background: isOpen ? "var(--card-hover-bg)" : undefined,
                }}
              >
                {item.hasAttention && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-2 bottom-2 w-[2.5px] rounded-full"
                    style={{ background: "var(--action-fg)" }}
                  />
                )}

                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      background: dotColor,
                      opacity: item.hasAttention || item.isCompleted ? 1 : 0.65,
                    }}
                  />
                  <span
                    className="font-mono-code text-[12px] font-semibold shrink-0"
                    style={{ color: "var(--accent)" }}
                  >
                    #{item.prNumber}
                  </span>
                  {item.workingInfo && (
                    <PrWorkingSpinnerBadge
                      match={item.workingInfo}
                      variant="compact"
                      label="수정 중"
                      onOpenTerminal={handleOpenWorkingTerminal}
                    />
                  )}
                  <span
                    className="text-[13px] font-medium truncate"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {item.prTitle}
                  </span>
                  {hasMultipleRepos && (
                    <span
                      className="hidden sm:inline text-[11px] font-mono-code shrink-0"
                      style={{ color: "var(--text-faint)" }}
                    >
                      {item.repoShort}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <div className="flex items-center gap-2">
                    {visibleReviewers.map((r) => {
                      if (r.tone === "action") {
                        return (
                          <span
                            key={r.reviewerId}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold"
                            style={{
                              background: "var(--action-soft)",
                              color: "var(--action-fg)",
                            }}
                          >
                            <span className="font-mono-code">@{r.reviewerId}</span>
                            <span>{r.koLabel}</span>
                          </span>
                        );
                      }
                      const statusColor =
                        r.tone === "ready"
                          ? "var(--ready-fg)"
                          : r.status === "commented"
                          ? "var(--run-fg)"
                          : "var(--text-muted)";
                      return (
                        <span
                          key={r.reviewerId}
                          className="inline-flex items-center gap-1 text-[11.5px]"
                        >
                          <span
                            className="font-mono-code"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            @{r.reviewerId}
                          </span>
                          <span
                            className="text-[11px] font-medium"
                            style={{ color: statusColor }}
                          >
                            {r.koLabel}
                          </span>
                        </span>
                      );
                    })}
                    {extraReviewerCount > 0 && (
                      <span
                        className="text-[10.5px] font-mono-code"
                        style={{ color: "var(--text-faint)" }}
                      >
                        +{extraReviewerCount}
                      </span>
                    )}
                  </div>

                  {reqElapsed && (
                    <span
                      className="font-mono-code text-[11px] tabular-nums shrink-0"
                      style={{ color: "var(--text-faint)" }}
                    >
                      {reqElapsed}
                    </span>
                  )}
                </div>
              </div>

              {isOpen && (
                <ZenOutgoingPrPopover
                  item={item}
                  effectiveNowMs={effectiveNowMs}
                  direction="down"
                  align="left"
                  onClose={handleClosePopover}
                  onPeekSession={onPeekSession}
                  onOpenReviews={onOpenReviews}
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
});
