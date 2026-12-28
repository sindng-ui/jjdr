import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Bot,
  Clock,
  Compass,
  Cpu,
  ExternalLink,
  GitPullRequest,
} from "lucide-react";
import type {
  AutoMissionInfo,
  EnrichedSession,
  WorktreeCardMeta,
} from "../../types/domain";
import {
  type ChillWorkingBuckets,
  type ClassifiedWorkingItem,
} from "../../utils/zenChillOverview";
import {
  computeScenicDeckLayout,
  EMPTY_ZEN_CHILL_FLOWS_SUMMARY,
  SCENIC_DECK_CATEGORY_ORDER,
  type ChillFlowItem,
  type ScenicDeckCategory,
  type ZenChillFlowsSummary,
} from "../../utils/zenChillFlows";
import { openFlowWorkspace } from "../../utils/flowWorkspace";
import { openExternalUrl } from "../../services/tauriBridge";
import { assignDistinctWorkerPersonas } from "../../utils/workerPersona";
import { ZenRunningMissionCard } from "./ZenRunningMissionCard";
import { ZenScenicFlowCard } from "./ZenScenicFlowCard";
import {
  ZenOutgoingPrPopover,
  type PopoverAnchorRect,
} from "./ZenOutgoingPrPopover";

interface ZenChillWorkingBoardProps {
  buckets: ChillWorkingBuckets;
  flowSummary?: ZenChillFlowsSummary;
  worktreeMeta: Record<string, WorktreeCardMeta>;
  autoMissionByWorktree: Record<string, AutoMissionInfo>;
  nowMs: number;
  reviewMinuteNowMs?: number;
  peekingAddress: string | null;
  variant: "scenic" | "classic";
  activeFilter: "all" | ScenicDeckCategory;
  onChangeFilter: (next: "all" | ScenicDeckCategory) => void;
  onPeekSession: (session: EnrichedSession) => void;
  onEditSession?: (session: EnrichedSession) => void;
  onOpenReviews?: () => void;
}

const MAX_CLASSIC_CARDS_PER_CATEGORY = 18;
const MAX_FOCUSED_CARDS_SCENIC = 9;
const MAX_FOCUSED_CARDS_CLASSIC = 24;

const COL_SPAN_CLASS: Record<3 | 4 | 6 | 8 | 12, string> = {
  3: "md:col-span-3",
  4: "md:col-span-4",
  6: "md:col-span-6",
  8: "md:col-span-8",
  12: "md:col-span-12",
};

const INNER_GRID_CLASS: Record<1 | 2 | 3, string> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
};

const CATEGORY_META: Record<
  ScenicDeckCategory,
  { label: string; shortLabel: string; accentScenic: string; accentClassic: string }
> = {
  flows: {
    label: "Flows",
    shortLabel: "Flows",
    accentScenic: "#fde68a",
    accentClassic: "var(--accent)",
  },
  my_pr: {
    label: "My PR Reviews",
    shortLabel: "My PR Reviews",
    accentScenic: "#6ee7b7",
    accentClassic: "var(--ready-fg)",
  },
  auto_review: {
    label: "Auto-Review",
    shortLabel: "Auto-Rev",
    accentScenic: "#7dd3fc",
    accentClassic: "var(--accent)",
  },
  other: {
    label: "Other Working",
    shortLabel: "Other",
    accentScenic: "#cbd5e1",
    accentClassic: "var(--text-secondary)",
  },
};

function CategoryIcon({
  category,
  className,
}: {
  category: ScenicDeckCategory;
  className?: string;
}) {
  if (category === "flows") return <Compass className={className} />;
  if (category === "my_pr") return <GitPullRequest className={className} />;
  if (category === "auto_review") return <Bot className={className} />;
  return <Cpu className={className} />;
}

/**
 * Skew-balanced 1..4 lane Scenic bottom deck (Flows / My PR / Auto-Review / Other).
 * Automatically hides empty lanes, allocates proportional 12-col widths when counts are skewed,
 * caps height in Scenic mode with "+N more" focus expansion, and surfaces queued auto-review jobs.
 */
