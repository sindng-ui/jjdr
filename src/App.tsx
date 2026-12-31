import React, { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { useAppStore } from "./store/useAppStore";
import { useHerdrSync } from "./hooks/useHerdrSync";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useFileIndexWarmup } from "./hooks/useFileIndexWarmup";
import { useUpdateChecker } from "./hooks/useUpdateChecker";
import { useTrackBPrDetector } from "./hooks/useTrackBPrDetector";
import { useReviewCommentNotifier } from "./hooks/useReviewCommentNotifier";
import { useAutoReviewTimeoutNotifier } from "./hooks/useAutoReviewTimeoutNotifier";
import { useAutoRerequestWatcher } from "./hooks/useAutoRerequestWatcher";
import { useCompanionWindowMode } from "./hooks/useCompanionWindowMode";
import { useLivingPillSync } from "./hooks/useLivingPillSync";
import { useFlowSync } from "./hooks/useFlowSync";
import { useFlowAutopilot } from "./hooks/useFlowAutopilot";
import { useFlowStore } from "./store/useFlowStore";
import { useUiStore } from "./store/useUiStore";
import { TopStatusBar } from "./components/layout/TopStatusBar";
import { LeftNavRail } from "./components/layout/LeftNavRail";
import { HerdrHealthBanner } from "./components/shared/HerdrHealthBanner";
import { AppErrorBoundary } from "./components/shared/AppErrorBoundary";
import { StartupSplash } from "./components/shared/StartupSplash";
import { AttentionBoard } from "./components/attention/AttentionBoard";
import { RadarBoardView } from "./components/board/RadarBoardView";
import { RadarProjectDock } from "./components/board/RadarProjectDock";
import { ZenModeView } from "./components/zen/ZenModeView";
import { WorktreeContextMenu } from "./components/board/WorktreeContextMenu";
import { WorktreePrBadgePopover } from "./components/board/WorktreePrBadgePopover";
import { CommandPalette } from "./components/modals/CommandPalette";
import { EditWorktreeModal } from "./components/modals/EditWorktreeModal";
import { LaunchSessionModal } from "./components/modals/LaunchSessionModal";
import { TeardownModal } from "./components/modals/TeardownModal";
import { PrReviewPromptBar } from "./components/team/PrReviewPromptBar";
import { ReviewCommentAlertModal } from "./components/team/ReviewCommentAlertModal";
import { AutoReviewTimeoutAlertModal } from "./components/team/AutoReviewTimeoutAlertModal";

const ZenReviewsView = lazy(() =>
  import("./components/zen/ZenReviewsView").then((m) => ({
    default: m.ZenReviewsView,
  }))
);
const ZenRecapModal = lazy(() =>
  import("./components/zen/ZenRecapModal").then((m) => ({
    default: m.ZenRecapModal,
  }))
);
const CompanionRailView = lazy(() =>
  import("./components/rail/CompanionRailView").then((m) => ({
    default: m.CompanionRailView,
  }))
);
const SettingsModal = lazy(() =>
  import("./components/modals/SettingsModal").then((m) => ({
    default: m.SettingsModal,
  }))
);
const QuickFileModal = lazy(() =>
  import("./components/modals/QuickFileModal").then((m) => ({
    default: m.QuickFileModal,
  }))
);
const WorkspaceSearchModal = lazy(() =>
  import("./components/modals/WorkspaceSearchModal").then((m) => ({
    default: m.WorkspaceSearchModal,
  }))
);
const ShortcutGuideModal = lazy(() =>
  import("./components/modals/ShortcutGuideModal").then((m) => ({
    default: m.ShortcutGuideModal,
  }))
);
const ProjectModal = lazy(() =>
  import("./components/modals/ProjectModal").then((m) => ({
    default: m.ProjectModal,
  }))
);
const CreateWorktreeModal = lazy(() =>
  import("./components/modals/CreateWorktreeModal").then((m) => ({
    default: m.CreateWorktreeModal,
  }))
);
const BatchTeardownModal = lazy(() =>
  import("./components/modals/BatchTeardownModal").then((m) => ({
    default: m.BatchTeardownModal,
  }))
);
const StandaloneShellFavoriteModal = lazy(() =>
  import("./components/modals/StandaloneShellFavoriteModal").then((m) => ({
    default: m.StandaloneShellFavoriteModal,
  }))
);
const ReviewerPickerModal = lazy(() =>
  import("./components/team/ReviewerPickerModal").then((m) => ({
    default: m.ReviewerPickerModal,
  }))
);
const ManualPrReviewModal = lazy(() =>
  import("./components/team/ManualPrReviewModal").then((m) => ({
    default: m.ManualPrReviewModal,
  }))
);
const GlobalQuickDispatchPopover = lazy(() =>
  import("./components/layout/GlobalQuickDispatchPopover").then((m) => ({
    default: m.GlobalQuickDispatchPopover,
  }))
);

