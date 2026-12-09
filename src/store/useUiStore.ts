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
import type { BoardFocusSnapshot, UiStoreState, ViewMode } from "./uiStoreTypes";

export type {
  BoardFocusSnapshot,
  CardGrabState,
  CodeViewerTarget,
  DiffModalTarget,
  EditWorktreeTarget,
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

const DISMISSED_AUTHORED_KEY = "jjdr.dismissed_authored_reviews.v1";

function capRecordEntries<T>(
  map: Record<string, T>,
  maxEntries: number
): Record<string, T> {
  const keys = Object.keys(map);
  if (keys.length <= maxEntries) return map;
  const keepKeys = keys.slice(-maxEntries);
  const out: Record<string, T> = {};
  for (const k of keepKeys) {
    out[k] = map[k];
  }
  return out;
}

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

function pickBoardFocus(s: UiStoreState): BoardFocusSnapshot {
  return {
    selectedCardKey: s.selectedCardKey,
    selectedAddress: s.selectedAddress,
    attachedAddress: s.attachedAddress,
    terminalDrawerOpen: s.terminalDrawerOpen,
  };
}

function isBoardView(mode: ViewMode): boolean {
  return mode === "radar" || mode === "queue";
}

/** Snapshot radar/queue focus & drawer state when leaving board views, and restore it when returning. */
function transitionBoardFocus(
  s: UiStoreState,
  nextViewMode: ViewMode
): Partial<UiStoreState> {
  if (!isBoardView(nextViewMode) && isBoardView(s.viewMode)) {
    return { savedBoardFocus: pickBoardFocus(s) };
  }
  if (isBoardView(nextViewMode) && !isBoardView(s.viewMode) && s.savedBoardFocus) {
    return {
      ...s.savedBoardFocus,
      savedBoardFocus: null,
    };
  }
  return {};
}

export const useUiStore = create<UiStoreState>((set) => ({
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
  updateInfo: null,
  updateModalOpen: false,
  updateModalBusy: false,
  toast: null,

  setViewMode: (viewMode) =>
    set((s) => {
      const focusPatch = transitionBoardFocus(s, viewMode);
      if (viewMode === "zen" && s.viewMode !== "zen") {
        return {
          ...focusPatch,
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
        viewMode,
        startupReady: true,
        zenReviewSettingsOpen: false,
      };
    }),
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
      const focusPatch = transitionBoardFocus(s, next);
      if (next === "zen") {
        return {
          ...focusPatch,
          viewMode: next,
          zenModeTab: "inbox",
          zenReviewSettingsOpen: false,
          zenDispatchStep: "pick_project",
          zenDispatchProjectId: null,
          zenHiredSolo: null,
          zenHiringState: null,
        };
      }
      return { ...focusPatch, viewMode: next, zenReviewSettingsOpen: false };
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
    set((s) => {
      if (attachedAddress !== null && s.viewMode === "reviews") {
        return {
          attachedAddress: null,
          terminalDrawerOpen: false,
        };
      }
      return {
        attachedAddress,
        terminalDrawerOpen: attachedAddress !== null,
      };
    }),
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
      };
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
  setZenModeTab: (zenModeTab) =>
    set((s) => ({
      zenModeTab,
      zenReviewSettingsOpen: false,
      zenDispatchStep:
        zenModeTab === "dispatch" ? s.zenDispatchStep : "pick_project",
    })),
  setZenReviewSettingsOpen: (zenReviewSettingsOpen) =>
    set({ zenReviewSettingsOpen }),
  openZenDispatch: (projectId = null) =>
    set((s) => ({
      ...transitionBoardFocus(s, "zen"),
      viewMode: "zen",
      zenModeTab: "dispatch",
      zenReviewSettingsOpen: false,
      zenDispatchProjectId: projectId,
      zenDispatchStep: projectId ? "pick_action" : "pick_project",
      zenHiredSolo: null,
      attachedAddress: null,
      terminalDrawerOpen: false,
    })),
  openZenReviews: () =>
    set((s) => ({
      ...transitionBoardFocus(s, "reviews"),
      viewMode: "reviews",
      zenReviewSettingsOpen: false,
      zenHiredSolo: null,
      zenHiringState: null,
      attachedAddress: null,
      terminalDrawerOpen: false,
    })),
  openZenReviewSettings: () =>
    set((s) => ({
      ...transitionBoardFocus(s, "reviews"),
      viewMode: "reviews",
      zenReviewSettingsOpen: true,
      settingsOpen: false,
      zenHiredSolo: null,
      zenHiringState: null,
      attachedAddress: null,
      terminalDrawerOpen: false,
    })),
  setZenDispatchStep: (zenDispatchStep) =>
    set((s) => ({
      zenDispatchStep,
      zenHiredSolo: zenDispatchStep === "browse_worker" ? s.zenHiredSolo : null,
    })),
  setZenDispatchProjectId: (zenDispatchProjectId) =>
    set({ zenDispatchProjectId }),
  returnToZenInbox: () =>
    set((s) => ({
      ...transitionBoardFocus(s, "zen"),
      viewMode: "zen",
      zenModeTab: "inbox",
      zenReviewSettingsOpen: false,
      zenDispatchStep: "pick_project",
      zenDispatchProjectId: null,
      zenHiredSolo: null,
      zenHiringState: null,
    })),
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
  setCodeViewerTarget: (codeViewerTarget) =>
    set((s) => ({
      codeViewerTarget,
      codeViewerDocked: codeViewerTarget ? s.codeViewerDocked : false,
    })),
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
  undismissAuthoredReviewByPr: (repoUrl, prNumber) =>
    set((s) => {
      const norm = repoUrl.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\.git$/, "");
      const prefix = `gh:${norm}#${prNumber}@`;
      const keys = Object.keys(s.dismissedAuthoredReviewIds);
      const remaining = keys.filter((k) => !k.toLowerCase().startsWith(prefix));
      if (remaining.length === keys.length) return s;
      const next: Record<string, true> = {};
      for (const k of remaining) next[k] = true;
      writeDismissedAuthoredIds(next);
      return { dismissedAuthoredReviewIds: next };
    }),
  enqueueReviewCommentAlerts: (alerts) =>
    set((s) => {
      if (alerts.length === 0) return s;
      const keyOf = (a: {
        repoUrl: string;
        prNumber: number;
        reviewerId: string;
      }) =>
        `${a.repoUrl.toLowerCase()}#${a.prNumber}:${a.reviewerId.toLowerCase()}`;

      let next = [...s.reviewCommentAlerts];
      let mutated = false;
      for (const incoming of alerts) {
        if (next.some((a) => a.id === incoming.id)) continue;
        const k = keyOf(incoming);
        const sameReviewerIdx = next.findIndex((a) => keyOf(a) === k);
        if (sameReviewerIdx >= 0) {
          const prev = next[sameReviewerIdx];
          if (
            incoming.updatedMs >= prev.updatedMs ||
            incoming.status !== prev.status
          ) {
            next[sameReviewerIdx] = incoming;
            mutated = true;
          }
        } else {
          next.push(incoming);
          mutated = true;
        }
      }
      if (!mutated) return s;
      return {
        reviewCommentAlerts: next.slice(-20),
      };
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
  setShortcutGuideOpen: (shortcutGuideOpen) => set({ shortcutGuideOpen }),
  openShortcutGuide: (tab = "code") => set({ shortcutGuideTab: tab, shortcutGuideOpen: true }),
  setCodeViewerDocked: (codeViewerDocked) => set({ codeViewerDocked }),
  toggleCodeViewerDocked: () => set((s) => ({ codeViewerDocked: !s.codeViewerDocked })),
  pruneTabSplits: (removedAddresses) =>
    set((s) => {
      if (removedAddresses.length === 0) return s;
      const removedSet = new Set(removedAddresses);
      let changed = false;
      const next: typeof s.tabSplitsByPrimary = {};
      for (const [primaryAddr, entry] of Object.entries(s.tabSplitsByPrimary)) {
        if (
          removedSet.has(primaryAddr) ||
          (entry.shellAddress && removedSet.has(entry.shellAddress))
        ) {
          changed = true;
          continue;
        }
        next[primaryAddr] = entry;
      }
      if (!changed) return s;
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
      if (normPaths.length === 0) return s;
      const next = { ...s.exitingWorktreePaths };
      for (const p of normPaths) next[p] = true;
      const keys = Object.keys(next);
      if (keys.length > 60) {
        for (const old of keys.slice(0, keys.length - 60)) delete next[old];
      }
      return { exitingWorktreePaths: next };
    }),
  clearWorktreesExiting: (normPaths) =>
    set((s) => {
      if (normPaths.length === 0) return s;
      let changed = false;
      const next = { ...s.exitingWorktreePaths };
      for (const p of normPaths) {
        if (p in next) {
          delete next[p];
          changed = true;
        }
      }
      return changed ? { exitingWorktreePaths: next } : s;
    }),
  recentlyAddedWorktrees: {},
  markWorktreesRecentlyAdded: (normPaths, durationMs = 5000) => {
    if (normPaths.length === 0) return;
    const expireAt = Date.now() + durationMs;
    set((s) => {
      const next = { ...s.recentlyAddedWorktrees };
      for (const p of normPaths) next[p] = expireAt;
      const entries = Object.entries(next);
      if (entries.length > 40) {
        entries.sort((a, b) => a[1] - b[1]);
        for (const [oldKey] of entries.slice(0, entries.length - 40)) {
          delete next[oldKey];
        }
      }
      return { recentlyAddedWorktrees: next };
    });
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
      let changed = false;
      const next: Record<string, number> = {};
      for (const [k, exp] of Object.entries(s.recentlyAddedWorktrees)) {
        if (exp > now) {
          next[k] = exp;
        } else {
          changed = true;
        }
      }
      return changed ? { recentlyAddedWorktrees: next } : s;
    });
    scheduleRecentWorktreePrune();
  }, delay);
}