export const ZenChillWorkingBoard = React.memo(function ZenChillWorkingBoard({
  buckets,
  flowSummary = EMPTY_ZEN_CHILL_FLOWS_SUMMARY,
  worktreeMeta,
  autoMissionByWorktree,
  nowMs,
  reviewMinuteNowMs,
  peekingAddress,
  variant,
  activeFilter,
  onChangeFilter,
  onPeekSession,
  onEditSession,
  onOpenReviews,
}: ZenChillWorkingBoardProps) {
  const isScenic = variant === "scenic";
  const effectiveMinuteNowMs = reviewMinuteNowMs ?? nowMs;
  const [openFlowPopover, setOpenFlowPopover] = useState<{
    requestId: string;
    rect: PopoverAnchorRect;
    flowItem: ChillFlowItem;
  } | null>(null);

  const activeFlowPopover = useMemo(() => {
    if (!openFlowPopover) return null;
    const matched = flowSummary.items.find(
      (f) =>
        f.matchedOutgoing?.review.request.request_id ===
        openFlowPopover.requestId
    );
    if (!matched || !matched.matchedOutgoing) return null;
    return {
      rect: openFlowPopover.rect,
      flowItem: matched,
      outgoing: matched.matchedOutgoing,
    };
  }, [openFlowPopover, flowSummary.items]);

  const handleToggleFlowReviewPopover = useCallback(
    (requestId: string, rect: PopoverAnchorRect, flowItem: ChillFlowItem) => {
      setOpenFlowPopover((prev) =>
        prev?.requestId === requestId ? null : { requestId, rect, flowItem }
      );
    },
    []
  );

  const handleCloseFlowPopover = useCallback(() => setOpenFlowPopover(null), []);

  const handleOpenFlowFromPopover = useCallback(() => {
    if (!activeFlowPopover) return;
    const item = activeFlowPopover.flowItem;
    openFlowWorkspace({
      projectId: item.projectId,
      projectName: item.projectName,
      worktreePath: item.worktreePath,
      branch: item.branch,
      address: item.liveAiAddress,
      stage: item.flow.current_stage,
      returnToZenInbox: true,
    });
  }, [activeFlowPopover]);

  useEffect(() => {
    if (!activeFlowPopover) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("[data-jjdr-outgoing-popover='true']")) return;
      setOpenFlowPopover(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenFlowPopover(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [activeFlowPopover]);

  const countsByCategory = useMemo<Record<ScenicDeckCategory, number>>(
    () => ({
      flows: flowSummary.totalCount,
      my_pr: buckets.myPr.length,
      auto_review:
        buckets.autoReview.length + buckets.pendingAutoReviewJobs.length,
      other: buckets.other.length,
    }),
    [
      flowSummary.totalCount,
      buckets.myPr.length,
      buckets.autoReview.length,
      buckets.pendingAutoReviewJobs.length,
      buckets.other.length,
    ]
  );

  const nonEmptyCategories = useMemo<ScenicDeckCategory[]>(
    () =>
      SCENIC_DECK_CATEGORY_ORDER.filter((cat) => countsByCategory[cat] > 0),
    [countsByCategory]
  );

  const effectiveFilter: "all" | ScenicDeckCategory =
    activeFilter !== "all" && countsByCategory[activeFilter] === 0
      ? "all"
      : activeFilter;

  const allocations = useMemo(
    () => computeScenicDeckLayout(countsByCategory),
    [countsByCategory]
  );

  const workingPathsSig = useMemo(() => {
    const all = [...buckets.myPr, ...buckets.autoReview, ...buckets.other];
    all.sort(
      (a, b) =>
        (a.session.terminal.created_ms ?? 0) -
          (b.session.terminal.created_ms ?? 0) ||
        a.normWorktreePath.localeCompare(b.normWorktreePath)
    );
    return all.map((i) => i.normWorktreePath).join("\0");
  }, [buckets.myPr, buckets.autoReview, buckets.other]);

  const distinctPersonaByPath = useMemo(
    () =>
      assignDistinctWorkerPersonas(
        workingPathsSig ? workingPathsSig.split("\0") : []
      ),
    [workingPathsSig]
  );

  if (nonEmptyCategories.length === 0) return null;

  const totalDeckCount =
    flowSummary.totalCount +
    buckets.totalRunningCount +
    buckets.pendingAutoReviewJobs.length;

  const getItemsForCategory = (
    cat: ScenicDeckCategory
  ): ClassifiedWorkingItem[] => {
    if (cat === "my_pr") return buckets.myPr;
    if (cat === "auto_review") return buckets.autoReview;
    if (cat === "other") return buckets.other;
    return [];
  };

  const renderFlowCard = (item: ChillFlowItem) => (
    <ZenScenicFlowCard
      key={item.normWorktreePath}
      item={item}
      effectiveNowMs={item.runningSession ? nowMs : effectiveMinuteNowMs}
      onToggleReviewPopover={handleToggleFlowReviewPopover}
    />
  );

  const renderCard = (item: ClassifiedWorkingItem) => (
    <ZenRunningMissionCard
      key={`${item.session.projectId ?? "ext"}::${item.session.worktreePath}::${item.session.address}`}
      session={item.session}
      cardMeta={worktreeMeta[item.normWorktreePath]}
      autoMission={autoMissionByWorktree[item.normWorktreePath]}
      nowMs={nowMs}
      isPeeking={peekingAddress === item.session.address}
      compact={isScenic}
      scenicTranslucent={isScenic}
      category={item.category}
      autoReviewJob={item.autoReviewJob}
      authoredReview={item.authoredReview}
      missionOverride={item.mission}
      prNumberOverride={item.prNumber}
      prUrlOverride={item.prUrl}
      personaOverride={distinctPersonaByPath.get(item.normWorktreePath)}
      onPeek={onPeekSession}
      onEdit={onEditSession}
    />
  );

  const renderPendingAutoJobs = (maxCount: number) => {
    if (buckets.pendingAutoReviewJobs.length === 0) return null;
    return buckets.pendingAutoReviewJobs.slice(0, maxCount).map((job) => (
      <div
        key={job.request_id}
        className={`flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-[11px] ${
          isScenic ? "zen-chill-glass-card text-slate-200" : ""
        }`}
        style={
          isScenic
            ? undefined
            : {
                background: "var(--input-bg)",
                border: "1px solid var(--divider)",
                color: "var(--text-secondary)",
              }
        }
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Clock
            className="w-3 h-3 shrink-0"
            style={{ color: isScenic ? "#7dd3fc" : "var(--accent)" }}
          />
          <span
            className="font-mono-code font-bold shrink-0"
            style={{ color: isScenic ? "#7dd3fc" : "var(--accent)" }}
          >
            #{job.pr_number}
          </span>
          <span className="font-mono-code truncate">@{job.author_id}</span>
          <span
            className="text-[9.5px] font-mono-code px-1.5 py-0.2 rounded-full shrink-0"
            style={
              isScenic
                ? { background: "rgba(56, 189, 248, 0.18)", color: "#bae6fd" }
                : { background: "var(--run-soft)", color: "var(--run-fg)" }
            }
          >
            {job.phase === "creating_wt" ? "Preparing WT" : "Queued"}
          </span>
        </div>
        {job.pr_url && (
          <button
            type="button"
            onClick={() => void openExternalUrl(job.pr_url)}
            title={`GitHub에서 PR #${job.pr_number} 열기`}
            className="p-0.5 rounded-full cursor-pointer opacity-75 hover:opacity-100"
          >
            <ExternalLink className="w-3 h-3" />
          </button>
        )}
      </div>
    ));
  };

  return (
    <div className="space-y-1.5 text-left">
      {/* Header + Category Focus Filter Strip */}
      <div className="flex items-center justify-between gap-2 px-1 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          {nonEmptyCategories.length >= 2 ? (
            <>
              <button
                type="button"
                onClick={() => onChangeFilter("all")}
                className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer transition-colors"
                style={
                  effectiveFilter === "all"
                    ? isScenic
                      ? {
                          background: "rgba(56, 189, 248, 0.25)",
                          border: "1px solid rgba(56, 189, 248, 0.55)",
                          color: "#e0f2fe",
                        }
                      : {
                          background: "var(--accent-soft)",
                          border: "1px solid var(--accent-border)",
                          color: "var(--accent)",
                        }
                    : isScenic
                    ? {
                        background: "rgba(10, 16, 30, 0.55)",
                        border: "1px solid rgba(255, 255, 255, 0.14)",
                        color: "#cbd5e1",
                      }
                    : {
                        background: "var(--input-bg)",
                        border: "1px solid var(--divider)",
                        color: "var(--text-muted)",
                      }
                }
              >
                All · {totalDeckCount}
              </button>
              {nonEmptyCategories.map((cat) => {
                const meta = CATEGORY_META[cat];
                const selected = effectiveFilter === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => onChangeFilter(selected ? "all" : cat)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer transition-colors"
                    style={
                      selected
                        ? isScenic
                          ? {
                              background: "rgba(56, 189, 248, 0.25)",
                              border: "1px solid rgba(56, 189, 248, 0.55)",
                              color: "#e0f2fe",
                            }
                          : {
                              background: "var(--accent-soft)",
                              border: "1px solid var(--accent-border)",
                              color: "var(--accent)",
                            }
                        : isScenic
                        ? {
                            background: "rgba(10, 16, 30, 0.55)",
                            border: "1px solid rgba(255, 255, 255, 0.14)",
                            color: meta.accentScenic,
                          }
                        : {
                            background: "var(--input-bg)",
                            border: "1px solid var(--divider)",
                            color: meta.accentClassic,
                          }
                    }
                  >
                    <CategoryIcon category={cat} className="w-2.5 h-2.5" />
                    <span>{meta.shortLabel}</span>
                    <span className="font-mono-code opacity-85">
                      {countsByCategory[cat]}
                    </span>
                  </button>
                );
              })}
            </>
          ) : (
            <span
              className="inline-flex items-center gap-1.5 text-[11px] font-semibold"
              style={{
                color: isScenic ? "rgba(255,255,255,0.88)" : "var(--text-faint)",
                textShadow: isScenic
                  ? "0 1px 5px rgba(8, 15, 32, 0.85)"
                  : undefined,
              }}
            >
              <CategoryIcon
                category={nonEmptyCategories[0]}
                className="w-3 h-3"
              />
              <span>
                {CATEGORY_META[nonEmptyCategories[0]].label} ·{" "}
                {countsByCategory[nonEmptyCategories[0]]}
              </span>
            </span>
          )}
        </div>

        <span
          className="text-[10px] font-mono-code"
          style={{
            color: isScenic ? "rgba(255,255,255,0.72)" : "var(--text-faint)",
            textShadow: isScenic ? "0 1px 5px rgba(8, 15, 32, 0.85)" : undefined,
          }}
        >
          Ctrl+N · Cycle
        </span>
      </div>

      {/* Focused Single-Category View */}
      {effectiveFilter !== "all" ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between px-1">
            <button
              type="button"
              onClick={() => onChangeFilter("all")}
              className="inline-flex items-center gap-1 text-[10.5px] font-semibold cursor-pointer hover:opacity-85"
              style={{ color: isScenic ? "#bae6fd" : "var(--accent)" }}
            >
              <ArrowLeft className="w-3 h-3" />
              <span>전체 분류 보기</span>
            </button>
          </div>
          <div
            className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 ${
              isScenic ? "max-h-[210px] overflow-y-auto pr-0.5" : ""
            }`}
          >
            {effectiveFilter === "flows"
              ? flowSummary.items
                  .slice(
                    0,
                    isScenic ? MAX_FOCUSED_CARDS_SCENIC : MAX_FOCUSED_CARDS_CLASSIC
                  )
                  .map(renderFlowCard)
              : getItemsForCategory(effectiveFilter)
                  .slice(
                    0,
                    isScenic ? MAX_FOCUSED_CARDS_SCENIC : MAX_FOCUSED_CARDS_CLASSIC
                  )
                  .map(renderCard)}
            {effectiveFilter === "auto_review" &&
              renderPendingAutoJobs(isScenic ? 4 : 12)}
          </div>
        </div>
      ) : (
        /* Balanced Proportional 12-Col Multi-Category View */
        <div
          className={
            allocations.length === 1 && isScenic && allocations[0].count === 1
              ? "max-w-[380px] mx-auto"
              : allocations.length === 1 && isScenic && allocations[0].count === 2
              ? "max-w-[680px] mx-auto"
              : ""
          }
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
            {allocations.map((alloc) => {
              const meta = CATEGORY_META[alloc.category];
              const isFlowLane = alloc.category === "flows";
              const items = isFlowLane ? [] : getItemsForCategory(alloc.category);
              const flowItems = isFlowLane ? flowSummary.items : [];
              const maxVisible = isScenic
                ? alloc.maxVisibleCompact
                : Math.min(alloc.maxVisibleCompact, MAX_CLASSIC_CARDS_PER_CATEGORY);
              const visibleItems = items.slice(0, maxVisible);
              const visibleFlowItems = flowItems.slice(0, maxVisible);
              const shownPrimaryCount = isFlowLane
                ? visibleFlowItems.length
                : visibleItems.length;
              const remainingSlots = Math.max(0, maxVisible - shownPrimaryCount);
              const pendingShownCount =
                alloc.category === "auto_review"
                  ? Math.min(
                      buckets.pendingAutoReviewJobs.length,
                      remainingSlots
                    )
                  : 0;
              const overflowCount =
                alloc.count - (shownPrimaryCount + pendingShownCount);

              return (
                <div
                  key={alloc.category}
                  className={`${COL_SPAN_CLASS[alloc.spanCols]} space-y-1.5 min-w-0`}
                >
                  {allocations.length >= 2 && (
                    <div className="flex items-center justify-between gap-1.5 px-1">
                      <span
                        className="inline-flex items-center gap-1 text-[10.5px] font-bold"
                        style={{
                          color: isScenic ? meta.accentScenic : meta.accentClassic,
                          textShadow: isScenic
                            ? "0 1px 5px rgba(8, 15, 32, 0.85)"
                            : undefined,
                        }}
                      >
                        <CategoryIcon
                          category={alloc.category}
                          className="w-3 h-3"
                        />
                        <span>{meta.label}</span>
                        <span className="font-mono-code opacity-80">
                          {alloc.count}
                        </span>
                      </span>
                      {overflowCount > 0 && (
                        <button
                          type="button"
                          onClick={() => onChangeFilter(alloc.category)}
                          className="text-[10px] font-mono-code font-bold px-1.5 py-0.2 rounded-full cursor-pointer hover:opacity-90"
                          style={
                            isScenic
                              ? {
                                  background: "rgba(10, 16, 30, 0.65)",
                                  border: "1px solid rgba(255, 255, 255, 0.18)",
                                  color: "#bae6fd",
                                }
                              : {
                                  background: "var(--accent-soft)",
                                  color: "var(--accent)",
                                }
                          }
                        >
                          +{overflowCount} more
                        </button>
                      )}
                    </div>
                  )}

                  <div
                    className={`grid ${INNER_GRID_CLASS[alloc.innerGridCols]} gap-2`}
                  >
                    {isFlowLane
                      ? visibleFlowItems.map(renderFlowCard)
                      : visibleItems.map(renderCard)}
                    {alloc.category === "auto_review" &&
                      pendingShownCount > 0 &&
                      renderPendingAutoJobs(pendingShownCount)}
                  </div>

                  {allocations.length === 1 && overflowCount > 0 && (
                    <div className="flex justify-center pt-0.5">
                      <button
                        type="button"
                        onClick={() => onChangeFilter(alloc.category)}
                        className="text-[10.5px] font-mono-code font-bold px-2.5 py-0.5 rounded-full cursor-pointer hover:opacity-90"
                        style={
                          isScenic
                            ? {
                                background: "rgba(10, 16, 30, 0.65)",
                                border: "1px solid rgba(255, 255, 255, 0.18)",
                                color: "#bae6fd",
                              }
                            : {
                                background: "var(--accent-soft)",
                                color: "var(--accent)",
                              }
                        }
                      >
                        +{overflowCount} more 보기
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {activeFlowPopover && (
        <ZenOutgoingPrPopover
          item={activeFlowPopover.outgoing}
          effectiveNowMs={effectiveMinuteNowMs}
          direction="up"
          align="left"
          anchorRect={activeFlowPopover.rect}
          onClose={handleCloseFlowPopover}
          onPeekSession={onPeekSession}
          onOpenFlow={handleOpenFlowFromPopover}
          onOpenReviews={onOpenReviews}
        />
      )}
    </div>
  );
});