const DiffPreviewModal = lazy(() =>
  import("./components/modals/DiffPreviewModal").then((m) => ({
    default: m.DiffPreviewModal,
  }))
);

const AttachedTerminalDrawer = lazy(() =>
  import("./components/terminal/AttachedTerminalDrawer").then((m) => ({
    default: m.AttachedTerminalDrawer,
  }))
);

const MarkdownViewerModal = lazy(() =>
  import("./components/modals/MarkdownViewerModal").then((m) => ({
    default: m.MarkdownViewerModal,
  }))
);

const CodeViewerModal = lazy(() =>
  import("./components/modals/CodeViewerModal").then((m) => ({
    default: m.CodeViewerModal,
  }))
);

const DocTerminalLeftPane = lazy(() =>
  import("./components/modals/DocTerminalLeftPane").then((m) => ({
    default: m.DocTerminalLeftPane,
  }))
);

const UpdateModal = lazy(() =>
  import("./components/modals/UpdateModal").then((m) => ({
    default: m.UpdateModal,
  }))
);
const PerfProfilerHud = lazy(() =>
  import("./components/shared/PerfProfilerHud").then((m) => ({
    default: m.PerfProfilerHud,
  }))
);
const ReviewOnlyAppShell = lazy(() =>
  import("./components/reviewOnly/ReviewOnlyAppShell").then((m) => ({
    default: m.ReviewOnlyAppShell,
  }))
);
const FlowPromoteModal = lazy(() =>
  import("./components/flow/FlowPromoteModal").then((m) => ({
    default: m.FlowPromoteModal,
  }))
);
const FlowArchiveModal = lazy(() =>
  import("./components/flow/FlowArchiveModal").then((m) => ({
    default: m.FlowArchiveModal,
  }))
);
const FlowPipelineConfigModal = lazy(() =>
  import("./components/flow/FlowPipelineConfigModal").then((m) => ({
    default: m.FlowPipelineConfigModal,
  }))
);

