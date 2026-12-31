import { create } from "zustand";
import {
  clampRadarNavWidthPx,
  clampSplitHorizontalRatio,
  clampSplitPaneRatio,
  readStoredRadarNavWidth,
  readStoredRadarQuietStandby,
  readStoredSplitHorizontalRatio,
  readStoredSplitRatio,
  readStoredTabSplits,
  writeStoredRadarNavWidthDebounced,
  writeStoredRadarQuietStandby,
  writeStoredSplitHorizontalRatioDebounced,
  writeStoredSplitRatioDebounced,
  writeStoredTabSplits,
} from "../utils/terminalSplit";
import {
  clampUiZoom,
  readStoredUiZoom,
  writeStoredUiZoom,
} from "../utils/uiZoom";
import {
  clampTerminalFontSize,
  readStoredTerminalFontSize,
  writeStoredTerminalFontSize,
} from "../utils/terminalFont";
import {
  readSavedAlwaysOnTop,
  writeSavedAlwaysOnTop,
} from "../utils/companionLayout";
import {
  removePendingAutoRerequestsMap,
  updatePendingAutoRerequestsMap,
  upsertPendingAutoRerequestsMap,
} from "../utils/autoRerequest";
import type { UiStoreState, ViewMode } from "./uiStoreTypes";
import { useFlowStore } from "./useFlowStore";
import {
  buildExitDocSplitPatch,
  buildSelectCardAndAttachPatch,
  capRecordEntries,
  clearExitingPathsMap,
  markExitingPathsMap,
  markRecentlyAddedMap,
  mergeDismissedAuthoredIds,
  mergeReviewCommentAlerts,
  pruneExpiredRecentMap,
  pruneTabSplitsMap,
  readDismissedAuthoredIds,
  removeDismissedAuthoredByPr,
  transitionBoardFocus,
  writeDismissedAuthoredIds,
} from "./uiStoreHelpers";

export type {
  BoardFocusSnapshot,
  CardGrabState,
  CodeViewerTarget,
  DiffModalTarget,
  EditWorktreeTarget,
  LastDocTarget,
  LaunchModalTarget,
  MarkdownViewerTarget,
  QuickDispatchTarget,
  ReviewCommentAlert,
  ReviewPickerTarget,
  SettingsTabId,
  StandaloneShellModalMode,
  TeardownModalTarget,
  UiStoreState,
  ViewMode,
  WorktreeContextMenuTarget,
  ZenDispatchStep,
  ZenHiredSoloState,
  ZenHiringState,
  ZenModeTab,
} from "./uiStoreTypes";

let toastTimer: ReturnType<typeof setTimeout> | null = null;

function clearFlowWorkspaceAfterSplitExit(wasDocSplit: boolean): void {
  if (!wasDocSplit) return;
  if (useFlowStore.getState().activeFlowWorkspace !== null) {
    useFlowStore.getState().setActiveFlowWorkspace(null);
  }
}

