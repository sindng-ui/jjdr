import React, { useCallback, useMemo } from "react";
import { Check, ExternalLink, MessageSquare, Terminal } from "lucide-react";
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
import { FlowPipelineMiniDots } from "./FlowPipelineMiniDots";
import { ZenOutgoingPrPopover } from "./ZenOutgoingPrPopover";

interface ZenChillClassicFlowRowProps {
  item: ChillFlowItem;
  isPopoverOpen: boolean;
  isVeryFirstRow: boolean;
  isVeryLastRow: boolean;
  hasTopDivider: boolean;
  isQuietWaiting: boolean;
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

function reviewerPriority(r: ChillOutgoingReviewerChip): number {
  if (r.status === "changes_requested") return 0;
  if (r.status === "requested") return 1;
  if (r.status === "commented") return 2;
  if (r.status === "approved") return 3;
  return 4;
}

/**
 * Memoized single persistent Flow row for Default Quiet Lounge (`ZenChillClassicFlows`).
 * - Clicking row always opens `Alt+W` Flow Workspace (`returnToZenInbox: true`).
 * - Idle/review rows remain compact 1-line; only active AI working rows expand to 2-line
 *   `LiveDigestLine` + 2px GPU `scaleX` progress hairline.
 * - Inline `@reviewer` chips toggle `ZenOutgoingPrPopover` for 1-click Re-req / AI fix.
 * - Zero-Blur, `F-INV-14` Luxury Minimal (no monster avatars or circular spinners).
 */
export const ZenChillClassicFlowRow = React.memo(
  function ZenChillClassicFlowRow({
    item,
    isPopoverOpen,
    isVeryFirstRow,
    isVeryLastRow,
    hasTopDivider,
    isQuietWaiting,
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
        className="relative"
        style={{
          borderTop: hasTopDivider ? "1px solid var(--divider)" : undefined,
        }}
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
          className={`relative overflow-hidden isolate group w-full text-left px-4 py-2.5 cursor-pointer outline-none zen-chill-row ${
            isQuietWaiting ? "zen-chill-row-waiting" : ""
          } ${isVeryFirstRow ? "rounded-t-2xl" : ""} ${
            isVeryLastRow ? "rounded-b-2xl" : ""
          }`}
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
              className="absolute left-0 top-2 bottom-2 w-[2.5px] rounded-full"
              style={{ background: "var(--action-fg)" }}
            />
          ) : running ? (
            <span
              aria-hidden="true"
              className="absolute left-0 top-2 bottom-2 w-[2.5px] rounded-full"
              style={{ background: "var(--run-fg)" }}
            />
          ) : null}

          {/* Line 1: Identity + Stage + Mini Dots + Contextual Review / Action + Elapsed */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <span className="w-3 flex items-center justify-center shrink-0">
                {running ? (
                  <span
                    className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse"
                    style={{ background: "var(--run-fg)" }}
                  />
                ) : item.actionKind === "approved" ||
                  item.actionKind === "cleanup_ready" ? (
                  <Check
                    className="w-3 h-3"
                    strokeWidth={2.5}
                    style={{ color: "var(--ready-fg)" }}
                    aria-hidden="true"
                  />
                ) : item.actionKind === "commented" ? (
                  <MessageSquare
                    className="w-2.5 h-2.5"
                    strokeWidth={2.2}
                    style={{ color: "var(--text-primary)", opacity: 0.82 }}
                    aria-hidden="true"
                  />
                ) : item.urgencyGroup === "action" ? (
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{
                      background:
                        item.actionKind === "interrupted"
                          ? "var(--warn-fg)"
                          : "var(--action-fg)",
                    }}
                  />
                ) : item.actionKind === "review_waiting" ? (
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ background: "var(--warn-fg)", opacity: 0.85 }}
                  />
                ) : (
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ background: "var(--text-faint)", opacity: 0.6 }}
                  />
                )}
              </span>

              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: item.projectColor }}
                title={item.projectName}
              />

              {item.prNumber != null && (
                <span
                  className="font-mono-code text-[11.5px] font-semibold shrink-0"
                  style={{
                    color: reviewPalette ? reviewPalette.fg : "var(--accent)",
                  }}
                >
                  #{item.prNumber}
                </span>
              )}

              <span className="flex items-center gap-1.5 min-w-0 overflow-hidden">
                <span
                  className={`text-[13px] font-semibold truncate zen-chill-pr-title ${
                    item.goalPreview ? "shrink-0 max-w-[65%]" : "min-w-0"
                  }`}
                >
                  {item.worktreeName}
                </span>

                {item.goalPreview && (
                  <span
                    className="min-w-0 truncate text-[11.5px] font-normal"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {item.goalPreview}
                  </span>
                )}
              </span>

              <span
                className="inline-flex items-center gap-1 shrink-0 px-1.5 py-0.2 rounded-full text-[10px] font-bold whitespace-nowrap"
                style={stagePillStyle}
              >
                {running && (
                  <span
                    className="jjdr-run-spinner jjdr-run-spinner-xs"
                    aria-hidden="true"
                  />
                )}
                <span>{item.chipSummary.label}</span>
              </span>

              <FlowPipelineMiniDots
                dots={item.pipelineDots}
                surface="classic"
                className="hidden sm:inline-flex"
              />

              {hasMultipleProjects && !running && (
                <span
                  className="hidden md:inline text-[10.5px] font-mono-code shrink-0"
                  style={{ color: "var(--text-faint)" }}
                >
                  {item.projectName}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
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
                          style={{
                            background: "var(--action-soft)",
                            color: "var(--action-fg)",
                          }}
                        >
                          <span className="font-mono-code max-w-[96px] truncate">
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
                          <span className="font-mono-code max-w-[96px] truncate">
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
                            className="font-mono-code max-w-[96px] truncate"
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
                            className="font-mono-code max-w-[96px] truncate"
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
                          className="font-mono-code max-w-[96px] truncate"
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
                </button>
              ) : (
                item.actionHint && (
                  <span
                    className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold shrink-0"
                    style={
                      item.actionKind === "cleanup_ready"
                        ? {
                            background: "var(--ready-soft)",
                            color: "var(--ready-fg)",
                          }
                        : item.actionKind === "interrupted"
                        ? {
                            background: "var(--warn-soft)",
                            color: "var(--warn-fg)",
                          }
                        : {
                            background: "var(--input-bg)",
                            color: "var(--text-secondary)",
                          }
                    }
                  >
                    {item.actionHint}
                  </span>
                )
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
                  className="p-1 rounded-full cursor-pointer opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity hover:bg-black/10"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}

              {elapsedText && (
                <span
                  className="font-mono-code text-[11px] tabular-nums shrink-0"
                  style={{
                    color:
                      running && progressVis
                        ? progressVis.color
                        : "var(--text-faint)",
                  }}
                >
                  {elapsedText}
                </span>
              )}
            </div>
          </div>

          {/* Line 2 (AI Working ONLY): Project · Agent · LiveDigestLine */}
          {running && (
            <div
              className="flex items-center justify-between gap-2 pl-[20px] mt-0.5 text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              <span className="inline-flex items-center gap-1 min-w-0 flex-1 overflow-hidden">
                <span className="shrink-0">
                  {item.projectName} · {running.agentLabel} ·
                </span>
                <ZenSessionLiveDigest
                  address={running.address}
                  bucket="running"
                  initialDigest={running.liveDigest}
                  initialStage={running.liveDigestStage}
                  fallbackPreviewLines={running.previewLines}
                  statusMsg={running.terminal.status?.msg}
                  fallbackText={item.workingFallbackText ?? "Working..."}
                  className="min-w-0 flex-1"
                />
              </span>
              <Terminal
                className="w-3 h-3 shrink-0 opacity-65"
                aria-hidden="true"
              />
            </div>
          )}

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
