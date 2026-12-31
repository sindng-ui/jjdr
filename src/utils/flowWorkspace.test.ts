import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";

vi.mock("../services/tauriFlowBridge", () => ({
  flowCheckStageDoc: vi.fn().mockResolvedValue({
    exists: false,
    non_empty: false,
    updated_ms: null,
    abs_path: null,
    state: {
      version: 1,
      id: "f1",
      project_id: "p1",
      branch: "plan_test",
      goal: "",
      current_stage: "plan",
      stages: {
        plan: { status: "pending", doc_file: "01-plan.md", doc_revision: 0 },
        build: { status: "pending", doc_file: null, doc_revision: 0 },
        self_review: { status: "pending", doc_file: "02-self-review.md", doc_revision: 0 },
        pr: { status: "pending", doc_file: "03-pr-draft.md", doc_revision: 0 },
        code_review: { status: "pending", doc_file: "04-pr-log.md", doc_revision: 0 },
        cleanup: { status: "pending", doc_file: "05-summary.md", doc_revision: 0 },
      },
      waiting_for_answer: false,
      created_ms: 1000,
      updated_ms: 1000,
    },
  }),
}));

const mockFlowLaunchSession = vi.fn<(...args: unknown[]) => Promise<string>>();

vi.mock("../services/tauriBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/tauriBridge")>();
  return {
    ...actual,
    launchSession: (...args: unknown[]) => mockFlowLaunchSession(...args),
  };
});

vi.mock("./quickReply", () => ({
  dispatchQuickReply: vi.fn().mockResolvedValue(undefined),
}));

import {
  closeDocTerminalSplitMode,
  handleDocSplitEscape,
  toggleDocTerminalSplitMode,
  toggleFlowWorkspaceSplitMode,
} from "./docSplitWorkspace";
import { resetFlowDispatchedForTests } from "./zenFlowRouting";
import { dispatchQuickReply } from "./quickReply";
import {
  cleanupFlowWorkspaceOnDocSplitExit,
  completeZenFlowAndReturnToInbox,
  dispatchFlowPromptToSession,
  findLiveAiSessionForWorktree,
  isFlowPaneDispatchActive,
  isTrustFolderPromptVisible,
  openFlowWorkspace,
  tryAutoOpenZenFlowCard,
  tryOpenFlowWorkspaceForWorktree,
  withFlowPaneDispatchGuard,
} from "./flowWorkspace";
import type { EnrichedSession } from "../types/domain";
import type { FlowState } from "../types/flow";