/** Hosts global synchronization, shortcut, index warmup, update, and PR detection hooks without re-rendering App. */
const AppSyncControllers = React.memo(function AppSyncControllers() {
  useHerdrSync();
  useGlobalShortcuts();
  useFileIndexWarmup();
  useUpdateChecker();
  useTrackBPrDetector();
  useReviewCommentNotifier();
  useAutoReviewTimeoutNotifier();
  useAutoRerequestWatcher();
  useCompanionWindowMode();
  useLivingPillSync();
  useFlowSync();
  useFlowAutopilot();

  // Imperative idle/AFK controller: 0 React state, 0 re-renders for AppSyncControllers.
  useEffect(() => {
    const AFK_IDLE_MS = 5 * 60 * 1000;
    const ACTIVITY_THROTTLE_MS = 5_000;
    let afkIdle = false;
    let lastActivityArmMs = 0;
    let afkTimer: ReturnType<typeof setTimeout> | null = null;

    const syncIdleAttr = () => {
      const appSettings = useAppStore.getState().settings;
      const bgPowerSave = appSettings.bg_power_save_enabled ?? true;
      const lowPowerAnims = appSettings.low_power_animations ?? false;
      const mainInBackground = useUiStore.getState().mainInBackground;
      const shouldPause =
        lowPowerAnims || (bgPowerSave && (mainInBackground || afkIdle));
      if (shouldPause) {
        if (document.documentElement.dataset.jjdrIdle !== "true") {
          document.documentElement.dataset.jjdrIdle = "true";
        }
      } else if (document.documentElement.dataset.jjdrIdle !== undefined) {
        delete document.documentElement.dataset.jjdrIdle;
      }
    };

    const armAfk = () => {
      if (afkTimer !== null) {
        clearTimeout(afkTimer);
        afkTimer = null;
      }
      if (!(useAppStore.getState().settings.bg_power_save_enabled ?? true)) {
        if (afkIdle) {
          afkIdle = false;
          syncIdleAttr();
        }
        return;
      }
      lastActivityArmMs = Date.now();
      afkTimer = setTimeout(() => {
        afkTimer = null;
        afkIdle = true;
        syncIdleAttr();
      }, AFK_IDLE_MS);
    };

    const onActivity = () => {
      const now = Date.now();
      if (afkIdle) {
        afkIdle = false;
        syncIdleAttr();
        armAfk();
        return;
      }
      if (now - lastActivityArmMs >= ACTIVITY_THROTTLE_MS) {
        armAfk();
      }
    };

    syncIdleAttr();
    armAfk();

    const unsubApp = useAppStore.subscribe((s, prev) => {
      if (
        (s.settings.bg_power_save_enabled ?? true) !==
          (prev.settings.bg_power_save_enabled ?? true) ||
        (s.settings.low_power_animations ?? false) !==
          (prev.settings.low_power_animations ?? false)
      ) {
        syncIdleAttr();
        armAfk();
      }
    });
    const unsubUi = useUiStore.subscribe((s, prev) => {
      if (s.mainInBackground !== prev.mainInBackground) {
        syncIdleAttr();
      }
    });

    window.addEventListener("pointerdown", onActivity, { passive: true, capture: true });
    window.addEventListener("keydown", onActivity, { passive: true, capture: true });
    window.addEventListener("wheel", onActivity, { passive: true, capture: true });
    return () => {
      if (afkTimer !== null) clearTimeout(afkTimer);
      unsubApp();
      unsubUi();
      window.removeEventListener("pointerdown", onActivity, true);
      window.removeEventListener("keydown", onActivity, true);
      window.removeEventListener("wheel", onActivity, true);
    };
  }, []);

  return null;
});

