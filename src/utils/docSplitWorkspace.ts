import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import { toggleCompanionWindowMode } from "../services/tauriCompanionBridge";
import { isPlainShellTerminal, normalizePath } from "../workers/dashboardLogic";
import { pickPreferredWorktreeSession } from "./worktreeSessions";
import {
  cleanupFlowWorkspaceOnDocSplitExit,
  openFlowWorkspace,
} from "./flowWorkspace";

export interface ActiveWorktreeScope {
  projectId: string;
  projectName: string;
  repoPath: string;
  worktreePath: string;
  branch: string;
}

/**
 * 0-step smart worktree binding for Alt+W Document | Terminal split mode:
 * 1) Currently attached live terminal's worktree
 * 2) Currently selected board card's worktree
 * 3) Top active live AI session's worktree (or saved board focus)
 * 4) First registered project's main worktree
 */
export function resolveSmartActiveWorktreeScope(): ActiveWorktreeScope | null {
  const ui = useUiStore.getState();
  const app = useAppStore.getState();
  const { projects, worktreesByProject, computed } = app;

  const buildFromProjectWt = (
    projectId: string,
    normWtPath?: string
  ): ActiveWorktreeScope | null => {
    const proj = projects.find((p) => p.id === projectId);
    if (!proj) return null;
    const wts = worktreesByProject[proj.id] ?? [];
    const matchedWt = normWtPath
      ? wts.find((w) => normalizePath(w.path) === normWtPath)
      : wts.find((w) => w.is_main) ?? wts[0];
    return {
      projectId: proj.id,
      projectName: proj.name,
      repoPath: proj.repo_path,
      worktreePath: matchedWt?.path ?? proj.repo_path,
      branch: matchedWt?.branch || proj.default_branch || "main",
    };
  };

  if (ui.attachedAddress) {
    const sess = computed.allSessions.find(
      (s) => s.address === ui.attachedAddress
    );
    if (sess?.projectId) {
      const scope = buildFromProjectWt(
        sess.projectId,
        normalizePath(sess.worktreePath)
      );
      if (scope) return scope;
    }
  }

  if (ui.selectedCardKey && ui.selectedCardKey.startsWith("wt::")) {
    const rest = ui.selectedCardKey.slice(4);
    const sep = rest.indexOf("::");
    if (sep > 0) {
      const pid = rest.slice(0, sep);
      const normWt = rest.slice(sep + 2);
      const scope = buildFromProjectWt(pid, normWt);
      if (scope) return scope;
    }
  }

  const preferredAddr = ui.savedBoardFocus?.attachedAddress ?? ui.selectedAddress;
  if (preferredAddr) {
    const sess = computed.allSessions.find((s) => s.address === preferredAddr);
    if (sess?.projectId) {
      const scope = buildFromProjectWt(
        sess.projectId,
        normalizePath(sess.worktreePath)
      );
      if (scope) return scope;
    }
  }

  const firstAi =
    computed.allSessions.find(
      (s) => s.projectId && !isPlainShellTerminal(s.terminal)
    ) ?? computed.allSessions.find((s) => s.projectId);
  if (firstAi?.projectId) {
    const scope = buildFromProjectWt(
      firstAi.projectId,
      normalizePath(firstAi.worktreePath)
    );
    if (scope) return scope;
  }

  if (projects.length > 0) {
    return buildFromProjectWt(projects[0].id);
  }
  return null;
}

