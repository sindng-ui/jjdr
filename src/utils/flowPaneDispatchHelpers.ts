import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import {
  flowSetAutopilot,
  flowUpdateAutopilot,
} from "../services/tauriFlowBridge";
import { buildFlowDocAbsPath } from "./flowMachine";
import { markAutopilotManualResume } from "./flowAutopilot";
import { normalizePath } from "../workers/dashboardLogic";
import type { FlowCandidateDoc, FlowState } from "../types/flow";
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

export function sameCandidateDocs(
  a: readonly FlowCandidateDoc[],
  b: readonly FlowCandidateDoc[]
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].relative_path !== b[i].relative_path ||
      a[i].updated_ms !== b[i].updated_ms ||
      a[i].size_bytes !== b[i].size_bytes ||
      (a[i].title_preview ?? null) !== (b[i].title_preview ?? null)
    ) {
      return false;
    }
  }
  return true;
}

export async function runSetFlowAutopilot(
  worktreePath: string,
  enabled: boolean
): Promise<void> {
  const showToast = useUiStore.getState().showToast;
  try {
    const updated = await flowSetAutopilot(worktreePath, enabled);
    useFlowStore.getState().upsertFlow(worktreePath, updated);
    showToast(
      enabled
        ? "⚡ Flow 자동 진행(Autopilot)을 켰습니다."
        : "Flow 자동 진행(Autopilot)을 껐습니다.",
      "info",
      2400
    );
  } catch (err) {
    showToast(String(err), "error");
  }
}

export async function runPauseFlowAutopilot(
  worktreePath: string,
  reason = "user_paused"
): Promise<void> {
  const showToast = useUiStore.getState().showToast;
  try {
    const updated = await flowUpdateAutopilot({
      worktree_path: worktreePath,
      action: "pause",
      reason,
      auto_resumable: false,
    });
    useFlowStore.getState().upsertFlow(worktreePath, updated);
    showToast("Flow 자동 진행을 일시정지했습니다.", "info", 2200);
  } catch (err) {
    showToast(String(err), "error");
  }
}

export async function runResumeFlowAutopilot(
  worktreePath: string
): Promise<void> {
  const showToast = useUiStore.getState().showToast;
  try {
    const updated = await flowUpdateAutopilot({
      worktree_path: worktreePath,
      action: "resume",
      reset_fix_attempts: true,
    });
    markAutopilotManualResume(normalizePath(worktreePath));
    useFlowStore.getState().upsertFlow(worktreePath, updated);
    showToast("⚡ Flow 자동 진행을 다시 시작했습니다.", "info", 2200);
  } catch (err) {
    showToast(String(err), "error");
  }
}
