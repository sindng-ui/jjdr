import React, { useCallback, useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import type { AutoReviewJob } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  cancelAutoReviewJob,
  listAutoReviewJobs,
  openExternalUrl,
  rerunAutoReviewAsRereview,
} from "../../services/tauriBridge";
import {
  filterCompletedJobs,
  formatCompletedReviewsMarkdown,
  formatReviewDurationShort,
  getJobDurationMs,
  summarizeCompletedJobs,
  type CompletedPeriodFilter,
} from "../../utils/incomingCompletedFilter";
import {
  normalizeReviewModelTier,
  REVIEW_MODEL_TIER_META,
} from "../../utils/teamReviews";

interface ReviewOnlyCompletedSectionProps {
  completedJobs: AutoReviewJob[];
  completedTodayCount: number;
}

/**
 * Collapsible Completed Auto-Review history section at bottom of Review-Only dashboard.
 * Zero-cost when collapsed (no filtering or list DOM mounted until expanded).
 */
export const ReviewOnlyCompletedSection = React.memo(
  function ReviewOnlyCompletedSection({
    completedJobs,
    completedTodayCount,
  }: ReviewOnlyCompletedSectionProps) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [period, setPeriod] = useState<CompletedPeriodFilter>("all");
    const [clearing, setClearing] = useState(false);
    const [rerunningId, setRerunningId] = useState<string | null>(null);
    const showToast = useUiStore((s) => s.showToast);
    const setMarkdownViewerTarget = useUiStore(
      (s) => s.setMarkdownViewerTarget
    );

    const filtered = useMemo(() => {
      if (!open) return [];
      const stats = summarizeCompletedJobs(completedJobs);
      return filterCompletedJobs(
        completedJobs,
        {
          query,
          period,
          tier: "all",
          fallbackOnly: false,
          rereviewOnly: false,
          mdOnly: false,
        },
        stats.prCountsByKey
      );
    }, [open, completedJobs, query, period]);

    const handleCopyMd = useCallback(async () => {
      if (filtered.length === 0) return;
      const md = formatCompletedReviewsMarkdown(filtered);
      try {
        await navigator.clipboard.writeText(md);
        showToast(`완료 이력 ${filtered.length}건 Markdown 복사됨`, "success", 1600);
      } catch {
        showToast("클립보드 복사 실패", "error");
      }
    }, [filtered, showToast]);

    const handleClearFiltered = useCallback(async () => {
      if (clearing || filtered.length === 0) return;
      setClearing(true);
      try {
        // Bounded batch concurrency (4) per performance guardrails
        const queue = [...filtered];
        const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
          while (queue.length > 0) {
            const job = queue.shift();
            if (!job) break;
            await cancelAutoReviewJob(job.request_id).catch(() => {});
          }
        });
        await Promise.all(workers);
        const jobs = await listAutoReviewJobs().catch(() => null);
        if (jobs) useAppStore.getState().setAutoReviewJobs(jobs);
        showToast(`완료 이력 ${filtered.length}건 정리됨`, "info", 1600);
      } finally {
        setClearing(false);
      }
    }, [clearing, filtered, showToast]);

    const handleRerun = useCallback(
      async (job: AutoReviewJob) => {
        setRerunningId(job.request_id);
        try {
          await rerunAutoReviewAsRereview(job.request_id);
          showToast(`PR #${job.pr_number} 재-리뷰 시작`, "success", 1800);
        } catch (err) {
          showToast(`재-리뷰 실패: ${String(err)}`, "error", 2800);
        } finally {
          setRerunningId(null);
        }
      },
      [showToast]
    );

    if (completedJobs.length === 0) return null;

    return (
      <section className="space-y-1.5 pt-1">
        <button
          type="button"
          onClick={() => setOpen((p) => !p)}
          className="w-full flex items-center justify-between gap-2 px-1 py-1 text-[11px] font-semibold cursor-pointer hover:opacity-90"
          style={{ color: "var(--text-muted)" }}
        >
          <span className="inline-flex items-center gap-1.5">
            <ChevronRight
              className={`w-3.5 h-3.5 transition-transform ${
                open ? "rotate-90" : ""
              }`}
            />
            <CheckCircle2
              className="w-3.5 h-3.5"
              style={{ color: "var(--ready-fg)" }}
            />
            <span>완료된 리뷰 이력</span>
            <span
              className="font-mono-code text-[10.5px] tabular-nums"
              style={{ color: "var(--text-faint)" }}
            >
              오늘 {completedTodayCount} · 총 {completedJobs.length}
            </span>
          </span>
        </button>

        {open && (
          <div
            className="rounded-2xl p-2.5 space-y-2"
            style={{
              background: "var(--card-idle-bg)",
              border: "1px solid var(--divider)",
            }}
          >
            {/* Compact Toolbar */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <div
                className="flex-1 min-w-[140px] flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px]"
                style={{
                  background: "var(--input-bg)",
                  border: "1px solid var(--input-border)",
                }}
              >
                <Search
                  className="w-3 h-3 shrink-0"
                  style={{ color: "var(--text-faint)" }}
                />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="PR#, 제목, @작성자..."
                  className="flex-1 min-w-0 bg-transparent focus:outline-none text-[11px]"
                  style={{ color: "var(--text-primary)" }}
                />
              </div>
              {(["all", "today", "week"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPeriod(p)}
                  className="px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer"
                  style={
                    period === p
                      ? {
                          background: "var(--pill-active-bg)",
                          color: "var(--pill-active-fg)",
                        }
                      : { color: "var(--text-muted)" }
                  }
                >
                  {p === "all" ? "전체" : p === "today" ? "오늘" : "7일"}
                </button>
              ))}
              <button
                type="button"
                onClick={() => void handleCopyMd()}
                title="필터된 완료 이력 Markdown 표 복사"
                className="jjdr-pill p-1 rounded-full cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                <Copy className="w-3 h-3" />
              </button>
              <button
                type="button"
                disabled={clearing || filtered.length === 0}
                onClick={() => void handleClearFiltered()}
                title="필터된 이력 비우기"
                className="jjdr-pill p-1 rounded-full cursor-pointer disabled:opacity-40"
                style={{ color: "var(--text-muted)" }}
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>

            {filtered.length === 0 ? (
              <div
                className="text-[11px] px-1 py-2 text-center"
                style={{ color: "var(--text-faint)" }}
              >
                조건에 맞는 완료 이력이 없습니다.
              </div>
            ) : (
              <div className="space-y-1 max-h-[260px] overflow-y-auto pr-0.5">
                {filtered.slice(0, 30).map((job) => {
                  const tier = normalizeReviewModelTier(
                    job.actual_tier ??
                      (job.fallback_used ? "low" : job.requested_tier)
                  );
                  const tierMeta = REVIEW_MODEL_TIER_META[tier];
                  const durMs = getJobDurationMs(job);
                  return (
                    <div
                      key={job.request_id}
                      className="rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                      style={{
                        background: "var(--card-bg)",
                        border: "1px solid var(--divider)",
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="font-mono-code font-bold shrink-0"
                            style={{ color: "var(--ready-fg)" }}
                          >
                            #{job.pr_number}
                          </span>
                          <span
                            className="truncate font-medium"
                            style={{ color: "var(--text-primary)" }}
                            title={job.pr_title}
                          >
                            {job.pr_title}
                          </span>
                        </div>
                        <div
                          className="flex items-center gap-1.5 text-[10px] font-mono-code mt-0.5"
                          style={{ color: "var(--text-faint)" }}
                        >
                          <span className="truncate">
                            {job.project_name} · @{job.author_id}
                          </span>
                          <span
                            className="px-1 py-0.2 rounded text-[9px] font-sans font-bold shrink-0"
                            style={{
                              background: tierMeta.bg,
                              color: tierMeta.fg,
                            }}
                          >
                            {tierMeta.shortLabel}
                          </span>
                          {durMs != null && (
                            <span className="shrink-0">
                              {formatReviewDurationShort(durMs)}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {job.report_path && (
                          <button
                            type="button"
                            onClick={() =>
                              setMarkdownViewerTarget({
                                absolutePath: job.report_path!,
                                relativePath: `PR-${job.pr_number}-review.md`,
                                projectName: job.project_name || "Review",
                                rootPath: job.worktree_path || "",
                              })
                            }
                            className="jjdr-pill px-1.5 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer inline-flex items-center gap-0.5"
                            style={{ color: "var(--accent)" }}
                          >
                            <FileText className="w-2.5 h-2.5" />
                            <span>MD</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={rerunningId === job.request_id}
                          onClick={() => void handleRerun(job)}
                          title="재-리뷰 실행"
                          className="p-1 rounded-full hover:bg-black/15 cursor-pointer disabled:opacity-40"
                          style={{ color: "var(--text-muted)" }}
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${
                              rerunningId === job.request_id ? "animate-spin" : ""
                            }`}
                          />
                        </button>
                        {job.pr_url && (
                          <button
                            type="button"
                            onClick={() => void openExternalUrl(job.pr_url)}
                            title="GitHub 열기"
                            className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
                            style={{ color: "var(--text-muted)" }}
                          >
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>
    );
  }
);
