import React, { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Compass,
  ExternalLink,
  MessageSquare,
  MessageSquareText,
  RefreshCw,
  Terminal,
  X,
} from "lucide-react";
import type { EnrichedSession, ReviewModelTier } from "../../types/domain";
import type { ChillOutgoingSummaryItem } from "../../utils/zenChillOverview";
import { getChillReviewerChipStyle } from "../../utils/zenChillOutgoing";
import { useForceRerequestOffers } from "../../hooks/useForceRerequestOffers";
import {
  formatAssignmentElapsedTooltip,
  formatReviewRequestOutcomeToast,
  REVIEW_MODEL_TIER_META,
} from "../../utils/teamReviews";
import {
  listAuthoredTeamReviews,
  openExternalUrl,
  rerequestAuthoredTeamReview,
} from "../../services/tauriBridge";
import { rerequestAuthoredTeamReviews } from "../../services/tauriTeamBridge";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { formatCompactElapsed } from "../../utils/format";
import { buildReviewFixQuickDispatchTargetFromPr } from "../../utils/prWorktreeActions";
import type { RunningPrWorktreeMatch } from "../../utils/prWorkingStatus";
import { PrWorkingSpinnerBadge } from "../shared/PrWorkingSpinnerBadge";

export interface PopoverAnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface ZenOutgoingPrPopoverProps {
  item: ChillOutgoingSummaryItem;
  effectiveNowMs: number;
  direction?: "down" | "up";
  align?: "left" | "right";
  anchorRect?: PopoverAnchorRect | null;
  onClose: () => void;
  onPeekSession: (session: EnrichedSession) => void;
  onOpenFlow?: () => void;
  onOpenReviews?: () => void;
}

/**
 * Shared Zero-Blur micro-popover for Outgoing PR review requests inside Time to Chill
 * (reused by both Classic Quiet Lounge rows and Scenic strip pills).
 */
