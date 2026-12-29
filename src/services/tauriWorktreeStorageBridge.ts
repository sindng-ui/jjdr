import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./tauriBridge";
import type {
  ProjectsStorageSnapshot,
  VolumeStorageInfo,
  WorktreeRootValidation,
  WorktreeTargetPreview,
  WorktreeTrashCleanupResult,
} from "../types/worktreeStorage";

export async function inspectPathStorage(
  path: string
): Promise<VolumeStorageInfo | null> {
  if (!isTauriRuntime() || !path.trim()) return null;
  return invoke<VolumeStorageInfo | null>("inspect_path_storage", { path });
}

export async function validateWorktreeRoot(
  path: string
): Promise<WorktreeRootValidation> {
  if (!isTauriRuntime()) {
    return {
      ok: true,
      normalized_path: path.trim(),
      error: null,
      warnings: [],
      storage: null,
    };
  }
  return invoke<WorktreeRootValidation>("validate_worktree_root", { path });
}

export async function previewWorktreeTarget(
  projectId: string,
  branchName: string
): Promise<WorktreeTargetPreview | null> {
  if (!isTauriRuntime() || !projectId) return null;
  return invoke<WorktreeTargetPreview>("preview_worktree_target", {
    projectId,
    branchName,
  });
}

export async function inspectProjectsStorage(): Promise<ProjectsStorageSnapshot> {
  if (!isTauriRuntime()) {
    return { global_root: null, by_project_id: {} };
  }
  return invoke<ProjectsStorageSnapshot>("inspect_projects_storage");
}

export async function cleanupWorktreeTrashDirs(
  extraRoots?: string[]
): Promise<WorktreeTrashCleanupResult> {
  if (!isTauriRuntime()) {
    return { removed_count: 0, remaining_count: 0, scanned_roots: [] };
  }
  const cleanedExtras = extraRoots
    ?.map((s) => s.trim())
    .filter((s) => s.length > 0);
  return invoke<WorktreeTrashCleanupResult>("cleanup_worktree_trash_dirs", {
    extraRoots:
      cleanedExtras && cleanedExtras.length > 0 ? cleanedExtras : undefined,
  });
}
