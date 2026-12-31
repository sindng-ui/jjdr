import { beforeEach, describe, expect, it } from "vitest";
import { useFlowStore } from "./useFlowStore";
import { useUiStore } from "./useUiStore";

describe("useUiStore Zen view transitions", () => {
  beforeEach(() => {
    useUiStore.setState({
      startupReady: true,
      viewMode: "zen",
      zenModeTab: "inbox",
      zenDispatchStep: "pick_project",
      zenDispatchProjectId: null,
      zenHiredSolo: null,
      zenHiringState: null,
      updateInfo: null,
      updateModalOpen: false,
      updateModalBusy: false,
    });
  });

  it("opens Zen in inbox tab when switching from radar via setViewMode (button / Ctrl+3)", () => {
    const store = useUiStore.getState();
    store.openZenDispatch("proj-1");
    expect(useUiStore.getState().zenModeTab).toBe("dispatch");

    store.setViewMode("radar");
    expect(useUiStore.getState().viewMode).toBe("radar");

    store.setViewMode("zen");
    const after = useUiStore.getState();
    expect(after.viewMode).toBe("zen");
    expect(after.zenModeTab).toBe("inbox");
    expect(after.zenDispatchProjectId).toBeNull();
    expect(after.zenDispatchStep).toBe("pick_project");
  });

  it("opens Zen in inbox tab when switching from queue via setViewMode or toggleViewMode (Ctrl+M)", () => {
    const store = useUiStore.getState();
    store.openZenDispatch("proj-1");
    store.setViewMode("queue");
    expect(useUiStore.getState().viewMode).toBe("queue");

    store.toggleViewMode();
    const afterToggle = useUiStore.getState();
    expect(afterToggle.viewMode).toBe("zen");
    expect(afterToggle.zenModeTab).toBe("inbox");

    store.openZenDispatch("proj-2");
    store.setViewMode("queue");
    store.setViewMode("zen");
    expect(useUiStore.getState().zenModeTab).toBe("inbox");
  });

  it("preserves explicit dispatch entry via openZenDispatch (Ctrl+Shift+D) and startup routing", () => {
    const store = useUiStore.getState();
    store.setViewMode("radar");
    store.openZenDispatch();
    expect(useUiStore.getState().viewMode).toBe("zen");
    expect(useUiStore.getState().zenModeTab).toBe("dispatch");

    useUiStore.setState({ startupReady: false, viewMode: "zen", zenModeTab: "dispatch" });
    store.completeStartupRouting();
    expect(useUiStore.getState().startupReady).toBe(true);
    expect(useUiStore.getState().viewMode).toBe("zen");
    expect(useUiStore.getState().zenModeTab).toBe("inbox");
  });

  it("preserves updateModalOpen across Zen transitions and blocks closing while busy", () => {
    const store = useUiStore.getState();
    store.setUpdateModalOpen(true);
    expect(useUiStore.getState().updateModalOpen).toBe(true);

    // Startup routing & Zen Dispatch transitions must never dismiss the update modal
    store.completeStartupRouting("inbox");
    store.openZenDispatch("proj-1");
    store.returnToZenInbox();
    expect(useUiStore.getState().updateModalOpen).toBe(true);

    // Closing is refused while download/install is busy
    store.setUpdateModalBusy(true);
    store.setUpdateModalOpen(false);
    expect(useUiStore.getState().updateModalOpen).toBe(true);

    // Once not busy, explicit close succeeds
    store.setUpdateModalBusy(false);
    store.setUpdateModalOpen(false);
    expect(useUiStore.getState().updateModalOpen).toBe(false);
  });

  it("manages Zen Review Settings workspace open/close and SettingsModal jump cleanly", () => {
    const store = useUiStore.getState();
    store.setViewMode("radar");
    store.setSettingsOpen(true);

    // Jumping from Settings -> Reviews Settings closes SettingsModal and opens full-width workspace
    store.openZenReviewSettings();
    expect(useUiStore.getState().viewMode).toBe("reviews");
    expect(useUiStore.getState().zenReviewSettingsOpen).toBe(true);
    expect(useUiStore.getState().settingsOpen).toBe(false);

    // Closing workspace returns to Reviews board without leaving Reviews view
    store.setZenReviewSettingsOpen(false);
    expect(useUiStore.getState().viewMode).toBe("reviews");
    expect(useUiStore.getState().zenReviewSettingsOpen).toBe(false);

    // Leaving Reviews via returnToZenInbox returns to Zen inbox and closes review settings
    store.setZenReviewSettingsOpen(true);
    store.returnToZenInbox();
    expect(useUiStore.getState().viewMode).toBe("zen");
    expect(useUiStore.getState().zenModeTab).toBe("inbox");
    expect(useUiStore.getState().zenReviewSettingsOpen).toBe(false);
  });

  it("supports opening SettingsModal at all reorganized tabs with anchor scroll targets", () => {
    const store = useUiStore.getState();

    store.openSettingsAt("performance", "settings-symbol-index");
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe("performance");
    expect(useUiStore.getState().settingsScrollTarget).toBe("settings-symbol-index");

    store.clearSettingsScrollTarget();
    expect(useUiStore.getState().settingsScrollTarget).toBeNull();

    store.openSettingsAt("ai", "settings-prompt-presets");
    expect(useUiStore.getState().settingsTab).toBe("ai");
    expect(useUiStore.getState().settingsScrollTarget).toBe("settings-prompt-presets");

    store.openSettingsAt("storage");
    expect(useUiStore.getState().settingsTab).toBe("storage");
    expect(useUiStore.getState().settingsScrollTarget).toBeNull();

    // Closing resets tab & scroll target back to defaults
    store.setSettingsOpen(false);
    expect(useUiStore.getState().settingsOpen).toBe(false);
    expect(useUiStore.getState().settingsTab).toBe("appearance");
    expect(useUiStore.getState().settingsScrollTarget).toBeNull();
  });

  it("preserves focused worktree and open terminal drawer across Zen round-trips from radar/queue", () => {
    const store = useUiStore.getState();
    store.setViewMode("radar");
    store.setSelectedCardKey("card-alpha");
    store.setSelectedAddress("addr-alpha");
    store.setAttachedAddress("addr-alpha");
    store.setTerminalDrawerOpen(true);

    // Entering Zen (and even overwriting or closing drawer inside Zen) keeps snapshot intact
    store.setViewMode("zen");
    store.setSelectedCardKey("zen-card");
    store.setSelectedAddress("zen-addr");
    store.closeTerminalDrawer();
    expect(useUiStore.getState().terminalDrawerOpen).toBe(false);

    // Switching tabs inside Zen must not overwrite the saved radar/queue snapshot
    store.openZenReviews();
    store.openZenDispatch("proj-1");

    // Returning to radar restores the exact focus and drawer state
    store.setViewMode("radar");
    const backInRadar = useUiStore.getState();
    expect(backInRadar.selectedCardKey).toBe("card-alpha");
    expect(backInRadar.selectedAddress).toBe("addr-alpha");
    expect(backInRadar.attachedAddress).toBe("addr-alpha");
    expect(backInRadar.terminalDrawerOpen).toBe(true);
    expect(backInRadar.savedBoardFocus).toBeNull();

    // Switching radar <-> queue keeps focus untouched
    store.setViewMode("queue");
    expect(useUiStore.getState().selectedCardKey).toBe("card-alpha");
    expect(useUiStore.getState().terminalDrawerOpen).toBe(true);

    // Also works for focused card with closed drawer via toggleViewMode (queue -> zen -> radar)
    store.closeTerminalDrawer();
    store.setSelectedCardKey("card-beta");
    store.setSelectedAddress("addr-beta");
    store.toggleViewMode(); // queue -> zen
    expect(useUiStore.getState().viewMode).toBe("zen");
    store.setAttachedAddress("zen-approval");
    store.setTerminalDrawerOpen(true);
    store.toggleViewMode(); // zen -> radar
    const backFromToggle = useUiStore.getState();
    expect(backFromToggle.viewMode).toBe("radar");
    expect(backFromToggle.selectedCardKey).toBe("card-beta");
    expect(backFromToggle.selectedAddress).toBe("addr-beta");
    expect(backFromToggle.attachedAddress).toBeNull();
    expect(backFromToggle.terminalDrawerOpen).toBe(false);
  });

  it("closes right terminal drawer when entering Zen Reviews and blocks opening it while in Reviews", () => {
    const store = useUiStore.getState();
    store.setViewMode("zen");
    store.setAttachedAddress("zen-addr-1");
    expect(useUiStore.getState().terminalDrawerOpen).toBe(true);

    // Entering Reviews closes the right pane immediately
    store.openZenReviews();
    expect(useUiStore.getState().viewMode).toBe("reviews");
    expect(useUiStore.getState().attachedAddress).toBeNull();
    expect(useUiStore.getState().terminalDrawerOpen).toBe(false);

    // Attempts to open right pane while in Reviews are blocked
    store.setAttachedAddress("zen-addr-2");
    expect(useUiStore.getState().attachedAddress).toBeNull();
    expect(useUiStore.getState().terminalDrawerOpen).toBe(false);

    store.setTerminalDrawerOpen(true);
    expect(useUiStore.getState().terminalDrawerOpen).toBe(false);

    store.detachToEmptyDrawer();
    expect(useUiStore.getState().terminalDrawerOpen).toBe(false);

    // Leaving Reviews allows opening drawer again
    store.returnToZenInbox();
    expect(useUiStore.getState().viewMode).toBe("zen");
    expect(useUiStore.getState().zenModeTab).toBe("inbox");
    store.setAttachedAddress("zen-addr-3");
    expect(useUiStore.getState().attachedAddress).toBe("zen-addr-3");
    expect(useUiStore.getState().terminalDrawerOpen).toBe(true);
  });

  it("manages memory-only leftNavRailOpen, quickDispatchTarget, and recapModalOpen", () => {
    const store = useUiStore.getState();
    expect(store.leftNavRailOpen).toBe(true);
    store.toggleLeftNavRail();
    expect(useUiStore.getState().leftNavRailOpen).toBe(false);
    store.setLeftNavRailOpen(true);
    expect(useUiStore.getState().leftNavRailOpen).toBe(true);

    store.openQuickDispatch({ projectId: "p1", initialPrompt: "fix bug" });
    expect(useUiStore.getState().quickDispatchTarget).toEqual({
      projectId: "p1",
      initialPrompt: "fix bug",
    });
    store.closeQuickDispatch();
    expect(useUiStore.getState().quickDispatchTarget).toBeNull();

    store.setRecapModalOpen(true);
    expect(useUiStore.getState().recapModalOpen).toBe(true);
    store.setRecapModalOpen(false);
    expect(useUiStore.getState().recapModalOpen).toBe(false);
  });

  it("caps zenRecentAckedAt, zenDismissedStamps, and lastSessionByCardKey to prevent unbounded RAM growth", () => {
    const acked: Record<string, number> = {};
    const dismissed: Record<string, string> = {};
    const lastByCard: Record<string, string> = {};
    for (let i = 0; i < 205; i++) {
      acked[`addr-${i}`] = 1000 + i;
      dismissed[`addr-${i}`] = `stamp-${i}`;
      lastByCard[`card-${i}`] = `sess-${i}`;
    }
    useUiStore.setState({
      zenRecentAckedAt: acked,
      zenDismissedStamps: dismissed,
      lastSessionByCardKey: lastByCard,
    });

    const store = useUiStore.getState();
    store.recordZenAcked("addr-new");
    store.dismissZenCardStamp("addr-new", "stamp-new");
    store.rememberCardSession("card-new", "sess-new");

    const after = useUiStore.getState();
    expect(Object.keys(after.zenRecentAckedAt).length).toBeLessThanOrEqual(200);
    expect(Object.keys(after.zenDismissedStamps).length).toBeLessThanOrEqual(200);
    expect(Object.keys(after.lastSessionByCardKey).length).toBeLessThanOrEqual(200);
    expect(after.zenRecentAckedAt["addr-new"]).toBeTypeOf("number");
    expect(after.zenDismissedStamps["addr-new"]).toBe("stamp-new");
    expect(after.lastSessionByCardKey["card-new"]).toBe("sess-new");
  });

  it("ignores stale autoApproveStatus snapshots with older revision", () => {
    useUiStore.setState({
      autoApproveEnabled: false,
      autoApproveCount: 0,
      autoApproveRevision: 0,
    });
    const store = useUiStore.getState();
    store.setAutoApproveStatus({ enabled: true, approved_count: 0, revision: 3 });
    expect(useUiStore.getState().autoApproveEnabled).toBe(true);
    expect(useUiStore.getState().autoApproveRevision).toBe(3);

    // Stale boot snapshot (revision 1 < 3) must NOT turn off auto-approve
    store.setAutoApproveStatus({ enabled: false, approved_count: 0, revision: 1 });
    expect(useUiStore.getState().autoApproveEnabled).toBe(true);
    expect(useUiStore.getState().autoApproveRevision).toBe(3);

    // Newer revision applies cleanly
    store.setAutoApproveStatus({ enabled: false, approved_count: 2, revision: 4 });
    expect(useUiStore.getState().autoApproveEnabled).toBe(false);
    expect(useUiStore.getState().autoApproveCount).toBe(2);
    expect(useUiStore.getState().autoApproveRevision).toBe(4);
  });

  it("defaults autoApproveScope to auto_review_only and respects revision guard on scope updates", () => {
    useUiStore.setState({
      autoApproveEnabled: false,
      autoApproveCount: 0,
      autoApproveRevision: 0,
      autoApproveScope: "auto_review_only",
    });
    const store = useUiStore.getState();
    expect(useUiStore.getState().autoApproveScope).toBe("auto_review_only");

    store.setAutoApproveStatus({
      enabled: true,
      approved_count: 0,
      revision: 2,
      scope: "all",
    });
    expect(useUiStore.getState().autoApproveScope).toBe("all");

    // Stale revision must not revert scope
    store.setAutoApproveStatus({
      enabled: true,
      approved_count: 0,
      revision: 1,
      scope: "auto_review_only",
    });
    expect(useUiStore.getState().autoApproveScope).toBe("all");
  });

  it("keeps setMainInBackground idempotent so triple focus-restore events do not notify subscribers redundantly", () => {
    useUiStore.setState({ mainInBackground: false });
    let notifyCount = 0;
    const unsub = useUiStore.subscribe(() => {
      notifyCount += 1;
    });
    const store = useUiStore.getState();
    store.setMainInBackground(false);
    store.setMainInBackground(false);
    expect(notifyCount).toBe(0);

    store.setMainInBackground(true);
    expect(notifyCount).toBe(1);
    store.setMainInBackground(true);
    expect(notifyCount).toBe(1);

    store.setMainInBackground(false);
    expect(notifyCount).toBe(2);
    unsub();
  });

  it("preserves an already-open terminal drawer when entering Zen Dispatch via openZenDispatch", () => {
    const store = useUiStore.getState();
    store.setViewMode("zen");
    store.setSelectedCardKey("wt::p1::/repo/a");
    store.setAttachedAddress("sess-live-1");
    expect(useUiStore.getState().terminalDrawerOpen).toBe(true);
    expect(useUiStore.getState().attachedAddress).toBe("sess-live-1");

    store.openZenDispatch();
    const afterOpen = useUiStore.getState();
    expect(afterOpen.viewMode).toBe("zen");
    expect(afterOpen.zenModeTab).toBe("dispatch");
    expect(afterOpen.terminalDrawerOpen).toBe(true);
    expect(afterOpen.attachedAddress).toBe("sess-live-1");

    // When drawer was closed before entering Dispatch, it stays closed
    store.closeTerminalDrawer();
    store.returnToZenInbox();
    store.openZenDispatch("p1");
    const afterClosed = useUiStore.getState();
    expect(afterClosed.terminalDrawerOpen).toBe(false);
    expect(afterClosed.attachedAddress).toBeNull();
  });

  it("exits Alt+W docTerminalSplitMode and clears inline viewers + activeFlowWorkspace on view navigation", () => {
    const mdTarget = {
      absolutePath: "K:\\repo\\.jjdr-flow\\01-plan.md",
      relativePath: ".jjdr-flow/01-plan.md",
      projectName: "jjdr",
      rootPath: "K:\\repo",
    };
    const seedSplit = (
      viewMode: "radar" | "queue" | "zen" | "reviews",
      zenModeTab: "inbox" | "dispatch" = "inbox"
    ) => {
      useUiStore.setState({
        viewMode,
        zenModeTab,
        docTerminalSplitMode: true,
        markdownViewerTarget: mdTarget,
        codeViewerTarget: null,
        codeViewerDocked: false,
        lastDocTarget: { kind: "markdown", target: mdTarget },
        attachedAddress: "sess-1",
        terminalDrawerOpen: true,
      });
      useFlowStore.setState({
        activeFlowWorkspace: {
          worktreePath: "K:\\repo-wt-1",
          projectId: "p1",
          projectName: "jjdr",
          branch: "feat/x",
          viewingStage: "plan",
          browseAllFiles: false,
          editingDoc: false,
          docVersionTick: 0,
          returnToZenInbox: viewMode === "zen",
          openedAtMs: 1000,
        },
      });
    };

    const store = useUiStore.getState();

    // 1. Same view (radar -> Alt+W -> click Radar / Ctrl+1) exits Alt+W cleanly without popping modal
    seedSplit("radar");
    store.setViewMode("radar");
    let after = useUiStore.getState();
    expect(after.docTerminalSplitMode).toBe(false);
    expect(after.viewMode).toBe("radar");
    expect(after.markdownViewerTarget).toBeNull();
    expect(after.lastDocTarget?.kind).toBe("markdown");
    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();

    // 2. radar -> Alt+W -> Queue (Ctrl+2)
    seedSplit("radar");
    store.setViewMode("queue");
    after = useUiStore.getState();
    expect(after.docTerminalSplitMode).toBe(false);
    expect(after.viewMode).toBe("queue");
    expect(after.markdownViewerTarget).toBeNull();
    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();

    // 3. zen(dispatch) -> Alt+W -> Zen (Ctrl+3) exits Alt+W and lands on Zen Inbox
    seedSplit("zen", "dispatch");
    store.setViewMode("zen");
    after = useUiStore.getState();
    expect(after.docTerminalSplitMode).toBe(false);
    expect(after.viewMode).toBe("zen");
    expect(after.zenModeTab).toBe("inbox");
    expect(after.markdownViewerTarget).toBeNull();
    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();

    // 4. radar -> Alt+W -> Reviews (Ctrl+4 / Ctrl+Shift+R) exits Alt+W and closes terminal drawer
    seedSplit("radar");
    store.openZenReviews();
    after = useUiStore.getState();
    expect(after.docTerminalSplitMode).toBe(false);
    expect(after.viewMode).toBe("reviews");
    expect(after.attachedAddress).toBeNull();
    expect(after.terminalDrawerOpen).toBe(false);
    expect(after.markdownViewerTarget).toBeNull();
    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();

    // 5. Alt+W -> Ctrl+Shift+D (returnToZenInbox) & openZenDispatch & toggleViewMode (Ctrl+M)
    seedSplit("radar");
    store.returnToZenInbox();
    after = useUiStore.getState();
    expect(after.docTerminalSplitMode).toBe(false);
    expect(after.viewMode).toBe("zen");
    expect(after.zenModeTab).toBe("inbox");
    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();

    seedSplit("zen", "inbox");
    store.openZenDispatch("p1");
    after = useUiStore.getState();
    expect(after.docTerminalSplitMode).toBe(false);
    expect(after.viewMode).toBe("zen");
    expect(after.zenModeTab).toBe("dispatch");
    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();

    seedSplit("radar");
    store.toggleViewMode();
    after = useUiStore.getState();
    expect(after.docTerminalSplitMode).toBe(false);
    expect(after.viewMode).toBe("queue");
    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();

    // 6. Non-split standalone modal viewer is NOT dismissed by view switching
    useUiStore.setState({
      viewMode: "radar",
      docTerminalSplitMode: false,
      markdownViewerTarget: mdTarget,
    });
    store.setViewMode("queue");
    expect(useUiStore.getState().markdownViewerTarget).toEqual(mdTarget);
  });

  it("tracks opt-in radarGlancePinned, atomic closeDrawer for Standby cards, and Zen round-trip preservation", () => {
    const store = useUiStore.getState();
    store.setViewMode("radar");
    store.selectCardAndAttach({
      cardKey: "wt::p1::a",
      address: "t-a",
      attach: true,
      remember: true,
    });
    expect(useUiStore.getState().terminalDrawerOpen).toBe(true);
    expect(useUiStore.getState().radarGlancePinned).toBe(false);

    // Explicit Radar close pins Glance
    store.closeTerminalDrawer({ pinRadarGlance: true });
    expect(useUiStore.getState().terminalDrawerOpen).toBe(false);
    expect(useUiStore.getState().attachedAddress).toBeNull();
    expect(useUiStore.getState().radarGlancePinned).toBe(true);

    // Preserved across Radar -> Zen -> Radar round-trip
    store.setViewMode("zen");
    store.closeTerminalDrawer();
    expect(useUiStore.getState().radarGlancePinned).toBe(false);
    store.setViewMode("radar");
    expect(useUiStore.getState().radarGlancePinned).toBe(true);
    expect(useUiStore.getState().terminalDrawerOpen).toBe(false);

    // Clicking a live card automatically unpins Glance
    store.selectCardAndAttach({
      cardKey: "wt::p1::b",
      address: "t-b",
      attach: true,
      remember: true,
    });
    expect(useUiStore.getState().terminalDrawerOpen).toBe(true);
    expect(useUiStore.getState().radarGlancePinned).toBe(false);

    // Clicking a Standby card atomically closes drawer without pinning Glance
    store.selectCardAndAttach({
      cardKey: "wt::p1::standby",
      address: null,
      closeDrawer: true,
    });
    expect(useUiStore.getState().selectedCardKey).toBe("wt::p1::standby");
    expect(useUiStore.getState().attachedAddress).toBeNull();
    expect(useUiStore.getState().terminalDrawerOpen).toBe(false);
    expect(useUiStore.getState().radarGlancePinned).toBe(false);

    // Unpinned closeTerminalDrawer in Zen never pins Radar
    store.setViewMode("zen");
    store.closeTerminalDrawer({ pinRadarGlance: true });
    expect(useUiStore.getState().radarGlancePinned).toBe(false);
  });
});
