import React, { useMemo } from "react";
import { Check, MessageSquare } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import type {
  ChillOutgoingReviewerChip,
  ChillOutgoingSummaryItem,
} from "../../utils/zenChillOverview";
import { resolveChillOutgoingRowKind } from "../../utils/zenChillOutgoing";
import { formatCompactElapsed } from "../../utils/format";
import type { RunningPrWorktreeMatch } from "../../utils/prWorkingStatus";
import { PrWorkingSpinnerBadge } from "../shared/PrWorkingSpinnerBadge";
import { ZenOutgoingPrPopover } from "./ZenOutgoingPrPopover";

interface ZenChillClassicReviewRowProps {
  item: ChillOutgoingSummaryItem;
  isOpen: boolean;
  isVeryFirstRow: boolean;
  isVeryLastRow: boolean;
  hasTopDivider: boolean;
  isQuietWaiting: boolean;
  hasMultipleRepos: boolean;
  effectiveNowMs: number;
  onToggleOpen: (requestId: string) => void;
  onClosePopover: () => void;
  onOpenWorkingTerminal: (match: RunningPrWorktreeMatch) => void;
  onPeekSession: (session: EnrichedSession) => void;
  onOpenReviews?: () => void;
}

function reviewerPriority(r: ChillOutgoingReviewerChip): number {
  if (r.status === "changes_requested") return 0;
  if (r.status === "requested") return 1;
  if (r.status === "commented") return 2;
  if (r.status === "approved") return 3;
  return 4;
}

/**
 * Memoized single Outgoing PR row for Default Time to Chill (`ZenChillClassicReviews`).
 * Isolates popover open/close re-renders and reviewer sorting to the affected row only.
 */
