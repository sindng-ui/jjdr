import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { RuntimePerfStats, WorktreeInfo } from "../types/domain";
import { isTauriRuntime } from "./tauriBridge";

export async function getRuntimePerfStats(): Promise<RuntimePerfStats | null> {
  if (!isTauriRuntime()) return null;
  return invoke<RuntimePerfStats>("get_runtime_perf_stats");
}

export interface BatchRemoveWorktreeInput {
  project_id: string;
  worktree_path: string;
  branch_name?: string;
  force: boolean;
  delete_branch: boolean;
  terminal_addresses: string[];
}

export interface WorktreeBatchTeardownItemResult {
  project_id: string;
  worktree_path: string;
  branch_name: string;
  ok: boolean;
  error: string | null;
}

export interface WorktreeBatchTeardownResultEvent {
  items: WorktreeBatchTeardownItemResult[];
  worktrees_by_project: Record<string, WorktreeInfo[]>;
}

/**
 * Terminates and removes ALL AI and shell terminals across all worktrees
 * without touching any git worktrees, branches, or files on disk.
 * Returns the number of live sessions terminated.
 */
export async function killAllTerminals(): Promise<number> {
  if (!isTauriRuntime()) return 0;
  return invoke<number>("kill_all_terminals");
}

/**
 * Tears down multiple worktrees safely in the background:
 * - Refuses ROOT repo paths
 * - Kills all terminals up-front in parallel
 * - Removes worktrees sequentially per Git repository to avoid `.git` lock contention
 */
export async function teardownWorktreesBatch(
  items: BatchRemoveWorktreeInput[]
): Promise<void> {
  if (!isTauriRuntime() || items.length === 0) return;
  return invoke<void>("teardown_worktrees_batch", { items });
}

export async function listenWorktreeBatchTeardownResult(
  handler: (event: WorktreeBatchTeardownResultEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<WorktreeBatchTeardownResultEvent>(
    "jjdr:worktree-batch-teardown-result",
    (ev) => handler(ev.payload)
  );
}
