import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Flame,
} from "lucide-react";
import type { AutoReviewJob } from "../../types/domain";
import { openExternalUrl } from "../../services/tauriBridge";
import { formatElapsed } from "../../utils/format";
import {
  formatReviewDurationShort,
  groupCompletedByCategory,
  groupCompletedByPr,
  type CompletedGroupBy,
  type CompletedPrSort,
} from "../../utils/incomingCompletedFilter";
import { REVIEW_MODEL_TIER_META } from "../../utils/teamReviews";
import { ZenIncomingReviewCard } from "./ZenIncomingReviewCard";

interface ZenIncomingCompletedGroupsProps {
  jobs: AutoReviewJob[];
  groupBy: CompletedGroupBy;
  prSort: CompletedPrSort;
  busyId: string | null;
  rerunningId: string | null;
  clearingHistory: boolean;
  inFlightPrKeys: ReadonlySet<string>;
  onOpenReport: (job: AutoReviewJob) => void;
  onAck: (job: AutoReviewJob) => void;
  onRerunAsRereview: (job: AutoReviewJob) => void;
  onCancel: (job: AutoReviewJob) => void;
}

const INITIAL_COMPLETED_PAGE_SIZE = 30;

function prKeyForJob(job: AutoReviewJob): string {
  return `${job.repo_url.toLowerCase()}#${job.pr_number}`;
}

