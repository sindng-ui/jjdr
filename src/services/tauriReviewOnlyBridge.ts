import { invoke } from "@tauri-apps/api/core";
import type { RepolessCacheStats } from "../types/domain";
import type { WindowBoundsSnapshot } from "./tauriCompanionBridge";
import { isTauriRuntime } from "./tauriBridge";

export async function windowApplyReviewOnlyMode(
  active: boolean,
  savedBounds?: WindowBoundsSnapshot | null
): Promise<WindowBoundsSnapshot> {
  if (!isTauriRuntime()) {
    return {
      x: null,
      y: null,
      width: active ? 460 : 1380,
      height: active ? 760 : 860,
      maximized: false,
    };
  }
  return invoke<WindowBoundsSnapshot>("window_apply_review_only_mode", {
    active,
    savedBounds: savedBounds ?? null,
  });
}

export async function windowSetReviewTerminalExpanded(
  expanded: boolean,
  savedCompact?: WindowBoundsSnapshot | null
): Promise<WindowBoundsSnapshot> {
  if (!isTauriRuntime()) {
    return {
      x: null,
      y: null,
      width: 460,
      height: 760,
      maximized: false,
    };
  }
  return invoke<WindowBoundsSnapshot>("window_set_review_terminal_expanded", {
    expanded,
    savedCompact: savedCompact ?? null,
  });
}

export async function getRepolessCacheStats(): Promise<RepolessCacheStats> {
  if (!isTauriRuntime()) {
    return { repo_count: 0, worktree_count: 0, total_bytes: 0 };
  }
  return invoke<RepolessCacheStats>("get_repoless_cache_stats");
}

export async function clearRepolessRepoCache(): Promise<number> {
  if (!isTauriRuntime()) return 0;
  return invoke<number>("clear_repoless_repo_cache");
}
