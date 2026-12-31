import React, { useCallback, useMemo } from "react";
import { Check, ExternalLink, MessageSquare, Zap } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import type { ChillFlowItem } from "../../utils/zenChillFlows";
import type { ChillOutgoingReviewerChip } from "../../utils/zenChillOverview";
import { formatCompactElapsed, formatElapsed } from "../../utils/format";
import { formatCodeReviewAgeLabel } from "../../utils/flowCleanupSummary";
import { openFlowWorkspace } from "../../utils/flowWorkspace";
import { openExternalUrl } from "../../services/tauriBridge";
import { computeRunningProgressVisual } from "../../utils/zenQueue";
import {
  getWorktreeReviewTonePalette,
  resolveWorktreeOutgoingReviewStatus,
} from "../../utils/worktreeReviewStatus";
import { ZenSessionLiveDigest } from "../shared/ZenSessionLiveDigest";
import {
  FlowPipelineMiniDots,
  formatFlowPipelineDotsTooltip,
} from "./FlowPipelineMiniDots";
import { ZenOutgoingPrPopover } from "./ZenOutgoingPrPopover";

interface ZenChillClassicFlowRowProps {
  item: ChillFlowItem;
  isPopoverOpen: boolean;
  isVeryFirstRow: boolean;
  isVeryLastRow: boolean;
  hasTopDivider: boolean;
  hasMultipleProjects: boolean;
  effectiveNowMs: number;
  onToggleReviewPopover: (requestId: string) => void;
  onClosePopover: () => void;
  onPeekSession: (session: EnrichedSession) => void;
  onOpenReviews?: () => void;
}

const STAGE_TONE_STYLE: Record<
  "action" | "ready" | "run" | "warn" | "muted",
  React.CSSProperties
> = {
  action: {
    background: "var(--action-soft)",
    border: "1px solid var(--action-border)",
    color: "var(--action-fg)",
  },
  ready: {
    background: "var(--ready-soft)",
    border: "1px solid var(--ready-border)",
    color: "var(--ready-fg)",
  },
  run: {
    background: "var(--run-soft)",
    border: "1px solid var(--run-border)",
    color: "var(--run-fg)",
  },
  warn: {
    background: "var(--warn-soft)",
    border: "1px solid var(--warn-border)",
    color: "var(--warn-fg)",
  },
  muted: {
    background: "var(--pill-bg)",
    border: "1px solid var(--pill-border)",
    color: "var(--text-secondary)",
  },
};

const ROW_POPOVER_OPEN_STYLE: React.CSSProperties = {
  background: "var(--card-hover-bg)",
};

const ROW_RUNNING_BG_STYLE: React.CSSProperties = {
  background: "linear-gradient(90deg, var(--run-soft) 0%, transparent 42%)",
};

const TOP_DIVIDER_STYLE: React.CSSProperties = {
  borderTop: "1px solid var(--divider)",
};

const ACCENT_TEXT_STYLE: React.CSSProperties = {
  color: "var(--accent)",
};

const STAGE_PROGRESS_COL_STYLE: React.CSSProperties = {
  borderLeft: "1px solid var(--divider)",
};

const GOAL_PREVIEW_STYLE: React.CSSProperties = {
  color: "var(--text-muted)",
};

const FAINT_TEXT_STYLE: React.CSSProperties = {
  color: "var(--text-faint)",
};

const SECONDARY_TEXT_STYLE: React.CSSProperties = {
  color: "var(--text-secondary)",
};

const PRIMARY_TEXT_STYLE: React.CSSProperties = {
  color: "var(--text-primary)",
};

const WARN_TEXT_STYLE: React.CSSProperties = {
  color: "var(--warn-fg)",
};

const LEFT_URGENT_BAR_STYLE: React.CSSProperties = {
  background: "var(--action-fg)",
};

const LEFT_RUNNING_BAR_STYLE: React.CSSProperties = {
  background: "var(--run-fg)",
};

const STATUS_RUNNING_DOT_STYLE: React.CSSProperties = {
  background: "var(--run-fg)",
};

const STATUS_READY_ICON_STYLE: React.CSSProperties = {
  color: "var(--ready-fg)",
};

const STATUS_COMMENT_ICON_STYLE: React.CSSProperties = {
  color: "var(--text-primary)",
  opacity: 0.82,
};

const STATUS_WARN_DOT_STYLE: React.CSSProperties = {
  background: "var(--warn-fg)",
};

const STATUS_ACTION_DOT_STYLE: React.CSSProperties = {
  background: "var(--action-fg)",
};

const STATUS_REVIEW_WAIT_DOT_STYLE: React.CSSProperties = {
  background: "var(--warn-fg)",
  opacity: 0.85,
};

