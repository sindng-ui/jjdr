import React, { useMemo } from "react";
import {
  ClipboardList,
  GitPullRequest,
  HelpCircle,
  Inbox,
  PanelLeftClose,
  Plus,
  Radar,
  Settings,
  Sparkles,
} from "lucide-react";
import type {
  AutoReviewJob,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { summarizeTeamReviews } from "../../utils/zenReviews";

const EMPTY_AUTHORED_REVIEWS: ReviewRequestWithAssignments[] = [];
const EMPTY_AUTO_REVIEW_JOBS: AutoReviewJob[] = [];

/**
 * Ultra-slim 48px icon-only left navigation rail (Zero-Blur).
 * Provides 1-click access to Radar / Queue / Zen / Reviews, global Quick Dispatch (+),
 * Daily Recap, Settings, and a memory-only collapse toggle.
 */
export const LeftNavRail = React.memo(function LeftNavRail() {
  const viewMode = useUiStore((s) => s.viewMode);
  const docTerminalSplitMode = useUiStore((s) => s.docTerminalSplitMode);
  const activeNavView = docTerminalSplitMode ? null : viewMode;
  const setViewMode = useUiStore((s) => s.setViewMode);
  const openZenReviews = useUiStore((s) => s.openZenReviews);
  const openQuickDispatch = useUiStore((s) => s.openQuickDispatch);
  const setRecapModalOpen = useUiStore((s) => s.setRecapModalOpen);
  const openShortcutGuide = useUiStore((s) => s.openShortcutGuide);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const toggleLeftNavRail = useUiStore((s) => s.toggleLeftNavRail);
  const dismissedAuthoredReviewIds = useUiStore(
    (s) => s.dismissedAuthoredReviewIds
  );

  const needsYouCount = useAppStore((s) => s.computed.globalCounts.needsYou);
  const teamEnabled = useAppStore((s) => s.settings.team?.enabled ?? false);
  const authoredReviews = useAppStore((s) =>
    teamEnabled ? s.authoredReviews : EMPTY_AUTHORED_REVIEWS
  );
  const autoReviewJobs = useAppStore((s) =>
    teamEnabled ? s.autoReviewJobs : EMPTY_AUTO_REVIEW_JOBS
  );

  const visibleAuthored = useMemo(
    () =>
      teamEnabled
        ? authoredReviews.filter(
            (item) => !dismissedAuthoredReviewIds[item.request.request_id]
          )
        : EMPTY_AUTHORED_REVIEWS,
    [teamEnabled, authoredReviews, dismissedAuthoredReviewIds]
  );

  const reviewSummary = useMemo(
    () =>
      teamEnabled
        ? summarizeTeamReviews(visibleAuthored, autoReviewJobs)
        : null,
    [teamEnabled, visibleAuthored, autoReviewJobs]
  );

  const reviewBadgeCount = reviewSummary?.totalBadgeCount ?? 0;
  const reviewHasAttention = reviewSummary?.hasAttention ?? false;
  const reviewTooltip = teamEnabled
    ? `PR Reviews · 📤 ${visibleAuthored.length} · 📥 ${
        autoReviewJobs.filter(
          (j) => j.phase !== "acked" && j.phase !== "cleaning_up"
        ).length
      } (Ctrl+4)`
    : "PR Reviews · 팀 자동 리뷰 설정 안내 (Ctrl+4)";

  const navBtnClass = (active: boolean) =>
    `relative w-9 h-9 rounded-xl inline-flex items-center justify-center transition-colors cursor-pointer ${
      active ? "jjdr-pill-active" : "hover:bg-white/[0.06]"
    }`;

  return (
    <aside
      aria-label="Primary Navigation"
      className="w-12 shrink-0 rounded-[20px] flex flex-col items-center justify-between py-2.5 px-1.5 select-none"
      style={{
        background: "var(--tray-bg)",
        border: "1px solid var(--stage-border)",
      }}
    >
      {/* Top: 1-Click Primary Views + Global Quick Dispatch */}
      <nav className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={() => setViewMode("radar")}
          title="Radar · 전체 프로젝트·Worktree 레이더 (Ctrl+1)"
          aria-label="Radar"
          className={navBtnClass(activeNavView === "radar")}
          style={
            activeNavView === "radar" ? undefined : { color: "var(--text-muted)" }
          }
        >
          {activeNavView === "radar" && (
            <span
              className="absolute -left-1.5 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full"
              style={{ background: "var(--accent)" }}
            />
          )}
          <Radar className="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          onClick={() => setViewMode("queue")}
          title="Queue · 우선순위 할 일 인박스 (Ctrl+2)"
          aria-label="Queue"
          className={navBtnClass(activeNavView === "queue")}
          style={
            activeNavView === "queue" ? undefined : { color: "var(--text-muted)" }
          }
        >
          {activeNavView === "queue" && (
            <span
              className="absolute -left-1.5 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full"
              style={{ background: "var(--accent)" }}
            />
          )}
          <Inbox className="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          onClick={() => setViewMode("zen")}
          title="Zen · 최상단 1장 집중 결재 (Ctrl+3)"
          aria-label="Zen"
          className={navBtnClass(activeNavView === "zen")}
          style={
            activeNavView === "zen" ? undefined : { color: "var(--text-muted)" }
          }
        >
          {activeNavView === "zen" && (
            <span
              className="absolute -left-1.5 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full"
              style={{ background: "var(--accent)" }}
            />
          )}
          <Sparkles className="w-[17px] h-[17px]" />
          {needsYouCount > 0 && (
            <span
              className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full text-[9px] font-mono-code font-bold leading-[15px] text-center"
              style={{
                background: "var(--action-fg)",
                color: "#ffffff",
              }}
            >
              {needsYouCount > 9 ? "9+" : needsYouCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => openZenReviews()}
          title={reviewTooltip}
          aria-label="PR Reviews"
          className={navBtnClass(activeNavView === "reviews")}
          style={
            activeNavView === "reviews"
              ? undefined
              : {
                  color: reviewHasAttention
                    ? "var(--warn-fg)"
                    : "var(--text-muted)",
                }
          }
        >
          {activeNavView === "reviews" && (
            <span
              className="absolute -left-1.5 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full"
              style={{ background: "var(--accent)" }}
            />
          )}
          <GitPullRequest className="w-[17px] h-[17px]" />
          {teamEnabled && reviewBadgeCount > 0 && (
            <span
              className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full text-[9px] font-mono-code font-bold leading-[15px] text-center"
              style={{
                background: reviewHasAttention
                  ? "var(--warn-fg)"
                  : "var(--run-fg)",
                color: "#09111f",
              }}
            >
              {reviewBadgeCount > 9 ? "9+" : reviewBadgeCount}
            </span>
          )}
        </button>

        <div
          className="w-6 h-px my-1"
          style={{ background: "var(--divider)" }}
        />

        <button
          type="button"
          onClick={() => openQuickDispatch()}
          title="새 AI 작업 즉시 출동 (Quick Dispatch)"
          aria-label="Quick Dispatch"
          className="jjdr-primary-btn w-9 h-9 rounded-xl inline-flex items-center justify-center shadow-sm cursor-pointer transition-opacity hover:opacity-90"
        >
          <Plus className="w-[17px] h-[17px]" />
        </button>
      </nav>

      {/* Bottom: Global Recap, Settings & Memory-Only Collapse Toggle */}
      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={() => setRecapModalOpen(true)}
          title="Daily Recap · 오늘의 업무 일보 & PR 리뷰 요약"
          aria-label="Daily Recap"
          className="w-9 h-9 rounded-xl inline-flex items-center justify-center hover:bg-white/[0.06] transition-colors cursor-pointer"
          style={{ color: "var(--text-muted)" }}
        >
          <ClipboardList className="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          onClick={() => openShortcutGuide("code")}
          title="단축키 & 코드 탐색 가이드 (Ctrl+/)"
          aria-label="Shortcuts & Code Guide"
          className="w-9 h-9 rounded-xl inline-flex items-center justify-center hover:bg-white/[0.06] transition-colors cursor-pointer"
          style={{ color: "var(--text-muted)" }}
        >
          <HelpCircle className="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          title="Settings, Themes & Prompt Presets"
          aria-label="Settings"
          className="w-9 h-9 rounded-xl inline-flex items-center justify-center hover:bg-white/[0.06] transition-colors cursor-pointer"
          style={{ color: "var(--text-muted)" }}
        >
          <Settings className="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          onClick={toggleLeftNavRail}
          title="좌측 레일 접기 (재실행 시 다시 펼쳐짐)"
          aria-label="Collapse Navigation Rail"
          className="w-9 h-8 rounded-xl inline-flex items-center justify-center hover:bg-white/[0.06] transition-colors cursor-pointer"
          style={{ color: "var(--text-faint)" }}
        >
          <PanelLeftClose className="w-4 h-4" />
        </button>
      </div>
    </aside>
  );
});
