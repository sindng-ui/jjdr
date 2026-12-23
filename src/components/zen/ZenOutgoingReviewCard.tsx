import React, { useState } from "react";
import {
  ExternalLink,
  GitPullRequest,
  MessageSquareText,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import type {
  ReviewModelTier,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import { openExternalUrl } from "../../services/tauriBridge";
import {
  formatAssignmentChip,
  formatAssignmentElapsedTooltip,
  isRequestedAssignmentStale,
  resolveAssignmentDisplayMs,
  resolvePrDisplayActivityMs,
  resolvePrLatestRequestedMs,
  REVIEW_MODEL_TIER_META,
  REVIEW_MODEL_TIER_ORDER,
} from "../../utils/teamReviews";
import { findActionableCommentReviewers } from "../../utils/prWorktreeActions";
import type { PendingAutoRerequest } from "../../utils/autoRerequest";
import { formatCompactElapsed } from "../../utils/format";
import type { RunningPrWorktreeMatch } from "../../utils/prWorkingStatus";
import { PrWorkingSpinnerBadge } from "../shared/PrWorkingSpinnerBadge";

const TONE_STYLE: Record<
  "run" | "ready" | "warn" | "action" | "muted",
  { bg: string; border: string; fg: string }
> = {
  run: { bg: "var(--run-soft)", border: "var(--run-border)", fg: "var(--run-fg)" },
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
  action: {
    bg: "var(--action-soft)",
    border: "var(--action-border)",
    fg: "var(--action-fg)",
  },
  muted: {
    bg: "var(--pill-bg)",
    border: "var(--pill-border)",
    fg: "var(--text-muted)",
  },
};

interface ZenOutgoingReviewCardProps {
  item: ReviewRequestWithAssignments;
  nowMs?: number;
  busyKey: string | null;
  hideRepoLabel?: boolean;
  hideDismissButton?: boolean;
  workingMatch?: RunningPrWorktreeMatch | null;
  onOpenWorkingTerminal?: (match: RunningPrWorktreeMatch) => void;
  pendingRerequests?: PendingAutoRerequest[];
  forceOfferReviewers?: readonly string[];
  onReplaceOrAdd: (
    item: ReviewRequestWithAssignments,
    replaceReviewerId?: string,
    replaceRequestId?: string
  ) => void;
  onRerequest: (
    item: ReviewRequestWithAssignments,
    reviewerId: string,
    modelTier?: ReviewModelTier,
    force?: boolean
  ) => void;
  onRerequestAll?: (item: ReviewRequestWithAssignments, force?: boolean) => void;
  onCancel: (item: ReviewRequestWithAssignments, reviewerId: string) => void;
  onDismissCard: (item: ReviewRequestWithAssignments) => void;
  onRequestCommentFix: (item: ReviewRequestWithAssignments) => void;
  onFollowupPush?: (
    item: ReviewRequestWithAssignments,
    pending: PendingAutoRerequest
  ) => void;
  onCancelAutoRerequest?: (pendingId: string) => void;
}

export const ZenOutgoingReviewCard = React.memo(function ZenOutgoingReviewCard({
  item,
  nowMs,
  busyKey,
  hideRepoLabel = false,
  hideDismissButton = false,
  workingMatch = null,
  onOpenWorkingTerminal,
  pendingRerequests,
  forceOfferReviewers,
  onReplaceOrAdd,
  onRerequest,
  onRerequestAll,
  onCancel,
  onDismissCard,
  onRequestCommentFix,
  onFollowupPush,
  onCancelAutoRerequest,
}: ZenOutgoingReviewCardProps) {
  const [tierPickerReviewer, setTierPickerReviewer] = useState<string | null>(
    null
  );
  const { request, assignments } = item;
  const effectiveNowMs = nowMs && nowMs > 0 ? nowMs : Date.now();
  const repoShort = request.repo_url.split("/").pop() ?? request.repo_url;
  const actionableCommentReviewers =
    findActionableCommentReviewers(assignments);
  const prActivityMs = resolvePrDisplayActivityMs(item);
  const prRequestedMs = resolvePrLatestRequestedMs(item);
  const prElapsed =
    prActivityMs > 0
      ? formatCompactElapsed(effectiveNowMs - prActivityMs)
      : "";
  const prReqElapsed =
    prRequestedMs > 0
      ? formatCompactElapsed(effectiveNowMs - prRequestedMs)
      : "";
  const prElapsedTitle =
    prActivityMs > 0 &&
    prRequestedMs > 0 &&
    Math.abs(prActivityMs - prRequestedMs) >= 60_000
      ? `최근 활동 ${prElapsed} 전 · 리뷰 요청 ${prReqElapsed} 전`
      : prElapsed
      ? `최근 활동 ${prElapsed} 전`
      : "";
  const isRerequestingAll = busyKey === `rereq-all:${request.request_id}`;
  const hasForceAllOffer =
    Boolean(forceOfferReviewers?.includes("__all__")) &&
    assignments.length > 0;
  const hasUnrequestedNewCommit = Boolean(request.has_unrequested_new_commit);
  const showHeaderRerequestBtn =
    Boolean(onRerequestAll) &&
    (assignments.length > 1 ||
      (hasUnrequestedNewCommit && assignments.length > 0));

  return (
    <div
      className="rounded-2xl p-3 space-y-2"
      style={{
        background: "var(--card-bg)",
        border: "1px solid var(--card-border)",
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span
              className="inline-flex items-center gap-1 text-[10.5px] font-mono-code font-bold px-2 py-0.5 rounded-full"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <GitPullRequest className="w-3 h-3" />
              PR #{request.pr_number}
            </span>
            {workingMatch && (
              <PrWorkingSpinnerBadge
                match={workingMatch}
                variant="pill"
                onOpenTerminal={onOpenWorkingTerminal}
              />
            )}
            {!hideRepoLabel && (
              <span
                className="text-[10.5px] font-mono-code"
                style={{ color: "var(--text-muted)" }}
              >
                {repoShort}
              </span>
            )}
            {prElapsed && (
              <span
                className="text-[10px] font-mono-code"
                style={{ color: "var(--text-faint)" }}
                title={prElapsedTitle}
              >
                · {prElapsed}
              </span>
            )}
          </div>
          <div
            className="text-xs font-bold mt-1 truncate"
            style={{ color: "var(--text-primary)" }}
            title={request.pr_title}
          >
            {request.pr_title || `PR #${request.pr_number}`}
          </div>
          <div
            className="text-[10.5px] font-mono-code truncate"
            style={{ color: "var(--text-faint)" }}
          >
            {request.head_branch} → {request.base_branch}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {actionableCommentReviewers.length > 0 && (
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => onRequestCommentFix(item)}
              title={`${actionableCommentReviewers.map((r) => `@${r.reviewer_id}`).join(", ")} 리뷰 코멘트를 Quick Dispatch로 AI에게 전달 (터미널 미오픈)`}
              className="jjdr-primary-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-bold cursor-pointer disabled:opacity-40"
            >
              <MessageSquareText className="w-3 h-3" />
              <span>AI 코멘트 반영</span>
            </button>
          )}
          {showHeaderRerequestBtn && onRerequestAll && (
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => onRerequestAll(item, hasForceAllOffer)}
              title={
                hasForceAllOffer
                  ? "동일 커밋에 이미 리뷰 완료된 리뷰어도 포함해 강제로 일괄 재요청"
                  : hasUnrequestedNewCommit
                  ? "새 커밋이 Push되었습니다 · 클릭하여 현재 커밋으로 리뷰를 재요청하세요"
                  : "이 PR의 모든 리뷰어에게 현재 등급 그대로 일괄 재요청"
              }
              className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-40"
              style={
                hasForceAllOffer
                  ? {
                      background: "var(--warn-soft)",
                      borderColor: "var(--warn-border)",
                      color: "var(--warn-fg)",
                    }
                  : hasUnrequestedNewCommit
                  ? {
                      background: "var(--accent-soft)",
                      borderColor: "var(--accent-border)",
                      color: "var(--accent)",
                    }
                  : { color: "var(--accent)" }
              }
            >
              <RefreshCw
                className={`w-3 h-3 ${isRerequestingAll ? "animate-spin" : ""}`}
              />
              <span>
                {hasForceAllOffer
                  ? assignments.length > 1
                    ? "강제 전원 재요청"
                    : "강제 재요청"
                  : hasUnrequestedNewCommit
                  ? "새 커밋 재요청"
                  : "전원 재요청"}
              </span>
            </button>
          )}
          <button
            type="button"
            disabled={busyKey !== null}
            onClick={() => onReplaceOrAdd(item)}
            title="jjdr 리뷰어 추가 요청"
            className="jjdr-pill inline-flex items-center gap-0.5 px-2 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-40"
            style={{ color: "var(--accent)" }}
          >
            <Plus className="w-3 h-3" />
            <span>Add</span>
          </button>
          {request.pr_url && (
            <button
              type="button"
              onClick={() => void openExternalUrl(request.pr_url)}
              title="GitHub에서 PR 열기"
              className="jjdr-pill p-1.5 rounded-full cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
          {!hideDismissButton && (
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => onDismissCard(item)}
              title="이 PR 카드를 목록에서 숨기기"
              className="jjdr-pill p-1.5 rounded-full cursor-pointer disabled:opacity-40"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* jjdr-Requested Reviewer Status Chips */}
      {assignments.length === 0 ? (
        <div
          className="text-[11px] font-mono-code"
          style={{ color: "var(--text-faint)" }}
        >
          jjdr로 요청한 리뷰어 없음 · 우측 [+ Add]로 리뷰를 요청하세요
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {assignments.map((a) => {
            const chip = formatAssignmentChip(a);
            const fallbackMs = request.updated_ms ?? request.created_ms;
            const displayMs = resolveAssignmentDisplayMs(a, fallbackMs);
            const isStaleRequested = isRequestedAssignmentStale(
              a,
              effectiveNowMs,
              fallbackMs
            );
            const tone = TONE_STYLE[isStaleRequested ? "warn" : chip.tone];
            const timeTooltip = formatAssignmentElapsedTooltip(
              a,
              effectiveNowMs,
              fallbackMs
            );
            const baseTooltip = timeTooltip
              ? `${chip.tooltip} · ${timeTooltip}`
              : chip.tooltip;
            const chipTooltip = isStaleRequested
              ? `${baseTooltip} · 1시간 이상 응답 지연 중 (리뷰어 PC 잠금/오프라인 또는 일시 오류 가능 · 필요 시 Re-req)`
              : baseTooltip;
            const isBusy =
              isRerequestingAll ||
              busyKey === `cancel:${request.request_id}:${a.reviewer_id}` ||
              busyKey === `rereq:${request.request_id}:${a.reviewer_id}` ||
              busyKey === `pick:${request.request_id}:${a.reviewer_id}`;
            const isRerequesting =
              busyKey === `rereq:${request.request_id}:${a.reviewer_id}`;
            const tierMeta = chip.requestedTier
              ? REVIEW_MODEL_TIER_META[chip.requestedTier]
              : null;
            const isTierMenuOpen = tierPickerReviewer === a.reviewer_id;

            return (
              <div
                key={`${request.request_id}:${a.reviewer_id}`}
                title={chipTooltip}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono-code flex-wrap"
                style={{
                  background: tone.bg,
                  border: `1px solid ${tone.border}`,
                  color: tone.fg,
                }}
              >
                <span className="font-semibold">@{a.reviewer_id}</span>

                {chip.canRerequest ? (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      setTierPickerReviewer((prev) =>
                        prev === a.reviewer_id ? null : a.reviewer_id
                      )
                    }
                    title="클릭하여 AI 모델 등급을 변경해 재요청"
                    className="px-1.5 py-0.2 rounded-full text-[10px] font-sans font-bold cursor-pointer hover:opacity-85 disabled:opacity-40"
                    style={{
                      background: tierMeta ? tierMeta.bg : "var(--pill-bg)",
                      border: `1px solid ${
                        tierMeta ? tierMeta.border : "var(--pill-border)"
                      }`,
                      color: tierMeta ? tierMeta.fg : "var(--text-secondary)",
                    }}
                  >
                    {tierMeta ? tierMeta.label : "중급"} ▾
                  </button>
                ) : (
                  tierMeta && (
                    <span
                      className="px-1.5 py-0.2 rounded-full text-[10px] font-sans font-bold"
                      style={{
                        background: tierMeta.bg,
                        border: `1px solid ${tierMeta.border}`,
                        color: tierMeta.fg,
                      }}
                    >
                      {tierMeta.label}
                    </span>
                  )
                )}

                <span>{chip.shortLabel}</span>
                {displayMs > 0 && (
                  <span className="opacity-70 text-[10px]">
                    · {formatCompactElapsed(effectiveNowMs - displayMs)}
                  </span>
                )}
                {isStaleRequested && (
                  <span className="text-[10px] font-sans font-bold">지연</span>
                )}

                {isTierMenuOpen && (
                  <span
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full font-sans"
                    style={{
                      background: "var(--card-bg)",
                      border: "1px solid var(--divider)",
                    }}
                  >
                    {REVIEW_MODEL_TIER_ORDER.map((t) => {
                      const m = REVIEW_MODEL_TIER_META[t];
                      return (
                        <button
                          key={t}
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setTierPickerReviewer(null);
                            onRerequest(item, a.reviewer_id, t);
                          }}
                          title={`@${a.reviewer_id}에게 '${m.label}' 등급으로 즉시 재요청`}
                          className="px-1.5 py-0.2 rounded-full text-[10px] font-bold cursor-pointer hover:opacity-85"
                          style={{
                            background: m.bg,
                            border: `1px solid ${m.border}`,
                            color: m.fg,
                          }}
                        >
                          {m.label}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => setTierPickerReviewer(null)}
                      className="p-0.5 rounded-full hover:bg-black/10 cursor-pointer"
                      style={{ color: "var(--text-muted)" }}
                      title="닫기"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </span>
                )}

                {chip.canRerequest && !isTierMenuOpen && (() => {
                  const isForceOffered = Boolean(
                    forceOfferReviewers?.includes(a.reviewer_id.toLowerCase())
                  );
                  return (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        onRerequest(item, a.reviewer_id, undefined, isForceOffered)
                      }
                      title={
                        isForceOffered
                          ? `@${a.reviewer_id}에게 동일 커밋 강제 재요청 (이미 완료된 커밋에도 다시 실행)`
                          : `@${a.reviewer_id}에게 리뷰 재요청 (새 커밋 push 또는 모델 등급 변경 시 재실행 · 동일 커밋 완료 건은 자동 스킵)`
                      }
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-bold hover:bg-black/15 cursor-pointer disabled:opacity-40"
                      style={
                        isForceOffered
                          ? {
                              background: "var(--warn-soft)",
                              color: "var(--warn-fg)",
                            }
                          : undefined
                      }
                    >
                      <RefreshCw
                        className={`w-2.5 h-2.5 ${isRerequesting ? "animate-spin" : ""}`}
                      />
                      <span>{isForceOffered ? "강제 재요청" : "Re-req"}</span>
                    </button>
                  );
                })()}

                {chip.canReplace && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      onReplaceOrAdd(item, a.reviewer_id, request.request_id)
                    }
                    title="다른 GitHub 리뷰어로 교체"
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-bold hover:bg-black/15 cursor-pointer disabled:opacity-40"
                  >
                    <RefreshCw className="w-2.5 h-2.5" />
                    <span>Replace</span>
                  </button>
                )}

                {chip.canCancel && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onCancel(item, a.reviewer_id)}
                    title="GitHub 리뷰 요청 제거"
                    className="p-0.5 rounded-full hover:bg-black/15 cursor-pointer disabled:opacity-40"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {pendingRerequests && pendingRerequests.length > 0 && (
        <div className="flex flex-col gap-1 pt-0.5">
          {pendingRerequests.map((p) => {
            const isNotPushed = p.state === "not_pushed";
            const isRequesting = p.state === "requesting";
            return (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-[11px]"
                style={{
                  background: isNotPushed
                    ? "var(--warn-soft)"
                    : "var(--accent-soft)",
                  border: `1px solid ${
                    isNotPushed
                      ? "var(--warn-border)"
                      : "var(--accent-border)"
                  }`,
                  color: isNotPushed ? "var(--warn-fg)" : "var(--accent)",
                }}
              >
                <span className="truncate font-semibold">
                  {isRequesting
                    ? `🔄 @${p.reviewerId} 자동 재리뷰 요청 중...`
                    : isNotPushed
                    ? `⚠️ Push 미완료 (${p.statusDetail || "원격 미반영"}) · @${p.reviewerId} 자동 재요청 대기`
                    : `⏳ Push 완료 후 @${p.reviewerId} 자동 재요청 대기`}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  {isNotPushed && onFollowupPush && (
                    <button
                      type="button"
                      onClick={() => onFollowupPush(item, p)}
                      className="px-2 py-0.5 rounded-full text-[10px] font-bold cursor-pointer hover:opacity-85"
                      style={{
                        background: "var(--card-bg)",
                        border: "1px solid var(--warn-border)",
                        color: "var(--warn-fg)",
                      }}
                    >
                      Push 재요청
                    </button>
                  )}
                  {!isRequesting && onCancelAutoRerequest && (
                    <button
                      type="button"
                      onClick={() => onCancelAutoRerequest(p.id)}
                      title="자동 재리뷰 예약 취소"
                      className="p-0.5 rounded-full hover:bg-black/15 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
