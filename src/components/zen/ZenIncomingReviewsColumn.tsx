import React, { useCallback, useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Inbox,
  Trash2,
} from "lucide-react";
import type { AutoReviewJob } from "../../types/domain";
import {
  ackAutoReviewJob,
  cancelAutoReviewJob,
  rerunAutoReviewAsRereview,
} from "../../services/tauriBridge";
import { useUiStore } from "../../store/useUiStore";
import {
  createDefaultCompletedFilter,
  filterCompletedJobs,
  formatCompletedReviewsMarkdown,
  hasActiveCompletedFilter,
  readCompletedViewPrefs,
  summarizeCompletedJobs,
  writeCompletedViewPrefs,
  type CompletedFilterState,
  type CompletedGroupBy,
  type CompletedPrSort,
} from "../../utils/incomingCompletedFilter";
import { ZenIncomingCompletedGroups } from "./ZenIncomingCompletedGroups";
import { ZenIncomingCompletedToolbar } from "./ZenIncomingCompletedToolbar";
import { ZenIncomingReviewCard } from "./ZenIncomingReviewCard";

interface ZenIncomingReviewsColumnProps {
  activeJobs: AutoReviewJob[];
  completedJobs: AutoReviewJob[];
  completedTodayCount: number;
  historyOpen: boolean;
  onToggleHistory: () => void;
  receivingOff?: boolean;
}

function prKeyForJob(job: AutoReviewJob): string {
  return `${job.repo_url.toLowerCase()}#${job.pr_number}`;
}

