import { openInVsCode } from "../services/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";

/**
 * Resolves the active worktree (or project root) directory path for quick VS Code launch.
 * Priority: attached session worktree/cwd -> selected session worktree/cwd -> active project root -> first project root.
 */
export function resolveActiveWorktreePath(): string | null {
  const ui = useUiStore.getState();
  const app = useAppStore.getState();
  const allSessions = app.computed.allSessions;

  const targetAddr = ui.attachedAddress ?? ui.selectedAddress;
  if (targetAddr) {
    const session = allSessions.find((s) => s.address === targetAddr);
    const sessionPath =
      session?.worktree?.path?.trim() || session?.terminal.cwd?.trim();
    if (sessionPath) return sessionPath;
  }

  if (ui.selectedProjectId) {
    const activeProject = app.projects.find((p) => p.id === ui.selectedProjectId);
    if (activeProject?.repo_path?.trim()) {
      return activeProject.repo_path.trim();
    }
  }

  const firstRoot = app.projects[0]?.repo_path?.trim();
  return firstRoot || null;
}

export async function openWorktreeInVscode(path?: string | null): Promise<void> {
  const showToast = useUiStore.getState().showToast;
  const resolved = path?.trim() || resolveActiveWorktreePath();
  if (!resolved) {
    showToast("열 수 있는 프로젝트 또는 Worktree가 없습니다.", "info");
    return;
  }
  try {
    await openInVsCode(resolved);
  } catch (err) {
    showToast(`VS Code 열기 실패: ${String(err)}`, "error");
  }
}
