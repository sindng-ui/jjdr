import React, { useCallback, useMemo } from "react";
import { Check, ExternalLink, MessageSquare } from "lucide-react";
import type { ChillFlowItem } from "../../utils/zenChillFlows";
import type { ChillOutgoingReviewerChip } from "../../utils/zenChillOverview";
import { getChillReviewerChipStyle } from "../../utils/zenChillOutgoing";
import { formatCompactElapsed, formatElapsed } from "../../utils/format";
import { formatCodeReviewAgeLabel } from "../../utils/flowCleanupSummary";
import { openFlowWorkspace } from "../../utils/flowWorkspace";
import { openExternalUrl } from "../../services/tauriBridge";
import { computeRunningProgressVisual } from "../../utils/zenQueue";
import { ZenSessionLiveDigest } from "../shared/ZenSessionLiveDigest";
import { FlowPipelineMiniDots } from "./FlowPipelineMiniDots";
import type { PopoverAnchorRect } from "./ZenOutgoingPrPopover";

interface ZenScenicFlowCardProps {
  item: ChillFlowItem;
  effectiveNowMs: number;
  onToggleReviewPopover: (
    requestId: string,
    rect: PopoverAnchorRect,
    item: ChillFlowItem
  ) => void;
}

const SCENIC_SPINNER_STYLE: React.CSSProperties = {
  borderColor: "rgba(186, 230, 253, 0.28)",
  borderTopColor: "#38bdf8",
};

function reviewerPriority(r: ChillOutgoingReviewerChip): number {
  if (r.status === "changes_requested") return 0;
  if (r.status === "requested") return 1;
  if (r.status === "commented") return 2;
  if (r.status === "approved") return 3;
  return 4;
}

function resolveScenicBorderColor(item: ChillFlowItem): string | undefined {
  if (
    item.actionKind === "changes_requested" ||
    item.actionKind === "waiting_for_answer" ||
    item.actionKind === "awaiting_approval"
  ) {
    return "rgba(248, 113, 113, 0.58)";
  }
  if (item.runningSession) {
    return "rgba(56, 189, 248, 0.48)";
  }
  if (item.actionKind === "cleanup_ready" || item.actionKind === "approved") {
    return "rgba(52, 211, 153, 0.52)";
  }
  if (
    item.actionKind === "review_waiting" ||
    item.actionKind === "interrupted" ||
    item.actionKind === "goal_entry" ||
    item.actionKind === "needs_reviewer"
  ) {
    return "rgba(251, 191, 36, 0.48)";
  }
  return undefined;
}

function resolveScenicStageBadgeStyle(
  tone: "action" | "ready" | "run" | "warn" | "muted"
): React.CSSProperties {
  if (tone === "action") {
    return {
      background: "rgba(153, 27, 27, 0.65)",
      border: "1px solid rgba(248, 113, 113, 0.55)",
      color: "#fecaca",
    };
  }
  if (tone === "ready") {
    return {
      background: "rgba(6, 78, 59, 0.68)",
      border: "1px solid rgba(52, 211, 153, 0.55)",
      color: "#a7f3d0",
    };
  }
  if (tone === "run") {
    return {
      background: "rgba(12, 74, 110, 0.68)",
      border: "1px solid rgba(56, 189, 248, 0.52)",
      color: "#bae6fd",
    };
  }
  if (tone === "warn") {
    return {
      background: "rgba(120, 53, 15, 0.70)",
      border: "1px solid rgba(251, 191, 36, 0.55)",
      color: "#fde68a",
    };
  }
  return {
    background: "rgba(30, 41, 59, 0.65)",
    border: "1px solid rgba(148, 163, 184, 0.35)",
    color: "#cbd5e1",
  };
}

/**
 * Compact Zero-Blur translucent glass Flow card for Scenic Backdrop Time to Chill
 * (`ZenChillWorkingBoard` Compact 12-col deck & Ambient expandable Flows tray).
 * - Clicking card always opens `Alt+W` Flow Workspace (`returnToZenInbox: true`).
 * - Clicking `@reviewer` chips opens a Viewport-Safe Portal `ZenOutgoingPrPopover`
 *   upward so it never clips inside scroll containers.
 * - `F-INV-14` Luxury Minimal: no monster avatars or circular spinners.
 */
