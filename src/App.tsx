import React, { Suspense, lazy, useEffect, useState } from "react";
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
import { useUiStore } from "./store/useUiStore";
import { TopStatusBar } from "./components/layout/TopStatusBar";
import { LeftNavRail } from "./components/layout/LeftNavRail";
import { GlobalQuickDispatchPopover } from "./components/layout/GlobalQuickDispatchPopover";
import { HerdrHealthBanner } from "./components/shared/HerdrHealthBanner";
import { AppErrorBoundary } from "./components/shared/AppErrorBoundary";
import { StartupSplash } from "./components/shared/StartupSplash";
import { AttentionBoard } from "./components/attention/AttentionBoard";
import { RadarBoardView } from "./components/board/RadarBoardView";
import { RadarProjectDock } from "./components/board/RadarProjectDock";
import { ZenModeView } from "./components/zen/ZenModeView";
import { ZenReviewsView } from "./components/zen/ZenReviewsView";
import { ZenRecapModal } from "./components/zen/ZenRecapModal";
import { CompanionRailView } from "./components/rail/CompanionRailView";
import { WorktreeContextMenu } from "./components/board/WorktreeContextMenu";
import { CommandPalette } from "./components/modals/CommandPalette";
import { QuickFileModal } from "./components/modals/QuickFileModal";
import { WorkspaceSearchModal } from "./components/modals/WorkspaceSearchModal";
import { ProjectModal } from "./components/modals/ProjectModal";
import { CreateWorktreeModal } from "./components/modals/CreateWorktreeModal";
import { EditWorktreeModal } from "./components/modals/EditWorktreeModal";
import { LaunchSessionModal } from "./components/modals/LaunchSessionModal";
import { TeardownModal } from "./components/modals/TeardownModal";
import { BatchTeardownModal } from "./components/modals/BatchTeardownModal";
import { SettingsModal } from "./components/modals/SettingsModal";
import { PrReviewPromptBar } from "./components/team/PrReviewPromptBar";
import { ReviewerPickerModal } from "./components/team/ReviewerPickerModal";
import { ManualPrReviewModal } from "./components/team/ManualPrReviewModal";
import { StandaloneShellFavoriteModal } from "./components/modals/StandaloneShellFavoriteModal";
import { ReviewCommentAlertModal } from "./components/team/ReviewCommentAlertModal";
import { AutoReviewTimeoutAlertModal } from "./components/team/AutoReviewTimeoutAlertModal";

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

const UpdateModal = lazy(() =>
  import("./components/modals/UpdateModal").then((m) => ({
    default: m.UpdateModal,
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

  const mainInBackground = useUiStore((s) => s.mainInBackground);
  const bgPowerSave = useAppStore((s) => s.settings.bg_power_save_enabled ?? true);
  const lowPowerAnims = useAppStore((s) => s.settings.low_power_animations ?? false);
  const [afkIdle, setAfkIdle] = useState(false);

  // Secondary 5-minute AFK idle safety net so CSS animations pause even if a hardware
  // monitor power button or non-Windows compositor does not emit OS focus/display events.
  useEffect(() => {
    if (!bgPowerSave) {
      setAfkIdle(false);
      return;
    }
    const AFK_IDLE_MS = 5 * 60 * 1000;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const arm = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        setAfkIdle(true);
      }, AFK_IDLE_MS);
    };
    const onActivity = () => {
      setAfkIdle((prev) => (prev ? false : prev));
      arm();
    };
    arm();
    window.addEventListener("pointerdown", onActivity, { passive: true, capture: true });
    window.addEventListener("keydown", onActivity, { passive: true, capture: true });
    window.addEventListener("wheel", onActivity, { passive: true, capture: true });
    return () => {
      if (timer !== null) clearTimeout(timer);
      window.removeEventListener("pointerdown", onActivity, true);
      window.removeEventListener("keydown", onActivity, true);
      window.removeEventListener("wheel", onActivity, true);
    };
  }, [bgPowerSave]);

  useEffect(() => {
    const shouldPauseIdleAnims =
      lowPowerAnims || (bgPowerSave && (mainInBackground || afkIdle));
    if (shouldPauseIdleAnims) {
      document.documentElement.dataset.jjdrIdle = "true";
    } else {
      delete document.documentElement.dataset.jjdrIdle;
    }
  }, [bgPowerSave, lowPowerAnims, mainInBackground, afkIdle]);

  return null;
});

