import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { useReviewOnlyUiStore } from "../../store/reviewOnlyUiStore";
import {
  listAuthoredTeamReviews,
  listAutoReviewJobs,
  pollGithubReviewsNow,
} from "../../services/tauriBridge";
import {
  windowSetAlwaysOnTop,
  type WindowBoundsSnapshot,
} from "../../services/tauriCompanionBridge";
import {
  windowApplyReviewOnlyMode,
  windowSetReviewTerminalExpanded,
} from "../../services/tauriReviewOnlyBridge";
import {
  readSavedReviewOnlyAlwaysOnTop,
  readSavedReviewOnlyBounds,
  REVIEW_ONLY_MAX_WIDTH_PX,
  writeSavedReviewOnlyBounds,
} from "../../utils/reviewOnlyLayout";
import {
  partitionIncomingAutoReviews,
  sortOutgoingReviews,
} from "../../utils/zenReviews";
import { resolveTeamReviewRole } from "../../utils/teamSettings";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { HerdrHealthBanner } from "../shared/HerdrHealthBanner";
import { AppErrorBoundary } from "../shared/AppErrorBoundary";
import { ReviewOnlyTopBar } from "./ReviewOnlyTopBar";
import { ReviewOnlyStatusHero } from "./ReviewOnlyStatusHero";
import { ReviewOnlyOutgoingSection } from "./ReviewOnlyOutgoingSection";
import { ReviewOnlyIncomingSection } from "./ReviewOnlyIncomingSection";
import { ReviewOnlyCompletedSection } from "./ReviewOnlyCompletedSection";
import { ReviewOnlySettingsView } from "./ReviewOnlySettingsView";

const ReviewTerminalInspector = lazy(() =>
  import("./ReviewTerminalInspector").then((m) => ({
    default: m.ReviewTerminalInspector,
  }))
);

/**
 * Lazy-loaded standalone Review-Only Mode shell rendered inside `App.tsx` when
 * `settings.app_mode === "review_only"`. Manages partial window bounds (`380..=700px`),
 * dock-aware terminal side expansion (`+580px` with automatic restore on close),
 * and 30s terminal CSS-hidden grace period.
 */
