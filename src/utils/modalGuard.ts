import type { UiStoreState } from "../store/useUiStore";
import { useFlowStore } from "../store/useFlowStore";

export type BlockingModalState = Pick<
  UiStoreState,
  | "settingsOpen"
  | "commandPaletteOpen"
  | "quickFileOpen"
  | "workspaceSearchOpen"
  | "projectModalProject"
  | "createWorktreeProjectId"
  | "editWorktreeTarget"
  | "launchTarget"
  | "teardownTarget"
  | "diffTarget"
  | "markdownViewerTarget"
  | "codeViewerTarget"
  | "reviewPickerTarget"
  | "manualReviewModalOpen"
  | "updateModalOpen"
  | "contextMenu"
> & {
  reviewCommentAlerts?: UiStoreState["reviewCommentAlerts"];
  autoReviewTimeoutAlerts?: UiStoreState["autoReviewTimeoutAlerts"];
  quickDispatchTarget?: UiStoreState["quickDispatchTarget"];
  recapModalOpen?: UiStoreState["recapModalOpen"];
  standaloneShellModalMode?: UiStoreState["standaloneShellModalMode"];
  shortcutGuideOpen?: UiStoreState["shortcutGuideOpen"];
  codeViewerDocked?: UiStoreState["codeViewerDocked"];
  docTerminalSplitMode?: UiStoreState["docTerminalSplitMode"];
  batchTeardownTargets?: UiStoreState["batchTeardownTargets"];
  flowArchiveModalOpen?: boolean;
  promoteFlowTarget?: unknown;
  pipelineConfigTarget?: unknown;
};

/**
 * Pure predicate returning true whenever any blocking modal or context menu is open,
 * preventing background shortcuts or terminal auto-focus from stealing input.
 * Note: When `codeViewerDocked` is true, the CodeViewer sits in the left pane beside
 * the right terminal drawer without blocking terminal clicks/focus.
 */
export function hasBlockingModalOpen(ui: BlockingModalState): boolean {
  return Boolean(
    (ui.reviewCommentAlerts && ui.reviewCommentAlerts.length > 0) ||
      (ui.autoReviewTimeoutAlerts && ui.autoReviewTimeoutAlerts.length > 0) ||
      ui.updateModalOpen ||
      ui.settingsOpen ||
      ui.commandPaletteOpen ||
      ui.quickFileOpen ||
      ui.workspaceSearchOpen ||
      ui.shortcutGuideOpen ||
      ui.projectModalProject ||
      ui.createWorktreeProjectId ||
      ui.editWorktreeTarget ||
      ui.launchTarget ||
      ui.teardownTarget ||
      (ui.batchTeardownTargets && ui.batchTeardownTargets.length > 0) ||
      ui.diffTarget ||
      (!ui.docTerminalSplitMode && ui.markdownViewerTarget) ||
      (!ui.docTerminalSplitMode && ui.codeViewerTarget && !ui.codeViewerDocked) ||
      ui.reviewPickerTarget ||
      ui.manualReviewModalOpen ||
      ui.standaloneShellModalMode ||
      ui.quickDispatchTarget ||
      ui.recapModalOpen ||
      ui.contextMenu ||
      ui.flowArchiveModalOpen ||
      ui.promoteFlowTarget ||
      ui.pipelineConfigTarget ||
      useFlowStore.getState().flowArchiveModalOpen ||
      useFlowStore.getState().promoteFlowTarget ||
      useFlowStore.getState().pipelineConfigTarget
  );
}