/** Mounts modals and overlays only when active so closed dialogs hold zero hooks or subscriptions. */
const AppModals = React.memo(function AppModals() {
  const contextMenu = useUiStore((s) => s.contextMenu);
  const commandPaletteOpen = useUiStore((s) => s.commandPaletteOpen);
  const quickFileOpen = useUiStore((s) => s.quickFileOpen);
  const workspaceSearchOpen = useUiStore((s) => s.workspaceSearchOpen);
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
      {commandPaletteOpen && <CommandPalette />}
      {quickFileOpen && <QuickFileModal />}
      {workspaceSearchOpen && <WorkspaceSearchModal />}
      {markdownViewerTarget && (
        <Suspense fallback={null}>
          <MarkdownViewerModal />
        </Suspense>
      )}
      {codeViewerTarget && (
        <Suspense fallback={null}>
          <CodeViewerModal />
        </Suspense>
      )}
      {projectModalProject !== null && <ProjectModal />}
      {createWorktreeProjectId !== null && <CreateWorktreeModal />}
      {editWorktreeTarget && <EditWorktreeModal />}
      {launchTarget && <LaunchSessionModal />}
      {teardownTarget && <TeardownModal />}
      {batchTeardownTargets && <BatchTeardownModal />}
      {diffTarget && (
        <Suspense fallback={null}>
          <DiffPreviewModal />
        </Suspense>
      )}
      {settingsOpen && <SettingsModal />}
      {pendingPrReviewPrompt && <PrReviewPromptBar />}
      {reviewPickerTarget && <ReviewerPickerModal />}
      {manualReviewModalOpen && (
        <ManualPrReviewModal onClose={handleCloseManualReviewModal} />
      )}
      {standaloneShellModalMode && <StandaloneShellFavoriteModal />}
      {quickDispatchTarget && <GlobalQuickDispatchPopover />}
      {recapModalOpen && (
        <ZenRecapModal open={recapModalOpen} onClose={handleCloseRecapModal} />
      )}
      {updateModalOpen && (
        <Suspense fallback={null}>
          <UpdateModal />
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
      className="fixed bottom-5 right-5 z-[90] px-4 py-2 rounded-full text-xs font-semibold cursor-pointer shadow-lg"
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
      {toast.message}
    </div>
  );
});

export function App() {
  const startupReady = useUiStore((s) => s.startupReady);
  const viewMode = useUiStore((s) => s.viewMode);
  const leftNavRailOpen = useUiStore((s) => s.leftNavRailOpen);
  const companionMode = useUiStore((s) => s.companionMode);
  const drawerActive = useUiStore(
    (s) =>
      s.viewMode !== "reviews" &&
      (s.terminalDrawerOpen || Boolean(s.attachedAddress))
  );
  // Keep AttachedTerminalDrawer mounted (CSS-hidden) for 30s when collapsing into Companion
  // so quick Full <-> Companion toggles return at 0ms without destroying WebGL/PTY streams,
  // while long Companion stays still unmount cleanly and reclaim 100% of XTerm RAM.
  const [drawerGraceKeepAlive, setDrawerGraceKeepAlive] = useState(false);

  useEffect(() => {
    if (!drawerActive) {
      setDrawerGraceKeepAlive(false);
      return;
    }
    if (!companionMode) {
      setDrawerGraceKeepAlive(true);
      return;
    }
    if (!drawerGraceKeepAlive) return;
    const timer = setTimeout(() => {
      setDrawerGraceKeepAlive(false);
    }, 30_000);
    return () => clearTimeout(timer);
  }, [companionMode, drawerActive, drawerGraceKeepAlive]);

  const showDrawerVisible = !companionMode && drawerActive;
  const mountDrawer = showDrawerVisible || (drawerActive && drawerGraceKeepAlive);

  return (
    <div className="jjdr-shell h-full w-full flex flex-col overflow-hidden">
      <AppSyncControllers />
      <TopStatusBar />
      <HerdrHealthBanner />

      {/* Frameless Shell Body -> Left 48px Slim Nav Rail + Floating 22px Rounded Stage */}
      <div className="flex-1 flex min-h-0 overflow-hidden px-3 pb-3 gap-2.5">
        {startupReady && !companionMode && leftNavRailOpen && <LeftNavRail />}
        <main className="jjdr-stage flex-1 rounded-[22px] flex flex-col min-w-0 min-h-0 overflow-hidden">
          {startupReady && !companionMode && viewMode === "radar" && (
            <RadarProjectDock />
          )}
          <div className="flex-1 flex min-w-0 min-h-0 overflow-hidden">
            {!startupReady ? (
              <StartupSplash />
            ) : companionMode ? (
              <CompanionRailView />
            ) : viewMode === "radar" ? (
              <RadarBoardView />
            ) : viewMode === "queue" ? (
              <AttentionBoard />
            ) : viewMode === "reviews" ? (
              <div className="flex-1 h-full min-h-0 overflow-hidden flex flex-col px-6 py-4 min-w-0">
                <ZenReviewsView />
              </div>
            ) : (
              <ZenModeView />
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
                    onReset={() => useUiStore.getState().closeTerminalDrawer()}
                  >
                    <AttachedTerminalDrawer />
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
      <ReviewCommentAlertModal />
      <AutoReviewTimeoutAlertModal />
    </div>
  );
}

export default App;
