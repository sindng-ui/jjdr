import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Radar, Send } from "lucide-react";
import type {
  AutoMissionInfo,
  AutoReviewJob,
  EnrichedSession,
  MyAuthoredOpenPr,
  ProjectConfig,
  ReviewRequestWithAssignments,
  WorktreeCardMeta,
} from "../../types/domain";
import type { ZenDispatchProjectSummary } from "../../utils/zenDispatch";
import type { TeamReviewsSummary } from "../../utils/zenReviews";
import {
  buildChillOutgoingSummary,
  buildChillQuietSubtitle,
  classifyChillWorkingSessions,
  readStoredChillHudDensity,
  writeStoredChillHudDensity,
  type ChillHudDensity,
  type ChillOutgoingSummary,
  type ChillWorkingCategory,
  type ClassifiedWorkingItem,
} from "../../utils/zenChillOverview";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { useRunningPrWorkers } from "../../hooks/useRunningPrWorkers";
import { useZenChillFlows } from "../../hooks/useZenChillFlows";
import { ZenChillClassicFlows } from "./ZenChillClassicFlows";
import { ZenChillClassicReviews } from "./ZenChillClassicReviews";
import { ZenChillClassicWorking } from "./ZenChillClassicWorking";
import { ZenScenicEmptyHud } from "./ZenScenicEmptyHud";

const EMPTY_AUTO_BY_WORKTREE: Record<string, AutoReviewJob> = {};
const EMPTY_AUTHORED_BY_PR: Record<number, ReviewRequestWithAssignments[]> = {};
const EMPTY_AUTHORED_BY_BRANCH: Record<string, ReviewRequestWithAssignments[]> = {};
const EMPTY_WORKTREE_META: Record<string, WorktreeCardMeta> = {};
const EMPTY_AUTO_MISSION: Record<string, AutoMissionInfo> = {};
const EMPTY_OPEN_PRS: MyAuthoredOpenPr[] = [];
const EMPTY_OPEN_PR_MAP: Record<string, MyAuthoredOpenPr> = {};
const EMPTY_PROJECTS: ProjectConfig[] = [];
const EMPTY_MY_PR_ITEMS: readonly ClassifiedWorkingItem[] = [];
const EMPTY_OUTGOING_SUMMARY: ChillOutgoingSummary = {
  items: [],
  active: [],
  completed: [],
  completedTodayCount: 0,
  attentionCount: 0,
  waitingCount: 0,
  nonAttentionWaitingCount: 0,
  checkReadyCount: 0,
  approvedCount: 0,
  totalCount: 0,
};

const BURST_PARTICLES: ReadonlyArray<{
  bx: string;
  by: string;
  color: string;
  r: number;
}> = [
  { bx: "-46px", by: "-34px", color: "#34d399", r: 4 },
  { bx: "48px", by: "-32px", color: "#60a5fa", r: 4 },
  { bx: "-54px", by: "10px", color: "#facc15", r: 3.5 },
  { bx: "54px", by: "12px", color: "#f472b6", r: 3.5 },
  { bx: "-30px", by: "42px", color: "#a78bfa", r: 3.5 },
  { bx: "32px", by: "40px", color: "#2dd4bf", r: 4 },
  { bx: "0px", by: "-50px", color: "#fb923c", r: 4 },
  { bx: "0px", by: "48px", color: "#34d399", r: 3 },
];

interface ZenEmptyBriefingProps {
  runningCards: EnrichedSession[];
  idleCount: number;
  clearedToday: number;
  celebrateNonce: number;
  peekingAddress?: string | null;
  projectSummaries: ZenDispatchProjectSummary[];
  scenicMode?: boolean;
  peekSceneryOnly?: boolean;
  teamEnabled?: boolean;
  reviewSummary?: TeamReviewsSummary | null;
  visibleAuthoredReviews?: ReviewRequestWithAssignments[];
  autoReviewJobs?: AutoReviewJob[];
  onPeekSession: (session: EnrichedSession) => void;
  onEditSession?: (session: EnrichedSession) => void;
  onStartDispatch: (projectId?: string | null) => void;
  onOpenReviews?: () => void;
  onOpenManualReview?: () => void;
  onOpenRecap: () => void;
  onOpenRadar: () => void;
}

