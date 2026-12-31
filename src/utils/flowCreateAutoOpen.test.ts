import { describe, expect, it } from "vitest";
import {
  isFocusInUserTextInput,
  shouldAutoOpenCreatedFlowWorkspace,
  type FlowCreateAutoOpenUiState,
  type FlowCreationLaunchSnapshot,
} from "./flowCreateAutoOpen";

function makeBaseUi(
  overrides: Partial<FlowCreateAutoOpenUiState> = {}
): FlowCreateAutoOpenUiState {
  return {
    docTerminalSplitMode: false,
    companionMode: false,
    viewMode: "radar",
    zenModeTab: "inbox",
    selectedCardKey: "wt::p1::k:/repo-wt-0",
    lastTerminalSubmit: null,
    settingsOpen: false,
    commandPaletteOpen: false,
    quickFileOpen: false,
    workspaceSearchOpen: false,
    projectModalProject: null,
    createWorktreeProjectId: null,
    editWorktreeTarget: null,
    launchTarget: null,
    teardownTarget: null,
    diffTarget: null,
    markdownViewerTarget: null,
    codeViewerTarget: null,
    reviewPickerTarget: null,
    manualReviewModalOpen: false,
    updateModalOpen: false,
    contextMenu: null,
    ...overrides,
  };
}

function makeLaunch(
  overrides: Partial<FlowCreationLaunchSnapshot> = {}
): FlowCreationLaunchSnapshot {
  return {
    startedAtMs: 1000,
    viewMode: "radar",
    zenModeTab: "inbox",
    selectedCardKey: "wt::p1::k:/repo-wt-0",
    attachedAddress: "t-0",
    lastTerminalSubmitAtMs: 500,
    ...overrides,
  };
}

describe("flowCreateAutoOpen", () => {
  it("allows auto-open when user waited passively on the same Radar card", () => {
    const res = shouldAutoOpenCreatedFlowWorkspace({
      launch: makeLaunch(),
      ui: makeBaseUi(),
      activeElement: null,
    });
    expect(res).toEqual({ shouldAutoOpen: true });
  });

  it("allows auto-open when user waited passively in Zen Dispatch", () => {
    const res = shouldAutoOpenCreatedFlowWorkspace({
      launch: makeLaunch({ viewMode: "zen", zenModeTab: "dispatch", selectedCardKey: null }),
      ui: makeBaseUi({ viewMode: "zen", zenModeTab: "dispatch", selectedCardKey: null }),
      activeElement: null,
    });
    expect(res).toEqual({ shouldAutoOpen: true });
  });

  it("blocks 2nd Flow worktree from hijacking when 1st Flow workspace is already open (doc_split_open)", () => {
    const res = shouldAutoOpenCreatedFlowWorkspace({
      launch: makeLaunch(),
      ui: makeBaseUi({ docTerminalSplitMode: true }),
      activeElement: null,
    });
    expect(res).toEqual({ shouldAutoOpen: false, reason: "doc_split_open" });
  });

  it("blocks auto-open while another CreateWorktreeModal or blocking modal is open", () => {
    const res = shouldAutoOpenCreatedFlowWorkspace({
      launch: makeLaunch(),
      ui: makeBaseUi({ createWorktreeProjectId: "p1" }),
      activeElement: null,
    });
    expect(res).toEqual({ shouldAutoOpen: false, reason: "blocking_modal" });
  });

  it("blocks auto-open in companion mode, reviews view, or after view switch", () => {
    expect(
      shouldAutoOpenCreatedFlowWorkspace({
        launch: makeLaunch(),
        ui: makeBaseUi({ companionMode: true }),
        activeElement: null,
      })
    ).toEqual({ shouldAutoOpen: false, reason: "companion_mode" });

    expect(
      shouldAutoOpenCreatedFlowWorkspace({
        launch: makeLaunch({ viewMode: "reviews" }),
        ui: makeBaseUi({ viewMode: "reviews" }),
        activeElement: null,
      })
    ).toEqual({ shouldAutoOpen: false, reason: "reviews_view" });

    expect(
      shouldAutoOpenCreatedFlowWorkspace({
        launch: makeLaunch({ viewMode: "radar" }),
        ui: makeBaseUi({ viewMode: "zen" }),
        activeElement: null,
      })
    ).toEqual({ shouldAutoOpen: false, reason: "view_changed" });
  });

  it("blocks auto-open when switching Zen Dispatch -> Inbox or when Quick Zen card is active", () => {
    expect(
      shouldAutoOpenCreatedFlowWorkspace({
        launch: makeLaunch({ viewMode: "zen", zenModeTab: "dispatch" }),
        ui: makeBaseUi({ viewMode: "zen", zenModeTab: "inbox" }),
        activeElement: null,
      })
    ).toEqual({ shouldAutoOpen: false, reason: "zen_tab_changed" });

    expect(
      shouldAutoOpenCreatedFlowWorkspace({
        launch: makeLaunch({ viewMode: "zen", zenModeTab: "inbox" }),
        ui: makeBaseUi({ viewMode: "zen", zenModeTab: "inbox" }),
        hasActiveZenQuickCard: true,
        activeElement: null,
      })
    ).toEqual({ shouldAutoOpen: false, reason: "zen_quick_card_active" });
  });

  it("blocks auto-open when user switched Radar cards or submitted a terminal prompt during creation", () => {
    expect(
      shouldAutoOpenCreatedFlowWorkspace({
        launch: makeLaunch({ selectedCardKey: "wt::p1::k:/repo-wt-0" }),
        ui: makeBaseUi({ selectedCardKey: "wt::p1::k:/repo-wt-other" }),
        activeElement: null,
      })
    ).toEqual({ shouldAutoOpen: false, reason: "radar_card_changed" });

    expect(
      shouldAutoOpenCreatedFlowWorkspace({
        launch: makeLaunch({ startedAtMs: 1000, lastTerminalSubmitAtMs: 500 }),
        ui: makeBaseUi({ lastTerminalSubmit: { address: "t-0", atMs: 1500 } }),
        activeElement: null,
      })
    ).toEqual({ shouldAutoOpen: false, reason: "terminal_submitted" });
  });

  it("distinguishes real text inputs from passive XTerm helper textarea", () => {
    const fakeXtermTextarea = {
      tagName: "TEXTAREA",
      classList: { contains: (c: string) => c === "xterm-helper-textarea" },
    } as unknown as Element;
    const fakeSearchInput = {
      tagName: "INPUT",
      getAttribute: (k: string) => (k === "type" ? "text" : null),
    } as unknown as Element;
    const fakeGoalTextarea = {
      tagName: "TEXTAREA",
      classList: { contains: () => false },
    } as unknown as Element;

    expect(isFocusInUserTextInput(fakeXtermTextarea)).toBe(false);
    expect(isFocusInUserTextInput(fakeSearchInput)).toBe(true);
    expect(isFocusInUserTextInput(fakeGoalTextarea)).toBe(true);

    expect(
      shouldAutoOpenCreatedFlowWorkspace({
        launch: makeLaunch(),
        ui: makeBaseUi(),
        activeElement: fakeXtermTextarea,
      })
    ).toEqual({ shouldAutoOpen: true });

    expect(
      shouldAutoOpenCreatedFlowWorkspace({
        launch: makeLaunch(),
        ui: makeBaseUi(),
        activeElement: fakeSearchInput,
      })
    ).toEqual({ shouldAutoOpen: false, reason: "typing_in_input" });
  });
});