function findBestTerminalToAttach(): string | null {
  const ui = useUiStore.getState();
  const allSessions = useAppStore.getState().computed.allSessions;
  const liveSessions = allSessions.filter((s) => s.terminal.state === "live");
  if (liveSessions.length === 0) return null;

  const docRoot =
    ui.markdownViewerTarget?.rootPath ?? ui.codeViewerTarget?.rootPath ?? null;
  if (docRoot) {
    const normDocRoot = normalizePath(docRoot);
    if (normDocRoot) {
      const docSessions = liveSessions.filter(
        (s) => normalizePath(s.worktreePath) === normDocRoot
      );
      if (docSessions.length > 0) {
        const picked = pickPreferredWorktreeSession(
          docSessions,
          ui.selectedAddress ?? ui.savedBoardFocus?.attachedAddress ?? null
        );
        return (picked ?? docSessions[0]).address;
      }
    }
  }

  if (ui.selectedAddress) {
    const exact = liveSessions.find((s) => s.address === ui.selectedAddress);
    if (exact) return exact.address;
  }

  if (ui.selectedCardKey && ui.selectedCardKey.startsWith("wt::")) {
    const rest = ui.selectedCardKey.slice(4);
    const sep = rest.indexOf("::");
    if (sep > 0) {
      const pid = rest.slice(0, sep);
      const normWt = rest.slice(sep + 2);
      const cardSessions = liveSessions.filter(
        (s) => s.projectId === pid && normalizePath(s.worktreePath) === normWt
      );
      const picked = pickPreferredWorktreeSession(
        cardSessions,
        ui.lastSessionByCardKey[ui.selectedCardKey] ?? null
      );
      if (picked) return picked.address;
    }
  }

  if (ui.savedBoardFocus?.attachedAddress) {
    const saved = liveSessions.find(
      (s) => s.address === ui.savedBoardFocus?.attachedAddress
    );
    if (saved) return saved.address;
  }

  const ai = liveSessions.find((s) => !isPlainShellTerminal(s.terminal));
  return (ai ?? liveSessions[0]).address;
}

/**
 * Explicitly exits the Document | Terminal split workspace (whether in classic Left-Doc
 * or Flow mode), restoring Zen Inbox if the workspace was entered from Zen.
 */
export function closeDocTerminalSplitMode(): void {
  const ui = useUiStore.getState();
  const flowStore = useFlowStore.getState();
  const shouldReturnZen = Boolean(
    flowStore.activeFlowWorkspace?.returnToZenInbox
  );
  cleanupFlowWorkspaceOnDocSplitExit(
    shouldReturnZen ? "zen" : ui.viewMode,
    shouldReturnZen ? "inbox" : ui.zenModeTab,
    { suppressOtherPendingFlows: true }
  );
  useUiStore.setState({
    docTerminalSplitMode: false,
    codeViewerTarget: null,
    codeViewerDocked: false,
    markdownViewerTarget: null,
  });
  if (shouldReturnZen) {
    useUiStore.getState().returnToZenInbox();
  }
}

/**
 * Toggles the Alt+W classic Document (left) | Terminal (right) split workspace mode.
 * - Closed → always opens classic Left-Doc | Right-Terminal (even on Flow worktrees).
 * - Open in Flow mode → switches in-place to classic Left-Doc | Right-Terminal
 *   (`browseAllFiles: true`, preserving `returnToZenInbox`).
 * - Open in classic Left-Doc mode → closes split mode cleanly.
 */
export function toggleDocTerminalSplitMode(
  expandIfCompanion?: () => void
): boolean {
  const ui = useUiStore.getState();

  if (ui.docTerminalSplitMode) {
    const flowStore = useFlowStore.getState();
    const activeWs = flowStore.activeFlowWorkspace;
    const isShowingFlowShell = Boolean(
      activeWs &&
        !activeWs.browseAllFiles &&
        flowStore.flowsByWorktree[normalizePath(activeWs.worktreePath)]
    );
    if (isShowingFlowShell) {
      flowStore.setFlowBrowseAllFiles(true);
      useUiStore.setState({
        markdownViewerTarget: null,
        codeViewerTarget: null,
      });
      return true;
    }
    closeDocTerminalSplitMode();
    return false;
  }

  if (ui.companionMode) {
    if (expandIfCompanion) {
      expandIfCompanion();
    } else {
      void toggleCompanionWindowMode(false).catch(() => {});
    }
  }
  if (ui.viewMode === "reviews") {
    ui.setViewMode("radar");
  }

  const latest = useUiStore.getState();
  const appState = useAppStore.getState();
  const attachedIsLive = Boolean(
    latest.attachedAddress &&
      appState.terminals[latest.attachedAddress]?.state === "live"
  );
  if (!latest.terminalDrawerOpen) {
    const docRoot =
      latest.markdownViewerTarget?.rootPath ??
      latest.codeViewerTarget?.rootPath ??
      null;
    const normDocRoot = docRoot ? normalizePath(docRoot) : "";
    let shouldRebindForDoc = false;
    if (normDocRoot && attachedIsLive && latest.attachedAddress) {
      const attachedSess = appState.computed.allSessions.find(
        (s) => s.address === latest.attachedAddress
      );
      const attachedMatchesDoc = Boolean(
        attachedSess && normalizePath(attachedSess.worktreePath) === normDocRoot
      );
      if (!attachedMatchesDoc) {
        shouldRebindForDoc = appState.computed.allSessions.some(
          (s) =>
            s.terminal.state === "live" &&
            normalizePath(s.worktreePath) === normDocRoot
        );
      }
    }
    if (!attachedIsLive || shouldRebindForDoc) {
      const bestAddr = findBestTerminalToAttach();
      if (bestAddr) {
        latest.setAttachedAddress(bestAddr);
      } else if (!attachedIsLive) {
        latest.detachToEmptyDrawer();
      }
    }
  }

  const flowStore = useFlowStore.getState();
  if (flowStore.activeFlowWorkspace !== null) {
    flowStore.setActiveFlowWorkspace(null);
  }
  latest.setDocTerminalSplitMode(true);
  return true;
}

