import { create } from "zustand";
import {
  clampRadarNavWidthPx,
  clampSplitPaneRatio,
  readStoredRadarNavWidth,
  readStoredRadarQuietStandby,
  readStoredSplitRatio,
  readStoredTabSplits,
  writeStoredRadarNavWidthDebounced,
  writeStoredRadarQuietStandby,
  writeStoredSplitRatioDebounced,
  writeStoredTabSplits,
} from "../utils/terminalSplit";
import type { UiStoreState, ViewMode } from "./uiStoreTypes";

export type {
  CardGrabState,
  CodeViewerTarget,
  DiffModalTarget,
  EditWorktreeTarget,
  LaunchModalTarget,
  MarkdownViewerTarget,
  ReviewPickerTarget,
  TeardownModalTarget,
  UiStoreState,
  ViewMode,
  WorktreeContextMenuTarget,
  ZenDispatchStep,
  ZenHiredSoloState,
  ZenHiringState,
  ZenModeTab,
} from "./uiStoreTypes";

const DISMISSED_AUTHORED_KEY = "jjdr.dismissed_authored_reviews.v1";

function readDismissedAuthoredIds(): Record<string, true> {
  try {
    const raw = window.localStorage.getItem(DISMISSED_AUTHORED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return {};
    const out: Record<string, true> = {};
    for (const id of parsed.slice(-200)) {
      if (typeof id === "string" && id) out[id] = true;
    }
    return out;
  } catch {
    return {};
  }
}

function writeDismissedAuthoredIds(map: Record<string, true>): void {
  try {
    const keys = Object.keys(map).slice(-200);
    window.localStorage.setItem(DISMISSED_AUTHORED_KEY, JSON.stringify(keys));
  } catch {
    // ignore storage failures
  }
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useUiStore = create<UiStoreState>((set) => ({
  startupReady: false,
  viewMode: "zen",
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
  terminalWidthPx: null,
  terminalFocusNonce: 0,
  splitFocusNonce: 0,
  focusedTerminalSlot: "primary",
  splitPaneRatio: readStoredSplitRatio(),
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
  sidebarOpen: true,
  collapsedProjects: {},
  idleCollapsed: false,
  commandPaletteOpen: false,
  quickFileOpen: false,
  workspaceSearchOpen: false,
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
  pendingPrReviewPrompt: null,
  reviewPickerTarget: null,
  manualReviewModalOpen: false,
  dismissedAuthoredReviewIds: readDismissedAuthoredIds(),
  updateInfo: null,
  updateModalOpen: false,
  updateModalBusy: false,
  toast: null,

  setViewMode: (viewMode) =>
    set((s) => {
      if (viewMode === "zen" && s.viewMode !== "zen") {
        return {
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
      return {
        viewMode,
        startupReady: true,
        zenReviewSettingsOpen: viewMode === "zen" ? s.zenReviewSettingsOpen : false,
      };
    }),
  setRadarNavWidthPx: (radarNavWidthPx) => {
    const clamped = clampRadarNavWidthPx(radarNavWidthPx);
    writeStoredRadarNavWidthDebounced(clamped);
    set({ radarNavWidthPx: clamped });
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
          zenDispatchStep: "pick_project",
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
  toggleViewMode: () =>
    set((s) => {
      const next: ViewMode =
        s.viewMode === "radar"
          ? "queue"
          : s.viewMode === "queue"
          ? "zen"
          : "radar";
      if (next === "zen") {
        return {
          viewMode: next,
          zenModeTab: "inbox",
          zenReviewSettingsOpen: false,
          zenDispatchStep: "pick_project",
          zenDispatchProjectId: null,
          zenHiredSolo: null,
          zenHiringState: null,
        };
      }
      return { viewMode: next, zenReviewSettingsOpen: false };
    }),
  setActiveGroup: (activeGroup) => set({ activeGroup }),
  setSelectedProjectId: (selectedProjectId) => set({ selectedProjectId }),
  toggleSelectedProjectId: (id) =>
    set((s) => ({ selectedProjectId: s.selectedProjectId === id ? null : id })),
  clearFilters: () =>
    set({ selectedProjectId: null, searchQuery: "", activeGroup: "All" }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setSelectedCardKey: (selectedCardKey) => set({ selectedCardKey }),
  setSelectedAddress: (selectedAddress) => set({ selectedAddress }),
  setHoveredAddress: (hoveredAddress) => set({ hoveredAddress }),
  setAttachedAddress: (attachedAddress) =>
    set({
      attachedAddress,
      terminalDrawerOpen: attachedAddress !== null,
    }),
  setTerminalDrawerOpen: (terminalDrawerOpen) =>
    set((s) => ({
      terminalDrawerOpen,
      attachedAddress: terminalDrawerOpen ? s.attachedAddress : null,
    })),
  detachToEmptyDrawer: () =>
    set({
      attachedAddress: null,
      terminalDrawerOpen: true,
    }),
  closeTerminalDrawer: () =>
    set({
      attachedAddress: null,
      terminalDrawerOpen: false,
    }),
  setTerminalWidthPx: (terminalWidthPx) => set({ terminalWidthPx }),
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
  setFocusedTerminalSlot: (focusedTerminalSlot) => set({ focusedTerminalSlot }),
  setSplitPaneRatio: (ratio) => {
    const clamped = clampSplitPaneRatio(ratio);
    writeStoredSplitRatioDebounced(clamped);
    set({ splitPaneRatio: clamped });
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
  setZenModeTab: (zenModeTab) =>
    set((s) => ({
      zenModeTab,
      zenReviewSettingsOpen:
        zenModeTab === "reviews" ? s.zenReviewSettingsOpen : false,
      zenDispatchStep:
        zenModeTab === "dispatch" ? s.zenDispatchStep : "pick_project",
    })),
  setZenReviewSettingsOpen: (zenReviewSettingsOpen) =>
    set({ zenReviewSettingsOpen }),
  openZenDispatch: (projectId = null) =>
    set({
      viewMode: "zen",
      zenModeTab: "dispatch",
      zenReviewSettingsOpen: false,
      zenDispatchProjectId: projectId,
      zenDispatchStep: projectId ? "pick_action" : "pick_project",
      zenHiredSolo: null,
      attachedAddress: null,
      terminalDrawerOpen: false,
    }),
  openZenReviews: () =>
    set({
      viewMode: "zen",
      zenModeTab: "reviews",
      zenReviewSettingsOpen: false,
      zenHiredSolo: null,
      zenHiringState: null,
    }),
  openZenReviewSettings: () =>
    set({
      viewMode: "zen",
      zenModeTab: "reviews",
      zenReviewSettingsOpen: true,
      settingsOpen: false,
      zenHiredSolo: null,
      zenHiringState: null,
    }),
  setZenDispatchStep: (zenDispatchStep) =>
    set((s) => ({
      zenDispatchStep,
      zenHiredSolo: zenDispatchStep === "browse_worker" ? s.zenHiredSolo : null,
    })),
  setZenDispatchProjectId: (zenDispatchProjectId) =>
    set({ zenDispatchProjectId }),
  returnToZenInbox: () =>
    set({
      zenModeTab: "inbox",
      zenReviewSettingsOpen: false,
      zenDispatchStep: "pick_project",
      zenDispatchProjectId: null,
      zenHiredSolo: null,
      zenHiringState: null,
    }),
  recordZenAcked: (cardKey, nowMs = Date.now()) =>
    set((s) => ({
      zenRecentAckedAt: { ...s.zenRecentAckedAt, [cardKey]: nowMs },
    })),
  landZenHiredWorker: (target) =>
    set({
      viewMode: "zen",
      zenModeTab: "dispatch",
      zenReviewSettingsOpen: false,
      zenHiringState: null,
      zenDispatchProjectId: target.projectId,
      zenDispatchStep: "browse_worker",
      zenHiredSolo: { ...target, confirmed: false },
      attachedAddress: null,
      terminalDrawerOpen: false,
    }),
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
      zenDismissedStamps: { ...s.zenDismissedStamps, [cardKey]: stamp },
    })),
  rememberCardSession: (cardKey, addr) =>
    set((s) => ({
      lastSessionByCardKey: { ...s.lastSessionByCardKey, [cardKey]: addr },
    })),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  toggleProjectCollapsed: (projectId) =>
    set((s) => ({
      collapsedProjects: {
        ...s.collapsedProjects,
        [projectId]: !s.collapsedProjects[projectId],
      },
    })),
  toggleIdleCollapsed: () => set((s) => ({ idleCollapsed: !s.idleCollapsed })),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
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
    set({ markdownViewerTarget }),
  setCodeViewerTarget: (codeViewerTarget) => set({ codeViewerTarget }),
  setCardGrabState: (cardGrabState) => set({ cardGrabState }),
  setProjectModalProject: (projectModalProject) => set({ projectModalProject }),
  setCreateWorktreeProjectId: (createWorktreeProjectId) =>
    set({ createWorktreeProjectId }),
  setEditWorktreeTarget: (editWorktreeTarget) => set({ editWorktreeTarget }),
  setContextMenu: (contextMenu) => set({ contextMenu }),
  setDiffTarget: (diffTarget) => set({ diffTarget }),
  setTeardownTarget: (teardownTarget) => set({ teardownTarget }),
  setLaunchTarget: (launchTarget) => set({ launchTarget }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setPendingPrReviewPrompt: (pendingPrReviewPrompt) =>
    set({ pendingPrReviewPrompt }),
  setReviewPickerTarget: (reviewPickerTarget) => set({ reviewPickerTarget }),
  setManualReviewModalOpen: (manualReviewModalOpen) =>
    set({ manualReviewModalOpen }),
  dismissAuthoredReview: (requestIds) =>
    set((s) => {
      const incoming = (Array.isArray(requestIds) ? requestIds : [requestIds]).filter(
        (id) => Boolean(id) && !s.dismissedAuthoredReviewIds[id]
      );
      if (incoming.length === 0) return s;
      const merged = [...Object.keys(s.dismissedAuthoredReviewIds), ...incoming].slice(
        -200
      );
      const next: Record<string, true> = {};
      for (const k of merged) next[k] = true;
      writeDismissedAuthoredIds(next);
      return { dismissedAuthoredReviewIds: next };
    }),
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
  showToast: (message, kind = "info", durationMs = 3500) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toast: { message, kind } });
    toastTimer = setTimeout(() => set({ toast: null }), durationMs);
  },
  clearToast: () => set({ toast: null }),
}));
