import React, { useCallback, useEffect, useRef, useState } from "react";
import { GitPullRequest, Plus } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import type { ChillOutgoingSummary } from "../../utils/zenChillOverview";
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

function getToneColors(
  tone: "run" | "ready" | "warn" | "action" | "muted",
  isScenic: boolean
): { bg: string; border: string; fg: string } {
  if (isScenic) {
    switch (tone) {
      case "action":
        return {
          bg: "rgba(153, 27, 27, 0.72)",
          border: "rgba(248, 113, 113, 0.65)",
          fg: "#fecaca",
        };
      case "ready":
        return {
          bg: "rgba(6, 78, 59, 0.68)",
          border: "rgba(52, 211, 153, 0.55)",
          fg: "#a7f3d0",
        };
      case "warn":
        return {
          bg: "rgba(120, 53, 15, 0.72)",
          border: "rgba(251, 191, 36, 0.58)",
          fg: "#fde68a",
        };
      case "run":
        return {
          bg: "rgba(12, 74, 110, 0.62)",
          border: "rgba(56, 189, 248, 0.45)",
          fg: "#bae6fd",
        };
      default:
        return {
          bg: "rgba(30, 41, 59, 0.65)",
          border: "rgba(148, 163, 184, 0.35)",
          fg: "#cbd5e1",
        };
    }
  }
  switch (tone) {
    case "action":
      return {
        bg: "var(--action-soft)",
        border: "var(--action-border)",
        fg: "var(--action-fg)",
      };
    case "ready":
      return {
        bg: "var(--ready-soft)",
        border: "var(--ready-border)",
        fg: "var(--ready-fg)",
      };
    case "warn":
      return {
        bg: "var(--warn-soft)",
        border: "var(--warn-border)",
        fg: "var(--warn-fg)",
      };
    case "run":
      return {
        bg: "var(--run-soft)",
        border: "var(--run-border)",
        fg: "var(--run-fg)",
      };
    default:
      return {
        bg: "var(--pill-bg)",
        border: "var(--pill-border)",
        fg: "var(--text-muted)",
      };
  }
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

  if (summary.totalCount === 0) return null;

  const isScenic = variant === "scenic";
  const visibleItems = summary.items;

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
          const isOpen = openRequestId === item.review.request.request_id;
          const reqElapsed =
            item.requestedAtMs > 0
              ? formatCompactElapsed(effectiveNowMs - item.requestedAtMs)
              : "";
          const borderCol = item.hasAttention
            ? isScenic
              ? "rgba(248, 113, 113, 0.72)"
              : "var(--action-border)"
            : item.workingInfo
            ? isScenic
              ? "rgba(56, 189, 248, 0.58)"
              : "var(--run-border)"
            : item.isCompleted
            ? isScenic
              ? "rgba(52, 211, 153, 0.48)"
              : "var(--ready-border)"
            : isScenic
            ? "rgba(255, 255, 255, 0.18)"
            : "var(--card-border)";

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
                }${reqElapsed ? ` · 요청 ${reqElapsed} 전` : ""} (클릭하여 상세/재요청)`}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] cursor-pointer transition-colors ${
                  isScenic ? "zen-chill-glass-card text-slate-100" : ""
                }`}
                style={{
                  background: isScenic ? undefined : "var(--input-bg)",
                  border: `1px solid ${borderCol}`,
                  color: isScenic ? undefined : "var(--text-primary)",
                }}
              >
                {item.hasAttention && (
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
                  const tc = getToneColors(r.tone, isScenic);
                  return (
                    <span
                      key={r.reviewerId}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-mono-code font-semibold"
                      style={{
                        background: tc.bg,
                        border: `1px solid ${tc.border}`,
                        color: tc.fg,
                      }}
                    >
                      <span>@{r.reviewerId}</span>
                      <span className="font-sans">{r.koLabel}</span>
                    </span>
                  );
                })}
                {reqElapsed && (
                  <span
                    className="text-[10px] font-mono-code opacity-75 shrink-0"
                    style={{
                      color: isScenic ? "#cbd5e1" : "var(--text-faint)",
                    }}
                  >
                    {reqElapsed}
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
