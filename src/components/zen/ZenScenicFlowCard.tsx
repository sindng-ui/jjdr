import React, { useCallback, useMemo } from "react";
import { Check, ExternalLink, MessageSquare, Zap } from "lucide-react";
import type { ChillFlowItem } from "../../utils/zenChillFlows";
import type { ChillOutgoingReviewerChip } from "../../utils/zenChillOverview";
import { getChillReviewerChipStyle } from "../../utils/zenChillOutgoing";
import { formatCompactElapsed, formatElapsed } from "../../utils/format";
import { formatCodeReviewAgeLabel } from "../../utils/flowCleanupSummary";
import { openFlowWorkspace } from "../../utils/flowWorkspace";
import { openExternalUrl } from "../../services/tauriBridge";
import { computeRunningProgressVisual } from "../../utils/zenQueue";
import { ZenSessionLiveDigest } from "../shared/ZenSessionLiveDigest";
import {
  FlowPipelineMiniDots,
  formatFlowPipelineDotsTooltip,
} from "./FlowPipelineMiniDots";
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

const SCENIC_STAGE_COL_STYLE: React.CSSProperties = {
  borderLeft: "1px solid rgba(255, 255, 255, 0.12)",
};

const SCENIC_ELAPSED_IDLE_STYLE: React.CSSProperties = {
  color: "#cbd5e1",
};

const SCENIC_STATUS_RUNNING_STYLE: React.CSSProperties = {
  background: "#38bdf8",
};

const SCENIC_STATUS_READY_STYLE: React.CSSProperties = {
  color: "#34d399",
};

const SCENIC_STATUS_WARN_STYLE: React.CSSProperties = {
  background: "#fbbf24",
};

const SCENIC_STATUS_ACTION_STYLE: React.CSSProperties = {
  background: "#f87171",
};

const SCENIC_STATUS_IDLE_STYLE: React.CSSProperties = {
  background: "rgba(203, 213, 225, 0.55)",
};

const SCENIC_HINT_CLEANUP_STYLE: React.CSSProperties = {
  color: "#a7f3d0",
};

const SCENIC_HINT_ACTION_STYLE: React.CSSProperties = {
  color: "#fde68a",
};

function reviewerPriority(r: ChillOutgoingReviewerChip): number {
  if (r.status === "changes_requested") return 0;
  if (r.status === "requested") return 1;
  if (r.status === "commented") return 2;
  if (r.status === "approved") return 3;
  return 4;
}

const SCENIC_BORDER_STYLE: Record<
  "action" | "running" | "ready" | "warn",
  React.CSSProperties
> = {
  action: { borderColor: "rgba(248, 113, 113, 0.58)" },
  running: { borderColor: "rgba(56, 189, 248, 0.48)" },
  ready: { borderColor: "rgba(52, 211, 153, 0.52)" },
  warn: { borderColor: "rgba(251, 191, 36, 0.48)" },
};

const SCENIC_STAGE_TONE_STYLE: Record<
  "action" | "ready" | "run" | "warn" | "muted",
  React.CSSProperties
> = {
  action: {
    background: "rgba(153, 27, 27, 0.65)",
    border: "1px solid rgba(248, 113, 113, 0.55)",
    color: "#fecaca",
  },
  ready: {
    background: "rgba(6, 78, 59, 0.68)",
    border: "1px solid rgba(52, 211, 153, 0.55)",
    color: "#a7f3d0",
  },
  run: {
    background: "rgba(12, 74, 110, 0.68)",
    border: "1px solid rgba(56, 189, 248, 0.52)",
    color: "#bae6fd",
  },
  warn: {
    background: "rgba(120, 53, 15, 0.70)",
    border: "1px solid rgba(251, 191, 36, 0.55)",
    color: "#fde68a",
  },
  muted: {
    background: "rgba(30, 41, 59, 0.65)",
    border: "1px solid rgba(148, 163, 184, 0.35)",
    color: "#cbd5e1",
  },
};

function resolveScenicCardStyle(
  item: ChillFlowItem
): React.CSSProperties | undefined {
  if (
    item.actionKind === "changes_requested" ||
    item.actionKind === "waiting_for_answer" ||
    item.actionKind === "awaiting_approval"
  ) {
    return SCENIC_BORDER_STYLE.action;
  }
  if (item.runningSession) {
    return SCENIC_BORDER_STYLE.running;
  }
  if (item.actionKind === "cleanup_ready" || item.actionKind === "approved") {
    return SCENIC_BORDER_STYLE.ready;
  }
  if (
    item.actionKind === "review_waiting" ||
    item.actionKind === "interrupted" ||
    item.actionKind === "goal_entry" ||
    item.actionKind === "needs_reviewer"
  ) {
    return SCENIC_BORDER_STYLE.warn;
  }
  return undefined;
}