export const ZenIncomingReviewsColumn = React.memo(
  function ZenIncomingReviewsColumn({
    activeJobs,
    completedJobs,
    completedTodayCount,
    historyOpen,
    onToggleHistory,
    receivingOff = false,
  }: ZenIncomingReviewsColumnProps) {
    const showToast = useUiStore((s) => s.showToast);
    const setMarkdownViewerTarget = useUiStore((s) => s.setMarkdownViewerTarget);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [rerunningId, setRerunningId] = useState<string | null>(null);
    const [clearingHistory, setClearingHistory] = useState(false);
    const [completedFilter, setCompletedFilter] = useState<CompletedFilterState>(
      () => createDefaultCompletedFilter()
    );
    const [viewPrefs, setViewPrefs] = useState(() => readCompletedViewPrefs());

    const handleResetCompletedFilter = useCallback(() => {
      setCompletedFilter(createDefaultCompletedFilter());
    }, []);

    const handleChangeGroupBy = useCallback((groupBy: CompletedGroupBy) => {
      setViewPrefs((prev) => {
        const next = { ...prev, groupBy };
        writeCompletedViewPrefs(next);
        return next;
      });
    }, []);

    const handleChangePrSort = useCallback((prSort: CompletedPrSort) => {
      setViewPrefs((prev) => {
        const next = { ...prev, prSort };
        writeCompletedViewPrefs(next);
        return next;
      });
    }, []);

    // 0-cost skip when Completed section is collapsed
    const completedSummary = useMemo(
      () => (historyOpen ? summarizeCompletedJobs(completedJobs) : null),
      [historyOpen, completedJobs]
    );
    const filteredCompletedJobs = useMemo(() => {
      if (!historyOpen || !completedSummary) return completedJobs;
      return filterCompletedJobs(
        completedJobs,
        completedFilter,
        completedSummary.prCountsByKey
      );
    }, [historyOpen, completedJobs, completedFilter, completedSummary]);

    const completedIsFiltered = useMemo(
      () => hasActiveCompletedFilter(completedFilter),
      [completedFilter]
    );

    const inFlightPrKeys = useMemo(() => {
      const set = new Set<string>();
      for (const job of activeJobs) {
        if (
          job.phase === "queued" ||
          job.phase === "creating_wt" ||
          job.phase === "reviewing"
        ) {
          set.add(prKeyForJob(job));
        }
      }
      return set;
    }, [activeJobs]);

    const handleAck = useCallback(
      async (job: AutoReviewJob) => {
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
      },
      [showToast]
    );

    const handleRerunAsRereview = useCallback(
      async (job: AutoReviewJob) => {
        setBusyId(job.request_id);
        setRerunningId(job.request_id);
        try {
          const started = await rerunAutoReviewAsRereview(job.request_id);
          const round = started.review_round ?? 2;
          const spec = started.model
            ? `${started.agent_id} · ${started.model}`
            : started.agent_id;
          showToast(
            started.is_rereview
              ? `PR #${started.pr_number} 재-리뷰 #${round} 시작 (${spec})`
              : `PR #${started.pr_number} 1회차 리뷰 재시도 시작 (${spec})`,
            "success",
            2600
          );
        } catch (err) {
          showToast(`재-리뷰 실행 실패: ${String(err)}`, "error", 2800);
        } finally {
          setBusyId(null);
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
      },
      [showToast]
    );

    const handleClearCompleted = async (e: React.MouseEvent) => {
      e.stopPropagation();
      const targets = completedIsFiltered ? filteredCompletedJobs : completedJobs;
      if (targets.length === 0 || clearingHistory) return;
      setClearingHistory(true);
      try {
        const ids = targets.map((j) => j.request_id);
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
            completedIsFiltered
              ? `필터된 완료 이력 ${succeeded}건을 삭제했습니다`
              : `완료된 자동 리뷰 이력 ${succeeded}건을 삭제했습니다`,
            "info",
            1800
          );
        }
      } finally {
        setClearingHistory(false);
      }
    };

    const handleCopyCompletedMarkdown = useCallback(() => {
      const periodLabel =
        completedFilter.period === "today"
          ? "오늘"
          : completedFilter.period === "week"
          ? "최근 7일"
          : "전체";
      const md = formatCompletedReviewsMarkdown(
        filteredCompletedJobs,
        periodLabel
      );
      void navigator.clipboard
        .writeText(md)
        .then(() => {
          showToast(
            "완료된 리뷰 요약 마크다운을 클립보드에 복사했습니다",
            "success",
            2000
          );
        })
        .catch((err) => {
          showToast(`클립보드 복사 실패: ${String(err)}`, "error");
        });
    }, [completedFilter.period, filteredCompletedJobs, showToast]);

    const handleOpenReport = useCallback(
      (job: AutoReviewJob) => {
        if (!job.report_path) return;
        const root = job.worktree_path || job.repo_path;
        setMarkdownViewerTarget({
          absolutePath: job.report_path,
          relativePath: `.jjdr-review-pr${job.pr_number}.md`,
          projectName: `${job.project_name} · PR #${job.pr_number} Review`,
          rootPath: root,
        });
      },
      [setMarkdownViewerTarget]
    );

    const totalCount = activeJobs.length + completedJobs.length;

    return (
      <section className="flex flex-col min-h-0 rounded-2xl overflow-hidden jjdr-tray">
        <div
          className="px-4 py-2.5 flex items-center justify-between gap-2 shrink-0"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Inbox
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--ready-fg)" }}
            />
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
          {receivingOff && (
            <div
              className="rounded-xl px-3 py-2 text-[11px] leading-snug"
              style={{
                background: "var(--warn-soft)",
                border: "1px solid var(--warn-border)",
                color: "var(--warn-fg)",
              }}
            >
              <strong>Receiving OFF</strong> · 나에게 온 신규 리뷰는 받지 않고 리뷰 요청(Outgoing)만 사용 중입니다. 이미 진행 중인 리뷰는 끝까지 완료됩니다.
            </div>
          )}
          {totalCount === 0 ? (
            <div className="py-10 px-4 text-center space-y-2">
              <p
                className="text-xs font-semibold"
                style={{ color: "var(--text-secondary)" }}
              >
                {receivingOff
                  ? "현재 자동 리뷰 수신이 꺼져 있습니다 (Receiving OFF)"
                  : "현재 진행 중이거나 대기 중인 자동 리뷰가 없습니다"}
              </p>
              <p
                className="text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                {receivingOff
                  ? "상단 Receiving ON을 누르면 그 시점 이후 요청되는 PR부터 자동 리뷰합니다."
                  : "팀원이 리뷰를 요청하면 이곳과 Zen Inbox에 실시간으로 표시됩니다."}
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
                  {activeJobs.map((job) => (
                    <ZenIncomingReviewCard
                      key={job.request_id}
                      job={job}
                      isBusy={busyId === job.request_id || clearingHistory}
                      isRerunning={rerunningId === job.request_id}
                      hasInFlightForSamePr={inFlightPrKeys.has(
                        prKeyForJob(job)
                      )}
                      onOpenReport={handleOpenReport}
                      onAck={handleAck}
                      onRerunAsRereview={handleRerunAsRereview}
                      onCancel={handleCancel}
                    />
                  ))}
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
                      disabled={
                        clearingHistory ||
                        busyId !== null ||
                        (completedIsFiltered && filteredCompletedJobs.length === 0)
                      }
                      onClick={(e) => void handleClearCompleted(e)}
                      title={
                        completedIsFiltered
                          ? `필터된 완료 이력 ${filteredCompletedJobs.length}건만 삭제`
                          : "완료된 자동 리뷰 이력 모두 삭제"
                      }
                      className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-40 shrink-0"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                      <span>
                        {completedIsFiltered
                          ? `Clear (${filteredCompletedJobs.length})`
                          : "Clear"}
                      </span>
                    </button>
                  </div>

                  {historyOpen && completedSummary && (
                    <div className="space-y-2.5 pt-2">
                      <ZenIncomingCompletedToolbar
                        summary={completedSummary}
                        filteredCount={filteredCompletedJobs.length}
                        filter={completedFilter}
                        groupBy={viewPrefs.groupBy}
                        prSort={viewPrefs.prSort}
                        onChangeFilter={setCompletedFilter}
                        onResetFilter={handleResetCompletedFilter}
                        onChangeGroupBy={handleChangeGroupBy}
                        onChangePrSort={handleChangePrSort}
                        onCopyMarkdown={handleCopyCompletedMarkdown}
                      />
                      <ZenIncomingCompletedGroups
                        jobs={filteredCompletedJobs}
                        groupBy={viewPrefs.groupBy}
                        prSort={viewPrefs.prSort}
                        busyId={busyId}
                        rerunningId={rerunningId}
                        clearingHistory={clearingHistory}
                        inFlightPrKeys={inFlightPrKeys}
                        onOpenReport={handleOpenReport}
                        onAck={handleAck}
                        onRerunAsRereview={handleRerunAsRereview}
                        onCancel={handleCancel}
                      />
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
