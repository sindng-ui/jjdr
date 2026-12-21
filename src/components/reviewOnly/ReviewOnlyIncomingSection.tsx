import React, { useCallback, useMemo, useState } from "react";
import { Cpu } from "lucide-react";
import type { AutoReviewJob } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { useReviewOnlyUiStore } from "../../store/reviewOnlyUiStore";
import {
  ackAutoReviewJob,
  approveTerminal,
  cancelAutoReviewJob,
  listAutoReviewJobs,
  rerunAutoReviewAsRereview,
} from "../../services/tauriBridge";
import { retryAutoReviewNow } from "../../services/tauriTeamBridge";
import { ReviewOnlyIncomingRow } from "./ReviewOnlyIncomingRow";

interface ReviewOnlyIncomingSectionProps {
  activeJobs: AutoReviewJob[];
  receivingOff: boolean;
  nowMs: number;
}

export const ReviewOnlyIncomingSection = React.memo(
  function ReviewOnlyIncomingSection({
    activeJobs,
    receivingOff,
    nowMs,
  }: ReviewOnlyIncomingSectionProps) {
    const showToast = useUiStore((s) => s.showToast);
    const setMarkdownViewerTarget = useUiStore(
      (s) => s.setMarkdownViewerTarget
    );
    const setAutoReviewJobs = useAppStore((s) => s.setAutoReviewJobs);
    const ackTeardownMode = useAppStore(
      (s) => s.settings.team?.ack_teardown_mode ?? "on_ack"
    );
    const autoAckEnabled = ackTeardownMode !== "manual";

    const terminalTargetRequestId = useReviewOnlyUiStore(
      (s) => s.reviewTerminalTarget?.requestId ?? null
    );
    const openReviewTerminal = useReviewOnlyUiStore(
      (s) => s.openReviewTerminal
    );
    const closeReviewTerminal = useReviewOnlyUiStore(
      (s) => s.closeReviewTerminal
    );

    const [busyId, setBusyId] = useState<string | null>(null);
    const [rerunningId, setRerunningId] = useState<string | null>(null);

    const inFlightPrKeys = useMemo(() => {
      const set = new Set<string>();
      for (const j of activeJobs) {
        if (
          j.phase === "queued" ||
          j.phase === "creating_wt" ||
          j.phase === "reviewing"
        ) {
          set.add(`${j.repo_url.toLowerCase()}#${j.pr_number}`);
        }
      }
      return set;
    }, [activeJobs]);

    const handleOpenTerminal = useCallback(
      (job: AutoReviewJob) => {
        if (!job.terminal_address) {
          showToast("연결할 활성 터미널이 없습니다.", "info", 1800);
          return;
        }
        const curTarget = useReviewOnlyUiStore.getState().reviewTerminalTarget;
        if (
          curTarget?.requestId === job.request_id &&
          curTarget?.address === job.terminal_address
        ) {
          closeReviewTerminal();
          return;
        }
        openReviewTerminal(job.request_id, job.terminal_address);
      },
      [openReviewTerminal, closeReviewTerminal, showToast]
    );

    const handleApproveTerminal = useCallback(
      async (address: string) => {
        try {
          await approveTerminal(address);
          showToast("권한 승인 전송됨", "success", 1400);
        } catch (err) {
          showToast(`승인 실패: ${String(err)}`, "error");
        }
      },
      [showToast]
    );

    const handleOpenReport = useCallback(
      (job: AutoReviewJob) => {
        if (!job.report_path) return;
        setMarkdownViewerTarget({
          absolutePath: job.report_path,
          relativePath: `PR-${job.pr_number}-review.md`,
          projectName: job.project_name || "Auto-Review",
          rootPath: job.worktree_path || "",
        });
      },
      [setMarkdownViewerTarget]
    );

    const handleAck = useCallback(
      async (job: AutoReviewJob) => {
        setBusyId(job.request_id);
        try {
          await ackAutoReviewJob(job.request_id);
          if (
            useReviewOnlyUiStore.getState().reviewTerminalTarget?.requestId ===
            job.request_id
          ) {
            closeReviewTerminal();
          }
          const jobs = await listAutoReviewJobs().catch(() => null);
          if (jobs) setAutoReviewJobs(jobs);
          showToast(`PR #${job.pr_number} 확인 완료 · 워크트리 정리 중`, "success", 1800);
        } catch (err) {
          showToast(`확인 처리 실패: ${String(err)}`, "error", 3200);
        } finally {
          setBusyId(null);
        }
      },
      [closeReviewTerminal, setAutoReviewJobs, showToast]
    );

    const handleRetryNow = useCallback(
      async (job: AutoReviewJob) => {
        setBusyId(job.request_id);
        try {
          await retryAutoReviewNow(job.request_id);
          showToast(`PR #${job.pr_number} 즉시 재시도 시작`, "info", 1600);
        } catch (err) {
          showToast(`재시도 실패: ${String(err)}`, "error", 2800);
        } finally {
          setBusyId(null);
        }
      },
      [showToast]
    );

    const handleRerun = useCallback(
      async (job: AutoReviewJob) => {
        setRerunningId(job.request_id);
        try {
          await rerunAutoReviewAsRereview(job.request_id);
          showToast(`PR #${job.pr_number} 재실행 시작`, "success", 1800);
        } catch (err) {
          showToast(`재실행 실패: ${String(err)}`, "error", 3000);
        } finally {
          setRerunningId(null);
        }
      },
      [showToast]
    );

    const handleCancel = useCallback(
      async (job: AutoReviewJob) => {
        setBusyId(job.request_id);
        try {
          await cancelAutoReviewJob(job.request_id);
          if (
            useReviewOnlyUiStore.getState().reviewTerminalTarget?.requestId ===
            job.request_id
          ) {
            closeReviewTerminal();
          }
          const jobs = await listAutoReviewJobs().catch(() => null);
          if (jobs) setAutoReviewJobs(jobs);
          showToast(`PR #${job.pr_number} 항목이 정리되었습니다`, "info", 1600);
        } catch (err) {
          showToast(`취소/삭제 실패: ${String(err)}`, "error");
        } finally {
          setBusyId(null);
        }
      },
      [closeReviewTerminal, setAutoReviewJobs, showToast]
    );

    return (
      <section className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 px-1">
          <div
            className="inline-flex items-center gap-1.5 text-[11px] font-bold"
            style={{ color: "var(--text-muted)" }}
          >
            <Cpu className="w-3.5 h-3.5" style={{ color: "var(--ready-fg)" }} />
            <span>내 자동 리뷰</span>
            <span
              className="font-mono-code text-[10.5px] tabular-nums"
              style={{ color: "var(--text-faint)" }}
            >
              {activeJobs.length}
            </span>
          </div>
          {receivingOff && (
            <span
              className="text-[10px] font-bold px-2 py-0.2 rounded-full"
              style={{
                background: "var(--warn-soft)",
                color: "var(--warn-fg)",
              }}
            >
              수신 OFF
            </span>
          )}
        </div>

        {activeJobs.length === 0 ? (
          <div
            className="rounded-2xl px-3.5 py-3 text-[11.5px]"
            style={{
              background: "var(--card-idle-bg)",
              border: "1px solid var(--divider)",
              color: "var(--text-muted)",
            }}
          >
            {receivingOff
              ? "수신이 꺼져 있습니다. 상단 ON 버튼으로 새 리뷰 자동 수신을 켤 수 있어요."
              : "현재 실행 중이거나 확인 대기 중인 자동 리뷰가 없습니다."}
          </div>
        ) : (
          <div
            className="rounded-2xl overflow-hidden"
            style={{
              background: "var(--card-bg)",
              border: "1px solid var(--card-border)",
            }}
          >
            {activeJobs.map((job, idx) => (
              <ReviewOnlyIncomingRow
                key={job.request_id}
                job={job}
                autoAckEnabled={autoAckEnabled}
                nowMs={nowMs}
                isTerminalSelected={
                  terminalTargetRequestId === job.request_id
                }
                isBusy={busyId === job.request_id}
                isRerunning={rerunningId === job.request_id}
                hasInFlightForSamePr={inFlightPrKeys.has(
                  `${job.repo_url.toLowerCase()}#${job.pr_number}`
                )}
                hasTopDivider={idx > 0}
                onOpenTerminal={handleOpenTerminal}
                onApproveTerminal={handleApproveTerminal}
                onOpenReport={handleOpenReport}
                onAck={handleAck}
                onRetryNow={handleRetryNow}
                onRerun={handleRerun}
                onCancel={handleCancel}
              />
            ))}
          </div>
        )}
      </section>
    );
  }
);
