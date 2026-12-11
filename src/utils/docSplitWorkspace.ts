import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import { isPlainShellTerminal, normalizePath } from "../workers/dashboardLogic";
import { pickPreferredWorktreeSession } from "./worktreeSessions";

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
 * Toggles the Alt+W Document (left) | Terminal (right) split workspace mode.
 * - Entering: expands Companion if needed, exits Reviews if active, ensures right
 *   terminal drawer is open, and always lands on the left workspace home picker
 *   unless a modal viewer is already actively open right now.
 * - Exiting: restores the previous board/zen view with the terminal drawer intact
 *   and closes the document targets without popping a modal overlay.
 */
export function toggleDocTerminalSplitMode(
  expandIfCompanion?: () => void
): boolean {
  const ui = useUiStore.getState();

  if (ui.docTerminalSplitMode) {
    ui.setDocTerminalSplitMode(false);
    if (ui.codeViewerTarget) ui.setCodeViewerTarget(null);
    if (ui.markdownViewerTarget) ui.setMarkdownViewerTarget(null);
    return false;
  }

  if (ui.companionMode) {
    expandIfCompanion?.();
  }
  if (ui.viewMode === "reviews") {
    ui.setViewMode("radar");
  }

  const latest = useUiStore.getState();
  if (!latest.terminalDrawerOpen && !latest.attachedAddress) {
    const bestAddr = findBestTerminalToAttach();
    if (bestAddr) {
      latest.setAttachedAddress(bestAddr);
    } else {
      latest.detachToEmptyDrawer();
    }
  }

  latest.setDocTerminalSplitMode(true);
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

  ui.setDocTerminalSplitMode(false);
  return "exited_split";
}