export const useUiStore = create<UiStoreState>((set, get) => ({
  startupReady: false,
  mainInBackground: false,
  companionMode: false,
  alwaysOnTop: readSavedAlwaysOnTop(),
  uiZoomFactor: readStoredUiZoom(),
  terminalFontSize: readStoredTerminalFontSize(),
  viewMode: "zen",
  leftNavRailOpen: true,
  quickDispatchTarget: null,
  recapModalOpen: false,
  radarNavWidthPx: readStoredRadarNavWidth(),
  radarQuietStandby: readStoredRadarQuietStandby(),
  activeGroup: "All",
  selectedProjectId: null,
  searchQuery: "",
  selectedCardKey: null,
  selectedAddress: null,
  hoveredAddress: null,
  attachedAddress: null,
  terminalDrawerOpen: false,
  radarGlancePinned: false,
  savedBoardFocus: null,
  terminalWidthPx: null,
  terminalFocusNonce: 0,
  splitFocusNonce: 0,
  focusedTerminalSlot: "primary",
  splitPaneRatio: readStoredSplitRatio(),
  splitHorizontalRatio: readStoredSplitHorizontalRatio(),
  tabSplitsByPrimary: readStoredTabSplits(),
  lastTerminalSubmit: null,
  zenSkipNonce: 0,
  zenPrevNonce: 0,
  zenApproveNonce: 0,
  zenModeTab: "inbox",
  zenReviewSettingsOpen: false,
  zenDispatchStep: "pick_project",
  zenDispatchProjectId: null,
  zenRecentAckedAt: {},
  zenHiredSolo: null,
  zenHiringState: null,
  zenDismissedStamps: {},
  lastSessionByCardKey: {},
  collapsedProjects: {},
  idleCollapsed: false,
  commandPaletteOpen: false,
  quickFileOpen: false,
  quickOpenInitialMode: "files",
  workspaceSearchOpen: false,
  shortcutGuideOpen: false,
  shortcutGuideTab: "code",
  codeViewerDocked: false,
  docTerminalSplitMode: false,
  lastDocTarget: null,
  markdownViewerTarget: null,
  codeViewerTarget: null,
  cardGrabState: null,
  projectModalProject: null,
  createWorktreeProjectId: null,
  editWorktreeTarget: null,
  contextMenu: null,
  diffTarget: null,
  teardownTarget: null,
  launchTarget: null,
  settingsOpen: false,
  settingsTab: "appearance",
  settingsScrollTarget: null,
  pendingPrReviewPrompt: null,
  reviewPickerTarget: null,
  manualReviewModalOpen: false,
  standaloneShellModalMode: null,
  dismissedAuthoredReviewIds: readDismissedAuthoredIds(),
  reviewCommentAlerts: [],
  appVersion: null,
  updateInfo: null,
  updateModalOpen: false,
  updateModalBusy: false,
  toast: null,

  setViewMode: (viewMode) => {
    const wasDocSplit = get().docTerminalSplitMode;
    set((s) => {
      const focusPatch = transitionBoardFocus(s, viewMode);
      const exitSplitPatch = buildExitDocSplitPatch(s);
      if (viewMode === "zen" && (s.viewMode !== "zen" || s.docTerminalSplitMode)) {
        return {
          ...focusPatch,
          ...exitSplitPatch,
          viewMode,
          startupReady: true,
          zenModeTab: "inbox",
          zenReviewSettingsOpen: false,
          zenDispatchStep: "pick_project",
          zenDispatchProjectId: null,
          zenHiredSolo: null,
          zenHiringState: null,
        };
      }
      if (viewMode === "reviews") {
        return {
          ...focusPatch,
          ...exitSplitPatch,
          viewMode,
          startupReady: true,
          zenReviewSettingsOpen:
            s.viewMode === "reviews" ? s.zenReviewSettingsOpen : false,
          zenHiredSolo: null,
          zenHiringState: null,
          attachedAddress: null,
          terminalDrawerOpen: false,
        };
      }
      return {
        ...focusPatch,
        ...exitSplitPatch,
        viewMode,
        startupReady: true,
        zenReviewSettingsOpen: false,
      };
    });
    clearFlowWorkspaceAfterSplitExit(wasDocSplit);
  },
  setLeftNavRailOpen: (leftNavRailOpen) => set({ leftNavRailOpen }),
  toggleLeftNavRail: () => set((s) => ({ leftNavRailOpen: !s.leftNavRailOpen })),
  openQuickDispatch: (target) => set({ quickDispatchTarget: target ?? {} }),
  closeQuickDispatch: () => set({ quickDispatchTarget: null }),
  setRecapModalOpen: (recapModalOpen) => set({ recapModalOpen }),
  setRadarNavWidthPx: (radarNavWidthPx) => {
    const clamped = clampRadarNavWidthPx(radarNavWidthPx);
    writeStoredRadarNavWidthDebounced(clamped);
    set({ radarNavWidthPx: clamped });
  },
  setUiZoomFactor: (factor) => {
    const clamped = clampUiZoom(factor);
    writeStoredUiZoom(clamped);
    set({ uiZoomFactor: clamped });
  },
  setTerminalFontSize: (size) => {
    const clamped = clampTerminalFontSize(size);
    writeStoredTerminalFontSize(clamped);
    set({ terminalFontSize: clamped });
  },
  setRadarQuietStandby: (radarQuietStandby) => {
    writeStoredRadarQuietStandby(radarQuietStandby);
    set({ radarQuietStandby });
  },
  toggleRadarQuietStandby: () =>
    set((s) => {
      const next = !s.radarQuietStandby;
      writeStoredRadarQuietStandby(next);
      return { radarQuietStandby: next };
    }),
  completeStartupRouting: (tab = "inbox") =>
    set((s) => {
      if (s.startupReady && s.viewMode !== "zen") {
        return { startupReady: true };
      }
      if (tab === "dispatch") {
        return {
          startupReady: true,
          viewMode: "zen",
          zenModeTab: "dispatch",
          zenReviewSettingsOpen: false,
          zenDispatchStep: "browse_worker",
          zenDispatchProjectId: null,
          zenHiredSolo: null,
          attachedAddress: null,
          terminalDrawerOpen: false,
        };
      }
      return {
        startupReady: true,
        viewMode: "zen",
        zenModeTab: "inbox",
        zenReviewSettingsOpen: false,
        zenDispatchStep: "pick_project",
        zenDispatchProjectId: null,
        zenHiredSolo: null,
      };
    }),
  toggleViewMode: () => {
    const wasDocSplit = get().docTerminalSplitMode;
    set((s) => {
      const next: ViewMode =
        s.viewMode === "radar"
          ? "queue"
          : s.viewMode === "queue"
          ? "zen"
          : "radar";
      const focusPatch = transitionBoardFocus(s, next);
      const exitSplitPatch = buildExitDocSplitPatch(s);
      if (next === "zen") {
        return {
          ...focusPatch,
          ...exitSplitPatch,
          viewMode: next,
          zenModeTab: "inbox",
          zenReviewSettingsOpen: false,
          zenDispatchStep: "pick_project",
          zenDispatchProjectId: null,
          zenHiredSolo: null,
          zenHiringState: null,
        };
      }
      return {
        ...focusPatch,
        ...exitSplitPatch,
        viewMode: next,
        zenReviewSettingsOpen: false,
      };
    });
    clearFlowWorkspaceAfterSplitExit(wasDocSplit);
  },
  setActiveGroup: (activeGroup) =>
    set((s) => (s.activeGroup === activeGroup ? s : { activeGroup })),
  setSelectedProjectId: (selectedProjectId) =>
    set((s) =>
      s.selectedProjectId === selectedProjectId ? s : { selectedProjectId }
    ),
  toggleSelectedProjectId: (id) =>
    set((s) => ({ selectedProjectId: s.selectedProjectId === id ? null : id })),
  clearFilters: () =>
    set((s) =>
      s.selectedProjectId === null && s.searchQuery === "" && s.activeGroup === "All"
        ? s
        : { selectedProjectId: null, searchQuery: "", activeGroup: "All" }
    ),
  setSearchQuery: (searchQuery) =>
    set((s) => (s.searchQuery === searchQuery ? s : { searchQuery })),
  setSelectedCardKey: (selectedCardKey) =>
    set((s) => (s.selectedCardKey === selectedCardKey ? s : { selectedCardKey })),
  setSelectedAddress: (selectedAddress) =>
    set((s) => (s.selectedAddress === selectedAddress ? s : { selectedAddress })),
  setHoveredAddress: (hoveredAddress) =>
    set((s) => (s.hoveredAddress === hoveredAddress ? s : { hoveredAddress })),
  setAttachedAddress: (attachedAddress) =>
    set((s) => {
      if (attachedAddress !== null && s.viewMode === "reviews") {
        return s.attachedAddress === null && !s.terminalDrawerOpen
          ? s
          : { attachedAddress: null, terminalDrawerOpen: false };
      }
      const nextOpen = attachedAddress !== null;
      const nextPinned = nextOpen ? false : s.radarGlancePinned;
      return s.attachedAddress === attachedAddress &&
        s.terminalDrawerOpen === nextOpen &&
        s.radarGlancePinned === nextPinned
        ? s
        : {
            attachedAddress,
            terminalDrawerOpen: nextOpen,
            radarGlancePinned: nextPinned,
          };
    }),
  selectCardAndAttach: (patch) =>
    set((s) => buildSelectCardAndAttachPatch(s, patch) ?? s),
  setTerminalDrawerOpen: (terminalDrawerOpen) =>
    set((s) => {
      if (terminalDrawerOpen && s.viewMode === "reviews") {
        return {
          terminalDrawerOpen: false,
          attachedAddress: null,
        };
      }
      return {
        terminalDrawerOpen,
        attachedAddress: terminalDrawerOpen ? s.attachedAddress : null,
        radarGlancePinned: terminalDrawerOpen ? false : s.radarGlancePinned,
      };
    }),
  detachToEmptyDrawer: () =>
    set((s) => {
      if (s.viewMode === "reviews") {
        return {
          attachedAddress: null,
          terminalDrawerOpen: false,
        };
      }
      return {
        attachedAddress: null,
        terminalDrawerOpen: true,
        radarGlancePinned: false,
      };
    }),
  closeTerminalDrawer: (opts) =>
    set((s) => ({
      attachedAddress: null,
      terminalDrawerOpen: false,
      radarGlancePinned: Boolean(opts?.pinRadarGlance) && s.viewMode === "radar",
    })),
  setTerminalWidthPx: (terminalWidthPx) =>
    set((s) => (s.terminalWidthPx === terminalWidthPx ? s : { terminalWidthPx })),
  requestTerminalFocus: () =>
    set((s) => ({
      terminalFocusNonce: s.terminalFocusNonce + 1,
      focusedTerminalSlot: "primary",
    })),
  requestSplitFocus: () =>
    set((s) => ({
      splitFocusNonce: s.splitFocusNonce + 1,
      focusedTerminalSlot: "split",
    })),
  setFocusedTerminalSlot: (focusedTerminalSlot) =>
    set((s) =>
      s.focusedTerminalSlot === focusedTerminalSlot ? s : { focusedTerminalSlot }
    ),
  setSplitPaneRatio: (ratio) => {
    const clamped = clampSplitPaneRatio(ratio);
    writeStoredSplitRatioDebounced(clamped);
    set({ splitPaneRatio: clamped });
  },
  setSplitHorizontalRatio: (ratio) => {
    const clamped = clampSplitHorizontalRatio(ratio);
    writeStoredSplitHorizontalRatioDebounced(clamped);
    set({ splitHorizontalRatio: clamped });
  },
  setTabSplit: (primaryAddress, entry) =>
    set((s) => {
      const next = { ...s.tabSplitsByPrimary, [primaryAddress]: entry };
      writeStoredTabSplits(next);
      return { tabSplitsByPrimary: next };
    }),
  clearTabSplit: (primaryAddress) =>
    set((s) => {
      if (!(primaryAddress in s.tabSplitsByPrimary)) return s;
      const next = { ...s.tabSplitsByPrimary };
      delete next[primaryAddress];
      writeStoredTabSplits(next);
      return { tabSplitsByPrimary: next };
    }),
  recordTerminalSubmit: (address) =>
    set({ lastTerminalSubmit: { address, atMs: Date.now() } }),
  requestZenSkip: () =>
    set((s) => ({ zenSkipNonce: s.zenSkipNonce + 1 })),
  requestZenPrev: () =>
    set((s) => ({ zenPrevNonce: s.zenPrevNonce + 1 })),
  requestZenApprove: () =>
    set((s) => ({ zenApproveNonce: s.zenApproveNonce + 1 })),
  setZenModeTab: (zenModeTab) => {
    const wasDocSplit = get().docTerminalSplitMode;
    set((s) => ({
      ...buildExitDocSplitPatch(s),
      zenModeTab,
      zenReviewSettingsOpen: false,
      zenDispatchStep:
        zenModeTab === "dispatch" ? "browse_worker" : "pick_project",
    }));
    clearFlowWorkspaceAfterSplitExit(wasDocSplit);
  },
  setZenReviewSettingsOpen: (zenReviewSettingsOpen) =>
    set({ zenReviewSettingsOpen }),
  openZenDispatch: (projectId = null) => {
    const wasDocSplit = get().docTerminalSplitMode;
    set((s) => ({
      ...transitionBoardFocus(s, "zen"),
      ...buildExitDocSplitPatch(s),
      viewMode: "zen",
      zenModeTab: "dispatch",
      zenReviewSettingsOpen: false,
      zenDispatchProjectId: projectId,
      zenDispatchStep: "browse_worker",
      zenHiredSolo: null,
    }));
    clearFlowWorkspaceAfterSplitExit(wasDocSplit);
  },
  openZenReviews: () => {
    const wasDocSplit = get().docTerminalSplitMode;
    set((s) => ({
      ...transitionBoardFocus(s, "reviews"),
      ...buildExitDocSplitPatch(s),
      viewMode: "reviews",
      zenReviewSettingsOpen: false,
      zenHiredSolo: null,
      zenHiringState: null,
      attachedAddress: null,
      terminalDrawerOpen: false,
    }));
    clearFlowWorkspaceAfterSplitExit(wasDocSplit);
  },
  openZenReviewSettings: () => {
    const wasDocSplit = get().docTerminalSplitMode;
    set((s) => ({
      ...transitionBoardFocus(s, "reviews"),
      ...buildExitDocSplitPatch(s),
      viewMode: "reviews",
      zenReviewSettingsOpen: true,
      settingsOpen: false,
      zenHiredSolo: null,
      zenHiringState: null,
      attachedAddress: null,
      terminalDrawerOpen: false,
    }));
    clearFlowWorkspaceAfterSplitExit(wasDocSplit);
  },
  setZenDispatchStep: (zenDispatchStep) =>
    set((s) => ({
      zenDispatchStep,
      zenHiredSolo: zenDispatchStep === "browse_worker" ? s.zenHiredSolo : null,
    })),
  setZenDispatchProjectId: (zenDispatchProjectId) =>
    set({ zenDispatchProjectId }),
  returnToZenInbox: () => {
    const wasDocSplit = get().docTerminalSplitMode;
    set((s) => ({
      ...transitionBoardFocus(s, "zen"),
      ...buildExitDocSplitPatch(s),
      viewMode: "zen",
      zenModeTab: "inbox",
      zenReviewSettingsOpen: false,
      zenDispatchStep: "pick_project",
      zenDispatchProjectId: null,
      zenHiredSolo: null,
      zenHiringState: null,
    }));
    clearFlowWorkspaceAfterSplitExit(wasDocSplit);
  },
  recordZenAcked: (cardKey, nowMs = Date.now()) =>
    set((s) => ({
      zenRecentAckedAt: capRecordEntries(
        { ...s.zenRecentAckedAt, [cardKey]: nowMs },
        200
      ),
    })),
  landZenHiredWorker: (target) =>
    set((s) => ({
      ...transitionBoardFocus(s, "zen"),
      viewMode: "zen",
      zenModeTab: "dispatch",
      zenReviewSettingsOpen: false,
      zenHiringState: null,
      zenDispatchProjectId: target.projectId,
      zenDispatchStep: "browse_worker",
      zenHiredSolo: { ...target, confirmed: false },
      attachedAddress: null,
      terminalDrawerOpen: false,
    })),
  confirmZenHiredSolo: () =>
    set((s) => ({
      zenHiredSolo: s.zenHiredSolo
        ? { ...s.zenHiredSolo, confirmed: true }
        : null,
    })),
  clearZenHiredSolo: () => set({ zenHiredSolo: null }),
  setZenHiringState: (zenHiringState) => set({ zenHiringState }),
  dismissZenCardStamp: (cardKey, stamp) =>
    set((s) => ({
      zenDismissedStamps: capRecordEntries(
        { ...s.zenDismissedStamps, [cardKey]: stamp },
        200
      ),
    })),
  rememberCardSession: (cardKey, addr) =>
    set((s) => {
      if (s.lastSessionByCardKey[cardKey] === addr) return s;
      return {
        lastSessionByCardKey: capRecordEntries(
          { ...s.lastSessionByCardKey, [cardKey]: addr },
          200
        ),
      };
    }),
  toggleProjectCollapsed: (projectId) =>
    set((s) => ({
      collapsedProjects: capRecordEntries(
        {
          ...s.collapsedProjects,
          [projectId]: !s.collapsedProjects[projectId],
        },
        100
      ),
    })),
  toggleIdleCollapsed: () => set((s) => ({ idleCollapsed: !s.idleCollapsed })),
  setCommandPaletteOpen: (commandPaletteOpen) =>
    set((s) =>
      s.commandPaletteOpen === commandPaletteOpen ? s : { commandPaletteOpen }
    ),
  setQuickFileOpen: (quickFileOpen) =>
    set((s) => ({
      quickFileOpen,
      workspaceSearchOpen: quickFileOpen ? false : s.workspaceSearchOpen,
    })),
  setWorkspaceSearchOpen: (workspaceSearchOpen) =>
    set((s) => ({
      workspaceSearchOpen,
      quickFileOpen: workspaceSearchOpen ? false : s.quickFileOpen,
    })),
  setMarkdownViewerTarget: (markdownViewerTarget) =>
    set(() =>
      markdownViewerTarget
        ? {
            markdownViewerTarget,
            codeViewerTarget: null,
            codeViewerDocked: false,
            lastDocTarget: { kind: "markdown", target: markdownViewerTarget },
          }
        : { markdownViewerTarget: null }
    ),
  setCodeViewerTarget: (codeViewerTarget) =>
    set((s) =>
      codeViewerTarget
        ? {
            codeViewerTarget,
            markdownViewerTarget: null,
            codeViewerDocked: s.codeViewerDocked,
            lastDocTarget: { kind: "code", target: codeViewerTarget },
          }
        : {
            codeViewerTarget: null,
            codeViewerDocked: false,
          }
    ),
  setCardGrabState: (cardGrabState) => set({ cardGrabState }),
  setProjectModalProject: (projectModalProject) => set({ projectModalProject }),
  setCreateWorktreeProjectId: (createWorktreeProjectId) =>
    set({ createWorktreeProjectId }),
  setEditWorktreeTarget: (editWorktreeTarget) => set({ editWorktreeTarget }),
  setContextMenu: (contextMenu) => set({ contextMenu }),
  setDiffTarget: (diffTarget) => set({ diffTarget }),
  setTeardownTarget: (teardownTarget) => set({ teardownTarget }),
  setLaunchTarget: (launchTarget) => set({ launchTarget }),
  setSettingsOpen: (settingsOpen) =>
    set((s) => ({
      settingsOpen,
      settingsTab: settingsOpen ? s.settingsTab : "appearance",
      settingsScrollTarget: settingsOpen ? s.settingsScrollTarget : null,
    })),
  openSettingsAt: (settingsTab, scrollTarget = null) =>
    set({
      settingsOpen: true,
      settingsTab,
      settingsScrollTarget: scrollTarget,
    }),
  clearSettingsScrollTarget: () => set({ settingsScrollTarget: null }),
  setPendingPrReviewPrompt: (pendingPrReviewPrompt) =>
    set({ pendingPrReviewPrompt }),
  setReviewPickerTarget: (reviewPickerTarget) => set({ reviewPickerTarget }),
  setManualReviewModalOpen: (manualReviewModalOpen) =>
    set({ manualReviewModalOpen }),
  openStandaloneShellModal: (mode = "pick") =>
    set({ standaloneShellModalMode: mode }),
  closeStandaloneShellModal: () => set({ standaloneShellModalMode: null }),
  dismissAuthoredReview: (requestIds) =>
    set((s) => {
      const next = mergeDismissedAuthoredIds(s.dismissedAuthoredReviewIds, requestIds);
      if (!next) return s;
      writeDismissedAuthoredIds(next);
      return { dismissedAuthoredReviewIds: next };
    }),
  undismissAuthoredReviewByPr: (repoUrl, prNumber) =>
    set((s) => {
      const next = removeDismissedAuthoredByPr(s.dismissedAuthoredReviewIds, repoUrl, prNumber);
      if (!next) return s;
      writeDismissedAuthoredIds(next);
      return { dismissedAuthoredReviewIds: next };
    }),
  clearDismissedAuthoredReviews: () =>
    set((s) => {
      if (Object.keys(s.dismissedAuthoredReviewIds).length === 0) return s;
      writeDismissedAuthoredIds({});
      return { dismissedAuthoredReviewIds: {} };
    }),
  enqueueReviewCommentAlerts: (alerts) =>
    set((s) => {
      const next = mergeReviewCommentAlerts(s.reviewCommentAlerts, alerts);
      return next ? { reviewCommentAlerts: next } : s;
    }),
  dismissReviewCommentAlert: (id) =>
    set((s) => {
      if (s.reviewCommentAlerts.length === 0) return s;
      const next = id
        ? s.reviewCommentAlerts.filter((a) => a.id !== id)
        : s.reviewCommentAlerts.slice(1);
      return { reviewCommentAlerts: next };
    }),
  clearReviewCommentAlerts: () => set({ reviewCommentAlerts: [] }),
  setAppVersion: (appVersion) => set({ appVersion }),
  setUpdateInfo: (updateInfo) => set({ updateInfo }),
  setUpdateModalOpen: (updateModalOpen) =>
    set((s) => {
      if (!updateModalOpen && s.updateModalBusy) {
        return s;
      }
      return {
        updateModalOpen,
        updateModalBusy: updateModalOpen ? s.updateModalBusy : false,
      };
    }),
  setUpdateModalBusy: (updateModalBusy) => set({ updateModalBusy }),
  openUpdateModal: (updateInfo) => set({ updateInfo, updateModalOpen: true }),
  showToast: (message, kind = "info", durationMs = 3500, action) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toast: action ? { message, kind, action } : { message, kind } });
    toastTimer = setTimeout(() => set({ toast: null }), durationMs);
  },
  clearToast: () => {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    set({ toast: null });
  },
  setMainInBackground: (mainInBackground) =>
    set((s) => (s.mainInBackground === mainInBackground ? s : { mainInBackground })),
  setCompanionMode: (companionMode) =>
    set((s) => (s.companionMode === companionMode ? s : { companionMode })),
  setAlwaysOnTop: (alwaysOnTop) =>
    set((s) => {
      if (s.alwaysOnTop === alwaysOnTop) return s;
      writeSavedAlwaysOnTop(alwaysOnTop, s.companionMode);
      return { alwaysOnTop };
    }),
  perfHudOpen: false,
  setPerfHudOpen: (perfHudOpen) =>
    set((s) => (s.perfHudOpen === perfHudOpen ? s : { perfHudOpen })),
  togglePerfHud: () => set((s) => ({ perfHudOpen: !s.perfHudOpen })),
  openQuickOpen: (mode = "files") =>
    set({ quickOpenInitialMode: mode, quickFileOpen: true, workspaceSearchOpen: false }),
  setShortcutGuideOpen: (shortcutGuideOpen) =>
    set((s) =>
      s.shortcutGuideOpen === shortcutGuideOpen ? s : { shortcutGuideOpen }
    ),
  openShortcutGuide: (tab = "code") => set({ shortcutGuideTab: tab, shortcutGuideOpen: true }),
  setCodeViewerDocked: (codeViewerDocked) =>
    set((s) =>
      s.codeViewerDocked === codeViewerDocked ? s : { codeViewerDocked }
    ),
  toggleCodeViewerDocked: () => set((s) => ({ codeViewerDocked: !s.codeViewerDocked })),
  setDocTerminalSplitMode: (docTerminalSplitMode) =>
    set((s) => ({
      docTerminalSplitMode,
      codeViewerDocked: docTerminalSplitMode ? false : s.codeViewerDocked,
    })),
  pruneTabSplits: (removedAddresses) =>
    set((s) => {
      const next = pruneTabSplitsMap(s.tabSplitsByPrimary, removedAddresses);
      if (!next) return s;
      writeStoredTabSplits(next);
      return { tabSplitsByPrimary: next };
    }),
  clearAllTabSplits: () => {
    writeStoredTabSplits({});
    set({ tabSplitsByPrimary: {} });
  },
  radarBulkSelectMode: false,
  radarSelectedWorktreeKeys: {},
  batchTeardownTargets: null,
  toggleRadarBulkSelectMode: () =>
    set((s) => ({
      radarBulkSelectMode: !s.radarBulkSelectMode,
      radarSelectedWorktreeKeys: s.radarBulkSelectMode ? {} : s.radarSelectedWorktreeKeys,
    })),
  toggleRadarBulkWorktree: (cardKey) =>
    set((s) => {
      const next = { ...s.radarSelectedWorktreeKeys };
      if (next[cardKey]) {
        delete next[cardKey];
      } else {
        next[cardKey] = true;
      }
      return { radarSelectedWorktreeKeys: next };
    }),
  setRadarBulkWorktrees: (cardKeys) =>
    set(() => {
      const next: Record<string, true> = {};
      for (const k of cardKeys) {
        if (k) next[k] = true;
      }
      return { radarSelectedWorktreeKeys: next };
    }),
  clearRadarBulkSelection: () =>
    set({ radarBulkSelectMode: false, radarSelectedWorktreeKeys: {} }),
  openBatchTeardownModal: (targets) =>
    set({ batchTeardownTargets: targets.length > 0 ? targets : null }),
  closeBatchTeardownModal: () => set({ batchTeardownTargets: null }),
  autoReviewTimeoutAlerts: [],
  pushAutoReviewTimeoutAlert: (alert) =>
    set((s) => {
      if (s.autoReviewTimeoutAlerts.some((a) => a.id === alert.id)) return s;
      return {
        autoReviewTimeoutAlerts: [...s.autoReviewTimeoutAlerts, alert].slice(-20),
      };
    }),
  dismissAutoReviewTimeoutAlert: (id) =>
    set((s) => {
      if (s.autoReviewTimeoutAlerts.length === 0) return s;
      const next = id
        ? s.autoReviewTimeoutAlerts.filter((a) => a.id !== id)
        : s.autoReviewTimeoutAlerts.slice(1);
      return { autoReviewTimeoutAlerts: next };
    }),
  clearAutoReviewTimeoutAlerts: () => set({ autoReviewTimeoutAlerts: [] }),
  autoApproveEnabled: false,
  autoApproveCount: 0,
  autoApproveRevision: 0,
  codexDaybreakAutoContinue: false,
  autoApproveScope: "auto_review_only",
  setAutoApproveStatus: (status) =>
    set((s) => {
      if (
        typeof status.revision === "number" &&
        status.revision < s.autoApproveRevision
      ) {
        return s;
      }
      return {
        autoApproveEnabled: Boolean(status.enabled),
        autoApproveCount: status.approved_count ?? 0,
        autoApproveRevision:
          typeof status.revision === "number"
            ? status.revision
            : s.autoApproveRevision,
        codexDaybreakAutoContinue:
          typeof status.codex_daybreak_auto_continue === "boolean"
            ? status.codex_daybreak_auto_continue
            : s.codexDaybreakAutoContinue,
        autoApproveScope:
          status.scope === "all" || status.scope === "auto_review_only"
            ? status.scope
            : s.autoApproveScope,
      };
    }),
  pendingAutoRerequests: {},
  upsertPendingAutoRerequest: (item) =>
    set((s) => ({ pendingAutoRerequests: upsertPendingAutoRerequestsMap(s.pendingAutoRerequests, [item]) })),
  upsertPendingAutoRerequests: (items) =>
    set((s) => ({ pendingAutoRerequests: upsertPendingAutoRerequestsMap(s.pendingAutoRerequests, items) })),
  updatePendingAutoRerequest: (id, patch) =>
    set((s) => {
      const next = updatePendingAutoRerequestsMap(s.pendingAutoRerequests, [id], patch);
      return next === s.pendingAutoRerequests ? s : { pendingAutoRerequests: next };
    }),
  updatePendingAutoRerequests: (ids, patch) =>
    set((s) => {
      const next = updatePendingAutoRerequestsMap(s.pendingAutoRerequests, ids, patch);
      return next === s.pendingAutoRerequests ? s : { pendingAutoRerequests: next };
    }),
  removePendingAutoRerequest: (id) =>
    set((s) => {
      const next = removePendingAutoRerequestsMap(s.pendingAutoRerequests, [id]);
      return next === s.pendingAutoRerequests ? s : { pendingAutoRerequests: next };
    }),
  removePendingAutoRerequests: (ids) =>
    set((s) => {
      const next = removePendingAutoRerequestsMap(s.pendingAutoRerequests, ids);
      return next === s.pendingAutoRerequests ? s : { pendingAutoRerequests: next };
    }),
  exitingWorktreePaths: {},
  markWorktreesExiting: (normPaths) =>
    set((s) => {
      const next = markExitingPathsMap(s.exitingWorktreePaths, normPaths);
      return next ? { exitingWorktreePaths: next } : s;
    }),
  clearWorktreesExiting: (normPaths) =>
    set((s) => {
      const next = clearExitingPathsMap(s.exitingWorktreePaths, normPaths);
      return next ? { exitingWorktreePaths: next } : s;
    }),
  recentlyAddedWorktrees: {},
  markWorktreesRecentlyAdded: (normPaths, durationMs = 5000) => {
    if (normPaths.length === 0) return;
    const expireAt = Date.now() + durationMs;
    set((s) => ({
      recentlyAddedWorktrees: markRecentlyAddedMap(
        s.recentlyAddedWorktrees,
        normPaths,
        expireAt
      ),
    }));
    scheduleRecentWorktreePrune();
  },
}));

let recentWorktreePruneTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleRecentWorktreePrune(): void {
  if (recentWorktreePruneTimer !== null) {
    clearTimeout(recentWorktreePruneTimer);
    recentWorktreePruneTimer = null;
  }
  const map = useUiStore.getState().recentlyAddedWorktrees;
  const values = Object.values(map);
  if (values.length === 0) return;
  const earliest = Math.min(...values);
  const delay = Math.max(40, earliest - Date.now() + 20);
  recentWorktreePruneTimer = setTimeout(() => {
    recentWorktreePruneTimer = null;
    const now = Date.now();
    useUiStore.setState((s) => {
      const next = pruneExpiredRecentMap(s.recentlyAddedWorktrees, now);
      return next ? { recentlyAddedWorktrees: next } : s;
    });
    scheduleRecentWorktreePrune();
  }, delay);
}
