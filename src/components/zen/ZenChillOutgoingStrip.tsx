import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ExternalLink,
  GitPullRequest,
  MessageSquareText,
  Plus,
  RefreshCw,
  Terminal,
  X,
} from "lucide-react";
import type { EnrichedSession, ReviewModelTier } from "../../types/domain";
import type {
  ChillOutgoingSummary,
  ChillOutgoingSummaryItem,
} from "../../utils/zenChillOverview";
import { REVIEW_MODEL_TIER_META } from "../../utils/teamReviews";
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
 * Ultra-calm single-strip summary of Outgoing PR auto-review requests inside Time to Chill.
 * Displays core info (#PR + @reviewer status) with a Zero-Blur micro-popover for quick actions
 * without leaving Time to Chill.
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
  const setAuthoredReviews = useAppStore((s) => s.setAuthoredReviews);
  const showToast = useUiStore((s) => s.showToast);

  const [openRequestId, setOpenRequestId] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const effectiveNowMs = nowMs ?? Date.now();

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

  const handleRerequest = useCallback(
    async (item: ChillOutgoingSummaryItem, reviewerId: string) => {
      const key = `${item.review.request.request_id}:${reviewerId}`;
      setBusyKey(key);
      try {
        await rerequestAuthoredTeamReview(
          item.review.request.repo_url,
          item.prNumber,
          reviewerId,
          null
        );
        useUiStore
          .getState()
          .undismissAuthoredReviewByPr(
            item.review.request.repo_url,
            item.prNumber
          );
        const refreshed = await listAuthoredTeamReviews();
        setAuthoredReviews(refreshed);
        showToast(
          `PR #${item.prNumber} · @${reviewerId} 리뷰 재요청 완료`,
          "success",
          2000
        );
      } catch (err) {
        showToast(`재요청 실패: ${String(err)}`, "error", 3000);
      } finally {
        setBusyKey(null);
      }
    },
    [setAuthoredReviews, showToast]
  );

  const handleRerequestAll = useCallback(
    async (item: ChillOutgoingSummaryItem) => {
      if (item.reviewers.length === 0) return;
      const key = `${item.review.request.request_id}:__all__`;
      setBusyKey(key);
      try {
        const reviewerIds = item.reviewers.map((r) => r.reviewerId);
        const tiers: Record<string, ReviewModelTier> = {};
        for (const r of item.reviewers) {
          if (r.requestedTier) tiers[r.reviewerId] = r.requestedTier;
        }
        await rerequestAuthoredTeamReviews(
          item.review.request.repo_url,
          item.prNumber,
          reviewerIds,
          Object.keys(tiers).length > 0 ? tiers : null
        );
        useUiStore
          .getState()
          .undismissAuthoredReviewByPr(
            item.review.request.repo_url,
            item.prNumber
          );
        const refreshed = await listAuthoredTeamReviews();
        setAuthoredReviews(refreshed);
        showToast(
          `PR #${item.prNumber} · ${reviewerIds.map((id) => `@${id}`).join(", ")} 전원 재요청 완료`,
          "success",
          2200
        );
      } catch (err) {
        showToast(`전원 재요청 실패: ${String(err)}`, "error", 3000);
      } finally {
        setBusyKey(null);
      }
    },
    [setAuthoredReviews, showToast]
  );

  const handleRequestCommentFix = useCallback((item: ChillOutgoingSummaryItem) => {
    const app = useAppStore.getState();
    const { target } = buildReviewFixQuickDispatchTargetFromPr(
      item.review,
      app.projects,
      app.computed.matrixLanes,
      app.computed.allSessions,
      app.settings.team?.comment_fix_prompt_template
    );
    useUiStore.getState().openQuickDispatch(target);
    setOpenRequestId(null);
  }, []);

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
            : item.isCompleted
            ? isScenic
              ? "rgba(52, 211, 153, 0.48)"
              : "var(--ready-border)"
            : isScenic
            ? "rgba(255, 255, 255, 0.18)"
            : "var(--card-border)";

          return (
            <div key={item.review.request.request_id} className="relative">
              <button
                type="button"
                onClick={() =>
                  setOpenRequestId((prev) =>
                    prev === item.review.request.request_id
                      ? null
                      : item.review.request.request_id
                  )
                }
                title={`${item.repoShort} · ${item.prTitle}${reqElapsed ? ` · 요청 ${reqElapsed} 전` : ""} (클릭하여 상세/재요청)`}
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
                    style={{ background: isScenic ? "#f87171" : "var(--action-fg)" }}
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
              </button>

              {isOpen && (
                <div
                  className={`jjdr-modal absolute left-0 z-40 w-[320px] rounded-2xl p-3 space-y-2.5 text-left ${
                    popoverDirection === "up"
                      ? "bottom-full mb-1.5"
                      : "top-full mt-1.5"
                  }`}
                  style={{
                    background: "var(--modal-bg)",
                    border: "1px solid var(--modal-border)",
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-[10.5px] font-mono-code">
                        <span
                          className="font-extrabold"
                          style={{ color: "var(--accent)" }}
                        >
                          PR #{item.prNumber}
                        </span>
                        <span style={{ color: "var(--text-muted)" }}>
                          {item.repoShort}
                        </span>
                        {reqElapsed && (
                          <span style={{ color: "var(--text-faint)" }}>
                            · {reqElapsed}
                          </span>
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
                        {item.review.request.head_branch} →{" "}
                        {item.review.request.base_branch}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setOpenRequestId(null)}
                      className="p-1 rounded-full cursor-pointer hover:bg-black/10"
                      style={{ color: "var(--text-muted)" }}
                      aria-label="Close popover"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {item.reviewers.map((r) => {
                      const tc = getToneColors(r.tone, false);
                      const tierMeta = r.requestedTier
                        ? REVIEW_MODEL_TIER_META[r.requestedTier]
                        : null;
                      const isBusy =
                        busyKey ===
                        `${item.review.request.request_id}:${r.reviewerId}`;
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
                              className="px-1.5 py-0.2 rounded-full text-[10px] font-semibold"
                              style={{
                                background: tc.bg,
                                color: tc.fg,
                              }}
                            >
                              {r.koLabel}
                            </span>
                            {r.requestedAtMs > 0 && (
                              <span
                                className="text-[10px] font-mono-code shrink-0"
                                style={{ color: "var(--text-faint)" }}
                              >
                                {formatCompactElapsed(
                                  effectiveNowMs - r.requestedAtMs
                                )}
                              </span>
                            )}
                          </div>
                          {r.canRerequest && (
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => void handleRerequest(item, r.reviewerId)}
                              title={`@${r.reviewerId}에게 현재 등급 그대로 리뷰 재요청`}
                              className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                              style={{ color: "var(--accent)" }}
                            >
                              <RefreshCw
                                className={`w-2.5 h-2.5 ${
                                  isBusy ? "animate-spin" : ""
                                }`}
                              />
                              <span>Re-req</span>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-end gap-1.5 pt-0.5 flex-wrap">
                    {item.hasActionableComment && (
                      <button
                        type="button"
                        onClick={() => handleRequestCommentFix(item)}
                        className="jjdr-primary-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-bold cursor-pointer"
                      >
                        <MessageSquareText className="w-3 h-3" />
                        <span>AI 코멘트 반영</span>
                      </button>
                    )}
                    {item.reviewers.length > 1 && (
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => void handleRerequestAll(item)}
                        title="이 PR의 모든 리뷰어에게 현재 등급 그대로 일괄 재요청"
                        className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-40"
                        style={{ color: "var(--accent)" }}
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${
                            busyKey === `${item.review.request.request_id}:__all__`
                              ? "animate-spin"
                              : ""
                          }`}
                        />
                        <span>전원 재요청</span>
                      </button>
                    )}
                    {item.linkedWorkingSession && (
                      <button
                        type="button"
                        onClick={() => {
                          onPeekSession(item.linkedWorkingSession!);
                          setOpenRequestId(null);
                        }}
                        className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer"
                        style={{ color: "var(--run-fg)" }}
                      >
                        <Terminal className="w-3 h-3" />
                        <span>터미널 Peek</span>
                      </button>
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
                          setOpenRequestId(null);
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
