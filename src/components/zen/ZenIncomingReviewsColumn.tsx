import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Inbox,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type { AutoReviewJob } from "../../types/domain";
import {
  ackAutoReviewJob,
  cancelAutoReviewJob,
  openExternalUrl,
} from "../../services/tauriBridge";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { formatElapsed } from "../../utils/format";

interface ZenIncomingReviewsColumnProps {
  activeJobs: AutoReviewJob[];
  completedJobs: AutoReviewJob[];
  completedTodayCount: number;
  historyOpen: boolean;
  onToggleHistory: () => void;
  onPeekTerminal: (address: string) => void;
}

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

export const ZenIncomingReviewsColumn = React.memo(
  function ZenIncomingReviewsColumn({
    activeJobs,
    completedJobs,
    completedTodayCount,
    historyOpen,
    onToggleHistory,
    onPeekTerminal,
  }: ZenIncomingReviewsColumnProps) {
    const showToast = useUiStore((s) => s.showToast);
    const setMarkdownViewerTarget = useUiStore((s) => s.setMarkdownViewerTarget);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [clearingHistory, setClearingHistory] = useState(false);

    // Subscribe only to a primitive key of live matching terminal addresses on active jobs so streaming terminal output causes ZERO re-renders
    const liveReviewTerminalsKey = useAppStore((s) => {
      if (activeJobs.length === 0) return "";
      let key = "";
      for (const job of activeJobs) {
        const addr = job.terminal_address;
        if (addr && s.terminals[addr]?.state === "live") {
          key += `${addr}\0`;
        }
      }
      return key;
    });

    const liveReviewTerminalSet = useMemo(() => {
      if (!liveReviewTerminalsKey) return new Set<string>();
      return new Set(liveReviewTerminalsKey.split("\0").filter(Boolean));
    }, [liveReviewTerminalsKey]);

    const handleAck = async (job: AutoReviewJob) => {
      setBusyId(job.request_id);
      try {
        await ackAutoReviewJob(job.request_id);
        showToast(
          `PR #${job.pr_number} 리뷰 결재 완료 · 임시 Worktree 정리 중`,
          "success",
          2200
        );
      } catch (err) {
        showToast(`결재 실패: ${String(err)}`, "error");
      } finally {
        setBusyId(null);
      }
    };

    const handleCancel = async (job: AutoReviewJob) => {
      setBusyId(job.request_id);
      try {
        await cancelAutoReviewJob(job.request_id);
        showToast(
          job.phase === "acked" || job.phase === "failed"
            ? `PR #${job.pr_number} 리뷰 이력을 삭제했습니다`
            : `PR #${job.pr_number} 자동 리뷰를 취소했습니다`,
          "info",
          1800
        );
      } catch (err) {
        showToast(`삭제 실패: ${String(err)}`, "error");
      } finally {
        setBusyId(null);
      }
    };

    const handleClearCompleted = async (e: React.MouseEvent) => {
      e.stopPropagation();
      if (completedJobs.length === 0 || clearingHistory) return;
      setClearingHistory(true);
      try {
        const ids = completedJobs.map((j) => j.request_id);
        const results = await Promise.allSettled(
          ids.map((id) => cancelAutoReviewJob(id))
        );
        const succeeded = results.filter((r) => r.status === "fulfilled").length;
        const failed = results.length - succeeded;
        if (failed > 0) {
          showToast(
            `완료 이력 ${succeeded}건 삭제 (${failed}건 실패)`,
            "error",
            2200
          );
        } else {
          showToast(
            `완료된 자동 리뷰 이력 ${succeeded}건을 삭제했습니다`,
            "info",
            1800
          );
        }
      } finally {
        setClearingHistory(false);
      }
    };

    const handleOpenReport = (job: AutoReviewJob) => {
      if (!job.report_path) return;
      const root = job.worktree_path || job.repo_path;
      setMarkdownViewerTarget({
        absolutePath: job.report_path,
        relativePath: `.jjdr-review-pr${job.pr_number}.md`,
        projectName: `${job.project_name} · PR #${job.pr_number} Review`,
        rootPath: root,
      });
    };

    const renderJobCard = (job: AutoReviewJob) => {
      const meta = PHASE_META[job.phase] ?? PHASE_META.queued;
      const isBusy = busyId === job.request_id || clearingHistory;
      const liveTerminalAddr =
        job.terminal_address && liveReviewTerminalSet.has(job.terminal_address)
          ? job.terminal_address
          : null;

      return (
        <div
          key={job.request_id}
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
                <span>· {formatElapsed(Date.now() - job.created_ms)}</span>
                {job.fallback_used && (
                  <span style={{ color: "var(--warn-fg)" }}>· Fallback</span>
                )}
              </div>

              {job.last_error && (
                <div
                  className="mt-1.5 text-[11px] font-mono-code px-2.5 py-1 rounded-lg"
                  style={{
                    background: "var(--action-soft)",
                    color: "var(--action-fg)",
                  }}
                >
                  {job.last_error}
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
            {liveTerminalAddr && (
              <button
                type="button"
                onClick={() => onPeekTerminal(liveTerminalAddr)}
                className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
                style={{ color: "var(--run-fg)" }}
              >
                <Terminal className="w-3 h-3" />
                <span>Peek</span>
              </button>
            )}
            {job.report_path && (
              <button
                type="button"
                onClick={() => handleOpenReport(job)}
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
            {job.phase === "ready_for_ack" && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleAck(job)}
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
              job.phase === "acked") && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleCancel(job)}
                title={
                  job.phase === "acked" || job.phase === "failed"
                    ? "완료된 이력 삭제"
                    : "진행 중 리뷰 취소"
                }
                className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                style={{
                  color:
                    job.phase === "acked"
                      ? "var(--text-muted)"
                      : "var(--action-fg)",
                }}
              >
                <X className="w-3 h-3" />
                <span>
                  {job.phase === "acked" || job.phase === "failed"
                    ? "Delete"
                    : "Cancel"}
                </span>
              </button>
            )}
          </div>
        </div>
      );
    };

    const totalCount = activeJobs.length + completedJobs.length;

    return (
      <section className="flex flex-col min-h-0 rounded-2xl overflow-hidden jjdr-tray">
        <div
          className="px-4 py-2.5 flex items-center justify-between gap-2 shrink-0"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Inbox className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--ready-fg)" }} />
            <span
              className="text-xs font-bold truncate"
              style={{ color: "var(--text-primary)" }}
            >
              Incoming Auto-Reviews (나에게 온 리뷰)
            </span>
            <span
              className="text-[10.5px] font-mono-code px-1.5 py-0.5 rounded-full"
              style={{ background: "var(--pill-bg)", color: "var(--text-muted)" }}
              title="진행 중 / 결재 대기 항목 수"
            >
              {activeJobs.length}
            </span>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5">
          {totalCount === 0 ? (
            <div className="py-10 px-4 text-center space-y-2">
              <p className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
                현재 진행 중이거나 대기 중인 자동 리뷰가 없습니다
              </p>
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                팀원이 리뷰를 요청하면 이곳과 Zen Inbox에 실시간으로 표시됩니다.
              </p>
            </div>
          ) : (
            <>
              {/* Active / Focus Zone */}
              {activeJobs.length === 0 ? (
                <div
                  className="rounded-xl px-3.5 py-3 flex items-center gap-2 text-xs"
                  style={{
                    background: "var(--card-bg)",
                    border: "1px solid var(--card-border)",
                    color: "var(--text-muted)",
                  }}
                >
                  <CheckCircle2
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: "var(--ready-fg)" }}
                  />
                  <span>현재 처리할 자동 리뷰가 없습니다</span>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {activeJobs.map((job) => renderJobCard(job))}
                </div>
              )}

              {/* Bottom Collapsible Completed History */}
              {completedJobs.length > 0 && (
                <div
                  className="pt-2.5 mt-1"
                  style={{ borderTop: "1px solid var(--divider)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={onToggleHistory}
                      aria-expanded={historyOpen}
                      className="flex-1 min-w-0 inline-flex items-center gap-1.5 py-1 px-2 rounded-lg text-left cursor-pointer hover:bg-white/5 transition-colors"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {historyOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className="text-[11px] font-bold">Completed</span>
                      <span
                        className="text-[10.5px] font-mono-code truncate"
                        style={{ color: "var(--text-faint)" }}
                      >
                        Today {completedTodayCount} · Total {completedJobs.length}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={clearingHistory || busyId !== null}
                      onClick={(e) => void handleClearCompleted(e)}
                      title="완료된 자동 리뷰 이력만 모두 삭제"
                      className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-40 shrink-0"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                      <span>Clear</span>
                    </button>
                  </div>

                  {historyOpen && (
                    <div className="space-y-2 pt-2">
                      {completedJobs.map((job) => renderJobCard(job))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </section>
    );
  }
);
