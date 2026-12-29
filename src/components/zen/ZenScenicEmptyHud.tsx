import React, { useCallback, useEffect, useState } from "react";
import {
  Bot,
  Compass,
  Cpu,
  GitPullRequest,
  Maximize2,
  Minimize2,
  Radar,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import type {
  AutoMissionInfo,
  EnrichedSession,
  WorktreeCardMeta,
} from "../../types/domain";
import type { ZenDispatchProjectSummary } from "../../utils/zenDispatch";
import type { TeamReviewsSummary } from "../../utils/zenReviews";
import {
  buildChillHeaderHighlights,
  type ChillHeaderHighlightTone,
  type ChillHudDensity,
  type ChillOutgoingSummary,
  type ChillWorkingBuckets,
} from "../../utils/zenChillOverview";
import {
  EMPTY_ZEN_CHILL_FLOWS_SUMMARY,
  type ScenicDeckCategory,
  type ZenChillFlowsSummary,
} from "../../utils/zenChillFlows";
import { ZenChillOutgoingStrip } from "./ZenChillOutgoingStrip";
import { ZenChillWorkingBoard } from "./ZenChillWorkingBoard";

const SCENIC_SPINNER_STYLE: React.CSSProperties = {
  borderColor: "rgba(186, 230, 253, 0.28)",
  borderTopColor: "#38bdf8",
};

interface ZenScenicEmptyHudProps {
  runningCards: EnrichedSession[];
  workingBuckets: ChillWorkingBuckets;
  flowSummary?: ZenChillFlowsSummary;
  outgoingSummary: ChillOutgoingSummary;
  totalOutgoingSummary?: ChillOutgoingSummary;
  worktreeMeta: Record<string, WorktreeCardMeta>;
  autoMissionByWorktree: Record<string, AutoMissionInfo>;
  hudDensity: ChillHudDensity;
  idleCount: number;
  clearedToday: number;
  nowMs: number;
  reviewMinuteNowMs?: number;
  peekingAddress?: string | null;
  projectSummaries: ZenDispatchProjectSummary[];
  peekSceneryOnly: boolean;
  teamEnabled?: boolean;
  reviewSummary?: TeamReviewsSummary | null;
  onToggleHudDensity: () => void;
  onAmbientWorkingTrayChange?: (open: boolean) => void;
  onAmbientOutgoingTrayChange?: (open: boolean) => void;
  onAmbientFlowsTrayChange?: (open: boolean) => void;
  onPeekSession: (session: EnrichedSession) => void;
  onEditSession?: (session: EnrichedSession) => void;
  onStartDispatch: (projectId?: string | null) => void;
  onOpenReviews?: () => void;
  onOpenManualReview?: () => void;
  onOpenRecap: () => void;
  onOpenRadar: () => void;
}

type AmbientTrayTarget = ScenicDeckCategory | "outgoing" | null;

/**
 * Open Scenic Floating HUD used in Zen Inbox All Clear / Time to Chill whenever
 * a 2D pixel art or custom photo backdrop is active.
 * Keeps the central horizon wide open (55%+ in Compact, 85%+ in Ambient) using
 * Zero-Blur breathing translucent surfaces.
 */
export const ZenScenicEmptyHud = React.memo(function ZenScenicEmptyHud({
  runningCards,
  workingBuckets,
  flowSummary = EMPTY_ZEN_CHILL_FLOWS_SUMMARY,
  outgoingSummary,
  totalOutgoingSummary,
  worktreeMeta,
  autoMissionByWorktree,
  hudDensity,
  idleCount: _idleCount,
  clearedToday,
  nowMs,
  reviewMinuteNowMs,
  peekingAddress = null,
  projectSummaries,
  peekSceneryOnly,
  teamEnabled = false,
  reviewSummary = null,
  onToggleHudDensity,
  onAmbientWorkingTrayChange,
  onAmbientOutgoingTrayChange,
  onAmbientFlowsTrayChange,
  onPeekSession,
  onEditSession,
  onStartDispatch,
  onOpenReviews,
  onOpenManualReview,
  onOpenRecap,
  onOpenRadar,
}: ZenScenicEmptyHudProps) {
  const [activeFilter, setActiveFilter] = useState<"all" | ScenicDeckCategory>(
    "all"
  );
  const [ambientTray, setAmbientTray] = useState<AmbientTrayTarget>(null);

  const runningCount = runningCards.length;
  const hasFlows = flowSummary.totalCount > 0;
  const hasNonFlowWorking = workingBuckets.nonEmptyCategories.length > 0;
  const hasRunning =
    runningCount > 0 || workingBuckets.pendingAutoReviewJobs.length > 0;
  const hasDeckContent = hasFlows || hasNonFlowWorking;
  const hasOutgoing = teamEnabled && outgoingSummary.totalCount > 0;
  const headerOutgoing = totalOutgoingSummary ?? outgoingSummary;
  const isAmbient = hudDensity === "ambient";

  useEffect(() => {
    if (!isAmbient) {
      setAmbientTray(null);
    }
  }, [isAmbient]);

  useEffect(() => {
    onAmbientWorkingTrayChange?.(
      isAmbient &&
        ambientTray !== null &&
        ambientTray !== "outgoing" &&
        ambientTray !== "flows"
    );
    onAmbientOutgoingTrayChange?.(isAmbient && ambientTray === "outgoing");
    onAmbientFlowsTrayChange?.(isAmbient && ambientTray === "flows");
  }, [
    isAmbient,
    ambientTray,
    onAmbientWorkingTrayChange,
    onAmbientOutgoingTrayChange,
    onAmbientFlowsTrayChange,
  ]);

  const handleToggleAmbientTray = useCallback((target: AmbientTrayTarget) => {
    setAmbientTray((prev) => (prev === target ? null : target));
  }, []);

  const handleCloseAmbientTray = useCallback(() => setAmbientTray(null), []);

  const handleChangeAmbientFilter = useCallback(
    (next: "all" | ScenicDeckCategory) => {
      setAmbientTray(next === "all" ? null : next);
    },
    []
  );

  const autoCount =
    workingBuckets.autoReview.length +
    workingBuckets.pendingAutoReviewJobs.length;
  const firstAutoPreview =
    workingBuckets.autoReview[0]?.autoReviewJob ??
    workingBuckets.pendingAutoReviewJobs[0] ??
    null;

  return (
    <div
      className="relative z-10 flex-1 min-h-0 flex flex-col justify-between py-2 transition-opacity duration-200"
      style={{
        opacity: peekSceneryOnly ? 0 : 1,
        pointerEvents: peekSceneryOnly ? "none" : "auto",
      }}
    >
      {/* Top Floating Zone: Ultra-Slim 1-Line Capsule + Outgoing Review Strip (frees upper sky) */}
      <div className="space-y-1.5 pt-1 shrink-0 select-none">
        <div className="flex items-center justify-center">
          <div
            className="zen-chill-glass-dock inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs"
            style={{
              borderColor: hasRunning
                ? "rgba(56, 189, 248, 0.42)"
                : "rgba(52, 211, 153, 0.42)",
            }}
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                hasRunning ? "jjdr-dot-pulse" : ""
              }`}
              style={{
                background: hasRunning ? "#38bdf8" : "#34d399",
              }}
            />
            <span className="font-black tracking-tight text-white">
              Time to chill
            </span>
            {buildChillHeaderHighlights({
              runningCount,
              outgoingAttentionCount: headerOutgoing.attentionCount,
              outgoingActiveCount: headerOutgoing.active.length,
              pendingAutoReviewCount:
                workingBuckets.pendingAutoReviewJobs.length,
              clearedToday,
              flowsTotalCount: flowSummary.totalCount,
              flowsActionCount: flowSummary.actionCount,
              flowsNonReviewActionCount: flowSummary.nonReviewActionCount,
            }).map((chip) => {
              const colorMap: Record<ChillHeaderHighlightTone, string> = {
                sky: "#bae6fd",
                amber: "#fcd34d",
                violet: "#ddd6fe",
                emerald: "#a7f3d0",
              };
              const handleClick =
                chip.action === "reviews" && onOpenReviews
                  ? onOpenReviews
                  : chip.action === "recap"
                  ? onOpenRecap
                  : undefined;
              return (
                <React.Fragment key={chip.id}>
                  <span className="text-white/30">·</span>
                  {handleClick ? (
                    <button
                      type="button"
                      onClick={handleClick}
                      title={chip.tooltip}
                      className="font-mono-code text-[11px] font-semibold cursor-pointer hover:underline transition-opacity hover:opacity-90"
                      style={{ color: colorMap[chip.tone] }}
                    >
                      {chip.label}
                    </button>
                  ) : (
                    <span
                      className="font-mono-code text-[11px] font-semibold"
                      style={{ color: colorMap[chip.tone] }}
                      title={chip.tooltip}
                    >
                      {chip.label}
                    </span>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </div>

        {!isAmbient && hasOutgoing && (
          <ZenChillOutgoingStrip
            summary={outgoingSummary}
            nowMs={nowMs}
            variant="scenic"
            popoverDirection="down"
            onPeekSession={onPeekSession}
            onOpenReviews={onOpenReviews}
            onOpenManualReview={onOpenManualReview}
          />
        )}
      </div>

      {/* Central Open Scenery Breathing Room (55%+ in Compact, 85%+ in Ambient) */}
      <div className="flex-1 min-h-[72px]" />

      {/* Bottom Floating Zero-Blur Dock */}
      <div className="w-full max-w-[980px] mx-auto space-y-2 shrink-0">
        {/* Compact Mode: Full Skew-Balanced 1..4 Lane Deck (Flows + Working) */}
        {!isAmbient && hasDeckContent && (
          <ZenChillWorkingBoard
            buckets={workingBuckets}
            flowSummary={flowSummary}
            worktreeMeta={worktreeMeta}
            autoMissionByWorktree={autoMissionByWorktree}
            nowMs={nowMs}
            reviewMinuteNowMs={reviewMinuteNowMs}
            peekingAddress={peekingAddress}
            variant="scenic"
            activeFilter={activeFilter}
            onChangeFilter={setActiveFilter}
            onPeekSession={onPeekSession}
            onEditSession={onEditSession}
            onOpenReviews={onOpenReviews}
          />
        )}

        {/* Ambient Mode: Expandable Single-Category Tray + Ultra-Slim 1-Line Summary Chips */}
        {isAmbient && (hasDeckContent || hasOutgoing) && (
          <div className="space-y-1.5">
            {ambientTray !== null && (
              <div className="zen-chill-glass-dock rounded-2xl p-2.5 space-y-1.5">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[11px] font-bold text-slate-100">
                    {ambientTray === "flows"
                      ? "Flows"
                      : ambientTray === "outgoing"
                      ? "요청한 리뷰 상태"
                      : ambientTray === "my_pr"
                      ? "My PR Reviews"
                      : ambientTray === "auto_review"
                      ? "Auto-Reviewing"
                      : "Other Working"}
                  </span>
                  <button
                    type="button"
                    onClick={handleCloseAmbientTray}
                    className="p-0.5 rounded-full text-slate-300 hover:bg-white/10 cursor-pointer"
                    aria-label="Close expanded tray"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {ambientTray === "outgoing" ? (
                  <ZenChillOutgoingStrip
                    summary={outgoingSummary}
                    nowMs={nowMs}
                    variant="scenic"
                    popoverDirection="up"
                    onPeekSession={onPeekSession}
                    onOpenReviews={onOpenReviews}
                    onOpenManualReview={onOpenManualReview}
                  />
                ) : (
                  <ZenChillWorkingBoard
                    buckets={workingBuckets}
                    flowSummary={flowSummary}
                    worktreeMeta={worktreeMeta}
                    autoMissionByWorktree={autoMissionByWorktree}
                    nowMs={nowMs}
                    reviewMinuteNowMs={reviewMinuteNowMs}
                    peekingAddress={peekingAddress}
                    variant="scenic"
                    activeFilter={ambientTray}
                    onChangeFilter={handleChangeAmbientFilter}
                    onPeekSession={onPeekSession}
                    onEditSession={onEditSession}
                    onOpenReviews={onOpenReviews}
                  />
                )}
              </div>
            )}

            <div className="flex items-center justify-center gap-1.5 flex-wrap">
              {hasFlows && (
                <button
                  type="button"
                  onClick={() => handleToggleAmbientTray("flows")}
                  className="zen-chill-glass-card inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
                  style={{
                    color:
                      flowSummary.actionCount > 0 ? "#fde68a" : "#bae6fd",
                    borderColor:
                      ambientTray === "flows" || flowSummary.actionCount > 0
                        ? "rgba(251, 191, 36, 0.65)"
                        : undefined,
                  }}
                >
                  <Compass className="w-3 h-3" />
                  <span>Flows</span>
                  <span className="font-mono-code font-bold">
                    {flowSummary.totalCount}
                  </span>
                  {flowSummary.workingFlowCount > 0 && (
                    <span className="inline-flex items-center gap-1 font-mono-code text-[10px] text-sky-300">
                      <span>·</span>
                      <span
                        className="jjdr-run-spinner jjdr-run-spinner-xs"
                        style={SCENIC_SPINNER_STYLE}
                        aria-hidden="true"
                      />
                      <span>{flowSummary.workingFlowCount}</span>
                    </span>
                  )}
                  {flowSummary.actionCount > 0 && (
                    <span className="font-mono-code text-[10px] text-amber-300">
                      · {flowSummary.actionCount}!
                    </span>
                  )}
                </button>
              )}
              {workingBuckets.myPr.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleToggleAmbientTray("my_pr")}
                  className="zen-chill-glass-card inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold text-emerald-200 cursor-pointer"
                  style={{
                    borderColor:
                      ambientTray === "my_pr"
                        ? "rgba(52, 211, 153, 0.7)"
                        : undefined,
                  }}
                >
                  <GitPullRequest className="w-3 h-3" />
                  <span>My PR Reviews</span>
                  <span className="font-mono-code font-bold">
                    {workingBuckets.myPr.length}
                  </span>
                </button>
              )}

              {autoCount > 0 && (
                <button
                  type="button"
                  onClick={() => handleToggleAmbientTray("auto_review")}
                  className="zen-chill-glass-card inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold text-sky-200 cursor-pointer"
                  style={{
                    borderColor:
                      ambientTray === "auto_review"
                        ? "rgba(56, 189, 248, 0.7)"
                        : undefined,
                  }}
                >
                  <Bot className="w-3 h-3" />
                  <span>Auto-Rev</span>
                  <span className="font-mono-code font-bold">{autoCount}</span>
                  {firstAutoPreview && (
                    <span className="font-mono-code text-[10px] text-sky-300/90">
                      #{firstAutoPreview.pr_number} @{firstAutoPreview.author_id}
                    </span>
                  )}
                </button>
              )}

              {workingBuckets.other.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleToggleAmbientTray("other")}
                  className="zen-chill-glass-card inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold text-slate-200 cursor-pointer"
                  style={{
                    borderColor:
                      ambientTray === "other"
                        ? "rgba(203, 213, 225, 0.65)"
                        : undefined,
                  }}
                >
                  <Cpu className="w-3 h-3" />
                  <span>Other</span>
                  <span className="font-mono-code font-bold">
                    {workingBuckets.other.length}
                  </span>
                </button>
              )}

              {hasOutgoing && (
                <button
                  type="button"
                  onClick={() => handleToggleAmbientTray("outgoing")}
                  className="zen-chill-glass-card inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
                  style={{
                    color:
                      outgoingSummary.attentionCount > 0 ? "#fde68a" : "#bae6fd",
                    borderColor:
                      ambientTray === "outgoing" ||
                      outgoingSummary.attentionCount > 0
                        ? "rgba(251, 191, 36, 0.6)"
                        : undefined,
                  }}
                >
                  <GitPullRequest className="w-3 h-3" />
                  <span>요청한 리뷰 {outgoingSummary.totalCount}</span>
                  {outgoingSummary.attentionCount > 0 && (
                    <span className="font-mono-code text-[10px] text-amber-300">
                      · {outgoingSummary.attentionCount}!
                    </span>
                  )}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Slim Bottom Control Dock */}
        <div className="zen-chill-glass-dock rounded-2xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
          {/* Left: Quick Project Dispatch Chips */}
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            {projectSummaries.length > 0 ? (
              projectSummaries.slice(0, 5).map((sum) => (
                <button
                  key={sum.project.id}
                  type="button"
                  onClick={() => onStartDispatch(sum.project.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold text-slate-100 cursor-pointer transition-opacity hover:opacity-90"
                  style={{
                    background: "rgba(30, 41, 70, 0.8)",
                    border: "1px solid rgba(255, 255, 255, 0.14)",
                  }}
                  title={`${sum.project.name}: ${sum.idleAiCount} AI standby · ${sum.emptyWorktreeCount} empty`}
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: sum.project.color }}
                  />
                  <span className="truncate max-w-[110px]">
                    {sum.project.name}
                  </span>
                  <span
                    className="text-[10px] font-mono-code"
                    style={{
                      color: sum.idleAiCount > 0 ? "#6ee7b7" : "#94a3b8",
                    }}
                  >
                    {sum.idleAiCount > 0
                      ? `${sum.idleAiCount} idle`
                      : sum.emptyWorktreeCount > 0
                      ? `${sum.emptyWorktreeCount} empty`
                      : "+"}
                  </span>
                </button>
              ))
            ) : (
              <span className="text-[11px] text-slate-300/80 px-1">
                Ready for next mission
              </span>
            )}
          </div>

          {/* Right: Density Toggle + Recap + Reviews + Dispatch + Radar */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onToggleHudDensity}
              title={
                isAmbient
                  ? "Compact 보드로 전환 (카드 한눈에 보기)"
                  : "Ambient 모드로 전환 (배경 85%+ 넓게 감상)"
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer transition-opacity hover:opacity-90"
              style={{
                background: isAmbient
                  ? "rgba(56, 189, 248, 0.24)"
                  : "rgba(30, 41, 70, 0.8)",
                border: `1px solid ${
                  isAmbient
                    ? "rgba(56, 189, 248, 0.52)"
                    : "rgba(255, 255, 255, 0.14)"
                }`,
                color: isAmbient ? "#e0f2fe" : "#cbd5e1",
              }}
            >
              {isAmbient ? (
                <Maximize2 className="w-3 h-3" />
              ) : (
                <Minimize2 className="w-3 h-3" />
              )}
              <span>{isAmbient ? "Ambient" : "Compact"}</span>
            </button>

            <button
              type="button"
              onClick={onOpenRecap}
              title="View Daily Work Recap & copy Standup Markdown"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-mono-code font-semibold cursor-pointer transition-opacity hover:opacity-90"
              style={{
                background: "rgba(30, 41, 70, 0.8)",
                border: "1px solid rgba(255, 255, 255, 0.14)",
                color: "#6ee7b7",
              }}
            >
              <Sparkles className="w-3 h-3" />
              <span>{clearedToday}</span>
            </button>

            {teamEnabled && onOpenReviews && (
              <button
                type="button"
                onClick={onOpenReviews}
                title="Team PR Reviews Dashboard (Ctrl+Shift+R)"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer transition-opacity hover:opacity-90"
                style={{
                  background: reviewSummary?.hasAttention
                    ? "rgba(120, 53, 15, 0.85)"
                    : "rgba(30, 41, 70, 0.8)",
                  border: `1px solid ${
                    reviewSummary?.hasAttention
                      ? "rgba(251, 191, 36, 0.55)"
                      : "rgba(56, 189, 248, 0.4)"
                  }`,
                  color: reviewSummary?.hasAttention ? "#fde68a" : "#bae6fd",
                }}
              >
                <GitPullRequest className="w-3 h-3" />
                <span>
                  Reviews
                  {reviewSummary && reviewSummary.totalBadgeCount > 0
                    ? ` ${reviewSummary.outgoingActive}/${
                        reviewSummary.incomingReady + reviewSummary.incomingActive
                      }`
                    : ""}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => onStartDispatch(null)}
              className="jjdr-primary-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[11px] font-bold cursor-pointer shadow-sm"
            >
              <Send className="w-3 h-3" />
              <span>Dispatch</span>
            </button>

            <button
              type="button"
              onClick={onOpenRadar}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold text-slate-200 cursor-pointer transition-opacity hover:opacity-90"
              style={{
                background: "rgba(30, 41, 70, 0.8)",
                border: "1px solid rgba(255, 255, 255, 0.14)",
              }}
            >
              <Radar className="w-3 h-3" />
              <span>Radar</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
