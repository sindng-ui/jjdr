import { useUiStore } from "../store/useUiStore";
import {
  toggleDocTerminalSplitMode,
  toggleFlowWorkspaceSplitMode,
} from "./docSplitWorkspace";
import { stepLastSearchResult } from "./lastSearchResults";
import { joinFsPath } from "./workspaceSearch";

/**
 * Handles global code-intelligence & guide shortcuts (`Ctrl+T`, `Ctrl+/`, `?`, `F4`/`Shift+F4`)
 * extracted from `useGlobalShortcuts.ts` to keep that hook well under the 900-line ceiling.
 * Returns `true` if the event was handled.
 */
export function handleCodeIntelligenceGlobalShortcut(
  e: KeyboardEvent,
  inInput: boolean,
  inXterm: boolean,
  expandIfCompanion: () => void
): boolean {
  const ui = useUiStore.getState();

  // Alt+W: toggle classic Document (left) | Terminal (right) split workspace mode (including inside xterm)
  // Alt+Shift+W: toggle Flow left-pane | Terminal split workspace mode (including inside xterm)
  // Yield to WorkspaceSearchModal when open so Alt+W toggles whole-word search inside that modal.
  if (
    !ui.workspaceSearchOpen &&
    e.altKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    (e.key.toLowerCase() === "w" || e.code === "KeyW")
  ) {
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) {
      if (e.shiftKey) {
        toggleFlowWorkspaceSplitMode(expandIfCompanion);
      } else {
        toggleDocTerminalSplitMode(expandIfCompanion);
      }
    }
    return true;
  }

  // Ctrl+T (no Shift/Alt): Workspace Symbol Search (`#` mode in QuickFileModal)
  if (
    (e.ctrlKey || e.metaKey) &&
    !e.shiftKey &&
    !e.altKey &&
    (e.key.toLowerCase() === "t" || e.code === "KeyT")
  ) {
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return true;
    if (ui.quickFileOpen && ui.quickOpenInitialMode === "symbols") {
      ui.setQuickFileOpen(false);
    } else {
      ui.openQuickOpen("symbols");
      expandIfCompanion();
    }
    return true;
  }

  // Ctrl+/ (no Shift/Alt): Toggle Shortcuts & Feature Guide modal
  if (
    (e.ctrlKey || e.metaKey) &&
    !e.shiftKey &&
    !e.altKey &&
    (e.key === "/" || e.code === "Slash")
  ) {
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return true;
    if (ui.shortcutGuideOpen) {
      ui.setShortcutGuideOpen(false);
    } else {
      ui.openShortcutGuide(ui.codeViewerTarget ? "code" : "control");
      expandIfCompanion();
    }
    return true;
  }

  // `?` outside inputs & XTerm: open Shortcuts & Feature Guide
  if (
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    e.key === "?" &&
    !inInput &&
    !inXterm
  ) {
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) {
      ui.openShortcutGuide(ui.codeViewerTarget ? "code" : "control");
      expandIfCompanion();
    }
    return true;
  }

  // F4 / Shift+F4: Step to next/previous match from last Ctrl+Shift+F search
  if (e.key === "F4" && !e.ctrlKey && !e.metaKey && !e.altKey && !inXterm) {
    const stepped = stepLastSearchResult(e.shiftKey ? -1 : 1);
    if (!stepped) return false;
    e.preventDefault();
    e.stopPropagation();
    const { match, index, total, snapshot } = stepped;
    ui.setCodeViewerTarget({
      absolutePath: joinFsPath(snapshot.rootPath, match.relative_path),
      relativePath: match.relative_path,
      projectName: `${snapshot.projectName} / ${snapshot.branch}`,
      rootPath: snapshot.rootPath,
      projectId: snapshot.projectId,
      repoPath: snapshot.repoPath,
      initialLine: match.line,
      initialCol: match.col,
    });
    ui.showToast(
      `검색 결과 ${index + 1}/${total}: ${match.relative_path}:${match.line}`,
      "info",
      1500
    );
    expandIfCompanion();
    return true;
  }

  return false;
}