describe("flowWorkspace terminal attach behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFlowLaunchSession.mockReset();
    resetFlowDispatchedForTests();
    useAppStore.setState({
      terminals: {},
      lastAgentByWorktree: {},
      projects: [
        {
          id: "p1",
          name: "jjdr",
          repo_path: "K:/repo",
          color: "#ec4899",
          default_branch: "main",
          default_agent: "agy",
          bootstrap: { copy_files: [] },
          group: "Default",
        },
      ],
      computed: {
        ...useAppStore.getState().computed,
        allSessions: [],
      },
    });
    useFlowStore.setState({
      flowsByWorktree: {},
      activeFlowWorkspace: null,
      promoteFlowTarget: null,
      flowArchiveModalOpen: false,
      zenAutoOpenedStamps: {},
    });
    useUiStore.setState({
      attachedAddress: null,
      selectedCardKey: null,
      terminalDrawerOpen: false,
      docTerminalSplitMode: false,
      companionMode: false,
      viewMode: "radar",
    });
  });

  it("attaches immediately to explicit newly-launched address even before worker populates computed.allSessions", () => {
    openFlowWorkspace({
      projectId: "p1",
      projectName: "jjdr",
      worktreePath: "K:\\repo-wt-plan_test",
      branch: "plan_test",
      address: "jjdr-plan_test",
      stage: "plan",
    });

    const ui = useUiStore.getState();
    expect(ui.docTerminalSplitMode).toBe(true);
    expect(ui.attachedAddress).toBe("jjdr-plan_test");
    expect(ui.selectedCardKey).toBe("wt::p1::k:/repo-wt-plan_test");
  });

  it("finds live AI terminal from raw terminals map and re-attaches drawer on same_session dispatch", async () => {
    useAppStore.setState({
      terminals: {
        "jjdr-plan_test": {
          address: "jjdr-plan_test",
          name: "jjdr-plan_test",
          labels: { "jjdr.worktree": "k:/repo-wt-plan_test", "jjdr.agent": "agy" },
          argv: ["agy"],
          cwd: "K:\\repo-wt-plan_test",
          state: "live",
          created_ms: 1000,
          screen: "",
          cols: 120,
          rows: 40,
          turn: 0,
          title: "agy",
          keep: true,
        },
      },
    });

    expect(findLiveAiSessionForWorktree("K:\\repo-wt-plan_test")).toBe(
      "jjdr-plan_test"
    );

    // Drawer starts detached (null)
    expect(useUiStore.getState().attachedAddress).toBeNull();

    const addr = await dispatchFlowPromptToSession({
      projectId: "p1",
      worktreePath: "K:\\repo-wt-plan_test",
      branch: "plan_test",
      currentAddress: null,
      promptInstruction: "Read .jjdr-flow/prompt-latest.md (plan)",
      sessionMode: "same_session",
    });

    expect(addr).toBe("jjdr-plan_test");
    expect(useUiStore.getState().attachedAddress).toBe("jjdr-plan_test");
    expect(dispatchQuickReply).toHaveBeenCalledWith(
      "jjdr-plan_test",
      "Read .jjdr-flow/prompt-latest.md (plan)"
    );
  });

  it("detects startup Trust Folder prompts in preview lines and blocked permission status", () => {
    expect(
      isTrustFolderPromptVisible([
        "Do you trust the files in this folder?",
        "1. Yes, trust this folder",
        "2. No, exit",
      ])
    ).toBe(true);
    expect(
      isTrustFolderPromptVisible([], {
        state: "blocked",
        kind: "permission",
        msg: "Trust this folder?",
      })
    ).toBe(true);
    expect(
      isTrustFolderPromptVisible([
        "> Auto mode: edits & safe commands auto-approved",
        "? for shortcuts",
      ])
    ).toBe(false);
  });

  it("auto-opens Alt+W once per stamp for Zen Inbox Flow cards including permission prompts, and Esc exit suppresses cascade reopen", () => {
    const flow: FlowState = {
      version: 1,
      id: "f-zen",
      project_id: "p1",
      branch: "feat/zen-flow",
      goal: "Add flow integration",
      current_stage: "plan",
      stages: {
        plan: { status: "awaiting_approval", doc_file: "01-plan.md", doc_revision: 1 },
        build: { status: "pending", doc_file: null, doc_revision: 0 },
        self_review: { status: "pending", doc_file: "02-self-review.md", doc_revision: 0 },
        pr: { status: "pending", doc_file: "03-pr-draft.md", doc_revision: 0 },
        code_review: { status: "pending", doc_file: "04-pr-log.md", doc_revision: 0 },
        cleanup: { status: "pending", doc_file: "05-summary.md", doc_revision: 0 },
      },
      waiting_for_answer: false,
      created_ms: 1000,
      updated_ms: 2000,
    };

    const makeSession = (blockedPermission: boolean): EnrichedSession =>
      ({
        address: "jjdr-zen-flow",
        projectId: "p1",
        projectName: "jjdr",
        projectColor: "#ec4899",
        worktreePath: "K:\\repo-wt-zen-flow",
        branch: "feat/zen-flow",
        agentLabel: "agy",
        bucket: blockedPermission ? "needs_you" : "ready",
        elapsedMs: 1000,
        previewLines: ["Plan written to .jjdr-flow/01-plan.md"],
        terminal: {
          address: "jjdr-zen-flow",
          name: "jjdr-zen-flow",
          labels: { "jjdr.worktree": "k:/repo-wt-zen-flow", "jjdr.agent": "agy" },
          argv: ["agy"],
          cwd: "K:\\repo-wt-zen-flow",
          state: "live",
          created_ms: 1000,
          screen: "",
          cols: 120,
          rows: 40,
          turn: 2,
          title: "agy",
          keep: true,
          status: blockedPermission
            ? { state: "blocked", kind: "permission", msg: "Allow npm test?" }
            : { state: "done", msg: "Plan ready" },
          status_ms: 2000,
        },
      }) as unknown as EnrichedSession;

    // 1. Permission prompt on a Flow worktree ALSO auto-opens Alt+W directly (zero Pebble Slip stamp!)
    const permCard = makeSession(true);
    expect(
      tryAutoOpenZenFlowCard(permCard, "wt::p1::k:/repo-wt-zen-flow", flow)
    ).toBe(true);
    expect(useUiStore.getState().docTerminalSplitMode).toBe(true);
    expect(useFlowStore.getState().activeFlowWorkspace?.returnToZenInbox).toBe(true);

    // 2. Explicit Esc exit closes Alt+W and prevents loop-reopen for the same permission stamp
    useFlowStore.getState().upsertFlow("K:\\repo-wt-zen-flow", flow);
    useAppStore.setState({
      computed: {
        ...useAppStore.getState().computed,
        allSessions: [permCard],
      },
    });
    expect(handleDocSplitEscape()).toBe("exited_split");
    expect(useUiStore.getState().docTerminalSplitMode).toBe(false);
    expect(
      tryAutoOpenZenFlowCard(permCard, "wt::p1::k:/repo-wt-zen-flow", flow)
    ).toBe(false);

    // 3. Ready stage gate auto-opens Alt+W with returnToZenInbox=true (new stamp!)
    const readyCard = makeSession(false);
    expect(
      tryAutoOpenZenFlowCard(readyCard, "wt::p1::k:/repo-wt-zen-flow", flow)
    ).toBe(true);
    expect(useUiStore.getState().docTerminalSplitMode).toBe(true);
    expect(useFlowStore.getState().activeFlowWorkspace?.returnToZenInbox).toBe(true);

    // 4. Exiting Alt+W via closeDocTerminalSplitMode does NOT loop-reopen the exact same stamp
    //    AND suppresses other already-pending Flows from immediately ambushing the user
    const otherFlow: FlowState = { ...flow, id: "f-zen-2", branch: "feat/zen-flow-2" };
    const otherReady = {
      ...readyCard,
      address: "jjdr-zen-flow-2",
      worktreePath: "K:\\repo-wt-zen-flow-2",
      branch: "feat/zen-flow-2",
      terminal: {
        ...readyCard.terminal,
        address: "jjdr-zen-flow-2",
        name: "jjdr-zen-flow-2",
        cwd: "K:\\repo-wt-zen-flow-2",
        labels: { "jjdr.worktree": "k:/repo-wt-zen-flow-2", "jjdr.agent": "agy" },
      },
    } as unknown as EnrichedSession;
    useFlowStore.getState().upsertFlow("K:\\repo-wt-zen-flow-2", otherFlow);
    useAppStore.setState({
      computed: {
        ...useAppStore.getState().computed,
        allSessions: [readyCard, otherReady],
      },
    });
    closeDocTerminalSplitMode();
    expect(useUiStore.getState().docTerminalSplitMode).toBe(false);
    expect(
      tryAutoOpenZenFlowCard(readyCard, "wt::p1::k:/repo-wt-zen-flow", flow)
    ).toBe(false);
    expect(
      tryAutoOpenZenFlowCard(otherReady, "wt::p1::k:/repo-wt-zen-flow-2", otherFlow)
    ).toBe(false);
  });

  it("completeZenFlowAndReturnToInbox acknowledges card, closes Alt+W, and returns to Zen Inbox", () => {
    const readySession = {
      address: "jjdr-zen-flow",
      projectId: "p1",
      projectName: "jjdr",
      projectColor: "#ec4899",
      worktreePath: "K:\\repo-wt-zen-flow",
      branch: "feat/zen-flow",
      agentLabel: "agy",
      bucket: "ready",
      elapsedMs: 1000,
      previewLines: ["Done"],
      terminal: {
        address: "jjdr-zen-flow",
        name: "jjdr-zen-flow",
        labels: { "jjdr.worktree": "k:/repo-wt-zen-flow", "jjdr.agent": "agy" },
        argv: ["agy"],
        cwd: "K:\\repo-wt-zen-flow",
        state: "live",
        created_ms: 1000,
        screen: "",
        cols: 120,
        rows: 40,
        turn: 3,
        title: "agy",
        keep: true,
        status: { state: "done", msg: "Done" },
        status_ms: 3000,
      },
    } as unknown as EnrichedSession;

    useAppStore.setState({
      computed: {
        ...useAppStore.getState().computed,
        allSessions: [readySession],
      },
    });
    openFlowWorkspace({
      projectId: "p1",
      projectName: "jjdr",
      worktreePath: "K:\\repo-wt-zen-flow",
      branch: "feat/zen-flow",
      address: "jjdr-zen-flow",
      stage: "build",
      returnToZenInbox: true,
    });

    expect(useUiStore.getState().docTerminalSplitMode).toBe(true);
    const returned = completeZenFlowAndReturnToInbox({
      worktreePath: "K:\\repo-wt-zen-flow",
      address: "jjdr-zen-flow",
      toastMessage: "Returned",
    });

    expect(returned).toBe(true);
    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();
    expect(useUiStore.getState().docTerminalSplitMode).toBe(false);
    expect(useUiStore.getState().viewMode).toBe("zen");
    expect(useUiStore.getState().zenModeTab).toBe("inbox");
    expect(
      useUiStore.getState().zenDismissedStamps["wt::p1::k:/repo-wt-zen-flow"]
    ).toBeTruthy();
  });

  it("Alt+W opens classic Left-Doc on Flow worktrees while Alt+Shift+W and tryOpenFlowWorkspaceForWorktree open Flow", () => {
    useAppStore.setState({
      worktreesByProject: {
        p1: [
          {
            path: "K:\\repo-wt-test4",
            head: "abc",
            branch: "test4",
            is_main: false,
            is_bare: false,
            is_detached: false,
            is_merged: false,
            dirty_count: 0,
            added_lines: 0,
            deleted_lines: 0,
            changed_files: [],
            overlap_files: [],
          },
        ],
      },
    });
    useFlowStore.setState({
      flowsByWorktree: {
        "k:/repo-wt-test4": {
          version: 1,
          id: "f4",
          project_id: "p1",
          branch: "test4",
          goal: "Improve animation",
          current_stage: "plan",
          stages: {
            plan: { status: "awaiting_approval", doc_file: "01-plan.md", doc_revision: 1, doc_updated_ms: 2000 },
            build: { status: "pending", doc_file: null, doc_revision: 0 },
            self_review: { status: "pending", doc_file: "02-self-review.md", doc_revision: 0 },
            pr: { status: "pending", doc_file: "03-pr-draft.md", doc_revision: 0 },
            code_review: { status: "pending", doc_file: "04-pr-log.md", doc_revision: 0 },
            cleanup: { status: "pending", doc_file: "05-summary.md", doc_revision: 0 },
          },
          waiting_for_answer: false,
          created_ms: 1000,
          updated_ms: 2000,
        },
      },
    });
    useUiStore.setState({
      selectedCardKey: "wt::p1::k:/repo-wt-test4",
      viewMode: "radar",
    });

    // 1. Alt+W opens classic Left-Doc | Right-Terminal without hijacking into Flow
    expect(toggleDocTerminalSplitMode()).toBe(true);
    expect(useUiStore.getState().docTerminalSplitMode).toBe(true);
    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();

    // 2. Alt+Shift+W enters Flow mode on the same Flow worktree
    expect(toggleFlowWorkspaceSplitMode()).toBe(true);
    const ws = useFlowStore.getState().activeFlowWorkspace;
    expect(ws).not.toBeNull();
    expect(ws?.worktreePath).toBe("K:\\repo-wt-test4");
    expect(ws?.viewingStage).toBe("plan");
    expect(ws?.browseAllFiles).toBe(false);

    // 3. Alt+W while in Flow switches in-place to classic Left-Doc (`browseAllFiles: true`)
    expect(toggleDocTerminalSplitMode()).toBe(true);
    expect(useUiStore.getState().docTerminalSplitMode).toBe(true);
    expect(useFlowStore.getState().activeFlowWorkspace?.browseAllFiles).toBe(true);

    // 4. Second Alt+W closes split mode
    expect(toggleDocTerminalSplitMode()).toBe(false);
    expect(useUiStore.getState().docTerminalSplitMode).toBe(false);

    // 5. Double-click / Enter helper opens Flow only when worktree has a Flow
    expect(
      tryOpenFlowWorkspaceForWorktree({
        projectId: "p1",
        projectName: "jjdr",
        worktreePath: "K:\\repo-wt-nonflow",
        branch: "main",
      })
    ).toBe(false);
    expect(
      tryOpenFlowWorkspaceForWorktree({
        projectId: "p1",
        projectName: "jjdr",
        worktreePath: "K:\\repo-wt-test4",
        branch: "test4",
      })
    ).toBe(true);
    expect(useFlowStore.getState().activeFlowWorkspace?.viewingStage).toBe("plan");

    // 6. While in browseAllFiles (Alt+W from Flow A), switching selection to a non-Flow worktree B
    // makes Alt+Shift+W follow worktree B (not stale Flow A)
    useAppStore.setState({
      worktreesByProject: {
        p1: [
          ...(useAppStore.getState().worktreesByProject.p1 ?? []),
          {
            path: "K:\\repo-wt-nonflow",
            head: "def",
            branch: "feat/nonflow",
            is_main: false,
            is_bare: false,
            is_detached: false,
            is_merged: false,
            dirty_count: 0,
            added_lines: 0,
            deleted_lines: 0,
            changed_files: [],
            overlap_files: [],
          },
        ],
      },
    });
    expect(toggleDocTerminalSplitMode()).toBe(true); // Flow A -> browseAllFiles
    // 6a. Opening ad-hoc code/markdown targets in browseAllFiles and returning to Flow A clears both viewers
    useUiStore.setState({
      codeViewerTarget: {
        absolutePath: "K:\\repo-wt-test4\\src\\foo.ts",
        relativePath: "src/foo.ts",
        projectName: "jjdr",
        rootPath: "K:\\repo-wt-test4",
      },
      markdownViewerTarget: {
        absolutePath: "K:\\repo-wt-test4\\README.md",
        relativePath: "README.md",
        projectName: "jjdr",
        rootPath: "K:\\repo-wt-test4",
      },
    });
    const tickBeforeReturn =
      useFlowStore.getState().activeFlowWorkspace?.docVersionTick ?? 0;
    expect(toggleFlowWorkspaceSplitMode()).toBe(true);
    expect(useFlowStore.getState().activeFlowWorkspace?.browseAllFiles).toBe(false);
    expect(useUiStore.getState().codeViewerTarget).toBeNull();
    expect(useUiStore.getState().markdownViewerTarget).toBeNull();
    expect(
      useFlowStore.getState().activeFlowWorkspace?.docVersionTick ?? 0
    ).toBeGreaterThan(tickBeforeReturn);

    expect(toggleDocTerminalSplitMode()).toBe(true); // Flow A -> browseAllFiles again
    useUiStore.setState({ selectedCardKey: "wt::p1::k:/repo-wt-nonflow" });
    expect(toggleFlowWorkspaceSplitMode()).toBe(false);
    expect(useFlowStore.getState().activeFlowWorkspace?.browseAllFiles).toBe(true);
  });

  it("never misclassifies explicit security warnings or prose as Trust Folder prompts and guards empty paths", async () => {
    expect(
      isTrustFolderPromptVisible([
        "Critical security warning: untrusted command flags detected",
        "Do you trust the files in this folder?",
      ])
    ).toBe(false);
    expect(
      isTrustFolderPromptVisible([
        "Updated docs about Trust Folder and folder trust settings.",
      ])
    ).toBe(false);
    expect(findLiveAiSessionForWorktree("")).toBeNull();
    expect(findLiveAiSessionForWorktree("   ")).toBeNull();

    expect(isFlowPaneDispatchActive()).toBe(false);
    await expect(
      withFlowPaneDispatchGuard(async () => {
        expect(isFlowPaneDispatchActive()).toBe(true);
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    expect(isFlowPaneDispatchActive()).toBe(false);
  });

  it("completeZenFlowAndReturnToInbox acknowledges prior ready AI session even when a new_session was just launched", () => {
    const oldReadySession = {
      address: "jjdr-zen-old",
      projectId: "p1",
      projectName: "jjdr",
      projectColor: "#ec4899",
      worktreePath: "K:\\repo-wt-new-sess",
      branch: "feat/new-sess",
      agentLabel: "claude",
      bucket: "ready",
      elapsedMs: 1000,
      previewLines: ["Plan done"],
      terminal: {
        address: "jjdr-zen-old",
        name: "jjdr-zen-old",
        labels: { "jjdr.worktree": "k:/repo-wt-new-sess", "jjdr.agent": "claude" },
        argv: ["claude"],
        cwd: "K:\\repo-wt-new-sess",
        state: "live",
        created_ms: 1000,
        screen: "",
        cols: 120,
        rows: 40,
        turn: 2,
        title: "claude",
        keep: true,
        status: { state: "done", msg: "Plan ready" },
        status_ms: 2000,
      },
    } as unknown as EnrichedSession;

    const newWorkingSession = {
      ...oldReadySession,
      address: "jjdr-zen-new",
      bucket: "running",
      terminal: {
        ...oldReadySession.terminal,
        address: "jjdr-zen-new",
        name: "jjdr-zen-new",
        turn: 0,
        status: { state: "working", msg: "Building..." },
        status_ms: 3000,
      },
    } as unknown as EnrichedSession;

    useAppStore.setState({
      computed: {
        ...useAppStore.getState().computed,
        allSessions: [newWorkingSession, oldReadySession],
      },
    });
    openFlowWorkspace({
      projectId: "p1",
      projectName: "jjdr",
      worktreePath: "K:\\repo-wt-new-sess",
      branch: "feat/new-sess",
      address: "jjdr-zen-old",
      stage: "plan",
      returnToZenInbox: true,
    });

    const returned = completeZenFlowAndReturnToInbox({
      worktreePath: "K:\\repo-wt-new-sess",
      address: "jjdr-zen-new",
      toastMessage: "New session dispatched",
    });
    expect(returned).toBe(true);
    expect(useAppStore.getState().ackTurns["jjdr-zen-old"]).toBe(2);
    expect(useUiStore.getState().zenDismissedStamps["wt::p1::k:/repo-wt-new-sess"]).toBeTruthy();
  });

  it("cleanupFlowWorkspaceOnDocSplitExit suppresses instant Zen Inbox auto-reopen for ready Flow cards while preserving future triggers", () => {
    const flow: FlowState = {
      version: 1,
      id: "f-nav",
      project_id: "p1",
      branch: "feat/nav",
      goal: "Exit Alt+W cleanly",
      current_stage: "plan",
      stages: {
        plan: { status: "awaiting_approval", doc_file: "01-plan.md", doc_revision: 1 },
        build: { status: "pending", doc_file: null, doc_revision: 0 },
        self_review: { status: "pending", doc_file: "02-self-review.md", doc_revision: 0 },
        pr: { status: "pending", doc_file: "03-pr-draft.md", doc_revision: 0 },
        code_review: { status: "pending", doc_file: "04-pr-log.md", doc_revision: 0 },
        cleanup: { status: "pending", doc_file: "05-summary.md", doc_revision: 0 },
      },
      waiting_for_answer: false,
      created_ms: 1000,
      updated_ms: 2000,
    };

    const readySession = {
      address: "jjdr-nav",
      projectId: "p1",
      projectName: "jjdr",
      projectColor: "#ec4899",
      worktreePath: "K:\\repo-wt-nav",
      branch: "feat/nav",
      agentLabel: "agy",
      bucket: "ready",
      elapsedMs: 1000,
      previewLines: ["Plan ready"],
      terminal: {
        address: "jjdr-nav",
        name: "jjdr-nav",
        labels: { "jjdr.worktree": "k:/repo-wt-nav", "jjdr.agent": "agy" },
        argv: ["agy"],
        cwd: "K:\\repo-wt-nav",
        state: "live",
        created_ms: 1000,
        screen: "",
        cols: 120,
        rows: 40,
        turn: 2,
        title: "agy",
        keep: true,
        status: { state: "done", msg: "Plan ready" },
        status_ms: 2000,
      },
    } as unknown as EnrichedSession;

    useAppStore.setState({
      computed: {
        ...useAppStore.getState().computed,
        allSessions: [readySession],
      },
    });
    useFlowStore.getState().upsertFlow("K:\\repo-wt-nav", flow);

    // Opened manually from Radar (zenAutoOpenedStamps is empty)
    openFlowWorkspace({
      projectId: "p1",
      projectName: "jjdr",
      worktreePath: "K:\\repo-wt-nav",
      branch: "feat/nav",
      address: "jjdr-nav",
      stage: "plan",
      returnToZenInbox: false,
    });
    expect(useUiStore.getState().docTerminalSplitMode).toBe(true);

    // Simulate navigating from Alt+W directly to Zen Inbox (Ctrl+3 / Ctrl+Shift+D)
    useUiStore.setState({ docTerminalSplitMode: false, viewMode: "zen", zenModeTab: "inbox" });
    cleanupFlowWorkspaceOnDocSplitExit("zen", "inbox");

    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();
    // ZenModeView mounting immediately afterward must NOT snap Alt+W back open for the same stamp
    expect(
      tryAutoOpenZenFlowCard(readySession, "wt::p1::k:/repo-wt-nav", flow)
    ).toBe(false);
    expect(useUiStore.getState().docTerminalSplitMode).toBe(false);

    // Navigating to Radar while running does NOT suppress future Zen auto-open
    useFlowStore.setState({ zenAutoOpenedStamps: {} });
    const runningSession = { ...readySession, bucket: "running" } as unknown as EnrichedSession;
    useAppStore.setState({
      computed: {
        ...useAppStore.getState().computed,
        allSessions: [runningSession],
      },
    });
    openFlowWorkspace({
      projectId: "p1",
      projectName: "jjdr",
      worktreePath: "K:\\repo-wt-nav",
      branch: "feat/nav",
      address: "jjdr-nav",
      stage: "plan",
      returnToZenInbox: false,
    });
    useUiStore.setState({ docTerminalSplitMode: false, viewMode: "zen", zenModeTab: "inbox" });
    cleanupFlowWorkspaceOnDocSplitExit("zen", "inbox");
    expect(useFlowStore.getState().zenAutoOpenedStamps).toEqual({});
  });

  it("dispatchFlowPromptToSession prefers lastAgentByWorktree over project default_agent when restarting and honors explicit customAgent", async () => {
    useAppStore.setState({
      projects: [
        {
          id: "p1",
          name: "jjdr",
          repo_path: "K:/repo",
          color: "#ec4899",
          default_branch: "main",
          default_agent: "gemini",
          bootstrap: { copy_files: [] },
          group: "Default",
        },
      ],
      terminals: {},
      lastAgentByWorktree: {
        "k:/repo-wt-codex": ["codex", "--no-daemon", "--no-alt-screen"],
      },
    });
    mockFlowLaunchSession.mockResolvedValueOnce("t-flow-codex");

    const addr1 = await dispatchFlowPromptToSession({
      projectId: "p1",
      worktreePath: "K:\\repo-wt-codex",
      branch: "feat/codex",
      currentAddress: null,
      promptInstruction: "Continue plan",
      sessionMode: "same_session",
    });
    expect(addr1).toBe("t-flow-codex");
    expect(mockFlowLaunchSession).toHaveBeenCalledWith(
      expect.objectContaining({
        argv: ["codex", "--no-daemon", "--no-alt-screen"],
      })
    );

    mockFlowLaunchSession.mockResolvedValueOnce("t-flow-custom");
    const addr2 = await dispatchFlowPromptToSession({
      projectId: "p1",
      worktreePath: "K:\\repo-wt-codex",
      branch: "feat/codex",
      currentAddress: null,
      promptInstruction: "Use claude explicitly",
      sessionMode: "new_session",
      customAgent: "claude",
    });
    expect(addr2).toBe("t-flow-custom");
    expect(mockFlowLaunchSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ argv: ["claude"] })
    );
  });
});