/**
 * Returns from classic Left-Doc browsing (`browseAllFiles: true`) back to the active
 * Flow shell, clearing any ad-hoc code/markdown viewer targets so they never cover Flow.
 */
export function returnToFlowFromBrowseFiles(worktreePath: string): void {
  const flowStore = useFlowStore.getState();
  flowStore.setFlowBrowseAllFiles(false);
  useUiStore.setState({
    codeViewerTarget: null,
    markdownViewerTarget: null,
  });
  if (worktreePath) {
    flowStore.bumpFlowDocVersion(worktreePath);
  }
}

/**
 * Toggles Flow Left-Pane | Terminal split mode (`Alt+Shift+W`).
 * - Currently showing Flow shell → closes split mode cleanly.
 * - Currently in classic Left-Doc on the same Flow worktree → switches in-place back to Flow.
 * - Closed or other worktree → opens Flow workspace if the resolved worktree has an active Flow;
 *   otherwise shows an informational toast.
 */
export function toggleFlowWorkspaceSplitMode(
  expandIfCompanion?: () => void
): boolean {
  const ui = useUiStore.getState();
  const flowStore = useFlowStore.getState();
  const activeWs = flowStore.activeFlowWorkspace;
  const activeWsNorm = activeWs ? normalizePath(activeWs.worktreePath) : "";
  const isShowingFlowShell = Boolean(
    ui.docTerminalSplitMode &&
      activeWs &&
      !activeWs.browseAllFiles &&
      flowStore.flowsByWorktree[activeWsNorm]
  );

  if (isShowingFlowShell) {
    closeDocTerminalSplitMode();
    return false;
  }

  const smartScope = resolveSmartActiveWorktreeScope();
  const scope =
    smartScope ??
    (activeWs && flowStore.flowsByWorktree[activeWsNorm]
      ? {
          projectId: activeWs.projectId,
          projectName: activeWs.projectName,
          worktreePath: activeWs.worktreePath,
          branch: activeWs.branch,
        }
      : null);

  if (!scope) {
    ui.showToast(
      "현재 Worktree는 Flow 모드가 아닙니다 (우클릭 또는 Ctrl+K로 Flow 전환)",
      "info",
      2600
    );
    return false;
  }

  const normWt = normalizePath(scope.worktreePath);
  const flow = flowStore.flowsByWorktree[normWt] ?? null;
  if (!flow) {
    ui.showToast(
      "현재 Worktree는 Flow 모드가 아닙니다 (우클릭 또는 Ctrl+K로 Flow 전환)",
      "info",
      2600
    );
    return false;
  }

  if (ui.companionMode) {
    expandIfCompanion?.();
  }
  if (ui.viewMode === "reviews") {
    ui.setViewMode("radar");
  }

  if (
    ui.docTerminalSplitMode &&
    activeWs &&
    activeWsNorm === normWt &&
    activeWs.browseAllFiles
  ) {
    returnToFlowFromBrowseFiles(activeWs.worktreePath);
    return true;
  }

  openFlowWorkspace({
    projectId: scope.projectId,
    projectName: scope.projectName,
    worktreePath: scope.worktreePath,
    branch: scope.branch,
    address: ui.attachedAddress,
    stage: flow.current_stage,
    returnToZenInbox: ui.viewMode === "zen",
  });
  return true;
}

