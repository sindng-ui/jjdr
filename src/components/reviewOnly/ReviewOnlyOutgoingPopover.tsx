import React, { useCallback, useState } from "react";
import {
  Copy,
  ExternalLink,
  Plus,
  RefreshCw,
  UserCheck,
  X,
} from "lucide-react";
import type {
  ReviewModelTier,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  cancelAuthoredTeamReview,
  inspectPrForReviewRequest,
  listAuthoredTeamReviews,
  openExternalUrl,
  rerequestAuthoredTeamReview,
} from "../../services/tauriBridge";
import { rerequestAuthoredTeamReviews } from "../../services/tauriTeamBridge";
import { useForceRerequestOffers } from "../../hooks/useForceRerequestOffers";
import {
  formatAssignmentChip,
  formatAssignmentElapsedTooltip,
  formatReviewRequestOutcomeToast,
  isRequestedAssignmentStale,
  normalizeReviewModelTier,
  resolveAssignmentDisplayMs,
  REVIEW_MODEL_TIER_META,
  REVIEW_MODEL_TIER_ORDER,
} from "../../utils/teamReviews";
import { buildCommentFixCopyPrompt } from "../../utils/commentFixCopy";
import { formatCompactElapsed } from "../../utils/format";

interface ReviewOnlyOutgoingPopoverProps {
  item: ReviewRequestWithAssignments;
  nowMs: number;
  onClose: () => void;
}

/**
 * Inline action drawer expanded when clicking an Outgoing PR row in Review-Only Mode.
 * Supports Re-request All, per-reviewer tier change & re-request, Add/Replace/Cancel reviewer,
 * 1-click Fix Prompt clipboard copy (no work dispatch), and Open on GitHub.
 */