export const ZenScenicFlowCard = React.memo(function ZenScenicFlowCard({
  item,
  effectiveNowMs,
  onToggleReviewPopover,
}: ZenScenicFlowCardProps) {
  const running = item.runningSession;
  const outgoing = item.matchedOutgoing;
  const requestId = outgoing?.review.request.request_id ?? null;

  const handleOpenFlow = useCallback(() => {
    openFlowWorkspace({
      projectId: item.projectId,
      projectName: item.projectName,
      worktreePath: item.worktreePath,
      branch: item.branch,
      address: item.liveAiAddress,
      stage: item.flow.current_stage,
      returnToZenInbox: true,
    });
  }, [
    item.projectId,
    item.projectName,
    item.worktreePath,
    item.branch,
    item.liveAiAddress,
    item.flow.current_stage,
  ]);

  const handleOpenPopover = useCallback(
    (e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>) => {
      e.stopPropagation();
      if (!requestId) return;
      const rect = e.currentTarget.getBoundingClientRect();
      onToggleReviewPopover(
        requestId,
        {
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
        },
        item
      );
    },
    [requestId, onToggleReviewPopover, item]
  );

  const sortedReviewers = useMemo(() => {
    if (!outgoing || outgoing.reviewers.length === 0) return [];
    if (outgoing.reviewers.length === 1) return outgoing.reviewers;
    return [...outgoing.reviewers].sort(
      (a, b) => reviewerPriority(a) - reviewerPriority(b)
    );
  }, [outgoing]);

  const visibleReviewers = sortedReviewers.slice(0, 2);
  const extraCount = Math.max(0, sortedReviewers.length - 2);

  const explicitProgress =
    running && typeof running.terminal.status?.progress === "number"
      ? running.terminal.status.progress
      : null;
  const statusBaseMs = running
    ? running.terminal.status_ms || running.terminal.created_ms
    : 0;
  const liveElapsedMs = running
    ? statusBaseMs
      ? Math.max(running.elapsedMs, Math.max(0, effectiveNowMs - statusBaseMs))
      : running.elapsedMs
    : 0;
  const progressVis = running
    ? computeRunningProgressVisual(liveElapsedMs, explicitProgress)
    : null;

  const stage5StartedMs =
    item.flow.current_stage === "code_review"
      ? item.flow.stages?.code_review?.started_ms ?? null
      : null;
  const showAgeDays =
    !running &&
    !outgoing &&
    stage5StartedMs != null &&
    effectiveNowMs - stage5StartedMs >= 24 * 60 * 60 * 1000;
  const elapsedText =
    running && progressVis
      ? explicitProgress !== null
        ? `${progressVis.percent}%`
        : formatElapsed(liveElapsedMs)
      : showAgeDays
      ? formatCodeReviewAgeLabel(stage5StartedMs, effectiveNowMs)
      : item.displayActivityMs > 0
      ? formatCompactElapsed(effectiveNowMs - item.displayActivityMs)
      : "";

  const borderColor = resolveScenicBorderColor(item);
  const stageBadgeStyle = resolveScenicStageBadgeStyle(item.chipSummary.tone);

  const tooltip = [
    `${item.projectName} · ${item.worktreeName}`,
    item.branch !== item.worktreeName ? item.branch : null,
    item.goalPreview,
    item.chipSummary.label,
    item.actionHint,
    "클릭하여 Alt+W Flow 열기",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleOpenFlow}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleOpenFlow();
        }
      }}
      title={tooltip}
      className="group jjdr-card-lift zen-chill-glass-card text-left rounded-xl px-2.5 py-1.5 space-y-1 cursor-pointer outline-none"
      style={{
        borderColor,
      }}
    >
      {/* Line 1: Status Dot + Project + #PR + Title + Stage + Elapsed */}
      <div className="flex items-center justify-between gap-1.5 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {running ? (
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0 jjdr-dot-pulse"
              style={{ background: "#38bdf8" }}
            />
          ) : item.actionKind === "cleanup_ready" ||
            item.actionKind === "approved" ? (
            <Check
              className="w-2.5 h-2.5 shrink-0"
              strokeWidth={2.6}
              style={{ color: "#34d399" }}
              aria-hidden="true"
            />
          ) : item.urgencyGroup === "action" ? (
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                background:
                  item.actionKind === "interrupted" ? "#fbbf24" : "#f87171",
              }}
            />
          ) : (
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                background:
                  item.actionKind === "review_waiting"
                    ? "#fbbf24"
                    : "rgba(203, 213, 225, 0.55)",
              }}
            />
          )}

          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{ backgroundColor: item.projectColor }}
          />

          {item.prNumber != null && (
            <span className="shrink-0 font-mono-code text-[10px] font-extrabold text-sky-300">
              #{item.prNumber}
            </span>
          )}

          <span className="flex items-center gap-1 min-w-0 overflow-hidden">
            <span
              className={`text-[11px] font-bold text-slate-100 truncate ${
                item.goalPreview ? "shrink-0 max-w-[65%]" : "min-w-0"
              }`}
            >
              {item.worktreeName}
            </span>

            {item.goalPreview && (
              <span className="min-w-0 truncate text-[10px] font-normal text-slate-300/75">
                {item.goalPreview}
              </span>
            )}
          </span>

          <span
            className="inline-flex items-center gap-1 shrink-0 px-1.5 py-0.2 rounded-full text-[9px] font-bold whitespace-nowrap"
            style={stageBadgeStyle}
          >
            {running && (
              <span
                className="jjdr-run-spinner jjdr-run-spinner-xs"
                style={SCENIC_SPINNER_STYLE}
                aria-hidden="true"
              />
            )}
            <span>{item.chipSummary.shortLabel}</span>
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {elapsedText && (
            <span
              className="font-mono-code text-[10px] font-semibold tabular-nums"
              style={{
                color:
                  running && progressVis ? progressVis.color : "#cbd5e1",
              }}
            >
              {elapsedText}
            </span>
          )}
          {item.prUrl && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void openExternalUrl(item.prUrl!);
              }}
              onKeyDown={(e) => e.stopPropagation()}
              title={`GitHub에서 PR #${item.prNumber ?? ""} 열기`}
              aria-label="Open PR on GitHub"
              className="p-0.5 rounded-full cursor-pointer transition-opacity opacity-0 group-hover:opacity-90 hover:bg-white/10 text-slate-300"
            >
              <ExternalLink className="w-2.5 h-2.5" />
            </button>
          )}
        </div>
      </div>

      {/* Line 2: Working Progress Bar OR Mini Dots + Reviewer Chips / Action Hint */}
      {running && progressVis ? (
        <div className="flex items-center gap-2">
          <div
            className="h-1 flex-1 rounded-full overflow-hidden"
            style={{ background: "rgba(255, 255, 255, 0.14)" }}
          >
            <div
              className="h-full w-full rounded-full"
              style={{
                transform: `scaleX(${Math.max(
                  0,
                  Math.min(1, progressVis.percent / 100)
                )})`,
                transformOrigin: "left center",
                backgroundColor: progressVis.color,
                transition: "transform 600ms ease, background-color 600ms ease",
              }}
            />
          </div>
          <ZenSessionLiveDigest
            address={running.address}
            bucket="running"
            surface="scenic"
            initialDigest={running.liveDigest}
            initialStage={running.liveDigestStage}
            fallbackPreviewLines={running.previewLines}
            statusMsg={running.terminal.status?.msg}
            fallbackText={item.workingFallbackText ?? running.agentLabel}
            className="text-[9.5px] text-slate-200/85 truncate max-w-[68%]"
          />
        </div>
      ) : outgoing && visibleReviewers.length > 0 ? (
        <div className="flex items-center justify-between gap-1.5 min-w-0">
          <FlowPipelineMiniDots dots={item.pipelineDots} surface="scenic" />
          <button
            type="button"
            onClick={handleOpenPopover}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleOpenPopover(e);
              }
            }}
            title="클릭하여 리뷰 상세 · 재요청 · AI 코멘트 반영"
            className="inline-flex items-center gap-1 min-w-0 cursor-pointer hover:opacity-95"
          >
            {visibleReviewers.map((r) => {
              const chipStyle = getChillReviewerChipStyle(r.status, "scenic");
              return (
                <span
                  key={r.reviewerId}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[9px] font-mono-code font-semibold truncate max-w-[105px]"
                  style={{
                    background: chipStyle.bg,
                    border: `1px solid ${chipStyle.border}`,
                    color: chipStyle.fg,
                  }}
                >
                  <span className="truncate">@{r.reviewerId}</span>
                  {chipStyle.icon === "check" && (
                    <Check
                      className="w-2 h-2 shrink-0"
                      strokeWidth={2.6}
                      aria-hidden="true"
                    />
                  )}
                  {chipStyle.icon === "comment" && (
                    <MessageSquare
                      className="w-2 h-2 shrink-0 opacity-85"
                      strokeWidth={2.2}
                      aria-hidden="true"
                    />
                  )}
                  <span className="font-sans shrink-0">{r.koLabel}</span>
                </span>
              );
            })}
            {extraCount > 0 && (
              <span className="text-[9px] font-mono-code text-slate-300/80 shrink-0">
                +{extraCount}
              </span>
            )}
          </button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 min-w-0">
          <FlowPipelineMiniDots dots={item.pipelineDots} surface="scenic" />
          <span
            className="text-[9.5px] font-medium truncate"
            style={{
              color:
                item.actionKind === "cleanup_ready"
                  ? "#a7f3d0"
                  : item.urgencyGroup === "action"
                  ? "#fde68a"
                  : "rgba(226, 232, 240, 0.78)",
            }}
          >
            {item.actionHint ??
              (item.chipSummary.label !== item.chipSummary.shortLabel
                ? item.chipSummary.label
                : item.projectName)}
          </span>
        </div>
      )}
    </div>
  );
});