/** Mounts modals and overlays only when active so closed dialogs hold zero hooks or subscriptions. */
const AppModals = React.memo(function AppModals() {
  const contextMenu = useUiStore((s) => s.contextMenu);
  const commandPaletteOpen = useUiStore((s) => s.commandPaletteOpen);
  const quickFileOpen = useUiStore((s) => s.quickFileOpen);
  const workspaceSearchOpen = useUiStore((s) => s.workspaceSearchOpen);
  const shortcutGuideOpen = useUiStore((s) => s.shortcutGuideOpen);
  const docTerminalSplitMode = useUiStore((s) => s.docTerminalSplitMode);
  const companionMode = useUiStore((s) => s.companionMode);
  const markdownViewerTarget = useUiStore((s) => s.markdownViewerTarget);
  const codeViewerTarget = useUiStore((s) => s.codeViewerTarget);
  const projectModalProject = useUiStore((s) => s.projectModalProject);
  const createWorktreeProjectId = useUiStore((s) => s.createWorktreeProjectId);
  const editWorktreeTarget = useUiStore((s) => s.editWorktreeTarget);
  const launchTarget = useUiStore((s) => s.launchTarget);
  const teardownTarget = useUiStore((s) => s.teardownTarget);
  const batchTeardownTargets = useUiStore((s) => s.batchTeardownTargets);
  const diffTarget = useUiStore((s) => s.diffTarget);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const pendingPrReviewPrompt = useUiStore((s) => s.pendingPrReviewPrompt);
  const reviewPickerTarget = useUiStore((s) => s.reviewPickerTarget);
  const manualReviewModalOpen = useUiStore((s) => s.manualReviewModalOpen);
  const standaloneShellModalMode = useUiStore(
    (s) => s.standaloneShellModalMode
  );
  const setManualReviewModalOpen = useUiStore(
    (s) => s.setManualReviewModalOpen
  );
  const quickDispatchTarget = useUiStore((s) => s.quickDispatchTarget);
  const recapModalOpen = useUiStore((s) => s.recapModalOpen);
  const setRecapModalOpen = useUiStore((s) => s.setRecapModalOpen);
  const updateModalOpen = useUiStore((s) => s.updateModalOpen);
  const perfHudOpen = useUiStore((s) => s.perfHudOpen);
  const promoteFlowOpen = useFlowStore((s) => s.promoteFlowTarget !== null);
  const flowArchiveModalOpen = useFlowStore((s) => s.flowArchiveModalOpen);
  const flowPipelineConfigOpen = useFlowStore(
    (s) => s.pipelineConfigTarget !== null
  );
  const handleCloseManualReviewModal = React.useCallback(
    () => setManualReviewModalOpen(false),
    [setManualReviewModalOpen]
  );
  const handleCloseRecapModal = React.useCallback(
    () => setRecapModalOpen(false),
    [setRecapModalOpen]
  );

  return (
    <>
      {contextMenu && <WorktreeContextMenu />}
      <WorktreePrBadgePopover />
      {commandPaletteOpen && <CommandPalette />}
      {quickFileOpen && (
        <Suspense fallback={null}>
          <QuickFileModal />
        </Suspense>
      )}
      {workspaceSearchOpen && (
        <Suspense fallback={null}>
          <WorkspaceSearchModal />
        </Suspense>
      )}
      {shortcutGuideOpen && (
        <Suspense fallback={null}>
          <ShortcutGuideModal />
        </Suspense>
      )}
      {markdownViewerTarget && (!docTerminalSplitMode || companionMode) && (
        <Suspense fallback={null}>
          <MarkdownViewerModal />
        </Suspense>
      )}
      {codeViewerTarget && (!docTerminalSplitMode || companionMode) && (
        <Suspense fallback={null}>
          <CodeViewerModal />
        </Suspense>
      )}
      {editWorktreeTarget && <EditWorktreeModal />}
      {launchTarget && <LaunchSessionModal />}
      {teardownTarget && <TeardownModal />}
      {pendingPrReviewPrompt && <PrReviewPromptBar />}
      {projectModalProject !== null && (
        <Suspense fallback={null}>
          <ProjectModal />
        </Suspense>
      )}
      {createWorktreeProjectId !== null && (
        <Suspense fallback={null}>
          <CreateWorktreeModal />
        </Suspense>
      )}
      {batchTeardownTargets && (
        <Suspense fallback={null}>
          <BatchTeardownModal />
        </Suspense>
      )}
      {diffTarget && (
        <Suspense fallback={null}>
          <DiffPreviewModal />
        </Suspense>
      )}
      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal />
        </Suspense>
      )}
      {reviewPickerTarget && (
        <Suspense fallback={null}>
          <ReviewerPickerModal />
        </Suspense>
      )}
      {manualReviewModalOpen && (
        <Suspense fallback={null}>
          <ManualPrReviewModal onClose={handleCloseManualReviewModal} />
        </Suspense>
      )}
      {standaloneShellModalMode && (
        <Suspense fallback={null}>
          <StandaloneShellFavoriteModal />
        </Suspense>
      )}
      {quickDispatchTarget && (
        <Suspense fallback={null}>
          <GlobalQuickDispatchPopover />
        </Suspense>
      )}
      {recapModalOpen && (
        <Suspense fallback={null}>
          <ZenRecapModal open={recapModalOpen} onClose={handleCloseRecapModal} />
        </Suspense>
      )}
      {updateModalOpen && (
        <Suspense fallback={null}>
          <UpdateModal />
        </Suspense>
      )}
      {perfHudOpen && (
        <Suspense fallback={null}>
          <PerfProfilerHud />
        </Suspense>
      )}
      {promoteFlowOpen && (
        <Suspense fallback={null}>
          <FlowPromoteModal />
        </Suspense>
      )}
      {flowArchiveModalOpen && (
        <Suspense fallback={null}>
          <FlowArchiveModal />
        </Suspense>
      )}
      {flowPipelineConfigOpen && (
        <Suspense fallback={null}>
          <FlowPipelineConfigModal />
        </Suspense>
      )}
    </>
  );
});