const STATUS_IDLE_DOT_STYLE: React.CSSProperties = {
  background: "var(--text-faint)",
  opacity: 0.6,
};

const ACTION_HINT_CLEANUP_STYLE: React.CSSProperties = {
  background: "var(--ready-soft)",
  color: "var(--ready-fg)",
};

const ACTION_HINT_DEFAULT_STYLE: React.CSSProperties = {
  background: "var(--input-bg)",
  color: "var(--text-secondary)",
};

const REVIEWER_CHANGES_STYLE: React.CSSProperties = {
  background: "var(--action-soft)",
  color: "var(--action-fg)",
};

const REVIEWER_APPROVED_STYLE: React.CSSProperties = {
  background: "var(--ready-soft)",
  border: "1px solid var(--ready-border)",
  color: "var(--ready-fg)",
};

function reviewerPriority(r: ChillOutgoingReviewerChip): number {
  if (r.status === "changes_requested") return 0;
  if (r.status === "requested") return 1;
  if (r.status === "commented") return 2;
  if (r.status === "approved") return 3;
  return 4;
}

/**
 * Memoized single persistent 1-line Flow row for Default Quiet Lounge (`ZenChillClassicFlows`).
 * - Clicking row always opens `Alt+W` Flow Workspace (`returnToZenInbox: true`).
 * - Strictly 1-line across ALL states (idle, review, and running); active AI rows stream
 *   inline `<ZenSessionLiveDigest />` next to `worktreeName` + 2px GPU `scaleX` bottom hairline.
 * - Fixed-anchor right stage progress rail (`w-[154px]` dots + stage pill) & fixed elapsed slot
 *   (`w-[40px]`) keep vertical scan alignment pixel-locked across every Flow card.
 * - Inline `@reviewer` chips toggle `ZenOutgoingPrPopover` for 1-click Re-req / AI fix.
 * - Zero-Blur, `F-INV-14` Luxury Minimal (single status indicator, no monster avatars).
 */
