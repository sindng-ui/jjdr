import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import { usePrBadgePopoverStore } from "../store/prBadgePopoverStore";
import { handleDocSplitEscape } from "./docSplitWorkspace";
import { cancelKeyboardCardGrab, readBoardCardNodes } from "./shortcutActions";

/**
 * 19-tier prioritized `Escape` cascade (extracted from `useGlobalShortcuts.ts`
 * to keep both modules compact and under the 900-line ceiling).
 * Returns `true` if `Escape` was handled.
 */
export function handleGlobalEscapeKey(
  e: KeyboardEvent,
  target: HTMLElement | null,
  inInput: boolean,
  inXterm: boolean
): boolean {
  const ui = useUiStore.getState();

  if (ui.cardGrabState) {
    e.preventDefault();
    cancelKeyboardCardGrab();
    return true;
  }
  if (ui.shortcutGuideOpen) {
    ui.setShortcutGuideOpen(false);
    return true;
  }
  if (ui.contextMenu) {
    ui.setContextMenu(null);
    return true;
  }
  if (usePrBadgePopoverStore.getState().target) {
    usePrBadgePopoverStore.getState().close();
    return true;
  }
  if (ui.quickDispatchTarget) {
    ui.closeQuickDispatch();
    return true;
  }
  if (ui.recapModalOpen) {
    ui.setRecapModalOpen(false);
    return true;
  }
  if (useFlowStore.getState().pipelineConfigTarget) {
    useFlowStore.getState().setPipelineConfigTarget(null);
    return true;
  }
  if (useFlowStore.getState().flowArchiveModalOpen) {
    useFlowStore.getState().setFlowArchiveModalOpen(false);
    return true;
  }
  if (useFlowStore.getState().promoteFlowTarget) {
    if (
      typeof document !== "undefined" &&
      document.querySelector("[data-flow-promote-busy='true']")
    ) {
      return true;
    }
    useFlowStore.getState().setPromoteFlowTarget(null);
    return true;
  }
  if (ui.manualReviewModalOpen) {
    ui.setManualReviewModalOpen(false);
    return true;
  }
  if (ui.reviewPickerTarget) {
    return true;
  }
  if (ui.workspaceSearchOpen) {
    ui.setWorkspaceSearchOpen(false);
    return true;
  }
  if (ui.quickFileOpen) {
    ui.setQuickFileOpen(false);
    return true;
  }
  if (ui.markdownViewerTarget && !ui.docTerminalSplitMode) {
    if (
      document.querySelector(
        "[data-md-mermaid-zoom='true'], [data-md-find-open='true']"
      )
    ) {
      return true;
    }
    ui.setMarkdownViewerTarget(null);
    return true;
  }
  if (ui.codeViewerTarget && !ui.docTerminalSplitMode) {
    if (
      document.querySelector(
        "[data-code-viewer-suboverlay='true'], [data-viewer-find-open='true']"
      )
    ) {
      return true;
    }
    ui.setCodeViewerTarget(null);
    return true;
  }
  if (ui.commandPaletteOpen) {
    ui.setCommandPaletteOpen(false);
    return true;
  }
  if (ui.diffTarget) {
    ui.setDiffTarget(null);
    return true;
  }
  if (ui.teardownTarget) {
    ui.setTeardownTarget(null);
    return true;
  }
  if (ui.batchTeardownTargets && ui.batchTeardownTargets.length > 0) {
    ui.closeBatchTeardownModal();
    return true;
  }
  if (ui.projectModalProject) {
    ui.setProjectModalProject(null);
    return true;
  }
  if (ui.createWorktreeProjectId) {
    ui.setCreateWorktreeProjectId(null);
    return true;
  }
  if (ui.editWorktreeTarget) {
    ui.setEditWorktreeTarget(null);
    return true;
  }
  if (ui.launchTarget) {
    ui.setLaunchTarget(null);
    return true;
  }
  if (ui.settingsOpen) {
    if (
      target &&
      target.tagName === "INPUT" &&
      target.dataset?.jjdrSettingsSearch === "true" &&
      (target as HTMLInputElement).value.length > 0
    ) {
      return false;
    }
    ui.setSettingsOpen(false);
    return true;
  }
  if (inInput && !inXterm && target) {
    e.preventDefault();
    if (target.dataset.jjdrDispatchSearch === "true") {
      target.dispatchEvent(
        new CustomEvent("jjdr:dispatch-search-close", {
          detail: { clear: true },
        })
      );
      target.blur();
      requestAnimationFrame(() => {
        const latestUi = useUiStore.getState();
        if (latestUi.terminalDrawerOpen || latestUi.attachedAddress) {
          latestUi.requestTerminalFocus();
        }
      });
      return true;
    }
    if (target.dataset.jjdrSearchInput === "true") {
      ui.setSearchQuery("");
      target.blur();
      requestAnimationFrame(() => {
        const latestUi = useUiStore.getState();
        if (latestUi.viewMode === "radar") {
          const cards = readBoardCardNodes();
          const targetCard =
            cards.find((c) => c.key === latestUi.selectedCardKey) ??
            cards[0] ??
            null;
          if (targetCard) {
            latestUi.selectCardAndAttach({
              cardKey: targetCard.key,
              address: targetCard.addr,
            });
            targetCard.el.scrollIntoView({
              block: "nearest",
              behavior: "auto",
            });
          }
        } else {
          const sessions = useAppStore.getState().computed.sessions;
          const match =
            sessions.find((s) => s.address === latestUi.selectedAddress) ??
            sessions[0] ??
            null;
          if (match) latestUi.setSelectedAddress(match.address);
        }
      });
      return true;
    }
    target.blur();
    return true;
  }
  if (!inXterm && ui.docTerminalSplitMode) {
    const outcome = handleDocSplitEscape();
    if (outcome !== "yield_suboverlay") {
      e.preventDefault();
    }
    return true;
  }
  if (!inXterm && ui.viewMode === "reviews") {
    e.preventDefault();
    if (ui.zenReviewSettingsOpen) {
      ui.setZenReviewSettingsOpen(false);
    } else {
      ui.returnToZenInbox();
    }
    return true;
  }
  if (!inXterm && ui.viewMode === "zen" && ui.zenModeTab === "dispatch") {
    e.preventDefault();
    if (ui.zenHiringState) {
      ui.setZenHiringState(null);
      return true;
    }
    if (ui.zenHiredSolo) {
      ui.clearZenHiredSolo();
      ui.closeTerminalDrawer();
      return true;
    }
    const dispatchSearchEl = document.querySelector<HTMLInputElement>(
      "[data-jjdr-dispatch-search]"
    );
    if (dispatchSearchEl && dispatchSearchEl.value.trim().length > 0) {
      dispatchSearchEl.dispatchEvent(
        new CustomEvent("jjdr:dispatch-search-close", {
          detail: { clear: true },
        })
      );
      return true;
    }
    ui.closeTerminalDrawer();
    ui.returnToZenInbox();
    return true;
  }
  if (!inXterm && (ui.terminalDrawerOpen || ui.attachedAddress)) {
    e.preventDefault();
    ui.closeTerminalDrawer({
      pinRadarGlance: ui.viewMode === "radar" && !ui.docTerminalSplitMode,
    });
    return true;
  }
  if (!inXterm && ui.searchQuery.trim().length > 0) {
    e.preventDefault();
    ui.setSearchQuery("");
    return true;
  }
  if (!inXterm && ui.selectedProjectId !== null) {
    e.preventDefault();
    ui.setSelectedProjectId(null);
    return true;
  }
  return false;
}