const AppToast = React.memo(function AppToast() {
  const toast = useUiStore((s) => s.toast);
  const clearToast = useUiStore((s) => s.clearToast);
  if (!toast) return null;

  return (
    <div
      onClick={clearToast}
      className="fixed bottom-5 right-5 z-[90] px-4 py-2 rounded-full text-xs font-semibold cursor-pointer shadow-lg inline-flex items-center gap-2.5 max-w-[min(560px,calc(100vw-40px))]"
      style={
        toast.kind === "error"
          ? {
              background: "var(--modal-bg)",
              border: "1px solid var(--action-border)",
              color: "var(--action-fg)",
            }
          : toast.kind === "success"
          ? {
              background: "var(--modal-bg)",
              border: "1px solid var(--ready-border)",
              color: "var(--ready-fg)",
            }
          : {
              background: "var(--modal-bg)",
              border: "1px solid var(--modal-border)",
              color: "var(--text-primary)",
            }
      }
    >
      <span className="truncate">{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            const fn = toast.action?.onClick;
            clearToast();
            fn?.();
          }}
          className="px-2.5 py-0.5 rounded-full text-[11px] font-bold shrink-0 cursor-pointer transition-opacity hover:opacity-85"
          style={{
            background: "var(--accent-soft)",
            border: "1px solid var(--accent-border)",
            color: "var(--accent)",
          }}
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );
});

/** Mounts always-on-top alert popups only when queued so 0-alert steady state holds zero alert hooks. */
const AppAlerts = React.memo(function AppAlerts() {
  const hasCommentAlerts = useUiStore((s) => s.reviewCommentAlerts.length > 0);
  const hasTimeoutAlerts = useUiStore(
    (s) => s.autoReviewTimeoutAlerts.length > 0
  );
  return (
    <>
      {hasCommentAlerts && <ReviewCommentAlertModal />}
      {hasTimeoutAlerts && <AutoReviewTimeoutAlertModal />}
    </>
  );
});

