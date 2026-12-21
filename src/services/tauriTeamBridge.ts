import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  RerequestTeamReviewResult,
  ReviewModelTier,
  WorktreeCardMeta,
} from "../types/domain";
import { isTauriRuntime } from "./tauriBridge";

export interface TeamWorktreeRemovedEvent {
  project_id: string;
  worktree_path: string;
}

/**
 * Subscribes to immediate single-worktree removal events emitted when an ephemeral
 * auto-review worktree finishes deleting (bypasses the 5s bulk dirty refresh cooldown).
 */
export async function listenTeamWorktreeRemoved(
  cb: (ev: TeamWorktreeRemovedEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<TeamWorktreeRemovedEvent>("jjdr:team-worktree-removed", (e) =>
    cb(e.payload)
  );
}

/**
 * Atomic batch author re-request for multiple reviewers on the same PR.
 * Performs a single PR body marker update and single GitHub reviewer assignment call.
 */
export async function rerequestAuthoredTeamReviews(
  repoUrl: string,
  prNumber: number,
  reviewerIds: string[],
  reviewerTiers?: Record<string, ReviewModelTier> | null,
  force?: boolean
): Promise<RerequestTeamReviewResult> {
  return invoke<RerequestTeamReviewResult>("rerequest_authored_team_reviews", {
    repoUrl,
    prNumber,
    reviewerIds,
    reviewerTiers: reviewerTiers ?? null,
    force: force ?? false,
  });
}

/**
 * Immediately launches a backoff-deferred incoming auto-review job without waiting
 * for its scheduled exponential backoff timer to expire.
 */
export async function retryAutoReviewNow(requestId: string): Promise<void> {
  return invoke<void>("retry_auto_review_now", { requestId });
}

/** Pure in-memory read of persisted `worktree_meta` (zero disk I/O, zero `herdr` RPC, zero poller wakeup). */
export async function getWorktreeMeta(): Promise<
  Record<string, WorktreeCardMeta>
> {
  if (!isTauriRuntime()) return {};
  return invoke<Record<string, WorktreeCardMeta>>("get_worktree_meta");
}