export const ZenOutgoingPrPopover = React.memo(function ZenOutgoingPrPopover({
  item,
  effectiveNowMs,
  direction = "down",
  align = "left",
  anchorRect = null,
  onClose,
  onPeekSession,
  onOpenFlow,
  onOpenReviews,
}: ZenOutgoingPrPopoverProps) {
  const setAuthoredReviews = useAppStore((s) => s.setAuthoredReviews);
  const showToast = useUiStore((s) => s.showToast);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const {
    offers: forceOffers,
    markOffers: markForceOffers,
    clearOffers: clearForceOffers,
  } = useForceRerequestOffers();

  const activityElapsed =
    item.displayActivityMs > 0
      ? formatCompactElapsed(effectiveNowMs - item.displayActivityMs)
      : "";

  const handleRerequest = useCallback(
    async (reviewerId: string, force = false) => {
      const key = `${item.review.request.request_id}:${reviewerId}`;
      setBusyKey(key);
      try {
        const res = await rerequestAuthoredTeamReview(
          item.review.request.repo_url,
          item.prNumber,
          reviewerId,
          null,
          force
        );
        if (res.reviewers_sent.length > 0) {
          clearForceOffers([
            ...res.reviewers_sent.map((r) => r.toLowerCase()),
            "__all__",
          ]);
          useUiStore
            .getState()
            .undismissAuthoredReviewByPr(
              item.review.request.repo_url,
              item.prNumber
            );
          const refreshed = await listAuthoredTeamReviews();
          setAuthoredReviews(refreshed);
        }
        if (!force && res.skipped_reviewers.length > 0) {
          markForceOffers(res.skipped_reviewers.map((r) => r.toLowerCase()));
        }
        const toast = formatReviewRequestOutcomeToast(
          item.prNumber,
          res.reviewers_sent,
          res.skipped_reviewers,
          {
            headShaShort: res.head_sha_short,
            isRerequest: true,
            failedIds: res.failed_reviewers,
            warning: res.warning,
            canForceHint: !force && res.skipped_reviewers.length > 0,
          }
        );
        showToast(toast.message, toast.tone, toast.durationMs);
      } catch (err) {
        showToast(`재요청 실패: ${String(err)}`, "error", 3000);
      } finally {
        setBusyKey(null);
      }
    },
    [clearForceOffers, item, markForceOffers, setAuthoredReviews, showToast]
  );

  const handleRerequestAll = useCallback(
    async (force = false) => {
      if (item.reviewers.length === 0) return;
      const key = `${item.review.request.request_id}:__all__`;
      setBusyKey(key);
      try {
        const reviewerIds = item.reviewers.map((r) => r.reviewerId);
        const tiers: Record<string, ReviewModelTier> = {};
        for (const r of item.reviewers) {
          if (r.requestedTier) tiers[r.reviewerId] = r.requestedTier;
        }
        const res = await rerequestAuthoredTeamReviews(
          item.review.request.repo_url,
          item.prNumber,
          reviewerIds,
          Object.keys(tiers).length > 0 ? tiers : null,
          force
        );
        if (res.reviewers_sent.length > 0) {
          clearForceOffers([
            ...res.reviewers_sent.map((r) => r.toLowerCase()),
            "__all__",
          ]);
          useUiStore
            .getState()
            .undismissAuthoredReviewByPr(
              item.review.request.repo_url,
              item.prNumber
            );
          const refreshed = await listAuthoredTeamReviews();
          setAuthoredReviews(refreshed);
        }
        if (!force && res.skipped_reviewers.length > 0) {
          markForceOffers([
            ...res.skipped_reviewers.map((r) => r.toLowerCase()),
            "__all__",
          ]);
        }
        const toast = formatReviewRequestOutcomeToast(
          item.prNumber,
          res.reviewers_sent,
          res.skipped_reviewers,
          {
            headShaShort: res.head_sha_short,
            isRerequest: true,
            failedIds: res.failed_reviewers,
            warning: res.warning,
            canForceHint: !force && res.skipped_reviewers.length > 0,
          }
        );
        showToast(toast.message, toast.tone, toast.durationMs);
      } catch (err) {
        showToast(`전원 재요청 실패: ${String(err)}`, "error", 3000);
      } finally {
        setBusyKey(null);
      }
    },
    [clearForceOffers, item, markForceOffers, setAuthoredReviews, showToast]
  );

  const handleRequestCommentFix = useCallback(() => {
    const app = useAppStore.getState();
    const { target } = buildReviewFixQuickDispatchTargetFromPr(
      item.review,
      app.projects,
      app.computed.matrixLanes,
      app.computed.allSessions,
      app.settings.team?.comment_fix_prompt_template
    );
    useUiStore.getState().openQuickDispatch(target);
    onClose();
  }, [item, onClose]);

  const handlePeekWorking = useCallback(
    (match: RunningPrWorktreeMatch) => {
      if (onOpenFlow) {
        onOpenFlow();
        onClose();
        return;
      }
      onPeekSession(match.session);
      onClose();
    },
    [onOpenFlow, onPeekSession, onClose]
  );

  const handleOpenFlowClick = useCallback(() => {
    onOpenFlow?.();
    onClose();
  }, [onOpenFlow, onClose]);

  const portalStyle: React.CSSProperties | undefined = (() => {
    if (!anchorRect || typeof window === "undefined") return undefined;
    const width = Math.min(330, Math.max(240, window.innerWidth - 24));
    const rawLeft = align === "right" ? anchorRect.right - width : anchorRect.left;
    const clampedLeft = Math.max(12, Math.min(rawLeft, window.innerWidth - width - 12));
    const openUp =
      direction === "up" || anchorRect.bottom + 260 > window.innerHeight;
    if (openUp) {
      const bottomOffset = Math.max(
        12,
        Math.min(window.innerHeight - anchorRect.top + 6, window.innerHeight - 120)
      );
      return {
        position: "fixed",
        left: clampedLeft,
        bottom: bottomOffset,
        width,
        zIndex: 70,
        background: "var(--modal-bg)",
        border: "1px solid var(--modal-border)",
      };
    }
    const topOffset = Math.max(
      12,
      Math.min(anchorRect.bottom + 6, window.innerHeight - 180)
    );
    return {
      position: "fixed",
      left: clampedLeft,
      top: topOffset,
      width,
      zIndex: 70,
      background: "var(--modal-bg)",
      border: "1px solid var(--modal-border)",
    };
  })();

  const popoverNode = (
    <div
      data-jjdr-outgoing-popover="true"
      onClick={(e) => e.stopPropagation()}
      className={
        portalStyle
          ? "jjdr-modal rounded-2xl p-3 space-y-2.5 text-left"
          : `jjdr-modal absolute z-40 w-[330px] max-w-[calc(100vw-3rem)] rounded-2xl p-3 space-y-2.5 text-left ${
              align === "right" ? "right-0" : "left-3"
            } ${direction === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5"}`
      }
      style={
        portalStyle ?? {
          background: "var(--modal-bg)",
          border: "1px solid var(--modal-border)",
        }
      }
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap text-[10.5px] font-mono-code">
            <span
              className="font-extrabold"
              style={{ color: "var(--accent)" }}
            >
              PR #{item.prNumber}
            </span>
            {item.workingInfo && (
              <PrWorkingSpinnerBadge
                match={item.workingInfo}
                variant="compact"
                label="수정 중"
                onOpenTerminal={handlePeekWorking}
              />
            )}
            <span style={{ color: "var(--text-muted)" }}>{item.repoShort}</span>
            {activityElapsed && (
              <span style={{ color: "var(--text-faint)" }}>· {activityElapsed}</span>
            )}
          </div>
          <div
            className="text-xs font-bold mt-0.5 truncate"
            style={{ color: "var(--text-primary)" }}
            title={item.prTitle}
          >
            {item.prTitle}
          </div>
          <div
            className="text-[10px] font-mono-code truncate"
            style={{ color: "var(--text-faint)" }}
          >
            {item.review.request.head_branch} → {item.review.request.base_branch}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-full cursor-pointer hover:bg-black/10"
          style={{ color: "var(--text-muted)" }}
          aria-label="Close popover"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="space-y-1.5">
        {item.reviewers.map((r) => {
          const badgeStyle = getChillReviewerChipStyle(r.status, "popover");
          const tierMeta = r.requestedTier
            ? REVIEW_MODEL_TIER_META[r.requestedTier]
            : null;
          const isBusy =
            busyKey === `${item.review.request.request_id}:${r.reviewerId}`;
          return (
            <div
              key={r.reviewerId}
              className="flex items-center justify-between gap-2 px-2 py-1 rounded-xl text-[11px]"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--divider)",
              }}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className="font-mono-code font-bold truncate"
                  style={{ color: "var(--text-primary)" }}
                >
                  @{r.reviewerId}
                </span>
                {tierMeta && (
                  <span
                    className="px-1.5 py-0.2 rounded-full text-[9.5px] font-bold"
                    style={{
                      background: tierMeta.bg,
                      color: tierMeta.fg,
                    }}
                  >
                    {tierMeta.label}
                  </span>
                )}
                <span
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-semibold"
                  style={{
                    background: badgeStyle.bg,
                    border: `1px solid ${badgeStyle.border}`,
                    color: badgeStyle.fg,
                  }}
                >
                  {badgeStyle.icon === "check" && (
                    <Check
                      className="w-2.5 h-2.5 shrink-0"
                      strokeWidth={2.6}
                      aria-hidden="true"
                    />
                  )}
                  {badgeStyle.icon === "comment" && (
                    <MessageSquare
                      className="w-2.5 h-2.5 shrink-0 opacity-85"
                      strokeWidth={2.2}
                      aria-hidden="true"
                    />
                  )}
                  <span>{r.koLabel}</span>
                </span>
                {r.displayMs > 0 && (() => {
                  const fallbackMs =
                    item.review.request.updated_ms ??
                    item.review.request.created_ms;
                  const timeTitle = formatAssignmentElapsedTooltip(
                    {
                      status: r.status,
                      updated_ms: r.updatedMs,
                      requested_at_ms: r.requestedAtMs,
                    },
                    effectiveNowMs,
                    fallbackMs
                  );
                  return (
                    <span
                      className="text-[10px] font-mono-code shrink-0"
                      style={{ color: "var(--text-faint)" }}
                      title={timeTitle || r.tooltip}
                    >
                      {formatCompactElapsed(effectiveNowMs - r.displayMs)}
                    </span>
                  );
                })()}
              </div>
              {r.canRerequest && (() => {
                const isForceOffered = Boolean(forceOffers[r.reviewerId.toLowerCase()]);
                return (
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleRerequest(r.reviewerId, isForceOffered)}
                    title={
                      isForceOffered
                        ? `@${r.reviewerId}에게 동일 커밋 강제 재요청`
                        : `@${r.reviewerId}에게 현재 등급 그대로 리뷰 재요청`
                    }
                    className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                    style={
                      isForceOffered
                        ? {
                            background: "var(--warn-soft)",
                            borderColor: "var(--warn-border)",
                            color: "var(--warn-fg)",
                          }
                        : { color: "var(--accent)" }
                    }
                  >
                    <RefreshCw
                      className={`w-2.5 h-2.5 ${isBusy ? "animate-spin" : ""}`}
                    />
                    <span>{isForceOffered ? "강제 재요청" : "Re-req"}</span>
                  </button>
                );
              })()}
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-end gap-1.5 pt-0.5 flex-wrap">
        {item.hasActionableComment && (
          <button
            type="button"
            onClick={handleRequestCommentFix}
            className="jjdr-primary-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-bold cursor-pointer"
          >
            <MessageSquareText className="w-3 h-3" />
            <span>AI 코멘트 반영</span>
          </button>
        )}
        {item.reviewers.length > 1 && (() => {
          const hasForceAll = Boolean(forceOffers["__all__"]);
          return (
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void handleRerequestAll(hasForceAll)}
              title={
                hasForceAll
                  ? "동일 커밋 완료 리뷰어도 포함해 강제로 일괄 재요청"
                  : "이 PR의 모든 리뷰어에게 현재 등급 그대로 일괄 재요청"
              }
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-40"
              style={
                hasForceAll
                  ? {
                      background: "var(--warn-soft)",
                      borderColor: "var(--warn-border)",
                      color: "var(--warn-fg)",
                    }
                  : { color: "var(--accent)" }
              }
            >
              <RefreshCw
                className={`w-3 h-3 ${
                  busyKey === `${item.review.request.request_id}:__all__`
                    ? "animate-spin"
                    : ""
                }`}
              />
              <span>{hasForceAll ? "강제 전원 재요청" : "전원 재요청"}</span>
            </button>
          );
        })()}
        {onOpenFlow ? (
          <button
            type="button"
            onClick={handleOpenFlowClick}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer"
            style={{ color: "var(--accent)" }}
          >
            <Compass className="w-3 h-3" />
            <span>Flow 열기</span>
          </button>
        ) : (
          item.linkedWorkingSession && (
            <button
              type="button"
              onClick={() => {
                onPeekSession(item.linkedWorkingSession!);
                onClose();
              }}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer"
              style={{ color: "var(--run-fg)" }}
            >
              <Terminal className="w-3 h-3" />
              <span>터미널 Peek</span>
            </button>
          )
        )}
        {item.prUrl && (
          <button
            type="button"
            onClick={() => void openExternalUrl(item.prUrl)}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer"
            style={{ color: "var(--text-primary)" }}
          >
            <ExternalLink className="w-3 h-3" />
            <span>GitHub 열기</span>
          </button>
        )}
        {onOpenReviews && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenReviews();
            }}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer"
            style={{ color: "var(--accent)" }}
          >
            <span>Reviews 상세</span>
          </button>
        )}
      </div>
    </div>
  );

  if (portalStyle && typeof document !== "undefined") {
    return createPortal(popoverNode, document.body);
  }
  return popoverNode;
});
