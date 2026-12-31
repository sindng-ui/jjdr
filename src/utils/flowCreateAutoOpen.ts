import type { UiStoreState, ViewMode, ZenModeTab } from "../store/uiStoreTypes";
import { hasBlockingModalOpen, type BlockingModalState } from "./modalGuard";

export interface FlowCreationLaunchSnapshot {
  startedAtMs: number;
  viewMode: ViewMode;
  zenModeTab: ZenModeTab;
  selectedCardKey: string | null;
  attachedAddress: string | null;
  lastTerminalSubmitAtMs: number;
}

export type FlowCreateAutoOpenReason =
  | "doc_split_open"
  | "blocking_modal"
  | "companion_mode"
  | "reviews_view"
  | "view_changed"
  | "zen_tab_changed"
  | "zen_quick_card_active"
  | "radar_card_changed"
  | "terminal_submitted"
  | "typing_in_input";

export interface FlowCreateAutoOpenResult {
  shouldAutoOpen: boolean;
  reason?: FlowCreateAutoOpenReason;
}

export type FlowCreateAutoOpenUiState = Pick<
  UiStoreState,
  | "docTerminalSplitMode"
  | "companionMode"
  | "viewMode"
  | "zenModeTab"
  | "selectedCardKey"
  | "lastTerminalSubmit"
> &
  BlockingModalState;

/**
 * Returns true when DOM focus is inside a user text input/textarea/contenteditable,
 * excluding `.xterm-helper-textarea` which Radar Terminal-First auto-focuses even
 * while the user is passively waiting for a newly created worktree.
 */
export function isFocusInUserTextInput(activeEl: Element | null | undefined): boolean {
  if (!activeEl) return false;
  const tag = activeEl.tagName?.toUpperCase() ?? "";
  if (tag === "TEXTAREA") {
    if (activeEl.classList?.contains("xterm-helper-textarea")) {
      return false;
    }
    return true;
  }
  if (tag === "INPUT") {
    const inputType = (activeEl.getAttribute?.("type") ?? "text").toLowerCase();
    return inputType !== "button" && inputType !== "checkbox" && inputType !== "radio" && inputType !== "submit";
  }
  const htmlEl = activeEl as HTMLElement;
  if (htmlEl.isContentEditable || activeEl.getAttribute?.("contenteditable") === "true") {
    return true;
  }
  return false;
}

/**
 * Pure non-intrusive gate deciding whether a newly created Flow worktree should
 * automatically open `openFlowWorkspace` upon background completion, or stay
 * quietly ready with an actionable `[Flow 열기]` toast so active work is never hijacked.
 */
export function shouldAutoOpenCreatedFlowWorkspace(input: {
  launch: FlowCreationLaunchSnapshot;
  ui: FlowCreateAutoOpenUiState;
  hasActiveZenQuickCard?: boolean;
  activeElement?: Element | null;
}): FlowCreateAutoOpenResult {
  const { launch, ui, hasActiveZenQuickCard = false } = input;

  if (ui.docTerminalSplitMode) {
    return { shouldAutoOpen: false, reason: "doc_split_open" };
  }
  if (hasBlockingModalOpen(ui)) {
    return { shouldAutoOpen: false, reason: "blocking_modal" };
  }
  if (ui.companionMode) {
    return { shouldAutoOpen: false, reason: "companion_mode" };
  }
  if (ui.viewMode === "reviews") {
    return { shouldAutoOpen: false, reason: "reviews_view" };
  }
  if (ui.viewMode !== launch.viewMode) {
    return { shouldAutoOpen: false, reason: "view_changed" };
  }
  if (
    launch.viewMode === "zen" &&
    launch.zenModeTab === "dispatch" &&
    ui.zenModeTab !== "dispatch"
  ) {
    return { shouldAutoOpen: false, reason: "zen_tab_changed" };
  }
  if (
    ui.viewMode === "zen" &&
    ui.zenModeTab === "inbox" &&
    hasActiveZenQuickCard
  ) {
    return { shouldAutoOpen: false, reason: "zen_quick_card_active" };
  }
  if (
    ui.viewMode === "radar" &&
    launch.selectedCardKey !== null &&
    ui.selectedCardKey !== launch.selectedCardKey
  ) {
    return { shouldAutoOpen: false, reason: "radar_card_changed" };
  }
  const latestSubmitMs = ui.lastTerminalSubmit?.atMs ?? 0;
  if (latestSubmitMs > launch.startedAtMs && latestSubmitMs > launch.lastTerminalSubmitAtMs) {
    return { shouldAutoOpen: false, reason: "terminal_submitted" };
  }
  const activeEl =
    input.activeElement !== undefined
      ? input.activeElement
      : typeof document !== "undefined"
      ? document.activeElement
      : null;
  if (isFocusInUserTextInput(activeEl)) {
    return { shouldAutoOpen: false, reason: "typing_in_input" };
  }
  return { shouldAutoOpen: true };
}