export type DocSplitEscapeOutcome =
  | "inactive"
  | "yield_suboverlay"
  | "closed_doc"
  | "exited_split";

/**
 * Handles `Escape` inside Alt+W Document | Terminal split workspace mode
 * (called when focus is outside XTerm and above-pane modals/inputs):
 * 1) If an inline Markdown or Code document is open:
 *    - Yield when an internal sub-overlay (find bar, mermaid zoom, outline,
 *      goto, peek drawer, symbol picker, hover card) is open so 1st Esc
 *      closes the sub-overlay first.
 *    - Otherwise close the document and return to the left workspace picker.
 * 2) If already on the left workspace picker (`좌문서 | 우터미널 워크스페이스`),
 *    exit Alt+W split mode cleanly.
 */
export function handleDocSplitEscape(): DocSplitEscapeOutcome {
  const ui = useUiStore.getState();
  if (!ui.docTerminalSplitMode) return "inactive";

  const flowStore = useFlowStore.getState();
  const activeFlowWs = flowStore.activeFlowWorkspace;
  if (activeFlowWs && !activeFlowWs.browseAllFiles) {
    if (activeFlowWs.editingDoc) {
      if (
        typeof document !== "undefined" &&
        document.querySelector(
          "[data-flow-doc-saving='true'], [data-flow-doc-dirty='true']"
        )
      ) {
        return "yield_suboverlay";
      }
      flowStore.setFlowEditingDoc(false);
      return "yield_suboverlay";
    }
    if (
      typeof document !== "undefined" &&
      document.querySelector("[data-flow-feedback-open='true']")
    ) {
      return "yield_suboverlay";
    }
    if (ui.codeViewerTarget) {
      if (
        typeof document !== "undefined" &&
        document.querySelector(
          "[data-code-viewer-suboverlay='true'], [data-viewer-find-open='true']"
        )
      ) {
        return "yield_suboverlay";
      }
      ui.setCodeViewerTarget(null);
      flowStore.bumpFlowDocVersion(activeFlowWs.worktreePath);
      return "closed_doc";
    }
    if (
      ui.markdownViewerTarget &&
      typeof document !== "undefined" &&
      document.querySelector(
        "[data-md-mermaid-zoom='true'], [data-md-find-open='true']"
      )
    ) {
      return "yield_suboverlay";
    }
    const shouldReturnZen = Boolean(activeFlowWs.returnToZenInbox);
    cleanupFlowWorkspaceOnDocSplitExit(
      shouldReturnZen ? "zen" : ui.viewMode,
      shouldReturnZen ? "inbox" : ui.zenModeTab,
      { suppressOtherPendingFlows: true }
    );
    useUiStore.setState({
      markdownViewerTarget: null,
      codeViewerTarget: null,
      codeViewerDocked: false,
      docTerminalSplitMode: false,
    });
    if (shouldReturnZen) {
      useUiStore.getState().returnToZenInbox();
    }
    return "exited_split";
  }

  if (ui.markdownViewerTarget) {
    if (
      typeof document !== "undefined" &&
      document.querySelector(
        "[data-md-mermaid-zoom='true'], [data-md-find-open='true']"
      )
    ) {
      return "yield_suboverlay";
    }
    ui.setMarkdownViewerTarget(null);
    return "closed_doc";
  }

  if (ui.codeViewerTarget) {
    if (
      typeof document !== "undefined" &&
      document.querySelector(
        "[data-code-viewer-suboverlay='true'], [data-viewer-find-open='true']"
      )
    ) {
      return "yield_suboverlay";
    }
    ui.setCodeViewerTarget(null);
    return "closed_doc";
  }

  const shouldReturnZen = Boolean(activeFlowWs?.returnToZenInbox);
  if (activeFlowWs) {
    cleanupFlowWorkspaceOnDocSplitExit(
      shouldReturnZen ? "zen" : ui.viewMode,
      shouldReturnZen ? "inbox" : ui.zenModeTab,
      { suppressOtherPendingFlows: true }
    );
  }
  useUiStore.setState({
    docTerminalSplitMode: false,
    markdownViewerTarget: null,
    codeViewerTarget: null,
    codeViewerDocked: false,
  });
  if (shouldReturnZen) {
    useUiStore.getState().returnToZenInbox();
  }
  return "exited_split";
}