export const ZenIncomingCompletedGroups = React.memo(
  function ZenIncomingCompletedGroups({
    jobs,
    groupBy,
    prSort,
    busyId,
    rerunningId,
    clearingHistory,
    inFlightPrKeys,
    onOpenReport,
    onAck,
    onRerunAsRereview,
    onCancel,
  }: ZenIncomingCompletedGroupsProps) {
    // Track explicit user expand/collapse overrides per `(groupBy::key)`
    const [toggleOverrides, setToggleOverrides] = useState<
      Record<string, boolean>
    >({});
    const [visibleLimit, setVisibleLimit] = useState(INITIAL_COMPLETED_PAGE_SIZE);

    useEffect(() => {
      setVisibleLimit(INITIAL_COMPLETED_PAGE_SIZE);
    }, [groupBy, prSort]);

    const toggleGroup = useCallback((scopedKey: string, currentOpen: boolean) => {
      setToggleOverrides((prev) => ({
        ...prev,
        [scopedKey]: !currentOpen,
      }));
    }, []);

    const isGroupOpen = useCallback(
      (scopedKey: string, defaultOpen: boolean) =>
        toggleOverrides[scopedKey] ?? defaultOpen,
      [toggleOverrides]
    );

    const prGroups = useMemo(() => {
      if (groupBy !== "pr") return [];
      return groupCompletedByPr(jobs, prSort);
    }, [jobs, groupBy, prSort]);

    const categoryGroups = useMemo(() => {
      if (groupBy !== "tier" && groupBy !== "author" && groupBy !== "project") {
        return [];
      }
      return groupCompletedByCategory(jobs, groupBy);
    }, [jobs, groupBy]);

    if (jobs.length === 0) {
      return (
        <div
          className="rounded-xl px-3.5 py-6 text-center text-[11px]"
          style={{
            background: "var(--card-bg)",
            border: "1px solid var(--card-border)",
            color: "var(--text-muted)",
          }}
        >
          조건에 일치하는 완료 이력이 없습니다.
        </div>
      );
    }

    const renderJobCards = (list: readonly AutoReviewJob[]) => {
      const visible = list.slice(0, visibleLimit);
      const remaining = list.length - visible.length;
      return (
        <div className="space-y-2">
          {visible.map((job) => (
            <ZenIncomingReviewCard
              key={job.request_id}
              job={job}
              isBusy={busyId === job.request_id || clearingHistory}
              isRerunning={rerunningId === job.request_id}
              hasInFlightForSamePr={inFlightPrKeys.has(prKeyForJob(job))}
              onOpenReport={onOpenReport}
              onAck={onAck}
              onRerunAsRereview={onRerunAsRereview}
              onCancel={onCancel}
            />
          ))}
          {remaining > 0 && (
            <button
              type="button"
              onClick={() =>
                setVisibleLimit((n) => n + INITIAL_COMPLETED_PAGE_SIZE)
              }
              className="w-full py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer jjdr-pill"
              style={{ color: "var(--text-secondary)" }}
            >
              더 보기 (+{Math.min(INITIAL_COMPLETED_PAGE_SIZE, remaining)} / 남은 {remaining}건)
            </button>
          )}
        </div>
      );
    };

    if (groupBy === "timeline") {
      return renderJobCards(jobs);
    }

    if (groupBy === "pr") {
      const visibleGroups = prGroups.slice(0, visibleLimit);
      const remainingGroups = prGroups.length - visibleGroups.length;
      return (
        <div className="space-y-2">
          {visibleGroups.map((g, idx) => {
            const scopedKey = `pr::${g.key}`;
            const open = isGroupOpen(scopedKey, idx === 0);
            const avgLabel = formatReviewDurationShort(g.avgDurationMs);

            return (
              <div
                key={g.key}
                className="rounded-2xl overflow-hidden"
                style={{
                  background: "var(--card-bg)",
                  border: "1px solid var(--card-border)",
                }}
              >
                <div className="flex items-start justify-between gap-2 p-2.5">
                  <button
                    type="button"
                    onClick={() => toggleGroup(scopedKey, open)}
                    aria-expanded={open}
                    className="flex-1 min-w-0 text-left flex items-start gap-1.5 cursor-pointer"
                  >
                    <span
                      className="mt-0.5 shrink-0"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {open ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className="text-[10.5px] font-mono-code font-bold px-2 py-0.5 rounded-full"
                          style={{
                            background:
                              g.count >= 2
                                ? "var(--accent-soft)"
                                : "var(--pill-bg)",
                            border: `1px solid ${
                              g.count >= 2
                                ? "var(--accent-border)"
                                : "var(--pill-border)"
                            }`,
                            color:
                              g.count >= 2
                                ? "var(--accent)"
                                : "var(--text-secondary)",
                          }}
                        >
                          {g.count}회
                        </span>
                        {g.isHotPr && (
                          <span
                            className="inline-flex items-center gap-0.5 text-[10px] font-mono-code font-bold px-1.5 py-0.5 rounded-full"
                            style={{
                              background: "var(--action-soft)",
                              border: "1px solid var(--action-border)",
                              color: "var(--action-fg)",
                            }}
                            title="3회 이상 반복 리뷰된 Hot PR"
                          >
                            <Flame className="w-2.5 h-2.5" />
                            <span>Hot ×{g.count}</span>
                          </span>
                        )}
                        <span
                          className="text-[10.5px] font-mono-code font-semibold"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {g.projectName} · PR #{g.prNumber}
                        </span>
                        <span
                          className="text-[10.5px] font-mono-code"
                          style={{ color: "var(--text-muted)" }}
                        >
                          by @{g.authorId}
                        </span>
                      </div>

                      <div
                        className="text-xs font-bold truncate"
                        style={{ color: "var(--text-primary)" }}
                        title={g.prTitle}
                      >
                        {g.prTitle || `PR #${g.prNumber}`}
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-mono-code">
                        {(["high", "medium", "low"] as const).map((tier) => {
                          const cnt = g.tierCounts[tier];
                          if (cnt === 0) return null;
                          const meta = REVIEW_MODEL_TIER_META[tier];
                          return (
                            <span
                              key={tier}
                              className="px-1.5 py-0.2 rounded-full font-bold"
                              style={{
                                background: meta.bg,
                                border: `1px solid ${meta.border}`,
                                color: meta.fg,
                              }}
                            >
                              {meta.label}×{cnt}
                            </span>
                          );
                        })}
                        {g.fallbackCount > 0 && (
                          <span
                            className="px-1.5 py-0.2 rounded-full font-bold"
                            style={{
                              background: "var(--warn-soft)",
                              border: "1px solid var(--warn-border)",
                              color: "var(--warn-fg)",
                            }}
                          >
                            Fallback×{g.fallbackCount}
                          </span>
                        )}
                        {g.avgDurationMs !== null && (
                          <span
                            className="inline-flex items-center gap-0.5"
                            style={{ color: "var(--text-muted)" }}
                          >
                            <Clock className="w-2.5 h-2.5" />
                            <span>평균 {avgLabel}</span>
                          </span>
                        )}
                        <span style={{ color: "var(--text-faint)" }}>
                          · 최근 {formatElapsed(Date.now() - g.latestUpdatedMs)}
                        </span>
                      </div>
                    </div>
                  </button>

                  {g.prUrl && (
                    <button
                      type="button"
                      onClick={() => void openExternalUrl(g.prUrl)}
                      title="GitHub에서 PR 열기"
                      className="jjdr-pill p-1.5 rounded-full cursor-pointer shrink-0"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {open && (
                  <div
                    className="px-2.5 pb-2.5 pt-2"
                    style={{ borderTop: "1px solid var(--divider)" }}
                  >
                    {renderJobCards(g.jobs)}
                  </div>
                )}
              </div>
            );
          })}
          {remainingGroups > 0 && (
            <button
              type="button"
              onClick={() =>
                setVisibleLimit((n) => n + INITIAL_COMPLETED_PAGE_SIZE)
              }
              className="w-full py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer jjdr-pill"
              style={{ color: "var(--text-secondary)" }}
            >
              PR 그룹 더 보기 (+{Math.min(INITIAL_COMPLETED_PAGE_SIZE, remainingGroups)} / 남은 {remainingGroups}개)
            </button>
          )}
        </div>
      );
    }

    // `tier` | `author` | `project`
    return (
      <div className="space-y-2">
        {categoryGroups.map((g, idx) => {
          const scopedKey = `${groupBy}::${g.key}`;
          const defaultOpen = groupBy === "tier" || idx === 0;
          const open = isGroupOpen(scopedKey, defaultOpen);
          const tierMeta = g.tier ? REVIEW_MODEL_TIER_META[g.tier] : null;
          const avgLabel = formatReviewDurationShort(g.avgDurationMs);

          return (
            <div
              key={g.key}
              className="rounded-2xl overflow-hidden"
              style={{
                background: "var(--card-bg)",
                border: "1px solid var(--card-border)",
              }}
            >
              <button
                type="button"
                onClick={() => toggleGroup(scopedKey, open)}
                aria-expanded={open}
                className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left cursor-pointer hover:bg-white/5 transition-colors"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span style={{ color: "var(--text-muted)" }}>
                    {open ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </span>
                  {tierMeta ? (
                    <span
                      className="text-[11px] font-bold px-2 py-0.5 rounded-full"
                      style={{
                        background: tierMeta.bg,
                        border: `1px solid ${tierMeta.border}`,
                        color: tierMeta.fg,
                      }}
                    >
                      {g.label}
                    </span>
                  ) : (
                    <span
                      className="text-xs font-bold truncate"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {g.label}
                    </span>
                  )}
                  {g.sublabel && (
                    <span
                      className="text-[10.5px] font-mono-code"
                      style={{ color: "var(--text-muted)" }}
                    >
                      · {g.sublabel}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5 text-[10.5px] font-mono-code shrink-0">
                  {g.fallbackCount > 0 && (
                    <span
                      className="px-1.5 py-0.2 rounded-full font-bold"
                      style={{
                        background: "var(--warn-soft)",
                        color: "var(--warn-fg)",
                      }}
                    >
                      Fallback {g.fallbackCount}
                    </span>
                  )}
                  {g.avgDurationMs !== null && (
                    <span
                      className="inline-flex items-center gap-0.5"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <Clock className="w-2.5 h-2.5" />
                      <span>{avgLabel}</span>
                    </span>
                  )}
                  <span
                    className="font-bold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {g.count}건 ({g.percentOfTotal}%)
                  </span>
                </div>
              </button>

              {open && (
                <div
                  className="px-2.5 pb-2.5 pt-2"
                  style={{ borderTop: "1px solid var(--divider)" }}
                >
                  {renderJobCards(g.jobs)}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }
);
