import React from "react";
import {
  CheckCircle2,
  ExternalLink,
  FileText,
  RefreshCw,
  Terminal,
  X,
} from "lucide-react";
import type { AutoReviewJob } from "../../types/domain";
import { openExternalUrl } from "../../services/tauriBridge";
import { formatCompactElapsed } from "../../utils/format";
import {
  formatAutoAckCountdown,
  formatCompletionEvidenceBadge,
  formatRetryCountdown,
  isAutoAckCandidate,
  normalizeReviewModelTier,
  REVIEW_MODEL_TIER_META,
} from "../../utils/teamReviews";
import {
  formatReviewDurationShort,
  getJobDurationMs,
} from "../../utils/incomingCompletedFilter";

const PHASE_META: Record<
  string,
  { label: string; bg: string; border: string; fg: string; pulse?: boolean }
> = {
  ready_for_ack: {
    label: "Ready for Ack",
    bg: "var(--ready-soft)",
    border: "var(--ready-border)",
    fg: "var(--ready-fg)",
  },
  acked: {
    label: "Completed",
    bg: "var(--pill-bg)",
    border: "var(--ready-border)",
    fg: "var(--ready-fg)",
  },
  reviewing: {
    label: "Reviewing",
    bg: "var(--run-soft)",
    border: "var(--run-border)",
    fg: "var(--run-fg)",
    pulse: true,
  },
  creating_wt: {
    label: "Preparing WT",
    bg: "var(--run-soft)",
    border: "var(--run-border)",
    fg: "var(--run-fg)",
    pulse: true,
  },
  queued: {
    label: "Queued",
    bg: "var(--pill-bg)",
    border: "var(--pill-border)",
    fg: "var(--text-secondary)",
  },
  cleaning_up: {
    label: "Cleaning Up",
    bg: "var(--pill-bg)",
    border: "var(--pill-border)",
    fg: "var(--text-muted)",
  },
  failed: {
    label: "Failed",
    bg: "var(--action-soft)",
    border: "var(--action-border)",
    fg: "var(--action-fg)",
  },
};

interface ZenIncomingReviewCardProps {
  job: AutoReviewJob;
  autoAckEnabled?: boolean;
  nowMs?: number;
  isBusy: boolean;
  isRerunning: boolean;
  hasInFlightForSamePr: boolean;
  onOpenReport: (job: AutoReviewJob) => void;
  onOpenTerminal?: (job: AutoReviewJob) => void;
  onAck: (job: AutoReviewJob) => void;
  onRerunAsRereview: (job: AutoReviewJob) => void;
  onRetryNow?: (job: AutoReviewJob) => void;
  onCancel: (job: AutoReviewJob) => void;
}

