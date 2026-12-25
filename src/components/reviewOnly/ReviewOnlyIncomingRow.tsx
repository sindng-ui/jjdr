import React, { useMemo } from "react";
import {
  CheckCircle2,
  ExternalLink,
  FileText,
  RefreshCw,
  ShieldCheck,
  Terminal,
  X,
} from "lucide-react";
import type { AutoReviewJob } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { openExternalUrl } from "../../services/tauriBridge";
import { formatCompactElapsed, formatElapsed } from "../../utils/format";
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
import { computeRunningProgressVisual } from "../../utils/zenQueue";
import { extractLiveActivityDetail } from "../../utils/liveDigest";
import { LiveDigestLine } from "../shared/LiveDigestLine";
import { getWorkerPersona } from "../../utils/workerPersona";
import { WorkerMonsterAvatar } from "../zen/WorkerMonsterAvatar";

const PHASE_META: Record<
  string,
  { label: string; bg: string; border: string; fg: string }
> = {
  ready_for_ack: {
    label: "Ready",
    bg: "var(--ready-soft)",
    border: "var(--ready-border)",
    fg: "var(--ready-fg)",
  },
  reviewing: {
    label: "Reviewing",
    bg: "var(--run-soft)",
    border: "var(--run-border)",
    fg: "var(--run-fg)",
  },
  creating_wt: {
    label: "Preparing",
    bg: "var(--run-soft)",
    border: "var(--run-border)",
    fg: "var(--run-fg)",
  },
  queued: {
    label: "Queued",
    bg: "var(--pill-bg)",
    border: "var(--pill-border)",
    fg: "var(--text-secondary)",
  },
  cleaning_up: {
    label: "Cleaning",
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

function isPermissionBlocked(
  status?: { state?: string; kind?: string | null } | null
): boolean {
  if (!status || status.state !== "blocked") return false;
  const k = (status.kind ?? "").trim().toLowerCase();
  return k === "permission" || k === "approval" || k === "confirm";
}

interface ReviewOnlyIncomingRowProps {
  job: AutoReviewJob;
  autoAckEnabled?: boolean;
  nowMs: number;
  isTerminalSelected: boolean;
  isBusy: boolean;
  isRerunning: boolean;
  hasInFlightForSamePr: boolean;
  hasTopDivider: boolean;
  onOpenTerminal: (job: AutoReviewJob) => void;
  onApproveTerminal: (address: string) => void;
  onOpenReport: (job: AutoReviewJob) => void;
  onAck: (job: AutoReviewJob) => void;
  onRetryNow: (job: AutoReviewJob) => void;
  onRerun: (job: AutoReviewJob) => void;
  onCancel: (job: AutoReviewJob) => void;
}

/**
 * Single active incoming Auto-Review row with strict O(1) atomic per-row subscriptions
 * to `terminals[addr]` and `previews[addr]` so streaming output on one review never
 * re-renders sibling rows.
 */
export const ReviewOnlyIncomingRow = React.memo(function ReviewOnlyIncomingRow({
  job,
  autoAckEnabled = false,
  nowMs,
  isTerminalSelected,
  isBusy,
  isRerunning,
  hasInFlightForSamePr,
  hasTopDivider,
  onOpenTerminal,
  onApproveTerminal,
  onOpenReport,
  onAck,
  onRetryNow,
  onRerun,
  onCancel,
}: ReviewOnlyIncomingRowProps) {
  const addr = job.terminal_address ?? "";
  const isReviewing = job.phase === "reviewing";
  const term = useAppStore((s) => (addr ? s.terminals[addr] : undefined));
  const preview = useAppStore((s) =>
    isReviewing && addr ? s.previews[addr] : undefined
  );

  const persona = useMemo(
    () => getWorkerPersona(job.worktree_path || job.request_id),
    [job.worktree_path, job.request_id]
  );

  const isLive = term?.state === "live";
  const isBlockedPermission = isLive && isPermissionBlocked(term?.status);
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
      }
    : isDeleteFailed
    ? {
        label: "삭제 실패",
        bg: "var(--warn-soft)",
        border: "var(--warn-border)",
        fg: "var(--warn-fg)",
      }
    : PHASE_META[job.phase] ?? PHASE_META.queued;

  const actualTier = normalizeReviewModelTier(
    job.actual_tier ?? (job.fallback_used ? "low" : job.requested_tier)
  );
  const tierMeta = REVIEW_MODEL_TIER_META[actualTier];
  const isGhMissing =
    job.phase === "failed" && job.completion_evidence === "gh_missing";
  const evidenceBadge =
    job.phase === "ready_for_ack" || isGhMissing
      ? formatCompletionEvidenceBadge(job.completion_evidence)
      : null;

  const startedMs = job.review_started_ms ?? job.created_ms;
  const elapsedMs = Math.max(0, nowMs - startedMs);
  const progressVis = isReviewing
    ? computeRunningProgressVisual(
        elapsedMs,
        typeof term?.status?.progress === "number" ? term.status.progress : null
      )
    : null;
  const clampedScale = progressVis
    ? Math.max(0, Math.min(1, progressVis.percent / 100))
    : 0;

  const digestDetail = useMemo(() => {
    if (!isReviewing) return null;
    return extractLiveActivityDetail(preview?.lines ?? [], term?.status?.msg);
  }, [isReviewing, preview?.lines, term?.status?.msg]);

  const canOpenTerminal = Boolean(job.terminal_address && (isLive || job.phase === "reviewing" || isGhMissing));
  const canRerun =
    job.phase === "ready_for_ack" || job.phase === "failed";
  const durationMs =
    job.phase === "ready_for_ack" ? getJobDurationMs(job) : null;
  const retryCountdown = isRetryDeferred
    ? formatRetryCountdown(job.next_retry_ms!, nowMs)
    : null;
  const autoAckCountdown =
    autoAckEnabled && isAutoAckCandidate(job)
      ? formatAutoAckCountdown(
          job.ready_for_ack_since_ms ?? job.updated_ms,
          nowMs
        )
      : null;

  const monsterMood =
    job.phase === "failed" || isBlockedPermission
      ? "alert"
      : job.phase === "ready_for_ack"
      ? "ready"
      : isReviewing || job.phase === "creating_wt"
      ? "working"
      : "sleeping";

  return (
    <div
      className="relative px-3 py-2.5 space-y-1.5"
      style={{
        borderTop: hasTopDivider ? "1px solid var(--divider)" : undefined,
        background: isTerminalSelected ? "var(--accent-soft)" : undefined,
      }}
    >
      {isTerminalSelected && (
        <span
          aria-hidden="true"
          className="absolute left-0 top-2 bottom-2 w-[2.5px] rounded-full"
          style={{ background: "var(--accent)" }}
        />
      )}

      {/* Line 1: Avatar + #PR + Title + Phase + Elapsed */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0 flex-1">
          <WorkerMonsterAvatar
            persona={persona}
            mood={monsterMood}
            size={22}
            className="shrink-0 mt-0.5"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1 flex-wrap">
              <span
                className="text-[9.5px] font-mono-code font-bold px-1.5 py-0.2 rounded-full shrink-0"
                style={{
                  background: meta.bg,
                  border: `1px solid ${meta.border}`,
                  color: meta.fg,
                }}
              >
                {meta.label}
              </span>
              <span
                className="font-mono-code text-[11.5px] font-bold shrink-0"
                style={{ color: "var(--accent)" }}
              >
                #{job.pr_number}
              </span>
              <span
                className="px-1.5 py-0.2 rounded-full text-[9.5px] font-bold shrink-0"
                style={{ background: tierMeta.bg, color: tierMeta.fg }}
                title={
                  job.fallback_used
                    ? `하급 Fallback 전환됨 (${job.agent_id}${
                        job.model ? ` · ${job.model}` : ""
                      })`
                    : `${tierMeta.label} (${job.agent_id}${
                        job.model ? ` · ${job.model}` : ""
                      })`
                }
              >
                {job.fallback_used ? `FB·${tierMeta.shortLabel}` : tierMeta.label}
              </span>
              {job.is_rereview && (
                <span
                  className="px-1.5 py-0.2 rounded-full text-[9.5px] font-mono-code font-bold shrink-0"
                  style={{
                    background: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  R{job.review_round ?? 2}
                </span>
              )}
              {evidenceBadge && (
                <span
                  className="px-1.5 py-0.2 rounded-full text-[9.5px] font-bold shrink-0"
                  style={{
                    background:
                      evidenceBadge.tone === "ready"
                        ? "var(--ready-soft)"
                        : "var(--warn-soft)",
                    color:
                      evidenceBadge.tone === "ready"
                        ? "var(--ready-fg)"
                        : "var(--warn-fg)",
                  }}
                >
                  {evidenceBadge.label}
                </span>
              )}
              {autoAckCountdown && (
                <span
                  className="px-1.5 py-0.2 rounded-full text-[9.5px] font-mono-code font-semibold shrink-0"
                  style={{
                    background: "var(--pill-bg)",
                    color: "var(--text-secondary)",
                    border: "1px solid var(--pill-border)",
                  }}
                  title="수동 확인이 없으면 10분 후 자동 확인·세션 종료·Worktree 정리가 진행됩니다 (터미널 열람·작업 중에는 자동 유예)"
                >
                  {autoAckCountdown}
                </span>
              )}
            </div>

            <div
              className="text-[12px] font-semibold truncate mt-0.5"
              style={{ color: "var(--text-primary)" }}
              title={job.pr_title}
            >
              {job.pr_title || `PR #${job.pr_number}`}
            </div>

            <div
              className="text-[10.5px] font-mono-code truncate"
              style={{ color: "var(--text-muted)" }}
            >
              {job.project_name} · @{job.author_id}
              {job.agent_id ? ` · ${job.agent_id}` : ""}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <span
            className="text-[10px] font-mono-code tabular-nums"
            style={{
              color: progressVis ? progressVis.color : "var(--text-faint)",
            }}
          >
            {durationMs != null
              ? formatReviewDurationShort(durationMs)
              : isReviewing
              ? formatElapsed(elapsedMs)
              : formatCompactElapsed(Math.max(0, nowMs - job.created_ms))}
          </span>
          {job.pr_url && (
            <button
              type="button"
              onClick={() => void openExternalUrl(job.pr_url)}
              title="GitHub에서 PR 열기"
              className="p-0.5 rounded-full hover:bg-black/15 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Live 1-line digest / retry / error info */}
      {isReviewing && digestDetail && (
        <div
          className="pl-[30px] text-[11px] flex items-center gap-1 min-w-0"
          style={{
            color: isBlockedPermission ? "var(--warn-fg)" : "var(--text-secondary)",
          }}
        >
          {isBlockedPermission && (
            <span className="shrink-0">권한 승인 대기 중 ·</span>
          )}
          <LiveDigestLine
            digest={digestDetail.digest}
            stage={digestDetail.stage}
            fallbackText="리뷰 진행 중..."
            className="min-w-0 flex-1"
          />
        </div>
      )}

      {retryCountdown && (
        <div
          className="pl-[30px] text-[10.5px]"
          style={{ color: "var(--warn-fg)" }}
        >
          일시 장애로 {retryCountdown} 자동 재시도 대기 중
          {job.last_error ? ` · ${job.last_error}` : ""}
        </div>
      )}

      {job.phase === "failed" && job.last_error && (
        <div
          className="ml-[30px] rounded-lg px-2 py-1 text-[10.5px] leading-snug"
          style={{
            background: "var(--action-soft)",
            color: "var(--action-fg)",
          }}
        >
          {job.last_error}
        </div>
      )}

      {/* Action Buttons Row */}
      <div className="flex items-center justify-between gap-1.5 pl-[30px] flex-wrap pt-0.5">
        <div className="flex items-center gap-1 flex-wrap">
          {isBlockedPermission && job.terminal_address && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onApproveTerminal(job.terminal_address!)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-bold cursor-pointer disabled:opacity-40"
              style={{
                background: "var(--warn-soft)",
                border: "1px solid var(--warn-border)",
                color: "var(--warn-fg)",
              }}
            >
              <ShieldCheck className="w-3 h-3" />
              <span>승인</span>
            </button>
          )}

          {canOpenTerminal && (
            <button
              type="button"
              onClick={() => onOpenTerminal(job)}
              title="연결된 AI 터미널 열기 (문제 확인 및 직접 개입)"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-bold cursor-pointer"
              style={{
                background: isTerminalSelected
                  ? "var(--accent)"
                  : "var(--pill-bg)",
                border: `1px solid ${
                  isTerminalSelected ? "var(--accent)" : "var(--pill-border)"
                }`,
                color: isTerminalSelected ? "#ffffff" : "var(--text-primary)",
              }}
            >
              <Terminal className="w-3 h-3" />
              <span>{isTerminalSelected ? "터미널 열림" : "터미널"}</span>
            </button>
          )}

          {job.report_path && (
            <button
              type="button"
              onClick={() => onOpenReport(job)}
              className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer"
              style={{ color: "var(--accent)" }}
            >
              <FileText className="w-3 h-3" />
              <span>MD</span>
            </button>
          )}

          {job.phase === "ready_for_ack" && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onAck(job)}
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-bold cursor-pointer disabled:opacity-40"
              style={{
                background: "var(--ready-soft)",
                border: "1px solid var(--ready-border)",
                color: "var(--ready-fg)",
              }}
            >
              <CheckCircle2 className="w-3 h-3" />
              <span>{isBusy ? "정리 중..." : "확인 & 정리"}</span>
            </button>
          )}

          {isRetryDeferred && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onRetryNow(job)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-bold cursor-pointer disabled:opacity-40"
              style={{
                background: "var(--warn-soft)",
                border: "1px solid var(--warn-border)",
                color: "var(--warn-fg)",
              }}
            >
              <RefreshCw className="w-3 h-3" />
              <span>지금 재시도</span>
            </button>
          )}

          {canRerun && !hasInFlightForSamePr && (
            <button
              type="button"
              disabled={isBusy || isRerunning}
              onClick={() => onRerun(job)}
              className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-40"
              style={{ color: "var(--text-secondary)" }}
            >
              <RefreshCw
                className={`w-3 h-3 ${isRerunning ? "animate-spin" : ""}`}
              />
              <span>{job.phase === "failed" ? "재시도" : "재-리뷰"}</span>
            </button>
          )}
        </div>

        <button
          type="button"
          disabled={isBusy}
          onClick={() => onCancel(job)}
          title={
            isDeleteFailed
              ? "삭제 실패로 멈춘 항목 강제 제거"
              : job.phase === "failed"
              ? "삭제"
              : "작업 취소 및 정리"
          }
          className="p-1 rounded-full hover:bg-black/15 cursor-pointer disabled:opacity-40 shrink-0"
          style={{ color: isDeleteFailed ? "var(--warn-fg)" : "var(--text-faint)" }}
        >
          <X className="w-3 h-3" />
        </button>
      </div>

      {/* Bottom 2px GPU-only Progress Hairline while reviewing */}
      {isReviewing && progressVis && (
        <div className="pointer-events-none absolute left-0 right-0 bottom-0 h-[2px] overflow-hidden">
          <div
            className="h-full w-full"
            style={{
              transform: `scaleX(${clampedScale})`,
              transformOrigin: "left center",
              backgroundColor: progressVis.color,
              opacity: 0.72,
              transition: "transform 600ms ease, background-color 600ms ease",
            }}
          />
        </div>
      )}
    </div>
  );
});