export const ZenChillClassicFlowRow = React.memo(
  function ZenChillClassicFlowRow({
    item,
    isPopoverOpen,
    isVeryFirstRow,
    isVeryLastRow,
    hasTopDivider,
    hasMultipleProjects,
    effectiveNowMs,
    onToggleReviewPopover,
    onClosePopover,
    onPeekSession,
    onOpenReviews,
  }: ZenChillClassicFlowRowProps) {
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

    const handleTogglePopover = useCallback(
      (e: React.MouseEvent | React.KeyboardEvent) => {
        e.stopPropagation();
        if (requestId) {
          onToggleReviewPopover(requestId);
        }
      },
      [requestId, onToggleReviewPopover]
    );

    const sortedReviewers = useMemo(() => {
      if (!outgoing || outgoing.reviewers.length === 0) return [];
      if (outgoing.reviewers.length === 1) return outgoing.reviewers;
      return [...outgoing.reviewers].sort(
        (a, b) => reviewerPriority(a) - reviewerPriority(b)
      );
    }, [outgoing]);

    const visibleReviewers = sortedReviewers.slice(0, 2);
    const extraReviewerCount = Math.max(0, sortedReviewers.length - 2);

    const reviewStatus = outgoing
      ? resolveWorktreeOutgoingReviewStatus(outgoing.review)
      : null;
    const reviewPalette = reviewStatus
      ? getWorktreeReviewTonePalette(reviewStatus.tone)
      : null;

    // Live working progress (computed only when runningSession exists)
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
    const elapsedText = running && progressVis
      ? explicitProgress !== null
        ? `${progressVis.percent}%`
        : formatElapsed(liveElapsedMs)
      : showAgeDays
      ? formatCodeReviewAgeLabel(stage5StartedMs, effectiveNowMs)
      : item.displayActivityMs > 0
      ? formatCompactElapsed(effectiveNowMs - item.displayActivityMs)
      : "";

    const hasLeftUrgentBar =
      item.actionKind === "changes_requested" ||
      item.actionKind === "waiting_for_answer" ||
      item.actionKind === "awaiting_approval";

    const stagePillStyle =
      STAGE_TONE_STYLE[item.chipSummary.tone] ?? STAGE_TONE_STYLE.muted;

    const pipelineTooltip = useMemo(
      () => formatFlowPipelineDotsTooltip(item.pipelineDots),
      [item.pipelineDots]
    );

    const showActionHint = Boolean(
      !running &&
        (!outgoing || visibleReviewers.length === 0) &&
        item.actionHint &&
        (item.actionKind === "cleanup_ready" ||
          item.actionKind === "needs_reviewer")
    );

    const hasContextCluster = Boolean(
      (outgoing && visibleReviewers.length > 0) || showActionHint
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
        className="relative"
        style={hasTopDivider ? TOP_DIVIDER_STYLE : undefined}
      >
        <div
          role="button"
          tabIndex={0}
          data-open={isPopoverOpen ? "true" : undefined}
          onClick={handleOpenFlow}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              handleOpenFlow();
            }
          }}
          title={tooltip}
          className={`relative overflow-hidden isolate group w-full text-left px-4 py-2 cursor-pointer outline-none zen-chill-row ${
            isVeryFirstRow ? "rounded-t-2xl" : ""
          } ${isVeryLastRow ? "rounded-b-2xl" : ""}`}
          style={
            isPopoverOpen
              ? ROW_POPOVER_OPEN_STYLE
              : running
              ? ROW_RUNNING_BG_STYLE
              : undefined
          }
        >
          {hasLeftUrgentBar ? (
            <span
              aria-hidden="true"
              className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-full"
              style={LEFT_URGENT_BAR_STYLE}
            />
          ) : running ? (
            <span
              aria-hidden="true"
              className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-full"
              style={LEFT_RUNNING_BAR_STYLE}
            />
          ) : null}

          {/* Strict 1-Line: Single Status Dot + Identity (+ Inline LiveDigest/Goal) + Context | Fixed Stage Rail + Fixed Elapsed */}
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <span className="w-3 flex items-center justify-center shrink-0">
                {running ? (
                  <span
                    className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse"
                    style={STATUS_RUNNING_DOT_STYLE}
                  />
                ) : item.actionKind === "approved" ||
                  item.actionKind === "cleanup_ready" ? (
                  <Check
                    className="w-3 h-3"
                    strokeWidth={2.5}
                    style={STATUS_READY_ICON_STYLE}
                    aria-hidden="true"
                  />
                ) : item.actionKind === "commented" ? (
                  <MessageSquare
                    className="w-2.5 h-2.5"
                    strokeWidth={2.2}
                    style={STATUS_COMMENT_ICON_STYLE}
                    aria-hidden="true"
                  />
                ) : item.urgencyGroup === "action" ? (
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={
                      item.actionKind === "interrupted"
                        ? STATUS_WARN_DOT_STYLE
                        : STATUS_ACTION_DOT_STYLE
                    }
                  />
                ) : item.actionKind === "review_waiting" ? (
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={STATUS_REVIEW_WAIT_DOT_STYLE}
                  />
                ) : (
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={STATUS_IDLE_DOT_STYLE}
                  />
                )}
              </span>

              <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
                {item.prNumber != null && (
                  <span
                    className="font-mono-code text-[11.5px] font-semibold shrink-0"
                    style={
                      reviewPalette
                        ? { color: reviewPalette.fg }
                        : ACCENT_TEXT_STYLE
                    }
                  >
                    #{item.prNumber}
                  </span>
                )}

                <span className="flex items-center gap-1.5 min-w-0 overflow-hidden">
                  <span
                    className={`text-[13px] font-semibold truncate zen-chill-pr-title ${
                      running || item.goalPreview
                        ? "shrink-0 max-w-[60%]"
                        : "min-w-0"
                    }`}
                  >
                    {item.worktreeName}
                  </span>

                  {running ? (
                    <ZenSessionLiveDigest
                      address={running.address}
                      bucket="running"
                      initialDigest={running.liveDigest}
                      initialStage={running.liveDigestStage}
                      fallbackPreviewLines={running.previewLines}
                      statusMsg={running.terminal.status?.msg}
                      fallbackText={item.workingFallbackText ?? "Working..."}
                      className="min-w-0 text-[11.5px] font-normal"
                      textClassName="text-[var(--text-muted)]"
                    />
                  ) : item.goalPreview ? (
                    <span
                      className="min-w-0 truncate text-[11.5px] font-normal"
                      style={GOAL_PREVIEW_STYLE}
                    >
                      {item.goalPreview}
                    </span>
                  ) : null}
                </span>

                {hasMultipleProjects && !running && (
                  <span
                    className="hidden sm:inline text-[10.5px] font-mono-code shrink-0"
                    style={FAINT_TEXT_STYLE}
                  >
                    {item.projectName}
                  </span>
                )}
              </div>

              {hasContextCluster && (
                <div className="flex items-center gap-1.5 shrink-0">
                  {outgoing && visibleReviewers.length > 0 ? (
                    <button
                      type="button"
                      onClick={handleTogglePopover}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleTogglePopover(e);
                        }
                      }}
                      title="클릭하여 리뷰 상세 · 재요청 · AI 코멘트 반영"
                      className="inline-flex items-center gap-1.5 cursor-pointer rounded-full px-1 py-0.5 -my-0.5 hover:bg-black/5 transition-colors"
                    >
                      {visibleReviewers.map((r) => {
                        if (r.status === "changes_requested") {
                          return (
                            <span
                              key={r.reviewerId}
                              title={r.tooltip}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold"
                              style={REVIEWER_CHANGES_STYLE}
                            >
                              <span className="font-mono-code max-w-[76px] truncate">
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
                              style={REVIEWER_APPROVED_STYLE}
                            >
                              <span className="font-mono-code max-w-[76px] truncate">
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
                                className="font-mono-code max-w-[76px] truncate"
                                style={SECONDARY_TEXT_STYLE}
                              >
                                @{r.reviewerId}
                              </span>
                              <span
                                className="inline-flex items-center gap-0.5 text-[11px] font-medium shrink-0"
                                style={PRIMARY_TEXT_STYLE}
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
                                className="font-mono-code max-w-[76px] truncate"
                                style={SECONDARY_TEXT_STYLE}
                              >
                                @{r.reviewerId}
                              </span>
                              <span
                                className="text-[11px] font-medium shrink-0"
                                style={WARN_TEXT_STYLE}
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
                              className="font-mono-code max-w-[76px] truncate"
                              style={GOAL_PREVIEW_STYLE}
                            >
                              @{r.reviewerId}
                            </span>
                            <span
                              className="text-[11px] shrink-0"
                              style={FAINT_TEXT_STYLE}
                            >
                              {r.koLabel}
                            </span>
                          </span>
                        );
                      })}
                      {extraReviewerCount > 0 && (
                        <span
                          className="text-[10.5px] font-mono-code"
                          style={FAINT_TEXT_STYLE}
                        >
                          +{extraReviewerCount}
                        </span>
                      )}
                    </button>
                  ) : showActionHint ? (
                    <span
                      className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold shrink-0"
                      style={
                        item.actionKind === "cleanup_ready"
                          ? ACTION_HINT_CLEANUP_STYLE
                          : ACTION_HINT_DEFAULT_STYLE
                      }
                    >
                      {item.actionHint}
                    </span>
                  ) : null}
                </div>
              )}
            </div>

            {/* Fixed Right Rail: Stage Progress (w-[154px]) + Elapsed (w-[40px]) */}
            <div className="flex items-center gap-2 shrink-0">
              <div
                data-flow-stage-col="true"
                className="w-[154px] pl-2.5 shrink-0 flex items-center gap-1.5"
                style={STAGE_PROGRESS_COL_STYLE}
                title={pipelineTooltip}
              >
                <span className="w-[50px] shrink-0 flex items-center">
                  <FlowPipelineMiniDots
                    dots={item.pipelineDots}
                    surface="classic"
                  />
                </span>
                <span className="flex-1 min-w-0 flex items-center">
                  <span
                    className="inline-flex items-center gap-1 max-w-full px-1.5 py-0.2 rounded-full text-[10px] font-bold whitespace-nowrap"
                    style={stagePillStyle}
                  >
                    {running && (
                      <span
                        className="jjdr-run-spinner jjdr-run-spinner-xs shrink-0"
                        aria-hidden="true"
                      />
                    )}
                    {isAutopilotActive && (
                      <Zap
                        className="w-2.5 h-2.5 shrink-0"
                        aria-hidden="true"
                      />
                    )}
                    <span className="truncate">{item.chipSummary.shortLabel}</span>
                  </span>
                </span>
              </div>

              <div className="relative w-[40px] shrink-0 flex items-center justify-end">
                <span
                  className={`font-mono-code text-[11px] tabular-nums text-right ${
                    item.prUrl
                      ? "transition-opacity group-hover:opacity-0 group-focus-within:opacity-0"
                      : ""
                  }`}
                  style={
                    running && progressVis
                      ? { color: progressVis.color }
                      : FAINT_TEXT_STYLE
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
                    className="absolute right-0 top-1/2 -translate-y-1/2 p-1 rounded-full cursor-pointer opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto transition-opacity hover:bg-black/10"
                    style={SECONDARY_TEXT_STYLE}
                  >
                    <ExternalLink className="w-3 h-3" />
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
                  opacity: 0.68,
                  transition: "transform 600ms ease, background-color 600ms ease",
                }}
              />
            </div>
          )}
        </div>

        {isPopoverOpen && outgoing && (
          <ZenOutgoingPrPopover
            item={outgoing}
            effectiveNowMs={effectiveNowMs}
            direction="down"
            align="right"
            onClose={onClosePopover}
            onPeekSession={onPeekSession}
            onOpenFlow={handleOpenFlow}
            onOpenReviews={onOpenReviews}
          />
        )}
      </div>
    );
  }
);