/**
 * Calm, Quiet Lounge GUI briefing shown in Zen Mode when 0 actionable cards remain.
 * Default (`none`) backdrop renders an open, box-free single-axis sanctuary with
 * Outgoing Reviews prioritized above Working rows; Scenic backdrops delegate to ZenScenicEmptyHud.
 */
export const ZenEmptyBriefing = React.memo(function ZenEmptyBriefing({
  runningCards,
  idleCount,
  clearedToday,
  celebrateNonce,
  peekingAddress = null,
  projectSummaries,
  scenicMode = false,
  peekSceneryOnly = false,
  teamEnabled = false,
  reviewSummary = null,
  visibleAuthoredReviews = [],
  autoReviewJobs = [],
  onPeekSession,
  onEditSession,
  onStartDispatch,
  onOpenReviews,
  onOpenManualReview,
  onOpenRecap,
  onOpenRadar,
}: ZenEmptyBriefingProps) {
  const worktreeMeta = useAppStore((s) => s.worktreeMeta) ?? EMPTY_WORKTREE_META;
  const autoMissionByWorktree =
    useAppStore((s) => s.autoMissionByWorktree) ?? EMPTY_AUTO_MISSION;
  const autoReviewJobsByWorktree = useAppStore((s) =>
    teamEnabled ? s.autoReviewJobsByWorktree : EMPTY_AUTO_BY_WORKTREE
  );
  const authoredReviewsByPr = useAppStore((s) =>
    teamEnabled ? s.authoredReviewsByPr : EMPTY_AUTHORED_BY_PR
  );
  const authoredReviewsByBranch = useAppStore((s) =>
    teamEnabled ? s.authoredReviewsByBranch : EMPTY_AUTHORED_BY_BRANCH
  );
  const trackOutgoingPrs = useAppStore((s) =>
    teamEnabled ? s.settings.team?.track_outgoing_prs !== false : false
  );
  const myOpenPrs = useAppStore((s) =>
    teamEnabled ? s.myOpenPrs : EMPTY_OPEN_PRS
  );
  const myOpenPrByProjectBranch = useAppStore((s) =>
    teamEnabled ? s.myOpenPrByProjectBranch : EMPTY_OPEN_PR_MAP
  );
  const projects = useAppStore((s) =>
    teamEnabled ? s.projects : EMPTY_PROJECTS
  );
  const runningPrWorkers = useRunningPrWorkers(teamEnabled);

  const runningCount = runningCards.length;
  const hasRunning = runningCount > 0;
  const [celebrating, setCelebrating] = useState(false);
  const [hudDensity, setHudDensity] = useState<ChillHudDensity>(() =>
    readStoredChillHudDensity()
  );
  const hudDensityRef = useRef(hudDensity);
  hudDensityRef.current = hudDensity;
  const [classicFilter, setClassicFilter] = useState<
    "all" | ChillWorkingCategory
  >("all");
  const [scenicTrayOpen, setScenicTrayOpen] = useState(false);
  const [scenicOutgoingTrayOpen, setScenicOutgoingTrayOpen] = useState(false);
  const [scenicFlowsTrayOpen, setScenicFlowsTrayOpen] = useState(false);
  // Lightweight 15s tick only while worker cards are visibly mounted so progress bars & color stages advance cleanly
  const [nowMs, setNowMs] = useState(() => Date.now());

  const handleToggleHudDensity = useCallback(() => {
    const next: ChillHudDensity =
      hudDensityRef.current === "compact" ? "ambient" : "compact";
    hudDensityRef.current = next;
    setHudDensity(next);
    writeStoredChillHudDensity(next);
  }, []);

  const workingBuckets = useMemo(
    () =>
      classifyChillWorkingSessions({
        runningCards,
        worktreeMeta,
        autoMissionByWorktree,
        autoReviewJobs,
        autoReviewJobsByWorktree,
        authoredReviewsByPr,
        authoredReviewsByBranch,
        myOpenPrs,
        myOpenPrByProjectBranch,
        projects,
        teamEnabled,
        trackOutgoingPrs,
      }),
    [
      runningCards,
      worktreeMeta,
      autoMissionByWorktree,
      autoReviewJobs,
      autoReviewJobsByWorktree,
      authoredReviewsByPr,
      authoredReviewsByBranch,
      myOpenPrs,
      myOpenPrByProjectBranch,
      projects,
      teamEnabled,
      trackOutgoingPrs,
    ]
  );

  // Anchor outgoing completion count to local midnight so 15s progress ticks never recompute outgoingSummary
  const localDayAnchorMs = useMemo(() => {
    const d = new Date(nowMs);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }, [nowMs]);

  const outgoingSummary = useMemo(
    () =>
      teamEnabled
        ? buildChillOutgoingSummary(
            visibleAuthoredReviews,
            EMPTY_MY_PR_ITEMS,
            localDayAnchorMs,
            runningPrWorkers
          )
        : EMPTY_OUTGOING_SUMMARY,
    [teamEnabled, visibleAuthoredReviews, localDayAnchorMs, runningPrWorkers]
  );

  const {
    flowSummary,
    nonFlowOutgoingSummary,
    nonFlowWorkingBuckets,
    flowMatchedOutgoingCount,
  } = useZenChillFlows({
    runningCards,
    worktreeMeta,
    outgoingSummary,
    workingBuckets,
    authoredReviewsByPr,
    authoredReviewsByBranch,
    myOpenPrs,
    myOpenPrByProjectBranch,
    teamEnabled,
    trackOutgoingPrs,
    localDayAnchorMs,
  });

  const quietSubtitle = useMemo(
    () =>
      buildChillQuietSubtitle({
        runningCount,
        pendingAutoReviewCount: workingBuckets.pendingAutoReviewJobs.length,
        outgoingTotalCount: outgoingSummary.totalCount,
        outgoingActiveCount: outgoingSummary.active.length,
        outgoingAttentionCount: outgoingSummary.attentionCount,
        outgoingWaitingCount: outgoingSummary.waitingCount,
        outgoingOtherWaitingCount: outgoingSummary.nonAttentionWaitingCount,
        outgoingCheckReadyCount: outgoingSummary.checkReadyCount,
        outgoingApprovedCount: outgoingSummary.approvedCount,
        flowsTotalCount: flowSummary.totalCount,
        flowsActionCount: flowSummary.actionCount,
        flowsNonReviewActionCount: flowSummary.nonReviewActionCount,
      }),
    [
      runningCount,
      workingBuckets.pendingAutoReviewJobs.length,
      outgoingSummary.totalCount,
      outgoingSummary.active.length,
      outgoingSummary.attentionCount,
      outgoingSummary.waitingCount,
      outgoingSummary.nonAttentionWaitingCount,
      outgoingSummary.checkReadyCount,
      outgoingSummary.approvedCount,
      flowSummary.totalCount,
      flowSummary.actionCount,
      flowSummary.nonReviewActionCount,
    ]
  );

  const workingClockNeeded =
    (hasRunning || flowSummary.workingFlowCount > 0) &&
    (!scenicMode ||
      hudDensity === "compact" ||
      scenicTrayOpen ||
      scenicFlowsTrayOpen);
  const outgoingClockNeeded =
    ((teamEnabled && outgoingSummary.totalCount > 0) ||
      flowSummary.totalCount > 0) &&
    (!scenicMode ||
      hudDensity === "compact" ||
      scenicOutgoingTrayOpen ||
      scenicFlowsTrayOpen);
  const clockIntervalMs = workingClockNeeded
    ? 15_000
    : outgoingClockNeeded
    ? 60_000
    : 0;

  useEffect(() => {
    if (clockIntervalMs <= 0) return;
    setNowMs(Date.now());
    const id = setInterval(() => {
      if (document.hidden || useUiStore.getState().mainInBackground) return;
      setNowMs(Date.now());
    }, clockIntervalMs);
    return () => clearInterval(id);
  }, [clockIntervalMs]);

  useEffect(() => {
    if (celebrateNonce <= 0) return;
    setCelebrating(true);
    const id = setTimeout(() => setCelebrating(false), 680);
    return () => clearTimeout(id);
  }, [celebrateNonce]);

  // Bucket review/idle flow clock to 1-minute resolution so 15s Working ticks never re-render idle rows
  const reviewMinuteNowMs = Math.floor(nowMs / 60_000) * 60_000;

  if (scenicMode) {
    return (
      <ZenScenicEmptyHud
        runningCards={runningCards}
        workingBuckets={nonFlowWorkingBuckets}
        flowSummary={flowSummary}
        outgoingSummary={nonFlowOutgoingSummary}
        totalOutgoingSummary={outgoingSummary}
        worktreeMeta={worktreeMeta}
        autoMissionByWorktree={autoMissionByWorktree}
        hudDensity={hudDensity}
        idleCount={idleCount}
        clearedToday={clearedToday}
        nowMs={nowMs}
        reviewMinuteNowMs={reviewMinuteNowMs}
        peekingAddress={peekingAddress}
        projectSummaries={projectSummaries}
        peekSceneryOnly={peekSceneryOnly}
        teamEnabled={teamEnabled}
        reviewSummary={reviewSummary}
        onToggleHudDensity={handleToggleHudDensity}
        onAmbientWorkingTrayChange={setScenicTrayOpen}
        onAmbientOutgoingTrayChange={setScenicOutgoingTrayOpen}
        onAmbientFlowsTrayChange={setScenicFlowsTrayOpen}
        onPeekSession={onPeekSession}
        onEditSession={onEditSession}
        onStartDispatch={onStartDispatch}
        onOpenReviews={onOpenReviews}
        onOpenManualReview={onOpenManualReview}
        onOpenRecap={onOpenRecap}
        onOpenRadar={onOpenRadar}
      />
    );
  }

  const hasAnyWorking =
    hasRunning ||
    flowSummary.workingFlowCount > 0 ||
    workingBuckets.pendingAutoReviewJobs.length > 0;
  const hasFlowsSection = flowSummary.totalCount > 0;
  const hasWorkingSection =
    nonFlowWorkingBuckets.nonEmptyCategories.length > 0;
  const hasOutgoingSection =
    teamEnabled && nonFlowOutgoingSummary.totalCount > 0;
  const widthClass = hasFlowsSection
    ? "max-w-[760px]"
    : (hasWorkingSection && hasOutgoingSection) || runningCount >= 4
    ? "max-w-[700px]"
    : hasOutgoingSection || hasWorkingSection
    ? "max-w-[580px]"
    : "max-w-md";

  const auraColor =
    quietSubtitle.tone === "warn"
      ? "var(--warn-soft)"
      : quietSubtitle.tone === "run"
      ? "var(--run-soft)"
      : "var(--ready-soft)";

  return (
    <div className="flex-1 h-full min-h-0 overflow-y-auto flex flex-col items-center px-6 py-8 relative">
      <div
        className={`zen-anim-rise my-auto w-full ${widthClass} flex flex-col items-center gap-6`}
      >
        {/* Quiet Lounge Centered Hero (Open Canvas, Zero-Blur Radial Aura) */}
        <header className="relative flex flex-col items-center text-center pt-1 select-none">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-9 w-[360px] h-[170px]"
            style={{
              background: `radial-gradient(ellipse at center, ${auraColor} 0%, transparent 72%)`,
            }}
          />

          <div className="relative flex items-center justify-center">
            {celebrating && (
              <svg
                key={celebrateNonce}
                width="110"
                height="110"
                viewBox="-70 -70 140 140"
                aria-hidden="true"
                className="pointer-events-none absolute overflow-visible"
              >
                {BURST_PARTICLES.map((p, idx) => (
                  <circle
                    key={idx}
                    cx="0"
                    cy="0"
                    r={p.r}
                    fill={p.color}
                    className="zen-burst-dot"
                    style={
                      {
                        "--bx": p.bx,
                        "--by": p.by,
                      } as React.CSSProperties
                    }
                  />
                ))}
              </svg>
            )}

            {hasAnyWorking ? (
              <svg width="52" height="52" viewBox="0 0 52 52" aria-hidden="true">
                <circle
                  cx="26"
                  cy="26"
                  r="22"
                  fill="none"
                  stroke="var(--run-border)"
                  strokeWidth="1.25"
                  opacity="0.65"
                />
                <g className="zen-chill-orbit-slow">
                  <circle cx="26" cy="4" r="3.2" fill="var(--run-fg)" />
                </g>
                <circle
                  cx="26"
                  cy="26"
                  r="7"
                  fill="var(--run-soft)"
                  stroke="var(--run-fg)"
                  strokeWidth="1.5"
                />
              </svg>
            ) : (
              <svg width="52" height="52" viewBox="0 0 52 52" aria-hidden="true">
                <circle
                  cx="26"
                  cy="26"
                  r="23"
                  fill="none"
                  stroke="var(--ready-border)"
                  strokeWidth="1.25"
                  className="zen-chill-breath"
                />
                <circle
                  cx="26"
                  cy="26"
                  r="17"
                  fill="var(--ready-soft)"
                  stroke="var(--ready-border)"
                  strokeWidth="1.5"
                />
                <path
                  d="M19.5 26.5l4.2 4.2 9-9.5"
                  fill="none"
                  stroke="var(--ready-fg)"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </div>

          <h2
            className="mt-3.5 text-[21px] font-semibold tracking-[-0.025em]"
            style={{ color: "var(--text-primary)" }}
          >
            Time to chill
          </h2>

          {quietSubtitle.tone === "warn" &&
          outgoingSummary.attentionCount > 0 &&
          onOpenReviews ? (
            <button
              type="button"
              onClick={onOpenReviews}
              className="mt-1 inline-flex items-center gap-1.5 text-[13px] cursor-pointer hover:underline"
              style={{ color: "var(--warn-fg)" }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ background: "var(--warn-fg)" }}
              />
              <span>{quietSubtitle.text}</span>
            </button>
          ) : (
            <p
              className="mt-1 text-[13px]"
              style={{
                color:
                  quietSubtitle.tone === "warn"
                    ? "var(--warn-fg)"
                    : "var(--text-muted)",
              }}
            >
              {quietSubtitle.text}
            </p>
          )}
        </header>

        {/* Unified Single-Axis Briefing Stack: Flows FIRST, Non-Flow Outgoing SECOND, Non-Flow Working THIRD */}
        {(hasFlowsSection || hasOutgoingSection || hasWorkingSection) && (
          <div className="w-full space-y-5">
            {hasFlowsSection && (
              <ZenChillClassicFlows
                summary={flowSummary}
                nowMs={nowMs}
                reviewMinuteNowMs={reviewMinuteNowMs}
                showReviewsEntry={teamEnabled && !hasOutgoingSection}
                reviewSummary={reviewSummary}
                onPeekSession={onPeekSession}
                onOpenReviews={onOpenReviews}
                onOpenManualReview={onOpenManualReview}
              />
            )}

            {hasOutgoingSection && (
              <ZenChillClassicReviews
                summary={nonFlowOutgoingSummary}
                reviewSummary={reviewSummary}
                flowLinkedOutgoingCount={flowMatchedOutgoingCount}
                nowMs={reviewMinuteNowMs}
                onPeekSession={onPeekSession}
                onOpenReviews={onOpenReviews}
                onOpenManualReview={onOpenManualReview}
              />
            )}

            {hasWorkingSection && (
              <ZenChillClassicWorking
                buckets={nonFlowWorkingBuckets}
                worktreeMeta={worktreeMeta}
                nowMs={nowMs}
                peekingAddress={peekingAddress}
                activeFilter={classicFilter}
                onChangeFilter={setClassicFilter}
                onPeekSession={onPeekSession}
                onEditSession={onEditSession}
              />
            )}
          </div>
        )}

        {/* Centered Calm Action Pair: Dispatch + Radar */}
        <div className="pt-1 flex items-center justify-center gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={() => onStartDispatch(null)}
            className="jjdr-primary-btn inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[12px] font-semibold cursor-pointer shadow-sm"
          >
            <Send className="w-3 h-3" />
            <span>Dispatch</span>
            <kbd className="text-[10px] font-mono-code opacity-80">
              Ctrl+Shift+D
            </kbd>
          </button>
          <button
            type="button"
            onClick={onOpenRadar}
            className="jjdr-pill inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[12px] font-medium cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <Radar className="w-3 h-3" />
            <span>Radar</span>
          </button>
        </div>
      </div>
    </div>
  );
});