export const ReviewOnlyOutgoingPopover = React.memo(
  function ReviewOnlyOutgoingPopover({
    item,
    nowMs,
    onClose,
  }: ReviewOnlyOutgoingPopoverProps) {
    const showToast = useUiStore((s) => s.showToast);
    const setAuthoredReviews = useAppStore((s) => s.setAuthoredReviews);
    const [busyKey, setBusyKey] = useState<string | null>(null);
    const [tierPickerFor, setTierPickerFor] = useState<string | null>(null);
    const {
      offers: forceOffers,
      markOffers: markForceOffers,
      clearOffers: clearForceOffers,
    } = useForceRerequestOffers();

    const { request, assignments } = item;

    const refreshList = useCallback(async () => {
      const refreshed = await listAuthoredTeamReviews().catch(() => null);
      if (refreshed) setAuthoredReviews(refreshed);
    }, [setAuthoredReviews]);

    const handleRerequestAll = useCallback(
      async (force = false) => {
        if (assignments.length === 0) return;
        setBusyKey("all");
        try {
          const ids = assignments.map((a) => a.reviewer_id);
          const tiers: Record<string, ReviewModelTier> = {};
          for (const a of assignments) {
            if (a.requested_tier) {
              tiers[a.reviewer_id] = normalizeReviewModelTier(a.requested_tier);
            }
          }
          const res = await rerequestAuthoredTeamReviews(
            request.repo_url,
            request.pr_number,
            ids,
            Object.keys(tiers).length > 0 ? tiers : null,
            force
          );
          if (res.reviewers_sent.length > 0) {
            clearForceOffers([
              ...res.reviewers_sent.map((r) => r.toLowerCase()),
              "__all__",
            ]);
            await refreshList();
          }
          if (!force && res.skipped_reviewers.length > 0) {
            markForceOffers([
              ...res.skipped_reviewers.map((r) => r.toLowerCase()),
              "__all__",
            ]);
          }
          const toast = formatReviewRequestOutcomeToast(
            request.pr_number,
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
          showToast(`재요청 실패: ${String(err)}`, "error", 2800);
        } finally {
          setBusyKey(null);
        }
      },
      [assignments, clearForceOffers, markForceOffers, request, refreshList, showToast]
    );

    const handleRerequestOne = useCallback(
      async (reviewerId: string, modelTier?: ReviewModelTier, force = false) => {
        setBusyKey(`rereq:${reviewerId}`);
        try {
          const res = await rerequestAuthoredTeamReview(
            request.repo_url,
            request.pr_number,
            reviewerId,
            modelTier,
            force
          );
          setTierPickerFor(null);
          if (res.reviewers_sent.length > 0) {
            clearForceOffers([
              ...res.reviewers_sent.map((r) => r.toLowerCase()),
              "__all__",
            ]);
            await refreshList();
          }
          if (!force && res.skipped_reviewers.length > 0) {
            markForceOffers(res.skipped_reviewers.map((r) => r.toLowerCase()));
          }
          const toast = formatReviewRequestOutcomeToast(
            request.pr_number,
            res.reviewers_sent,
            res.skipped_reviewers,
            {
              headShaShort: res.head_sha_short,
              isRerequest: true,
              tierByReviewer: modelTier ? { [reviewerId]: modelTier } : undefined,
              failedIds: res.failed_reviewers,
              warning: res.warning,
              canForceHint: !force && res.skipped_reviewers.length > 0,
            }
          );
          showToast(toast.message, toast.tone, toast.durationMs);
        } catch (err) {
          showToast(`재요청 실패: ${String(err)}`, "error", 2600);
        } finally {
          setBusyKey(null);
        }
      },
      [clearForceOffers, markForceOffers, request, refreshList, showToast]
    );

    const handleCancelOne = useCallback(
      async (reviewerId: string) => {
        setBusyKey(`cancel:${reviewerId}`);
        try {
          await cancelAuthoredTeamReview(
            request.repo_url,
            request.pr_number,
            reviewerId
          );
          await refreshList();
          showToast(`@${reviewerId} 요청 해제됨`, "info", 1500);
        } catch (err) {
          showToast(`요청 해제 실패: ${String(err)}`, "error", 2600);
        } finally {
          setBusyKey(null);
        }
      },
      [request, refreshList, showToast]
    );

    const handleAddOrReplace = useCallback(
      async (replaceReviewerId?: string) => {
        setBusyKey(replaceReviewerId ? `rep:${replaceReviewerId}` : "add");
        try {
          const candidate = await inspectPrForReviewRequest({
            projectId: "",
            worktreePath: "",
            prNumber: request.pr_number,
            prUrlHint: request.pr_url || request.repo_url,
            manual: true,
          });
          onClose();
          useUiStore.getState().setReviewPickerTarget({
            candidate,
            replaceRequestId: replaceReviewerId ? request.request_id : undefined,
            replaceReviewerId,
            maxReviewers: replaceReviewerId ? 1 : 4,
          });
        } catch (err) {
          showToast(`리뷰어 선택 열기 실패: ${String(err)}`, "error", 2800);
        } finally {
          setBusyKey(null);
        }
      },
      [request, onClose, showToast]
    );

    const handleCopyFixPrompt = useCallback(async () => {
      const template =
        useAppStore.getState().settings.team?.comment_fix_prompt_template;
      const prompt = buildCommentFixCopyPrompt(item, template);
      try {
        await navigator.clipboard.writeText(prompt);
        showToast("수정 프롬프트가 클립보드에 복사되었습니다", "success", 1800);
      } catch {
        showToast("클립보드 복사 실패", "error");
      }
    }, [item, showToast]);

    const handleHideCard = useCallback(() => {
      useUiStore.getState().dismissAuthoredReview(request.request_id);
      onClose();
    }, [request.request_id, onClose]);

    return (
      <div
        className="px-3 pb-3 pt-2 space-y-2 text-[11px]"
        style={{
          borderTop: "1px solid var(--divider)",
          background: "var(--input-bg)",
        }}
      >
        <div
          className="text-[10.5px] font-mono-code truncate"
          style={{ color: "var(--text-faint)" }}
          title={`${request.head_branch} → ${request.base_branch}`}
        >
          {request.head_branch} → {request.base_branch}
        </div>

        {/* Per-reviewer row with tier change + Re-req + Replace + Cancel */}
        <div className="space-y-1.5">
          {assignments.map((a) => {
            const chip = formatAssignmentChip(a);
            const tier = normalizeReviewModelTier(a.requested_tier);
            const tierMeta = REVIEW_MODEL_TIER_META[tier];
            const fallbackMs = request.updated_ms ?? request.created_ms;
            const displayMs = resolveAssignmentDisplayMs(a, fallbackMs);
            const stale = isRequestedAssignmentStale(a, nowMs, fallbackMs);
            const elapsed =
              displayMs > 0 ? formatCompactElapsed(nowMs - displayMs) : "";
            const timeTooltip = formatAssignmentElapsedTooltip(
              a,
              nowMs,
              fallbackMs
            );
            const isPickingTier = tierPickerFor === a.reviewer_id;

            return (
              <div
                key={a.reviewer_id}
                className="rounded-xl px-2.5 py-1.5 space-y-1.5"
                style={{
                  background: "var(--card-bg)",
                  border: "1px solid var(--divider)",
                }}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="font-mono-code font-semibold truncate"
                      style={{ color: "var(--text-primary)" }}
                    >
                      @{a.reviewer_id}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setTierPickerFor(isPickingTier ? null : a.reviewer_id)
                      }
                      title="클릭하여 모델 등급 변경 후 재요청"
                      className="px-1.5 py-0.2 rounded-full text-[9.5px] font-bold cursor-pointer shrink-0"
                      style={{ background: tierMeta.bg, color: tierMeta.fg }}
                    >
                      {tierMeta.label}
                    </button>
                    <span
                      className="text-[10px] font-medium shrink-0"
                      title={timeTooltip || chip.tooltip}
                      style={{
                        color: stale
                          ? "var(--warn-fg)"
                          : chip.tone === "action"
                          ? "var(--action-fg)"
                          : chip.tone === "ready"
                          ? "var(--ready-fg)"
                          : "var(--text-muted)",
                      }}
                    >
                      {chip.label}
                      {elapsed ? ` · ${elapsed}` : ""}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {(() => {
                      const isForceOffered = Boolean(
                        forceOffers[a.reviewer_id.toLowerCase()]
                      );
                      return (
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void handleRerequestOne(a.reviewer_id, tier, isForceOffered)
                          }
                          title={
                            isForceOffered
                              ? "동일 커밋 강제 재요청"
                              : "동일 등급으로 재요청"
                          }
                          className="jjdr-pill px-1.5 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                          style={
                            isForceOffered
                              ? {
                                  background: "var(--warn-soft)",
                                  borderColor: "var(--warn-border)",
                                  color: "var(--warn-fg)",
                                }
                              : { color: "var(--text-secondary)" }
                          }
                        >
                          {isForceOffered ? "강제 재요청" : "재요청"}
                        </button>
                      );
                    })()}
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleAddOrReplace(a.reviewer_id)}
                      title="다른 리뷰어로 교체"
                      className="jjdr-pill px-1.5 py-0.5 rounded-full text-[10px] cursor-pointer disabled:opacity-40"
                      style={{ color: "var(--text-muted)" }}
                    >
                      교체
                    </button>
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleCancelOne(a.reviewer_id)}
                      title="GitHub 리뷰어 요청 해제"
                      className="p-0.5 rounded-full hover:bg-black/15 cursor-pointer disabled:opacity-40"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {isPickingTier && (
                  <div className="flex items-center gap-1 pt-0.5">
                    <span
                      className="text-[10px] mr-1"
                      style={{ color: "var(--text-faint)" }}
                    >
                      등급 변경 재요청:
                    </span>
                    {REVIEW_MODEL_TIER_ORDER.map((t) => {
                      const m = REVIEW_MODEL_TIER_META[t];
                      return (
                        <button
                          key={t}
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => void handleRerequestOne(a.reviewer_id, t)}
                          className="px-2 py-0.5 rounded-full text-[10px] font-bold cursor-pointer disabled:opacity-40"
                          style={{
                            background: m.bg,
                            color: m.fg,
                            border:
                              t === tier ? `1px solid ${m.fg}` : "1px solid transparent",
                          }}
                        >
                          {m.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Action footer */}
        <div className="flex items-center justify-between gap-1.5 flex-wrap pt-0.5">
          <div className="flex items-center gap-1 flex-wrap">
            {assignments.length > 0 && (() => {
              const hasForceAll = Boolean(forceOffers["__all__"]);
              return (
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleRerequestAll(hasForceAll)}
                  className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-40"
                  style={
                    hasForceAll
                      ? {
                          background: "var(--warn-soft)",
                          borderColor: "var(--warn-border)",
                          color: "var(--warn-fg)",
                        }
                      : { color: "var(--text-primary)" }
                  }
                >
                  <RefreshCw
                    className={`w-3 h-3 ${busyKey === "all" ? "animate-spin" : ""}`}
                  />
                  <span>{hasForceAll ? "강제 전원 재요청" : "전원 재요청"}</span>
                </button>
              );
            })()}
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void handleAddOrReplace()}
              className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-medium cursor-pointer disabled:opacity-40"
              style={{ color: "var(--text-secondary)" }}
            >
              <Plus className="w-3 h-3" />
              <span>리뷰어 추가</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopyFixPrompt()}
              title="내 IDE/AI 도구에 붙여넣을 코멘트 반영 프롬프트 복사"
              className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer"
              style={{ color: "var(--accent)" }}
            >
              <Copy className="w-3 h-3" />
              <span>수정 프롬프트 복사</span>
            </button>
          </div>

          <div className="flex items-center gap-1">
            {request.pr_url && (
              <button
                type="button"
                onClick={() => void openExternalUrl(request.pr_url)}
                className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                <ExternalLink className="w-3 h-3" />
                <span>GitHub</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleHideCard}
              title="목록에서 숨기기"
              className="jjdr-pill inline-flex items-center gap-0.5 px-2 py-1 rounded-full text-[10.5px] cursor-pointer"
              style={{ color: "var(--text-faint)" }}
            >
              <UserCheck className="w-3 h-3" />
              <span>숨김</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
);
