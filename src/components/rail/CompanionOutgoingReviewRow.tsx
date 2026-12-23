import React from "react";
import {
  ExternalLink,
  MessageSquareText,
  RefreshCw,
} from "lucide-react";
import type {
  ReviewAssignmentStatus,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import { openExternalUrl } from "../../services/tauriBridge";
import { formatCompactElapsed } from "../../utils/format";
import {
  formatAssignmentChip,
  formatAssignmentElapsedTooltip,
  resolveAssignmentDisplayMs,
  resolvePrDisplayActivityMs,
  summarizeOutgoingPrStatus,
} from "../../utils/teamReviews";
import type { RunningPrWorktreeMatch } from "../../utils/prWorkingStatus";
import { PrWorkingSpinnerBadge } from "../shared/PrWorkingSpinnerBadge";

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

export interface CompanionOutgoingReviewRowProps {
  req: ReviewRequestWithAssignments;
  expanded: boolean;
  nowMs: number;
  isBusy: boolean;
  isRerequesting: boolean;
  isForceOffered?: boolean;
  workingMatch: RunningPrWorktreeMatch | null;
  onRequestCommentFix: (
    e: React.MouseEvent,
    req: ReviewRequestWithAssignments
  ) => void;
  onRerequestPr: (
    e: React.MouseEvent,
    req: ReviewRequestWithAssignments,
    force?: boolean
  ) => void;
  onOpenWorkingTerminal?: (match: RunningPrWorktreeMatch) => void;
}

/**
 * Memoized Outgoing PR row for Companion Rail `보낸 요청` section.
 * Shows traffic-light status, live local working-worktree spinner (1-click Full + Terminal jump),
 * quick actions (`AI반영`, `재요청`), and per-reviewer status chips.
 */
export const CompanionOutgoingReviewRow = React.memo(
  function CompanionOutgoingReviewRow({
    req,
    expanded,
    nowMs,
    isBusy,
    isRerequesting,
    isForceOffered = false,
    workingMatch,
    onRequestCommentFix,
    onRerequestPr,
    onOpenWorkingTerminal,
  }: CompanionOutgoingReviewRowProps) {
    const statusSummary = summarizeOutgoingPrStatus(req.assignments);
    const summaryPalette = TONE_PALETTE[statusSummary.tone];
    const prActivityMs = resolvePrDisplayActivityMs(req);
    const prElapsed =
      prActivityMs > 0 ? formatCompactElapsed(nowMs - prActivityMs) : "";

    return (
      <div
        onClick={() => void openExternalUrl(req.request.pr_url)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            void openExternalUrl(req.request.pr_url);
          }
        }}
        className="w-full px-2 py-1.5 rounded-lg text-left text-[11px] hover:bg-white/[0.04] cursor-pointer space-y-1"
        style={{
          background: "var(--input-bg)",
          borderLeft: `2.5px solid ${summaryPalette.fg}`,
        }}
        title={`PR #${req.request.pr_number} · ${req.request.pr_title}${
          workingMatch ? ` · 수정 중 (${workingMatch.worktreeLabel})` : ""
        }${prElapsed ? ` · ${prElapsed} 전` : ""}`}
      >
        {/* Line 1: #PR + Working Spinner + Traffic-light status + Title + Elapsed + Quick Actions */}
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="font-mono-code font-bold shrink-0"
            style={{ color: "var(--accent)" }}
          >
            #{req.request.pr_number}
          </span>
          {workingMatch && (
            <PrWorkingSpinnerBadge
              match={workingMatch}
              variant="compact"
              label="수정중"
              onOpenTerminal={onOpenWorkingTerminal}
            />
          )}
          <span
            className="text-[9.5px] font-bold px-1.5 py-0.2 rounded-full shrink-0"
            style={{
              background: summaryPalette.bg,
              border: `1px solid ${summaryPalette.border}`,
              color: summaryPalette.fg,
            }}
          >
            {statusSummary.shortLabel}
          </span>
          <span
            className="truncate flex-1"
            style={{ color: "var(--text-secondary)" }}
          >
            {req.request.pr_title}
          </span>
          {prElapsed && (
            <span
              className="text-[10px] font-mono-code shrink-0"
              style={{ color: "var(--text-faint)" }}
            >
              {prElapsed}
            </span>
          )}
          {statusSummary.hasActionableComment && (
            <button
              type="button"
              onClick={(e) => onRequestCommentFix(e, req)}
              title="AI 코멘트 반영 Quick Dispatch 열기"
              className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[9.5px] font-bold cursor-pointer shrink-0 hover:opacity-85"
              style={{
                background: "var(--accent-soft)",
                border: "1px solid var(--accent-border)",
                color: "var(--accent)",
              }}
            >
              <MessageSquareText className="w-2.5 h-2.5" />
              <span>AI반영</span>
            </button>
          )}
          {expanded &&
            (isForceOffered ||
              req.assignments.some((a) => a.status !== "requested")) && (
              <button
                type="button"
                disabled={isBusy}
                onClick={(e) => void onRerequestPr(e, req, isForceOffered)}
                title={
                  isForceOffered
                    ? "동일 커밋에 이미 완료된 리뷰어도 포함해 강제 재요청"
                    : "이 PR 리뷰어에게 재요청"
                }
                className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[9.5px] font-bold cursor-pointer shrink-0 hover:opacity-85 disabled:opacity-40"
                style={
                  isForceOffered
                    ? {
                        background: "var(--warn-soft)",
                        border: "1px solid var(--warn-border)",
                        color: "var(--warn-fg)",
                      }
                    : {
                        background: "var(--pill-bg)",
                        border: "1px solid var(--pill-border)",
                        color: "var(--text-secondary)",
                      }
                }
              >
                <RefreshCw
                  className={`w-2.5 h-2.5 ${
                    isRerequesting ? "animate-spin" : ""
                  }`}
                />
                <span>{isForceOffered ? "강제 재요청" : "재요청"}</span>
              </button>
            )}
          <ExternalLink
            className="w-3 h-3 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
        </div>

        {expanded && req.request.head_branch && (
          <div
            className="text-[10px] font-mono-code truncate pl-0.5"
            style={{ color: "var(--text-faint)" }}
            title={req.request.head_branch}
          >
            {req.request.head_branch}
          </div>
        )}

        {/* Line 2: Compact per-reviewer status chips */}
        {req.assignments.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 pl-0.5">
            {req.assignments.map((a) => {
              const chip = formatAssignmentChip(a);
              const palette = TONE_PALETTE[chip.tone];
              const fallbackMs = req.request.updated_ms ?? req.request.created_ms;
              const aDisplayMs = resolveAssignmentDisplayMs(a, fallbackMs);
              const aElapsed =
                aDisplayMs > 0 ? formatCompactElapsed(nowMs - aDisplayMs) : "";
              const timeTooltip = formatAssignmentElapsedTooltip(
                a,
                nowMs,
                fallbackMs
              );
              return (
                <span
                  key={a.reviewer_id}
                  title={`${chip.tooltip}${
                    timeTooltip ? ` · ${timeTooltip}` : ""
                  }`}
                  className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full text-[9.5px] font-mono-code"
                  style={{
                    background: palette.bg,
                    border: `1px solid ${palette.border}`,
                    color: palette.fg,
                  }}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ background: palette.fg }}
                  />
                  <span className="font-semibold">@{a.reviewer_id}</span>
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
    );
  }
);
