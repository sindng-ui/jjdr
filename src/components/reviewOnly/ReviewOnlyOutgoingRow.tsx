import React, { useCallback } from "react";
import { ChevronDown, ExternalLink } from "lucide-react";
import type {
  ReviewAssignmentStatus,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import { openExternalUrl } from "../../services/tauriBridge";
import { formatCompactElapsed } from "../../utils/format";
import {
  formatAssignmentChip,
  formatAssignmentElapsedTooltip,
  isRequestedAssignmentStale,
  normalizeReviewModelTier,
  resolveAssignmentDisplayMs,
  resolvePrDisplayActivityMs,
  REVIEW_MODEL_TIER_META,
  summarizeOutgoingPrStatus,
} from "../../utils/teamReviews";
import { ReviewOnlyOutgoingPopover } from "./ReviewOnlyOutgoingPopover";

const TONE_PALETTE: Record<
  "action" | "run" | "ready" | "warn" | "muted",
  { bg: string; border: string; fg: string }
> = {
  action: {
    bg: "var(--action-soft)",
    border: "var(--action-border)",
    fg: "var(--action-fg)",
  },
  run: {
    bg: "var(--run-soft)",
    border: "var(--run-border)",
    fg: "var(--run-fg)",
  },
  ready: {
    bg: "var(--ready-soft)",
    border: "var(--ready-border)",
    fg: "var(--ready-fg)",
  },
  warn: {
    bg: "var(--warn-soft)",
    border: "var(--warn-border)",
    fg: "var(--warn-fg)",
  },
  muted: {
    bg: "var(--pill-bg)",
    border: "var(--pill-border)",
    fg: "var(--text-muted)",
  },
};

function reviewerKoLabel(status: ReviewAssignmentStatus): string {
  switch (status) {
    case "requested":
      return "대기";
    case "approved":
      return "승인";
    case "changes_requested":
      return "수정요청";
    case "commented":
      return "코멘트";
    default:
      return "해제";
  }
}

interface ReviewOnlyOutgoingRowProps {
  item: ReviewRequestWithAssignments;
  nowMs: number;
  hasMultipleRepos: boolean;
  isExpanded: boolean;
  hasTopDivider: boolean;
  onToggleExpand: (requestId: string) => void;
}

export const ReviewOnlyOutgoingRow = React.memo(function ReviewOnlyOutgoingRow({
  item,
  nowMs,
  hasMultipleRepos,
  isExpanded,
  hasTopDivider,
  onToggleExpand,
}: ReviewOnlyOutgoingRowProps) {
  const { request, assignments } = item;
  const handleClosePopover = useCallback(
    () => onToggleExpand(request.request_id),
    [onToggleExpand, request.request_id]
  );
  const summary = summarizeOutgoingPrStatus(assignments);
  const palette = TONE_PALETTE[summary.tone];
  const prActivityMs = resolvePrDisplayActivityMs(item);
  const prElapsed =
    prActivityMs > 0 ? formatCompactElapsed(nowMs - prActivityMs) : "";
  const repoShort = request.repo_url.split("/").pop() ?? request.repo_url;

  return (
    <div
      style={{
        borderTop: hasTopDivider ? "1px solid var(--divider)" : undefined,
      }}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={() => onToggleExpand(request.request_id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggleExpand(request.request_id);
          }
        }}
        className="relative px-3 py-2.5 cursor-pointer space-y-1.5 zen-chill-row"
        style={{
          background: isExpanded ? "var(--card-hover-bg)" : undefined,
        }}
      >
        <span
          aria-hidden="true"
          className="absolute left-0 top-2 bottom-2 w-[2.5px] rounded-full"
          style={{ background: palette.fg }}
        />

        {/* Line 1: #PR + Status Pill + Title + Elapsed + External Link */}
        <div className="flex items-center gap-1.5 min-w-0 pl-1">
          <span
            className="font-mono-code text-[11.5px] font-bold shrink-0"
            style={{ color: "var(--accent)" }}
          >
            #{request.pr_number}
          </span>
          <span
            className="text-[9.5px] font-bold px-1.5 py-0.2 rounded-full shrink-0"
            style={{
              background: palette.bg,
              border: `1px solid ${palette.border}`,
              color: palette.fg,
            }}
          >
            {summary.shortLabel}
          </span>
          <span
            className="text-[12px] font-semibold truncate flex-1"
            style={{ color: "var(--text-primary)" }}
            title={request.pr_title}
          >
            {request.pr_title || `PR #${request.pr_number}`}
          </span>
          {hasMultipleRepos && (
            <span
              className="text-[10px] font-mono-code shrink-0"
              style={{ color: "var(--text-faint)" }}
            >
              {repoShort}
            </span>
          )}
          {prElapsed && (
            <span
              className="text-[10px] font-mono-code tabular-nums shrink-0"
              style={{ color: "var(--text-faint)" }}
            >
              {prElapsed}
            </span>
          )}
          {request.pr_url && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void openExternalUrl(request.pr_url);
              }}
              title="GitHub에서 PR 열기"
              className="p-0.5 rounded-full hover:bg-black/15 cursor-pointer shrink-0"
              style={{ color: "var(--text-muted)" }}
            >
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
          <ChevronDown
            className={`w-3 h-3 shrink-0 transition-transform ${
              isExpanded ? "rotate-180" : ""
            }`}
            style={{ color: "var(--text-faint)" }}
          />
        </div>

        {/* Line 2: Reviewer chips */}
        {assignments.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 pl-1">
            {assignments.map((a) => {
              const chip = formatAssignmentChip(a);
              const fallbackMs = request.updated_ms ?? request.created_ms;
              const displayMs = resolveAssignmentDisplayMs(a, fallbackMs);
              const stale = isRequestedAssignmentStale(a, nowMs, fallbackMs);
              const aElapsed =
                displayMs > 0 ? formatCompactElapsed(nowMs - displayMs) : "";
              const timeTooltip = formatAssignmentElapsedTooltip(
                a,
                nowMs,
                fallbackMs
              );
              const chipPalette = stale
                ? TONE_PALETTE.warn
                : TONE_PALETTE[chip.tone];
              const tierMeta =
                REVIEW_MODEL_TIER_META[
                  normalizeReviewModelTier(a.requested_tier)
                ];
              return (
                <span
                  key={a.reviewer_id}
                  title={`${chip.tooltip}${
                    timeTooltip ? ` · ${timeTooltip}` : ""
                  }${stale ? " · 1시간+ 미응답" : ""}`}
                  className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full text-[9.5px] font-mono-code"
                  style={{
                    background: chipPalette.bg,
                    border: `1px solid ${chipPalette.border}`,
                    color: chipPalette.fg,
                  }}
                >
                  <span className="font-semibold">@{a.reviewer_id}</span>
                  <span className="font-sans opacity-80">{tierMeta.shortLabel}</span>
                  <span className="font-sans font-semibold">
                    {reviewerKoLabel(a.status)}
                  </span>
                  {a.status === "requested" && aElapsed && (
                    <span className="opacity-75">{aElapsed}</span>
                  )}
                </span>
              );
            })}
          </div>
        )}
      </div>

      {isExpanded && (
        <ReviewOnlyOutgoingPopover
          item={item}
          nowMs={nowMs}
          onClose={handleClosePopover}
        />
      )}
    </div>
  );
});
