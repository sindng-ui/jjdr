import React from "react";
import {
  AlertTriangle,
  Copy,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import type { ReviewModelTier } from "../../types/domain";
import {
  hasActiveCompletedFilter,
  type CompletedFilterState,
  type CompletedGroupBy,
  type CompletedPeriodFilter,
  type CompletedPrSort,
  type CompletedSummaryStats,
} from "../../utils/incomingCompletedFilter";
import { REVIEW_MODEL_TIER_META } from "../../utils/teamReviews";

interface ZenIncomingCompletedToolbarProps {
  summary: CompletedSummaryStats;
  filteredCount: number;
  filter: CompletedFilterState;
  groupBy: CompletedGroupBy;
  prSort: CompletedPrSort;
  onChangeFilter: (updater: (prev: CompletedFilterState) => CompletedFilterState) => void;
  onResetFilter: () => void;
  onChangeGroupBy: (next: CompletedGroupBy) => void;
  onChangePrSort: (next: CompletedPrSort) => void;
  onCopyMarkdown: () => void;
}

const GROUP_OPTIONS: Array<{ id: CompletedGroupBy; label: string }> = [
  { id: "timeline", label: "시간순" },
  { id: "pr", label: "PR별" },
  { id: "tier", label: "등급별" },
  { id: "author", label: "작성자별" },
  { id: "project", label: "프로젝트별" },
];

const TIER_KEYS: ReviewModelTier[] = ["high", "medium", "low"];

export const ZenIncomingCompletedToolbar = React.memo(
  function ZenIncomingCompletedToolbar({
    summary,
    filteredCount,
    filter,
    groupBy,
    prSort,
    onChangeFilter,
    onResetFilter,
    onChangeGroupBy,
    onChangePrSort,
    onCopyMarkdown,
  }: ZenIncomingCompletedToolbarProps) {
    const isFiltered = hasActiveCompletedFilter(filter);

    const toggleTier = (tier: ReviewModelTier) => {
      onChangeFilter((prev) => ({
        ...prev,
        tier: prev.tier === tier ? "all" : tier,
      }));
    };

    const setPeriod = (period: CompletedPeriodFilter) => {
      onChangeFilter((prev) => ({
        ...prev,
        period: prev.period === period && period !== "all" ? "all" : period,
      }));
    };

    const fallbackPatternParts: string[] = [];
    if (summary.fallbackByRequestedTier.high > 0) {
      fallbackPatternParts.push(`고급→하급 ${summary.fallbackByRequestedTier.high}`);
    }
    if (summary.fallbackByRequestedTier.medium > 0) {
      fallbackPatternParts.push(`중급→하급 ${summary.fallbackByRequestedTier.medium}`);
    }
    if (summary.fallbackByRequestedTier.low > 0) {
      fallbackPatternParts.push(`하급 ${summary.fallbackByRequestedTier.low}`);
    }
    const fallbackAgentParts = Object.entries(summary.fallbackByAgent)
      .sort((a, b) => b[1] - a[1])
      .map(([agent, count]) => `${agent} ${count}`);

    return (
      <div
        className="rounded-xl p-2.5 space-y-2"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        {/* Row 1: Insight Summary + Tier Quick Toggles + Copy MD */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap text-[10.5px] font-mono-code">
            <span
              className="font-bold"
              style={{ color: "var(--text-secondary)" }}
            >
              PR {summary.uniquePrCount}개 · 총 {summary.totalCount}회
            </span>
            {summary.uniquePrCount > 0 && (
              <span style={{ color: "var(--text-faint)" }}>
                (평균 {summary.avgRoundsPerPr.toFixed(1)}회/PR)
              </span>
            )}
            {TIER_KEYS.map((tier) => {
              const count = summary.tierCounts[tier];
              if (count === 0 && filter.tier !== tier) return null;
              const meta = REVIEW_MODEL_TIER_META[tier];
              const active = filter.tier === tier;
              return (
                <button
                  key={tier}
                  type="button"
                  onClick={() => toggleTier(tier)}
                  title={`${meta.label} 등급으로 필터`}
                  className="px-1.5 py-0.5 rounded-full text-[10px] font-bold cursor-pointer transition-opacity"
                  style={{
                    background: active ? meta.bg : "var(--pill-bg)",
                    border: `1px solid ${active ? meta.border : "var(--pill-border)"}`,
                    color: active ? meta.fg : "var(--text-secondary)",
                  }}
                >
                  {meta.label} {count}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={filteredCount === 0}
            onClick={onCopyMarkdown}
            title="현재 필터링된 완료 리뷰 목록을 마크다운 요약 표로 복사"
            className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer disabled:opacity-40 shrink-0"
            style={{ color: "var(--accent)" }}
          >
            <Copy className="w-2.5 h-2.5" />
            <span>Copy MD</span>
          </button>
        </div>

        {/* Idea 1: Fallback transition breakdown banner when fallback occurred */}
        {summary.fallbackCount > 0 && (
          <div
            className="rounded-lg px-2 py-1 flex items-center justify-between gap-2 flex-wrap text-[10px] font-mono-code"
            style={{
              background: "var(--warn-soft)",
              border: "1px solid var(--warn-border)",
              color: "var(--warn-fg)",
            }}
          >
            <span className="inline-flex items-center gap-1 font-semibold">
              <AlertTriangle className="w-3 h-3 shrink-0" />
              <span>
                Fallback {summary.fallbackCount}건
                {fallbackPatternParts.length > 0
                  ? ` (${fallbackPatternParts.join(" · ")})`
                  : ""}
              </span>
            </span>
            {fallbackAgentParts.length > 0 && (
              <span className="opacity-85">
                전환 후 CLI: {fallbackAgentParts.join(" · ")}
              </span>
            )}
          </div>
        )}

        {/* Row 2: Search Input */}
        <div
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--divider)",
          }}
        >
          <Search
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
          <input
            type="text"
            value={filter.query}
            onChange={(e) => {
              const val = e.target.value;
              onChangeFilter((prev) => ({ ...prev, query: val }));
            }}
            placeholder="PR #번호, 제목, @작성자, 모델, 고급/중급, fallback 검색..."
            className="flex-1 min-w-0 bg-transparent outline-none text-[11px] font-mono-code"
            style={{ color: "var(--text-primary)" }}
          />
          <span
            className="text-[10px] font-mono-code tabular-nums shrink-0"
            style={{ color: "var(--text-faint)" }}
          >
            {isFiltered
              ? `${filteredCount} / ${summary.totalCount}`
              : `${summary.totalCount}건`}
          </span>
          {filter.query && (
            <button
              type="button"
              onClick={() =>
                onChangeFilter((prev) => ({ ...prev, query: "" }))
              }
              title="검색어 지우기"
              className="p-0.5 rounded-full hover:bg-black/15 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Row 3: Group By Mode + PR Sort */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1 flex-wrap">
            {GROUP_OPTIONS.map((opt) => {
              const active = groupBy === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeGroupBy(opt.id)}
                  className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold cursor-pointer transition-colors ${
                    active ? "jjdr-pill-active" : "jjdr-pill"
                  }`}
                  style={active ? undefined : { color: "var(--text-muted)" }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {groupBy === "pr" && (
            <div className="flex items-center gap-1 text-[10px] font-mono-code">
              <button
                type="button"
                onClick={() => onChangePrSort("recent")}
                className={`px-2 py-0.5 rounded-full cursor-pointer ${
                  prSort === "recent" ? "jjdr-pill-active font-bold" : "jjdr-pill"
                }`}
                style={
                  prSort === "recent" ? undefined : { color: "var(--text-muted)" }
                }
              >
                최신순
              </button>
              <button
                type="button"
                onClick={() => onChangePrSort("count")}
                className={`px-2 py-0.5 rounded-full cursor-pointer ${
                  prSort === "count" ? "jjdr-pill-active font-bold" : "jjdr-pill"
                }`}
                style={
                  prSort === "count" ? undefined : { color: "var(--text-muted)" }
                }
              >
                많이 온 순
              </button>
            </div>
          )}
        </div>

        {/* Row 4: Period & Semantic Quick Filters */}
        <div className="flex items-center gap-1 flex-wrap">
          <button
            type="button"
            onClick={() => setPeriod("all")}
            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer ${
              filter.period === "all" ? "jjdr-pill-active" : "jjdr-pill"
            }`}
            style={
              filter.period === "all" ? undefined : { color: "var(--text-muted)" }
            }
          >
            전체
          </button>
          <button
            type="button"
            onClick={() => setPeriod("today")}
            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer ${
              filter.period === "today" ? "jjdr-pill-active" : "jjdr-pill"
            }`}
            style={
              filter.period === "today" ? undefined : { color: "var(--text-muted)" }
            }
          >
            오늘 {summary.todayCount}
          </button>
          <button
            type="button"
            onClick={() => setPeriod("week")}
            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer ${
              filter.period === "week" ? "jjdr-pill-active" : "jjdr-pill"
            }`}
            style={
              filter.period === "week" ? undefined : { color: "var(--text-muted)" }
            }
          >
            7일 {summary.weekCount}
          </button>

          <span
            className="mx-0.5 text-[10px]"
            style={{ color: "var(--divider)" }}
          >
            |
          </span>

          <button
            type="button"
            onClick={() =>
              onChangeFilter((p) => ({ ...p, fallbackOnly: !p.fallbackOnly }))
            }
            className="px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer"
            style={{
              background: filter.fallbackOnly
                ? "var(--warn-soft)"
                : "var(--pill-bg)",
              border: `1px solid ${
                filter.fallbackOnly ? "var(--warn-border)" : "var(--pill-border)"
              }`,
              color: filter.fallbackOnly
                ? "var(--warn-fg)"
                : "var(--text-muted)",
            }}
          >
            Fallback 동작 {summary.fallbackCount}
          </button>

          <button
            type="button"
            onClick={() =>
              onChangeFilter((p) => ({ ...p, rereviewOnly: !p.rereviewOnly }))
            }
            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer ${
              filter.rereviewOnly ? "jjdr-pill-active" : "jjdr-pill"
            }`}
            style={
              filter.rereviewOnly ? undefined : { color: "var(--text-muted)" }
            }
          >
            재리뷰 2회+ {summary.rereviewCount}
          </button>

          {summary.mdOnlyCount > 0 && (
            <button
              type="button"
              onClick={() =>
                onChangeFilter((p) => ({ ...p, mdOnly: !p.mdOnly }))
              }
              className="px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer"
              style={{
                background: filter.mdOnly
                  ? "var(--warn-soft)"
                  : "var(--pill-bg)",
                border: `1px solid ${
                  filter.mdOnly ? "var(--warn-border)" : "var(--pill-border)"
                }`,
                color: filter.mdOnly ? "var(--warn-fg)" : "var(--text-muted)",
              }}
              title="GitHub 코멘트 미확인(로컬 MD 리포트만 존재)"
            >
              로컬 MD만 {summary.mdOnlyCount}
            </button>
          )}

          {isFiltered && (
            <button
              type="button"
              onClick={onResetFilter}
              className="ml-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer hover:bg-black/15"
              style={{ color: "var(--action-fg)" }}
            >
              <RotateCcw className="w-2.5 h-2.5" />
              <span>초기화</span>
            </button>
          )}
        </div>
      </div>
    );
  }
);
