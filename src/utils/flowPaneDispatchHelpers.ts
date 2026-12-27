import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import { buildFlowDocAbsPath } from "./flowMachine";
import { normalizePath } from "../workers/dashboardLogic";
import type { FlowState } from "../types/flow";
import type { TeardownModalTarget } from "../store/uiStoreTypes";

/**
 * Builds the TeardownModal target payload for a Flow worktree by scanning current app state.
 */
export function buildFlowTeardownTarget(
  projectId: string,
  worktreePath: string,
  branch: string
): TeardownModalTarget {
  const normWt = normalizePath(worktreePath);
  const app = useAppStore.getState();
  const wts = app.worktreesByProject[projectId] ?? [];
  const wt = wts.find((w) => normalizePath(w.path) === normWt);
  const addrs = app.computed.allSessions
    .filter((s) => normalizePath(s.worktreePath) === normWt)
    .map((s) => s.address);

  return {
    projectId,
    worktreePath,
    branch: wt?.branch || branch,
    dirtyCount: wt?.dirty_count ?? 0,
    isMerged: wt?.is_merged ?? false,
    terminalAddresses: addrs,
  };
}

/**
 * Opens or refreshes a stage's Markdown document target in the left Flow split pane
 * if the pane is still eligible (split open, not companion, not editing/browsing/code-viewing).
 */
export function syncStageDocTargetInUi(input: {
  worktreePath: string;
  projectName: string;
  docFilename: string;
  absPath?: string | null;
}): boolean {
  const { worktreePath, projectName, docFilename, absPath } = input;
  const ui = useUiStore.getState();
  const ws = useFlowStore.getState().activeFlowWorkspace;
  if (
    !ui.docTerminalSplitMode ||
    ui.companionMode ||
    ui.codeViewerTarget ||
    !ws ||
    ws.browseAllFiles ||
    ws.editingDoc ||
    normalizePath(ws.worktreePath) !== normalizePath(worktreePath)
  ) {
    return false;
  }

  useFlowStore.getState().bumpFlowDocVersion(worktreePath);
  const nextAbs = absPath ?? buildFlowDocAbsPath(worktreePath, docFilename);
  const nextRel = `.jjdr-flow/${docFilename}`;
  const curTarget = ui.markdownViewerTarget;
  if (
    !curTarget ||
    curTarget.absolutePath !== nextAbs ||
    curTarget.relativePath !== nextRel ||
    curTarget.rootPath !== worktreePath
  ) {
    ui.setMarkdownViewerTarget({
      absolutePath: nextAbs,
      relativePath: nextRel,
      projectName,
      rootPath: worktreePath,
    });
  }
  return true;
}

/**
 * Fallback instruction when resuming an interrupted stage without a dedicated FlowPromptKind.
 */
export function buildResumeFallbackPrompt(
  flow: Pick<FlowState, "pr_number" | "branch">
): string {
  return flow.pr_number
    ? `Continue working on PR #${flow.pr_number} (${flow.branch}). Check git status and address any remaining review items.`
    : `Continue working on branch ${flow.branch}. Check git status and summarize current progress.`;
}
