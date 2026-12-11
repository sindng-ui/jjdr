import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GitPullRequest, Radar, Send } from "lucide-react";
import type {
  AutoMissionInfo,
  AutoReviewJob,
  EnrichedSession,
  ReviewRequestWithAssignments,
  WorktreeCardMeta,
} from "../../types/domain";
import type { ZenDispatchProjectSummary } from "../../utils/zenDispatch";
import type { TeamReviewsSummary } from "../../utils/zenReviews";
import {
  buildChillOutgoingSummary,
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
import { ZenChillOutgoingStrip } from "./ZenChillOutgoingStrip";
import { ZenChillWorkingBoard } from "./ZenChillWorkingBoard";
import { ZenScenicEmptyHud } from "./ZenScenicEmptyHud";

const EMPTY_AUTO_BY_WORKTREE: Record<string, AutoReviewJob> = {};
const EMPTY_AUTHORED_BY_PR: Record<number, ReviewRequestWithAssignments[]> = {};
const EMPTY_AUTHORED_BY_BRANCH: Record<string, ReviewRequestWithAssignments[]> = {};
const EMPTY_WORKTREE_META: Record<string, WorktreeCardMeta> = {};
const EMPTY_AUTO_MISSION: Record<string, AutoMissionInfo> = {};
const EMPTY_OUTGOING_SUMMARY: ChillOutgoingSummary = {
  items: [],
  active: [],
  completed: [],
  completedTodayCount: 0,
  attentionCount: 0,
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
 * Calm, joyful GUI briefing shown in Zen Mode when 0 actionable cards remain.
 * Zero-Blur SVG visuals + live briefing of Running vs All-Idle status + one-click Worker Dispatch.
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

  const runningCount = runningCards.length;
  const hasRunning = runningCount > 0;
  const [celebrating, setCelebrating] = useState(false);
  const [hudDensity, setHudDensity] = useState<ChillHudDensity>(() =>
    readStoredChillHudDensity()
  );
  const [classicFilter, setClassicFilter] = useState<
    "all" | ChillWorkingCategory
  >("all");
  const [scenicTrayOpen, setScenicTrayOpen] = useState(false);
  const [scenicOutgoingTrayOpen, setScenicOutgoingTrayOpen] = useState(false);
  // Lightweight 15s tick only while worker cards are visibly mounted so progress bars & color stages advance cleanly
  const [nowMs, setNowMs] = useState(() => Date.now());
  const prevMyPrRef = useRef<ClassifiedWorkingItem[]>([]);

  const handleToggleHudDensity = useCallback(() => {
    setHudDensity((prev) => {
      const next: ChillHudDensity = prev === "compact" ? "ambient" : "compact";
      writeStoredChillHudDensity(next);
      return next;
    });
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
      }),
    [
      runningCards,
      worktreeMeta,
      autoMissionByWorktree,
      autoReviewJobs,
      autoReviewJobsByWorktree,
      authoredReviewsByPr,
      authoredReviewsByBranch,
    ]
  );

  // Preserve previous `myPr` reference when unrelated (`Other` / `Auto-Review`) sessions stream output
  const stableMyPr = useMemo(() => {
    const prev = prevMyPrRef.current;
    const next = workingBuckets.myPr;
    if (
      prev.length === next.length &&
      prev.every(
        (item, i) =>
          item.session === next[i].session &&
          item.authoredReview === next[i].authoredReview &&
          item.prNumber === next[i].prNumber &&
          item.prUrl === next[i].prUrl
      )
    ) {
      return prev;
    }
    prevMyPrRef.current = next;
    return next;
  }, [workingBuckets.myPr]);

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
            stableMyPr,
            localDayAnchorMs
          )
        : EMPTY_OUTGOING_SUMMARY,
    [teamEnabled, visibleAuthoredReviews, stableMyPr, localDayAnchorMs]
  );

  const workingClockNeeded =
    hasRunning && (!scenicMode || hudDensity === "compact" || scenicTrayOpen);
  const outgoingClockNeeded =
    teamEnabled &&
    outgoingSummary.totalCount > 0 &&
    (!scenicMode || hudDensity === "compact" || scenicOutgoingTrayOpen);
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

  if (scenicMode) {
    return (
      <ZenScenicEmptyHud
        runningCards={runningCards}
        workingBuckets={workingBuckets}
        outgoingSummary={outgoingSummary}
        worktreeMeta={worktreeMeta}
        autoMissionByWorktree={autoMissionByWorktree}
        hudDensity={hudDensity}
        idleCount={idleCount}
        clearedToday={clearedToday}
        nowMs={nowMs}
        peekingAddress={peekingAddress}
        projectSummaries={projectSummaries}
        peekSceneryOnly={peekSceneryOnly}
        teamEnabled={teamEnabled}
        reviewSummary={reviewSummary}
        onToggleHudDensity={handleToggleHudDensity}
        onAmbientWorkingTrayChange={setScenicTrayOpen}
        onAmbientOutgoingTrayChange={setScenicOutgoingTrayOpen}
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

  const hasWideContent =
    hasRunning ||
    workingBuckets.pendingAutoReviewJobs.length > 0 ||
    (teamEnabled && outgoingSummary.totalCount > 0);
  const hasWorkingSection =
    hasRunning || workingBuckets.pendingAutoReviewJobs.length > 0;
  const hasOutgoingSection = teamEnabled && outgoingSummary.totalCount > 0;

  return (
    <div className="flex-1 h-full min-h-0 overflow-y-auto flex items-center justify-center p-6">
      <div
        className={`zen-anim-rise w-full ${
          hasWideContent ? "max-w-4xl" : "max-w-xl"
        } rounded-[24px] p-6 text-left space-y-5`}
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
          boxShadow: "var(--stage-shadow)",
        }}
      >
        {/* Compact Top Header Bar: Status + Headline on left, Slim Inline Counters & Recap on right */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3 min-w-0">
            <div className="relative flex items-center justify-center shrink-0">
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
              {hasRunning ? (
                <svg width="36" height="36" viewBox="0 0 72 72" aria-hidden="true">
                  <circle
                    cx="36"
                    cy="36"
                    r="28"
                    fill="none"
                    stroke="var(--run-border)"
                    strokeWidth="3"
                  />
                  <g className="zen-orbit-spin">
                    <circle cx="36" cy="8" r="6" fill="var(--run-fg)" />
                  </g>
                  <circle
                    cx="36"
                    cy="36"
                    r="10"
                    fill="var(--run-soft)"
                    stroke="var(--run-fg)"
                    strokeWidth="2.5"
                  />
                </svg>
              ) : (
                <svg width="36" height="36" viewBox="0 0 68 68" aria-hidden="true">
                  <circle
                    cx="34"
                    cy="34"
                    r="28"
                    fill="var(--ready-soft)"
                    stroke="var(--ready-border)"
                    strokeWidth="2.5"
                  />
                  <path
                    d="M22 34.5l8 8L46.5 26"
                    fill="none"
                    stroke="var(--ready-fg)"
                    strokeWidth="4.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  className="text-base font-black tracking-tight truncate"
                  style={{ color: "var(--text-primary)" }}
                >
                  {hasRunning
                    ? `Time to chill · ${runningCount} working`
                    : "All clear · Time to chill"}
                </h2>
              </div>
              <p
                className="text-[11.5px] truncate mt-0.5"
                style={{ color: "var(--text-muted)" }}
              >
                {hasRunning
                  ? "New cards will rise automatically when a worker finishes or needs approval."
                  : outgoingSummary.attentionCount > 0
                  ? `${outgoingSummary.attentionCount} outgoing PR ${
                      outgoingSummary.attentionCount === 1 ? "needs" : "need"
                    } attention — review feedback below.`
                  : "No pending approvals · Dispatch a worker or switch to Radar."}
              </p>
            </div>
          </div>

          {/* Slim Inline Status Chips (High-signal working, PR, and daily recap counters) */}
          <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
            <div
              className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-[11px] font-mono-code tabular-nums"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--divider)",
                color: "var(--text-muted)",
              }}
            >
              <span className="inline-flex items-center gap-1">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    hasRunning ? "jjdr-dot-pulse" : ""
                  }`}
                  style={{
                    background: hasRunning
                      ? "var(--run-fg)"
                      : "var(--text-faint)",
                  }}
                />
                <span
                  className="font-bold"
                  style={{
                    color: hasRunning ? "var(--run-fg)" : "var(--text-faint)",
                  }}
                >
                  {runningCount}
                </span>
                <span className="font-sans text-[10.5px]">Working</span>
              </span>
              {outgoingSummary.attentionCount > 0 ? (
                <>
                  <span style={{ opacity: 0.35 }}>·</span>
                  <button
                    type="button"
                    onClick={onOpenReviews}
                    disabled={!onOpenReviews}
                    className="inline-flex items-center gap-1 cursor-pointer hover:underline"
                    title={`수정 요청/확인이 필요한 내 PR ${outgoingSummary.attentionCount}건`}
                  >
                    <span className="font-bold text-amber-400">
                      {outgoingSummary.attentionCount}
                    </span>
                    <span className="font-sans text-[10.5px] text-amber-300">
                      PR req
                    </span>
                  </button>
                </>
              ) : outgoingSummary.active.length > 0 ? (
                <>
                  <span style={{ opacity: 0.35 }}>·</span>
                  <button
                    type="button"
                    onClick={onOpenReviews}
                    disabled={!onOpenReviews}
                    className="inline-flex items-center gap-1 cursor-pointer hover:underline"
                    title={`리뷰 대기 중인 내 PR ${outgoingSummary.active.length}건`}
                  >
                    <span
                      className="font-bold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {outgoingSummary.active.length}
                    </span>
                    <span className="font-sans text-[10.5px]">PR waiting</span>
                  </button>
                </>
              ) : null}
            </div>

            <button
              type="button"
              onClick={onOpenRecap}
              title="View Daily Work Recap & copy Standup Markdown"
              className="jjdr-pill inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-opacity hover:opacity-90"
              style={{ color: "var(--ready-fg)" }}
            >
              <span className="font-mono-code font-extrabold tabular-nums">
                {clearedToday}
              </span>
              <span className="text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
                Cleared · Recap
              </span>
            </button>
          </div>
        </div>

        {/* Core Briefing Zone: Outgoing Reviews & Active Working Missions */}
        {(hasOutgoingSection || hasWorkingSection) && (
          <div className="space-y-3.5">
            {hasOutgoingSection && (
              <div
                className="rounded-2xl px-3.5 py-2.5"
                style={{
                  background: "var(--input-bg)",
                  border: "1px solid var(--divider)",
                }}
              >
                <ZenChillOutgoingStrip
                  summary={outgoingSummary}
                  nowMs={nowMs}
                  variant="classic"
                  popoverDirection="down"
                  onPeekSession={onPeekSession}
                  onOpenReviews={onOpenReviews}
                  onOpenManualReview={onOpenManualReview}
                />
              </div>
            )}

            {hasWorkingSection && (
              <div
                className="rounded-2xl p-3"
                style={{
                  background: "var(--input-bg)",
                  border: "1px solid var(--divider)",
                }}
              >
                <ZenChillWorkingBoard
                  buckets={workingBuckets}
                  worktreeMeta={worktreeMeta}
                  autoMissionByWorktree={autoMissionByWorktree}
                  nowMs={nowMs}
                  peekingAddress={peekingAddress}
                  variant="classic"
                  activeFilter={classicFilter}
                  onChangeFilter={setClassicFilter}
                  onPeekSession={onPeekSession}
                  onEditSession={onEditSession}
                />
              </div>
            )}
          </div>
        )}

        {/* Unified Bottom Action Dock: Quick Project Dispatch + Navigation */}
        <div
          className="pt-3.5 flex items-center justify-between gap-3 flex-wrap"
          style={{ borderTop: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            {projectSummaries.length > 0 && (
              <>
                <span
                  className="text-[10.5px] font-semibold mr-0.5 shrink-0"
                  style={{ color: "var(--text-faint)" }}
                >
                  Dispatch:
                </span>
                {projectSummaries.map((sum) => (
                  <button
                    key={sum.project.id}
                    type="button"
                    onClick={() => onStartDispatch(sum.project.id)}
                    className="jjdr-pill inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-opacity hover:opacity-90"
                    style={{ color: "var(--text-primary)" }}
                    title={`${sum.project.name}: ${sum.idleAiCount} AI standby · ${sum.emptyWorktreeCount} empty`}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: sum.project.color }}
                    />
                    <span className="truncate max-w-[120px]">
                      {sum.project.name}
                    </span>
                    <span
                      className="text-[10px] font-mono-code"
                      style={{
                        color:
                          sum.idleAiCount > 0
                            ? "var(--ready-fg)"
                            : "var(--text-muted)",
                      }}
                    >
                      {sum.idleAiCount > 0
                        ? `${sum.idleAiCount}`
                        : sum.emptyWorktreeCount > 0
                        ? `${sum.emptyWorktreeCount}`
                        : "+"}
                    </span>
                  </button>
                ))}
              </>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={() => onStartDispatch(null)}
              className="jjdr-primary-btn inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[11.5px] font-bold cursor-pointer shadow-sm"
            >
              <Send className="w-3 h-3" />
              <span>Dispatch</span>
              <kbd className="text-[9.5px] font-mono-code opacity-80">
                Ctrl+Shift+D
              </kbd>
            </button>
            {teamEnabled && onOpenReviews && (
              <button
                type="button"
                onClick={onOpenReviews}
                className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11.5px] font-semibold cursor-pointer"
                style={{
                  color: reviewSummary?.hasAttention
                    ? "var(--warn-fg)"
                    : "var(--accent)",
                  borderColor: reviewSummary?.hasAttention
                    ? "var(--warn-border)"
                    : undefined,
                }}
                title="Team PR Reviews Dashboard (Ctrl+Shift+R)"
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
              onClick={onOpenRadar}
              className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11.5px] font-semibold cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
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