export const ReviewOnlyAppShell = React.memo(function ReviewOnlyAppShell() {
  const receivingOff = useAppStore(
    (s) => s.settings.team?.auto_review_paused ?? false
  );
  const trackOutgoing = useAppStore(
    (s) => s.settings.team?.track_outgoing_prs !== false
  );
  const ackTeardownMode = useAppStore(
    (s) => s.settings.team?.ack_teardown_mode ?? "on_ack"
  );
  const reviewRole = resolveTeamReviewRole({
    auto_review_paused: receivingOff,
    track_outgoing_prs: trackOutgoing,
  });
  const isReceivingOnly = reviewRole === "receiving_only";
  const autoApproveEnabled = useUiStore((s) => s.autoApproveEnabled);
  const authoredReviews = useAppStore((s) => s.authoredReviews);
  const autoReviewJobs = useAppStore((s) => s.autoReviewJobs);
  const dismissedAuthoredReviewIds = useUiStore(
    (s) => s.dismissedAuthoredReviewIds
  );
  const clearDismissedAuthoredReviews = useUiStore(
    (s) => s.clearDismissedAuthoredReviews
  );
  const setManualReviewModalOpen = useUiStore(
    (s) => s.setManualReviewModalOpen
  );
  const showToast = useUiStore((s) => s.showToast);

  const settingsOpen = useReviewOnlyUiStore((s) => s.reviewOnlySettingsOpen);
  const filter = useReviewOnlyUiStore((s) => s.dashboardFilter);
  const setFilter = useReviewOnlyUiStore((s) => s.setDashboardFilter);
  const terminalTarget = useReviewOnlyUiStore((s) => s.reviewTerminalTarget);
  const closeReviewTerminal = useReviewOnlyUiStore(
    (s) => s.closeReviewTerminal
  );

  const [syncing, setSyncing] = useState(false);
  const [termGraceKeepAlive, setTermGraceKeepAlive] = useState(false);
  const compactBoundsRef = useRef<WindowBoundsSnapshot | null>(null);
  const wasTerminalOpenRef = useRef(false);

  const terminalOpen = Boolean(terminalTarget);

  // 1. On entering Review-Only Mode (including cold boot), enforce partial compact window bounds + pin
  useEffect(() => {
    const saved = readSavedReviewOnlyBounds();
    if (saved) compactBoundsRef.current = saved;
    const roStore = useReviewOnlyUiStore.getState();
    if (!roStore.partialWindowApplied) {
      roStore.setPartialWindowApplied(true);
      void windowApplyReviewOnlyMode(true, saved).catch(() => {});
    }

    const pinned = readSavedReviewOnlyAlwaysOnTop();
    void windowSetAlwaysOnTop(pinned)
      .then((applied) => useUiStore.getState().setAlwaysOnTop(applied))
      .catch(() => {});

    // Track user compact resizing while terminal inspector is closed
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onResize = () => {
      if (useReviewOnlyUiStore.getState().reviewTerminalTarget) return;
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (w >= 360 && w <= REVIEW_ONLY_MAX_WIDTH_PX + 20 && h >= 480) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          const prev = readSavedReviewOnlyBounds();
          const next: WindowBoundsSnapshot = {
            x: prev?.x ?? null,
            y: prev?.y ?? null,
            width: w,
            height: h,
            maximized: false,
          };
          compactBoundsRef.current = next;
          writeSavedReviewOnlyBounds(next);
        }, 400);
      }
    };
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      window.removeEventListener("resize", onResize);
      if (timer) clearTimeout(timer);
    };
  }, []);

  // 2. Dock-aware expand on terminal open, snap back to compact bounds on close
  useEffect(() => {
    if (terminalOpen && !wasTerminalOpenRef.current) {
      wasTerminalOpenRef.current = true;
      setTermGraceKeepAlive(true);
      void windowSetReviewTerminalExpanded(true, compactBoundsRef.current)
        .then((capturedCompact) => {
          compactBoundsRef.current = capturedCompact;
          writeSavedReviewOnlyBounds(capturedCompact);
        })
        .catch(() => {});
    } else if (!terminalOpen && wasTerminalOpenRef.current) {
      wasTerminalOpenRef.current = false;
      if (useAppStore.getState().settings.app_mode === "review_only") {
        void windowSetReviewTerminalExpanded(
          false,
          compactBoundsRef.current ?? readSavedReviewOnlyBounds()
        ).catch(() => {});
      }
    }
  }, [terminalOpen]);

  // 3. 30-second CSS-hidden grace period so quick terminal re-opens take 0ms while long stays reclaim RAM
  useEffect(() => {
    if (terminalOpen) {
      setTermGraceKeepAlive(true);
      return;
    }
    if (!termGraceKeepAlive) return;
    const id = setTimeout(() => setTermGraceKeepAlive(false), 30_000);
    return () => clearTimeout(id);
  }, [terminalOpen, termGraceKeepAlive]);

  const handleResetTerminal = useCallback(() => {
    setTermGraceKeepAlive(false);
    closeReviewTerminal();
  }, [closeReviewTerminal]);

  const visibleAuthored = useMemo(
    () =>
      sortOutgoingReviews(
        authoredReviews.filter(
          (item) => !dismissedAuthoredReviewIds[item.request.request_id]
        )
      ),
    [authoredReviews, dismissedAuthoredReviewIds]
  );
  const hiddenAuthoredCount = authoredReviews.length - visibleAuthored.length;

  const incomingPartition = useMemo(
    () => partitionIncomingAutoReviews(autoReviewJobs),
    [autoReviewJobs]
  );

  const outgoingAttentionCount = useMemo(
    () =>
      visibleAuthored.filter(
        (r) =>
          !r.assignments.some((a) => a.status === "requested") &&
          r.assignments.some(
            (a) => a.status === "changes_requested" || a.status === "dismissed"
          )
      ).length,
    [visibleAuthored]
  );

  const incomingRunningCount = useMemo(
    () =>
      incomingPartition.active.filter(
        (j) =>
          j.phase === "reviewing" ||
          j.phase === "creating_wt" ||
          j.phase === "queued"
      ).length,
    [incomingPartition.active]
  );
  const incomingReadyCount = useMemo(
    () =>
      incomingPartition.active.filter((j) => j.phase === "ready_for_ack")
        .length,
    [incomingPartition.active]
  );
  const incomingFailedCount = useMemo(
    () =>
      incomingPartition.active.filter((j) => j.phase === "failed").length,
    [incomingPartition.active]
  );

  const hasTimersNeeded =
    !settingsOpen &&
    ((!isReceivingOnly && visibleAuthored.length > 0) ||
      incomingPartition.active.length > 0);
  const nowMs = useRelativeTimeTick(hasTimersNeeded) || Date.now();

  const syncingRef = useRef(false);
  const handleSyncNow = useCallback(async (forceBypassEtag = false) => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    try {
      const snap = await pollGithubReviewsNow(forceBypassEtag);
      const app = useAppStore.getState();
      app.setTeamSnapshot(snap);
      const roleNow = resolveTeamReviewRole(app.settings.team);
      const [authored, jobs] = await Promise.all([
        roleNow === "receiving_only"
          ? Promise.resolve(null)
          : listAuthoredTeamReviews().catch(() => null),
        listAutoReviewJobs().catch(() => null),
      ]);
      if (authored) app.setAuthoredReviews(authored);
      if (jobs) app.setAutoReviewJobs(jobs);
      showToast(
        forceBypassEtag
          ? `강제 동기화 완료 (ETag 우회) · 감시 레포 ${snap.watched_repos.length}개`
          : `동기화 완료 · 감시 레포 ${snap.watched_repos.length}개`,
        "info",
        forceBypassEtag ? 1800 : 1400
      );
    } catch (err) {
      showToast(`동기화 실패: ${String(err)}`, "error");
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [showToast]);

  const handleOpenManualReview = useCallback(() => {
    setManualReviewModalOpen(true);
  }, [setManualReviewModalOpen]);

  const mountTerminal = terminalOpen || termGraceKeepAlive;

  return (
    <>
      <ReviewOnlyTopBar />
      <HerdrHealthBanner />

      <div className="flex-1 flex min-h-0 overflow-hidden px-2.5 pb-2.5">
        <main className="jjdr-stage flex-1 rounded-[20px] flex min-w-0 min-h-0 overflow-hidden">
          {/* Left Compact Review Column */}
          <div
            className={
              terminalOpen
                ? "w-[430px] shrink-0 flex flex-col min-h-0 overflow-hidden"
                : "flex-1 min-w-0 flex flex-col min-h-0 overflow-hidden"
            }
            style={
              terminalOpen
                ? { borderRight: "1px solid var(--divider)" }
                : undefined
            }
          >
            {settingsOpen ? (
              <ReviewOnlySettingsView />
            ) : (
              <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-4">
                <ReviewOnlyStatusHero
                  outgoingCount={isReceivingOnly ? 0 : visibleAuthored.length}
                  outgoingAttentionCount={isReceivingOnly ? 0 : outgoingAttentionCount}
                  incomingActiveCount={incomingPartition.active.length}
                  incomingRunningCount={incomingRunningCount}
                  incomingReadyCount={incomingReadyCount}
                  incomingFailedCount={incomingFailedCount}
                  receivingOff={receivingOff}
                  reviewRole={reviewRole}
                  autoApproveEnabled={autoApproveEnabled}
                  ackTeardownMode={ackTeardownMode}
                  filter={filter}
                  syncing={syncing}
                  onChangeFilter={setFilter}
                  onSyncNow={handleSyncNow}
                />

                {!isReceivingOnly && (filter === "all" || filter === "outgoing") && (
                  <ReviewOnlyOutgoingSection
                    reviews={visibleAuthored}
                    hiddenCount={hiddenAuthoredCount}
                    nowMs={nowMs}
                    onOpenManualReview={handleOpenManualReview}
                    onRestoreHidden={clearDismissedAuthoredReviews}
                  />
                )}

                {(isReceivingOnly || filter === "all" || filter === "incoming") && (
                  <>
                    <ReviewOnlyIncomingSection
                      activeJobs={incomingPartition.active}
                      receivingOff={receivingOff}
                      nowMs={nowMs}
                    />
                    <ReviewOnlyCompletedSection
                      completedJobs={incomingPartition.completed}
                      completedTodayCount={
                        incomingPartition.completedTodayCount
                      }
                    />
                  </>
                )}
              </div>
            )}
          </div>

          {/* Right Dock-Aware Connected Terminal Inspector (React.lazy + 30s grace) */}
          {mountTerminal && (
            <div
              className={terminalOpen ? "contents" : "hidden"}
              aria-hidden={!terminalOpen}
            >
              <Suspense
                fallback={
                  <div className="flex-1 min-w-[440px] p-2.5 pl-1 flex items-center justify-center text-xs">
                    <span style={{ color: "var(--text-muted)" }}>
                      터미널 연결 중...
                    </span>
                  </div>
                }
              >
                <AppErrorBoundary scope="drawer" onReset={handleResetTerminal}>
                  <ReviewTerminalInspector hiddenGrace={!terminalOpen} />
                </AppErrorBoundary>
              </Suspense>
            </div>
          )}
        </main>
      </div>
    </>
  );
});