export const ZenChillClassicReviewRow = React.memo(
  function ZenChillClassicReviewRow({
    item,
    isOpen,
    isVeryFirstRow,
    isVeryLastRow,
    hasTopDivider,
    isQuietWaiting,
    hasMultipleRepos,
    effectiveNowMs,
    onToggleOpen,
    onClosePopover,
    onOpenWorkingTerminal,
    onPeekSession,
    onOpenReviews,
  }: ZenChillClassicReviewRowProps) {
    const requestId = item.review.request.request_id;
    const rowKind = resolveChillOutgoingRowKind(item);
    const activityElapsed =
      item.displayActivityMs > 0
        ? formatCompactElapsed(effectiveNowMs - item.displayActivityMs)
        : "";

    const sortedReviewers = useMemo(
      () =>
        item.reviewers.length <= 1
          ? item.reviewers
          : [...item.reviewers].sort(
              (a, b) => reviewerPriority(a) - reviewerPriority(b)
            ),
      [item.reviewers]
    );
    const visibleReviewers = sortedReviewers.slice(0, 2);
    const extraReviewerCount = Math.max(0, sortedReviewers.length - 2);

    return (
      <div
        className="relative"
        style={{
          borderTop: hasTopDivider ? "1px solid var(--divider)" : undefined,
        }}
      >
        <div
          role="button"
          tabIndex={0}
          data-open={isOpen ? "true" : undefined}
          onClick={() => onToggleOpen(requestId)}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onToggleOpen(requestId);
            }
          }}
          title={`${item.repoShort} · ${item.prTitle}${
            item.workingInfo
              ? ` · 수정 중 (${item.workingInfo.worktreeLabel})`
              : ""
          }${activityElapsed ? ` · ${activityElapsed} 전` : ""} (클릭하여 상세/재요청)`}
          className={`relative w-full flex items-center justify-between gap-3 px-4 py-2.5 text-left cursor-pointer zen-chill-row ${
            isQuietWaiting ? "zen-chill-row-waiting" : ""
          } ${isVeryFirstRow ? "rounded-t-2xl" : ""} ${
            isVeryLastRow ? "rounded-b-2xl" : ""
          }`}
          style={{
            background: isOpen ? "var(--card-hover-bg)" : undefined,
          }}
        >
          {rowKind === "changes_requested" && (
            <span
              aria-hidden="true"
              className="absolute left-0 top-2 bottom-2 w-[2.5px] rounded-full"
              style={{ background: "var(--action-fg)" }}
            />
          )}

          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <span className="w-3 flex items-center justify-center shrink-0">
              {rowKind === "approved" ? (
                <Check
                  className="w-3 h-3"
                  strokeWidth={2.5}
                  style={{ color: "var(--ready-fg)" }}
                  aria-hidden="true"
                />
              ) : rowKind === "commented" ? (
                <MessageSquare
                  className="w-2.5 h-2.5"
                  strokeWidth={2.2}
                  style={{
                    color: "var(--text-primary)",
                    opacity: 0.82,
                  }}
                  aria-hidden="true"
                />
              ) : rowKind === "changes_requested" ? (
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ background: "var(--action-fg)" }}
                />
              ) : rowKind === "waiting" ? (
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{
                    background: "var(--warn-fg)",
                    opacity: 0.85,
                  }}
                />
              ) : (
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{
                    background: "var(--text-faint)",
                    opacity: 0.6,
                  }}
                />
              )}
            </span>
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
                onOpenTerminal={onOpenWorkingTerminal}
              />
            )}
            <span className="text-[13px] font-medium truncate zen-chill-pr-title">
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
                if (r.status === "changes_requested") {
                  return (
                    <span
                      key={r.reviewerId}
                      title={r.tooltip}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold"
                      style={{
                        background: "var(--action-soft)",
                        color: "var(--action-fg)",
                      }}
                    >
                      <span className="font-mono-code max-w-[110px] truncate">
                        @{r.reviewerId}
                      </span>
                      <span className="shrink-0">{r.koLabel}</span>
                    </span>
                  );
                }
                if (r.status === "approved") {
                  return (
                    <span
                      key={r.reviewerId}
                      title={r.tooltip}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold"
                      style={{
                        background: "var(--ready-soft)",
                        border: "1px solid var(--ready-border)",
                        color: "var(--ready-fg)",
                      }}
                    >
                      <span className="font-mono-code max-w-[110px] truncate">
                        @{r.reviewerId}
                      </span>
                      <Check
                        className="w-2.5 h-2.5 shrink-0"
                        strokeWidth={2.6}
                        aria-hidden="true"
                      />
                      <span className="shrink-0">{r.koLabel}</span>
                    </span>
                  );
                }
                if (r.status === "commented") {
                  return (
                    <span
                      key={r.reviewerId}
                      title={r.tooltip}
                      className="inline-flex items-center gap-1 text-[11.5px]"
                    >
                      <span
                        className="font-mono-code max-w-[110px] truncate"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        @{r.reviewerId}
                      </span>
                      <span
                        className="inline-flex items-center gap-0.5 text-[11px] font-medium shrink-0"
                        style={{ color: "var(--text-primary)" }}
                      >
                        <MessageSquare
                          className="w-2.5 h-2.5 opacity-80 shrink-0"
                          strokeWidth={2.2}
                          aria-hidden="true"
                        />
                        <span>{r.koLabel}</span>
                      </span>
                    </span>
                  );
                }
                if (r.status === "requested") {
                  return (
                    <span
                      key={r.reviewerId}
                      title={r.tooltip}
                      className="inline-flex items-center gap-1 text-[11.5px]"
                    >
                      <span
                        className="font-mono-code max-w-[110px] truncate"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        @{r.reviewerId}
                      </span>
                      <span
                        className="text-[11px] font-medium shrink-0"
                        style={{ color: "var(--warn-fg)" }}
                      >
                        {r.koLabel}
                      </span>
                    </span>
                  );
                }
                return (
                  <span
                    key={r.reviewerId}
                    title={r.tooltip}
                    className="inline-flex items-center gap-1 text-[11.5px]"
                  >
                    <span
                      className="font-mono-code max-w-[110px] truncate"
                      style={{ color: "var(--text-muted)" }}
                    >
                      @{r.reviewerId}
                    </span>
                    <span
                      className="text-[11px] shrink-0"
                      style={{ color: "var(--text-faint)" }}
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

            {activityElapsed && (
              <span
                className="font-mono-code text-[11px] tabular-nums shrink-0"
                style={{ color: "var(--text-faint)" }}
              >
                {activityElapsed}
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
            onClose={onClosePopover}
            onPeekSession={onPeekSession}
            onOpenReviews={onOpenReviews}
          />
        )}
      </div>
    );
  }
);
