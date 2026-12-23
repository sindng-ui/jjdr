import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { retryAutoReviewNow } from "../../services/tauriTeamBridge";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { isAutoAckCandidate } from "../../utils/teamReviews";
import { normalizePath } from "../../workers/dashboardLogic";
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
  nowMs?: number;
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
    nowMs,
  }: ZenIncomingReviewsColumnProps) {
    const ackTeardownMode = useAppStore(
      (s) => s.settings.team?.ack_teardown_mode ?? "on_ack"
    );
    const autoAckEnabled = ackTeardownMode !== "manual";
    const [busyId, setBusyId] = useState<string | null>(null);
    const [rerunningId, setRerunningId] = useState<string | null>(null);
    const [clearingHistory, setClearingHistory] = useState(false);
    const [completedFilter, setCompletedFilter] = useState<CompletedFilterState>(
      () => createDefaultCompletedFilter()
    );
    const [debouncedQuery, setDebouncedQuery] = useState("");
    const [viewPrefs, setViewPrefs] = useState(() => readCompletedViewPrefs());
    const viewPrefsRef = useRef(viewPrefs);
    viewPrefsRef.current = viewPrefs;

    // Debounce completed search text (120ms) while keeping empty clear instant
    useEffect(() => {
      if (!completedFilter.query) {
        setDebouncedQuery("");
        return;
      }
      const timer = setTimeout(() => setDebouncedQuery(completedFilter.query), 120);
      return () => clearTimeout(timer);
    }, [completedFilter.query]);

    const effectiveCompletedFilter = useMemo(
      () =>
        debouncedQuery === completedFilter.query
          ? completedFilter
          : { ...completedFilter, query: debouncedQuery },
      [completedFilter, debouncedQuery]
    );

    const handleResetCompletedFilter = useCallback(() => {
      setCompletedFilter(createDefaultCompletedFilter());
      setDebouncedQuery("");
    }, []);

    const handleChangeGroupBy = useCallback((groupBy: CompletedGroupBy) => {
      const next = { ...viewPrefsRef.current, groupBy };
      viewPrefsRef.current = next;
      setViewPrefs(next);
      writeCompletedViewPrefs(next);
    }, []);

    const handleChangePrSort = useCallback((prSort: CompletedPrSort) => {
      const next = { ...viewPrefsRef.current, prSort };
      viewPrefsRef.current = next;
      setViewPrefs(next);
      writeCompletedViewPrefs(next);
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
        effectiveCompletedFilter,
        completedSummary.prCountsByKey
      );
    }, [historyOpen, completedJobs, effectiveCompletedFilter, completedSummary]);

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

    const handleAck = useCallback(async (job: AutoReviewJob) => {
      setBusyId(job.request_id);
      try {
        await ackAutoReviewJob(job.request_id);
        useUiStore
          .getState()
          .showToast(
            `PR #${job.pr_number} 리뷰 결재 완료 · 임시 Worktree 정리 중`,
            "success",
            2200
          );
      } catch (err) {
        useUiStore.getState().showToast(`결재 실패: ${String(err)}`, "error");
      } finally {
        setBusyId(null);
      }
    }, []);

    const handleRerunAsRereview = useCallback(async (job: AutoReviewJob) => {
      setBusyId(job.request_id);
      setRerunningId(job.request_id);
      try {
        const started = await rerunAutoReviewAsRereview(job.request_id);
        const round = started.review_round ?? 2;
        const spec = started.model
          ? `${started.agent_id} · ${started.model}`
          : started.agent_id;
        useUiStore
          .getState()
          .showToast(
            started.is_rereview
              ? `PR #${started.pr_number} 재-리뷰 #${round} 시작 (${spec})`
              : `PR #${started.pr_number} 1회차 리뷰 재시도 시작 (${spec})`,
            "success",
            2600
          );
      } catch (err) {
        useUiStore
          .getState()
          .showToast(`재-리뷰 실행 실패: ${String(err)}`, "error", 2800);
      } finally {
        setBusyId(null);
        setRerunningId(null);
      }
    }, []);

    const handleCancel = useCallback(async (job: AutoReviewJob) => {
      setBusyId(job.request_id);
      try {
        await cancelAutoReviewJob(job.request_id);
        useUiStore
          .getState()
          .showToast(
            job.phase === "acked" || job.phase === "failed"
              ? `PR #${job.pr_number} 리뷰 이력을 삭제했습니다`
              : `PR #${job.pr_number} 자동 리뷰를 취소했습니다`,
            "info",
            1800
          );
      } catch (err) {
        useUiStore.getState().showToast(`삭제 실패: ${String(err)}`, "error");
      } finally {
        setBusyId(null);
      }
    }, []);

    const handleRetryNow = useCallback(async (job: AutoReviewJob) => {
      setBusyId(job.request_id);
      setRerunningId(job.request_id);
      try {
        await retryAutoReviewNow(job.request_id);
        useUiStore
          .getState()
          .showToast(
            `PR #${job.pr_number} 자동 리뷰를 지금 바로 재시도합니다`,
            "info",
            2200
          );
      } catch (err) {
        useUiStore
          .getState()
          .showToast(`즉시 재시도 실패: ${String(err)}`, "error", 2800);
      } finally {
        setBusyId(null);
        setRerunningId(null);
      }
    }, []);

    const handleClearCompleted = async (e: React.MouseEvent) => {
      e.stopPropagation();
      const targets = completedIsFiltered ? filteredCompletedJobs : completedJobs;
      if (targets.length === 0 || clearingHistory) return;
      setClearingHistory(true);
      try {
        const ids = targets.map((j) => j.request_id);
        let succeeded = 0;
        let failed = 0;
        let cursor = 0;
        const CONCURRENCY = 4;
        const workers = Array.from(
          { length: Math.min(CONCURRENCY, ids.length) },
          async () => {
            while (cursor < ids.length) {
              const id = ids[cursor++];
              try {
                await cancelAutoReviewJob(id);
                succeeded += 1;
              } catch {
                failed += 1;
              }
            }
          }
        );
        await Promise.all(workers);
        const ui = useUiStore.getState();
        if (failed > 0) {
          ui.showToast(
            `완료 이력 ${succeeded}건 삭제 (${failed}건 실패)`,
            "error",
            2200
          );
        } else {
          ui.showToast(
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
          useUiStore
            .getState()
            .showToast(
              "완료된 리뷰 요약 마크다운을 클립보드에 복사했습니다",
              "success",
              2000
            );
        })
        .catch((err) => {
          useUiStore
            .getState()
            .showToast(`클립보드 복사 실패: ${String(err)}`, "error");
        });
    }, [completedFilter.period, filteredCompletedJobs]);

    const handleOpenReport = useCallback((job: AutoReviewJob) => {
      if (!job.report_path) return;
      const root = job.worktree_path || job.repo_path;
      useUiStore.getState().setMarkdownViewerTarget({
        absolutePath: job.report_path,
        relativePath: `.jjdr-review-pr${job.pr_number}.md`,
        projectName: `${job.project_name} · PR #${job.pr_number} Review`,
        rootPath: root,
      });
    }, []);

    const handleOpenPreservedTerminal = useCallback((job: AutoReviewJob) => {
      const ui = useUiStore.getState();
      ui.setViewMode("radar");
      const cardKey = job.worktree_path
        ? `wt::${job.project_id}::${normalizePath(job.worktree_path)}`
        : null;
      ui.selectCardAndAttach({
        cardKey,
        address: job.terminal_address ?? null,
        attach: Boolean(job.terminal_address),
        focusTerminal: Boolean(job.terminal_address),
      });
    }, []);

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
                      autoAckEnabled={autoAckEnabled}
                      nowMs={
                        (job.phase === "queued" && job.next_retry_ms != null) ||
                        (autoAckEnabled && isAutoAckCandidate(job))
                          ? nowMs
                          : undefined
                      }
                      isBusy={busyId === job.request_id || clearingHistory}
                      isRerunning={rerunningId === job.request_id}
                      hasInFlightForSamePr={inFlightPrKeys.has(
                        prKeyForJob(job)
                      )}
                      onOpenReport={handleOpenReport}
                      onOpenTerminal={handleOpenPreservedTerminal}
                      onAck={handleAck}
                      onRerunAsRereview={handleRerunAsRereview}
                      onRetryNow={handleRetryNow}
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