/**
 * Compact 1-line Zero-Blur translucent glass Flow card for Scenic Backdrop Time to Chill
 * (`ZenChillWorkingBoard` Compact 12-col deck & Ambient expandable Flows tray).
 * - Clicking card always opens `Alt+W` Flow Workspace (`returnToZenInbox: true`).
 * - Strictly 1-line across ALL states with a fixed-anchor right stage progress rail
 *   (mini dots + stage badge) and fixed elapsed slot; running cards show inline
 *   `<ZenSessionLiveDigest />` + bottom 2px GPU `scaleX` progress hairline.
 * - Clicking compact reviewer chip opens a Viewport-Safe Portal `ZenOutgoingPrPopover`
 *   upward so it never clips inside scroll containers.
 * - `F-INV-14` Luxury Minimal: single status dot, no monster avatars.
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

  const topReviewer = sortedReviewers[0] ?? null;
  const extraCount = Math.max(0, sortedReviewers.length - 1);
  const topReviewerChipStyle = topReviewer
    ? getChillReviewerChipStyle(topReviewer.status, "scenic")
    : null;
  const reviewersTooltip = useMemo(() => {
    if (sortedReviewers.length === 0) return "";
    const summary = sortedReviewers
      .map((r) => `@${r.reviewerId} ${r.koLabel}`)
      .join(" · ");
    return `${summary} — 클릭하여 리뷰 상세 · 재요청 · AI 코멘트 반영`;
  }, [sortedReviewers]);

  const pipelineTooltip = useMemo(
    () => formatFlowPipelineDotsTooltip(item.pipelineDots),
    [item.pipelineDots]
  );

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
  const clampedScale = progressVis
    ? Math.max(0, Math.min(1, progressVis.percent / 100))
    : 0;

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

  const cardBorderStyle = resolveScenicCardStyle(item);
  const stageBadgeStyle =
    SCENIC_STAGE_TONE_STYLE[item.chipSummary.tone] ??
    SCENIC_STAGE_TONE_STYLE.muted;

  const showActionHint = Boolean(
    !running &&
      (!outgoing || sortedReviewers.length === 0) &&
      item.actionHint &&
      (item.actionKind === "cleanup_ready" ||
        item.actionKind === "needs_reviewer")
  );
  const hasContextCluster = Boolean(
    (!running && outgoing && topReviewer) || showActionHint
  );
  const isAutopilotActive = Boolean(
    item.flow.autopilot?.enabled &&
      (item.flow.autopilot.status === "running" ||
        item.flow.autopilot.status === "paused")
  );

  const tooltip = [
    `${item.projectName} · ${item.worktreeName}`,
    running ? running.agentLabel : null,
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
      className="@container relative overflow-hidden isolate group jjdr-card-lift zen-chill-glass-card text-left rounded-xl px-2.5 py-1.5 cursor-pointer outline-none"
      style={cardBorderStyle}
    >
      {/* Strict 1-Line: Single Status Dot + Identity (+ Inline LiveDigest/Goal) + Context | Fixed Stage Rail + Fixed Elapsed */}
      <div className="flex items-center justify-between gap-1.5 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {running ? (
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0 jjdr-dot-pulse"
              style={SCENIC_STATUS_RUNNING_STYLE}
            />
          ) : item.actionKind === "cleanup_ready" ||
            item.actionKind === "approved" ? (
            <Check
              className="w-2.5 h-2.5 shrink-0"
              strokeWidth={2.6}
              style={SCENIC_STATUS_READY_STYLE}
              aria-hidden="true"
            />
          ) : item.urgencyGroup === "action" ? (
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={
                item.actionKind === "interrupted"
                  ? SCENIC_STATUS_WARN_STYLE
                  : SCENIC_STATUS_ACTION_STYLE
              }
            />
          ) : (
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={
                item.actionKind === "review_waiting"
                  ? SCENIC_STATUS_WARN_STYLE
                  : SCENIC_STATUS_IDLE_STYLE
              }
            />
          )}

          {item.prNumber != null && (
            <span className="shrink-0 font-mono-code text-[10px] font-extrabold text-sky-300">
              #{item.prNumber}
            </span>
          )}

          <div className="flex items-center gap-1 min-w-0 flex-1 overflow-hidden">
            <span
              className={`text-[11px] font-bold text-slate-100 truncate ${
                running || item.goalPreview
                  ? "shrink-0 max-w-[62%]"
                  : "min-w-0"
              }`}
            >
              {item.worktreeName}
            </span>

            {running ? (
              <ZenSessionLiveDigest
                address={running.address}
                bucket="running"
                surface="scenic"
                initialDigest={running.liveDigest}
                initialStage={running.liveDigestStage}
                fallbackPreviewLines={running.previewLines}
                statusMsg={running.terminal.status?.msg}
                fallbackText={item.workingFallbackText ?? running.agentLabel}
                className="min-w-0 text-[9.5px] text-slate-200/80 truncate"
              />
            ) : item.goalPreview ? (
              <span className="hidden @[340px]:inline min-w-0 truncate text-[10px] font-normal text-slate-300/70">
                {item.goalPreview}
              </span>
            ) : null}
          </div>

          {hasContextCluster && (
            <div className="flex items-center gap-1 shrink-0">
              {!running && outgoing && topReviewer && topReviewerChipStyle ? (
                <button
                  type="button"
                  onClick={handleOpenPopover}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleOpenPopover(e);
                    }
                  }}
                  title={reviewersTooltip}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[9px] font-mono-code font-semibold shrink-0 cursor-pointer hover:opacity-95"
                  style={{
                    background: topReviewerChipStyle.bg,
                    border: `1px solid ${topReviewerChipStyle.border}`,
                    color: topReviewerChipStyle.fg,
                  }}
                >
                  <span className="hidden @[390px]:inline truncate max-w-[68px]">
                    @{topReviewer.reviewerId}
                  </span>
                  {topReviewerChipStyle.icon === "check" && (
                    <Check
                      className="w-2 h-2 shrink-0"
                      strokeWidth={2.6}
                      aria-hidden="true"
                    />
                  )}
                  {topReviewerChipStyle.icon === "comment" && (
                    <MessageSquare
                      className="w-2 h-2 shrink-0 opacity-85"
                      strokeWidth={2.2}
                      aria-hidden="true"
                    />
                  )}
                  <span className="font-sans shrink-0">
                    {topReviewer.koLabel}
                  </span>
                  {extraCount > 0 && (
                    <span className="opacity-80 shrink-0">+{extraCount}</span>
                  )}
                </button>
              ) : showActionHint ? (
                <span
                  className="hidden @[340px]:inline text-[9.5px] font-medium shrink-0"
                  style={
                    item.actionKind === "cleanup_ready"
                      ? SCENIC_HINT_CLEANUP_STYLE
                      : SCENIC_HINT_ACTION_STYLE
                  }
                >
                  {item.actionHint}
                </span>
              ) : null}
            </div>
          )}
        </div>

        {/* Fixed Right Rail: Stage Progress (Dots + Badge) + Fixed Elapsed */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div
            data-flow-stage-col="true"
            className="pl-2 shrink-0 flex items-center gap-1.5"
            style={SCENIC_STAGE_COL_STYLE}
            title={pipelineTooltip}
          >
            <span className="hidden @[280px]:flex w-[40px] shrink-0 items-center">
              <FlowPipelineMiniDots
                dots={item.pipelineDots}
                surface="scenic"
                compact
              />
            </span>
            <span className="w-[68px] shrink-0 flex items-center">
              <span
                className="inline-flex items-center gap-1 max-w-full px-1.5 py-0.2 rounded-full text-[9px] font-bold whitespace-nowrap"
                style={stageBadgeStyle}
              >
                {running && (
                  <span
                    className="jjdr-run-spinner jjdr-run-spinner-xs shrink-0"
                    style={SCENIC_SPINNER_STYLE}
                    aria-hidden="true"
                  />
                )}
                {isAutopilotActive && (
                  <Zap className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">{item.chipSummary.shortLabel}</span>
              </span>
            </span>
          </div>

          <div className="relative w-[30px] shrink-0 flex items-center justify-end">
            <span
              className={`font-mono-code text-[9.5px] font-semibold tabular-nums text-right ${
                item.prUrl
                  ? "transition-opacity group-hover:opacity-0 group-focus-within:opacity-0"
                  : ""
              }`}
              style={
                running && progressVis
                  ? { color: progressVis.color }
                  : SCENIC_ELAPSED_IDLE_STYLE
              }
            >
              {elapsedText}
            </span>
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
                className="absolute right-0 top-1/2 -translate-y-1/2 p-0.5 rounded-full cursor-pointer opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto transition-opacity hover:bg-white/10 text-slate-300"
              >
                <ExternalLink className="w-2.5 h-2.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Bottom 2px GPU-only Progress Hairline (AI Working ONLY) */}
      {running && progressVis && (
        <div className="pointer-events-none absolute left-0 right-0 bottom-0 h-[2px] overflow-hidden">
          <div
            className="h-full w-full"
            style={{
              transform: `scaleX(${clampedScale})`,
              transformOrigin: "left center",
              backgroundColor: progressVis.color,
              opacity: 0.78,
              transition: "transform 600ms ease, background-color 600ms ease",
            }}
          />
        </div>
      )}
    </div>
  );
});