export const ZenIncomingReviewCard = React.memo(
  function ZenIncomingReviewCard({
    job,
    autoAckEnabled = false,
    nowMs,
    isBusy,
    isRerunning,
    hasInFlightForSamePr,
    onOpenReport,
    onOpenTerminal,
    onAck,
    onRerunAsRereview,
    onRetryNow,
    onCancel,
  }: ZenIncomingReviewCardProps) {
    const effectiveNowMs = nowMs && nowMs > 0 ? nowMs : Date.now();
    const isRetryDeferred =
      job.phase === "queued" &&
      typeof job.next_retry_ms === "number" &&
      job.next_retry_ms > 0;
    const isDeleteFailed =
      job.phase === "cleaning_up" && job.cleanup_stage === "delete_failed";
    const meta = isRetryDeferred
      ? {
          label: `Retry ${job.retry_count ?? 1}/3`,
          bg: "var(--warn-soft)",
          border: "var(--warn-border)",
          fg: "var(--warn-fg)",
          pulse: true,
        }
      : isDeleteFailed
      ? {
          label: "Delete Failed",
          bg: "var(--warn-soft)",
          border: "var(--warn-border)",
          fg: "var(--warn-fg)",
          pulse: false,
        }
      : PHASE_META[job.phase] ?? PHASE_META.queued;
    const canRerunAsRereview =
      job.phase === "ready_for_ack" ||
      job.phase === "acked" ||
      job.phase === "failed";
    const isFirstRoundFailedRetry =
      job.phase === "failed" && !job.is_rereview && (job.review_round ?? 1) <= 1;
    const isGhMissing =
      job.phase === "failed" && job.completion_evidence === "gh_missing";
    const evidenceBadge =
      job.phase === "ready_for_ack" || job.phase === "acked" || isGhMissing
        ? formatCompletionEvidenceBadge(job.completion_evidence)
        : null;
    const autoAckCountdown =
      autoAckEnabled && isAutoAckCandidate(job)
        ? formatAutoAckCountdown(
            job.ready_for_ack_since_ms ?? job.updated_ms,
            effectiveNowMs
          )
        : null;
    const requestedTier = normalizeReviewModelTier(job.requested_tier);
    const actualTier = normalizeReviewModelTier(
      job.actual_tier ?? (job.fallback_used ? "low" : requestedTier)
    );
    const tierMeta = REVIEW_MODEL_TIER_META[actualTier];
    const requestedMeta = REVIEW_MODEL_TIER_META[requestedTier];
    const durationMs =
      job.phase === "ready_for_ack" || job.phase === "acked"
        ? getJobDurationMs(job)
        : null;

    return (
      <div
        className={`rounded-2xl p-3 space-y-2 ${
          job.phase === "acked" ? "opacity-80" : ""
        }`}
        style={{
          background: "var(--card-bg)",
          border: `1px solid ${
            job.phase === "ready_for_ack"
              ? "var(--ready-border)"
              : "var(--card-border)"
          }`,
        }}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className="inline-flex items-center gap-1 text-[10.5px] font-mono-code font-bold px-2 py-0.5 rounded-full"
                style={{
                  background: meta.bg,
                  border: `1px solid ${meta.border}`,
                  color: meta.fg,
                }}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    meta.pulse ? "jjdr-dot-pulse" : ""
                  }`}
                  style={{ background: meta.fg }}
                />
                {meta.label}
              </span>
              {isRetryDeferred && job.next_retry_ms && (
                <span
                  className="inline-flex items-center text-[10px] font-mono-code font-semibold px-2 py-0.5 rounded-full"
                  style={{
                    background: "var(--warn-soft)",
                    border: "1px solid var(--warn-border)",
                    color: "var(--warn-fg)",
                  }}
                  title="일시적 네트워크/Git 오류로 자동 백오프 재시도를 대기 중입니다"
                >
                  {formatRetryCountdown(job.next_retry_ms, effectiveNowMs)}
                </span>
              )}
              {evidenceBadge && (
                <span
                  className="inline-flex items-center text-[10px] font-mono-code font-bold px-2 py-0.5 rounded-full"
                  style={{
                    background:
                      evidenceBadge.tone === "ready"
                        ? "var(--ready-soft)"
                        : evidenceBadge.tone === "action"
                        ? "var(--action-soft)"
                        : "var(--warn-soft)",
                    border: `1px solid ${
                      evidenceBadge.tone === "ready"
                        ? "var(--ready-border)"
                        : evidenceBadge.tone === "action"
                        ? "var(--action-border)"
                        : "var(--warn-border)"
                    }`,
                    color:
                      evidenceBadge.tone === "ready"
                        ? "var(--ready-fg)"
                        : evidenceBadge.tone === "action"
                        ? "var(--action-fg)"
                        : "var(--warn-fg)",
                  }}
                  title={evidenceBadge.tooltip}
                >
                  {evidenceBadge.label}
                </span>
              )}
              {autoAckCountdown && (
                <span
                  className="inline-flex items-center text-[10px] font-mono-code font-semibold px-2 py-0.5 rounded-full"
                  style={{
                    background: "var(--pill-bg)",
                    border: "1px solid var(--pill-border)",
                    color: "var(--text-secondary)",
                  }}
                  title="수동 확인이 없으면 10분 후 자동 확인·세션 종료·Worktree 정리가 진행됩니다 (터미널 열람·작업 중에는 자동 유예)"
                >
                  {autoAckCountdown}
                </span>
              )}
              <span
                className="inline-flex items-center text-[10px] font-bold px-2 py-0.5 rounded-full"
                style={{
                  background: job.fallback_used
                    ? "var(--warn-soft)"
                    : tierMeta.bg,
                  border: `1px solid ${
                    job.fallback_used ? "var(--warn-border)" : tierMeta.border
                  }`,
                  color: job.fallback_used ? "var(--warn-fg)" : tierMeta.fg,
                }}
                title={
                  job.fallback_used
                    ? `요청 등급(${requestedMeta.label}) 실행 불가로 하급(Fallback) 모델로 자동 전환됨`
                    : `요청된 AI 모델 등급: ${requestedMeta.label} (${requestedMeta.enLabel})`
                }
              >
                {job.fallback_used
                  ? `${requestedMeta.label} → 하급 Fallback`
                  : tierMeta.label}
              </span>
              {job.is_rereview && (
                <span
                  className="inline-flex items-center text-[10px] font-mono-code font-bold px-2 py-0.5 rounded-full"
                  style={{
                    background: "var(--accent-soft)",
                    border: "1px solid var(--accent-border)",
                    color: "var(--accent)",
                  }}
                  title={
                    job.previous_reviewed_sha
                      ? `재-리뷰 #${job.review_round ?? 2} (이전 리뷰 커밋 ${job.previous_reviewed_sha.slice(0, 7)})`
                      : `재-리뷰 #${job.review_round ?? 2}`
                  }
                >
                  Re-Review #{job.review_round ?? 2}
                </span>
              )}
              <span
                className="text-[10.5px] font-mono-code font-semibold"
                style={{ color: "var(--text-secondary)" }}
              >
                {job.project_name} · PR #{job.pr_number}
              </span>
              <span
                className="text-[10.5px] font-mono-code"
                style={{ color: "var(--text-muted)" }}
              >
                by @{job.author_id}
              </span>
            </div>

            <div
              className="text-xs font-bold mt-1 truncate"
              style={{ color: "var(--text-primary)" }}
              title={job.pr_title}
            >
              {job.pr_title || `PR #${job.pr_number}`}
            </div>

            <div
              className="text-[10.5px] font-mono-code flex items-center gap-2 flex-wrap mt-0.5"
              style={{ color: "var(--text-faint)" }}
            >
              <span>
                {job.agent_id}
                {job.model ? ` (${job.model})` : ""}
              </span>
              {durationMs !== null && (
                <span>· ⏱ {formatReviewDurationShort(durationMs)}</span>
              )}
              <span>
                ·{" "}
                {formatCompactElapsed(
                  effectiveNowMs -
                    (job.requested_at_ms && job.requested_at_ms > 0
                      ? job.requested_at_ms
                      : job.created_ms)
                )}
              </span>
            </div>

            {job.last_error && (
              <div
                className="mt-1.5 text-[11px] font-mono-code px-2.5 py-1 rounded-lg"
                style={{
                  background: isRetryDeferred
                    ? "var(--warn-soft)"
                    : "var(--action-soft)",
                  color: isRetryDeferred
                    ? "var(--warn-fg)"
                    : "var(--action-fg)",
                }}
              >
                {job.last_error}
              </div>
            )}
            {isDeleteFailed && (
              <div
                className="mt-1.5 text-[11px] font-mono-code px-2.5 py-1 rounded-lg"
                style={{
                  background: "var(--warn-soft)",
                  color: "var(--warn-fg)",
                }}
              >
                워크트리 삭제 실패(파일 잠금) — 주기적으로 자동 재시도되며, 강제 제거할 수 있습니다.
              </div>
            )}
          </div>

          {job.pr_url && (
            <button
              type="button"
              onClick={() => void openExternalUrl(job.pr_url)}
              title="GitHub에서 PR 열기"
              className="jjdr-pill p-1.5 rounded-full cursor-pointer shrink-0"
              style={{ color: "var(--text-secondary)" }}
            >
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Quick Actions */}
        <div className="flex items-center justify-end gap-1.5 flex-wrap pt-0.5">
          {isGhMissing &&
            onOpenTerminal &&
            (job.terminal_address || job.worktree_path) && (
              <button
                type="button"
                onClick={() => onOpenTerminal(job)}
                title="보존된 자동 리뷰 Worktree·터미널을 Radar에서 열어 코멘트 등록 상태를 확인합니다"
                className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer"
                style={{ color: "var(--action-fg)" }}
              >
                <Terminal className="w-3 h-3" />
                <span>터미널 보기</span>
              </button>
            )}
          {job.report_path && (
            <button
              type="button"
              onClick={() => onOpenReport(job)}
              title={
                job.phase === "acked"
                  ? "보관된 리뷰 마크다운 리포트 열기"
                  : "리뷰 마크다운 리포트 열기"
              }
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{ color: "var(--accent)" }}
            >
              <FileText className="w-3 h-3" />
              <span>Review MD</span>
            </button>
          )}
          {isRetryDeferred && onRetryNow && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onRetryNow(job)}
              title="백오프 타이머를 기다리지 않고 지금 즉시 자동 리뷰를 재시도합니다"
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer disabled:opacity-40"
              style={{ color: "var(--warn-fg)" }}
            >
              <RefreshCw
                className={`w-3 h-3 ${isRerunning ? "animate-spin" : ""}`}
              />
              <span>지금 재시도</span>
            </button>
          )}
          {canRerunAsRereview && (
            <button
              type="button"
              disabled={isBusy || hasInFlightForSamePr}
              onClick={() => onRerunAsRereview(job)}
              title={
                hasInFlightForSamePr
                  ? "이 PR의 리뷰가 이미 진행 중입니다"
                  : isFirstRoundFailedRetry
                  ? "실패한 1회차 리뷰를 최신 커밋 기준으로 다시 실행합니다"
                  : "최신 커밋 기준으로 재-리뷰 프롬프트를 적용해 다시 리뷰합니다"
              }
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
              style={{ color: "var(--accent)" }}
            >
              <RefreshCw
                className={`w-3 h-3 ${isRerunning ? "animate-spin" : ""}`}
              />
              <span>{isFirstRoundFailedRetry ? "Retry" : "Re-Review"}</span>
            </button>
          )}
          {job.phase === "ready_for_ack" && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onAck(job)}
              className="jjdr-primary-btn inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer disabled:opacity-40"
            >
              <CheckCircle2 className="w-3 h-3" />
              <span>Ack & Cleanup</span>
            </button>
          )}
          {(job.phase === "queued" ||
            job.phase === "reviewing" ||
            job.phase === "creating_wt" ||
            job.phase === "failed" ||
            job.phase === "acked" ||
            isDeleteFailed) && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onCancel(job)}
              title={
                isDeleteFailed
                  ? "삭제 실패로 멈춘 정리 카드를 목록에서 강제 제거합니다"
                  : job.phase === "acked" || job.phase === "failed"
                  ? "완료된 이력 삭제"
                  : "진행 중 리뷰 취소"
              }
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
              style={{
                color:
                  job.phase === "acked"
                    ? "var(--text-muted)"
                    : isDeleteFailed
                    ? "var(--warn-fg)"
                    : "var(--action-fg)",
              }}
            >
              <X className="w-3 h-3" />
              <span>
                {isDeleteFailed
                  ? "Force Remove"
                  : job.phase === "acked" || job.phase === "failed"
                  ? "Delete"
                  : "Cancel"}
              </span>
            </button>
          )}
        </div>
      </div>
    );
  }
);