export function App() {
  const startupReady = useUiStore((s) => s.startupReady);
  const appMode = useAppStore((s) => s.settings.app_mode ?? "full");
  const isReviewOnly = appMode === "review_only";
  const viewMode = useUiStore((s) => s.viewMode);
  const leftNavRailOpen = useUiStore((s) => s.leftNavRailOpen);
  const companionMode = useUiStore((s) => s.companionMode);
  const docTerminalSplitMode = useUiStore((s) => s.docTerminalSplitMode);
  const drawerActive = useUiStore(
    (s) =>
      s.viewMode !== "reviews" &&
      (s.docTerminalSplitMode || s.terminalDrawerOpen || Boolean(s.attachedAddress))
  );
  const showDrawerVisible = !companionMode && drawerActive;
  // Keep AttachedTerminalDrawer mounted (CSS-hidden) for 30s on any drawer close
  // (Ctrl+`, Esc, Reviews, Companion) so quick re-opens skip WebGL/XTerm recreation,
  // while long stays still unmount cleanly and reclaim 100% of XTerm RAM.
  const [drawerGraceKeepAlive, setDrawerGraceKeepAlive] = useState(false);

  useEffect(() => {
    if (showDrawerVisible) {
      setDrawerGraceKeepAlive(true);
      return;
    }
    if (!drawerGraceKeepAlive) return;
    const timer = setTimeout(() => {
      setDrawerGraceKeepAlive(false);
    }, 30_000);
    return () => clearTimeout(timer);
  }, [showDrawerVisible, drawerGraceKeepAlive]);

  const handleResetDrawer = useCallback(() => {
    setDrawerGraceKeepAlive(false);
    useUiStore.getState().closeTerminalDrawer();
  }, []);

  const mountDrawer = showDrawerVisible || drawerGraceKeepAlive;
  const showDocSplit = startupReady && !companionMode && docTerminalSplitMode;

  const radarVisible =
    startupReady && !companionMode && !showDocSplit && viewMode === "radar";
  const queueVisible =
    startupReady && !companionMode && !showDocSplit && viewMode === "queue";

  // Keep-Alive primary views (Radar & Queue) once visited so Ctrl+1/2/3 switches
  // happen in 0ms without re-mounting DOM trees; reclaim RAM after 60s in Companion mode.
  const [visitedRadar, setVisitedRadar] = useState(false);
  const [visitedQueue, setVisitedQueue] = useState(false);

  useEffect(() => {
    if (radarVisible && !visitedRadar) setVisitedRadar(true);
  }, [radarVisible, visitedRadar]);

  useEffect(() => {
    if (queueVisible && !visitedQueue) setVisitedQueue(true);
  }, [queueVisible, visitedQueue]);

  useEffect(() => {
    if (!companionMode || (!visitedRadar && !visitedQueue)) return;
    const timer = setTimeout(() => {
      setVisitedRadar(false);
      setVisitedQueue(false);
    }, 60_000);
    return () => clearTimeout(timer);
  }, [companionMode, visitedRadar, visitedQueue]);

  const mountRadar = !isReviewOnly && startupReady && (radarVisible || visitedRadar);
  const mountQueue = !isReviewOnly && startupReady && (queueVisible || visitedQueue);

  if (isReviewOnly) {
    return (
      <div className="jjdr-shell h-full w-full flex flex-col overflow-hidden">
        <AppSyncControllers />
        {startupReady ? (
          <Suspense fallback={<StartupSplash />}>
            <ReviewOnlyAppShell />
          </Suspense>
        ) : (
          <StartupSplash />
        )}
        <AppModals />
        <AppToast />
        <AppAlerts />
      </div>
    );
  }

  return (
    <div className="jjdr-shell h-full w-full flex flex-col overflow-hidden">
      <AppSyncControllers />
      <TopStatusBar />
      <HerdrHealthBanner />

      {/* Frameless Shell Body -> Left 48px Slim Nav Rail + Floating 22px Rounded Stage */}
      <div className="flex-1 flex min-h-0 overflow-hidden px-3 pb-3 gap-2.5">
        {startupReady && !companionMode && leftNavRailOpen && <LeftNavRail />}
        <main className="jjdr-stage flex-1 rounded-[22px] flex flex-col min-w-0 min-h-0 overflow-hidden">
          {mountRadar && (
            <div
              className={radarVisible ? "contents" : "hidden"}
              aria-hidden={!radarVisible}
            >
              <RadarProjectDock isActive={radarVisible} />
            </div>
          )}
          <div className="flex-1 flex min-w-0 min-h-0 overflow-hidden">
            {!startupReady ? (
              <StartupSplash />
            ) : companionMode ? (
              <Suspense fallback={null}>
                <CompanionRailView />
              </Suspense>
            ) : showDocSplit ? (
              <div className="flex-1 min-w-[340px] min-h-0 flex flex-col p-2.5 pr-1">
                <Suspense fallback={null}>
                  <DocTerminalLeftPane />
                </Suspense>
              </div>
            ) : viewMode === "reviews" ? (
              <div className="flex-1 h-full min-h-0 overflow-hidden flex flex-col px-6 py-4 min-w-0">
                <Suspense fallback={null}>
                  <ZenReviewsView />
                </Suspense>
              </div>
            ) : viewMode === "zen" ? (
              <ZenModeView />
            ) : null}

            {mountRadar && (
              <div
                className={radarVisible ? "contents" : "hidden"}
                data-jjdr-view-active={radarVisible ? "true" : undefined}
                aria-hidden={!radarVisible}
              >
                <RadarBoardView isActive={radarVisible} />
              </div>
            )}

            {mountQueue && (
              <div
                className={queueVisible ? "contents" : "hidden"}
                data-jjdr-view-active={queueVisible ? "true" : undefined}
                aria-hidden={!queueVisible}
              >
                <AttentionBoard isActive={queueVisible} />
              </div>
            )}
            {startupReady && mountDrawer && (
              <div
                className={showDrawerVisible ? "contents" : "hidden"}
                aria-hidden={!showDrawerVisible}
              >
                <Suspense
                  fallback={
                    <div
                      style={viewMode === "radar" ? undefined : { width: "50%" }}
                      className={`${
                        viewMode === "radar" ? "flex-1" : "max-w-[78%] shrink-0"
                      } min-w-[360px] p-2.5 pl-0`}
                    >
                      <div
                        className="h-full rounded-[18px] flex items-center justify-center text-xs"
                        style={{
                          background: "var(--term-bg)",
                          border: "1px solid var(--term-border)",
                          color: "var(--text-muted)",
                        }}
                      >
                        Opening terminal...
                      </div>
                    </div>
                  }
                >
                  <AppErrorBoundary
                    scope="drawer"
                    onReset={handleResetDrawer}
                  >
                    <AttachedTerminalDrawer hiddenGrace={!showDrawerVisible} />
                  </AppErrorBoundary>
                </Suspense>
              </div>
            )}
          </div>
        </main>
      </div>

      {/* Context Menu & Modals */}
      <AppModals />

      {/* Organic Pill Toast (Zero-Blur) */}
      <AppToast />

      {/* Always-on-top Review Comment Alert Popup (z-[100]) & 1-Hour Timeout Alert (z-[105]) */}
      <AppAlerts />
    </div>
  );
}

export default App;
