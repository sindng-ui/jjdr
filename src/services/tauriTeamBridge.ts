import { invoke } from "@tauri-apps/api/core";
import type { ReviewModelTier } from "../types/domain";

/**
 * Atomic batch author re-request for multiple reviewers on the same PR.
 * Performs a single PR body marker update and single GitHub reviewer assignment call.
 */
export async function rerequestAuthoredTeamReviews(
  repoUrl: string,
  prNumber: number,
  reviewerIds: string[],
  reviewerTiers?: Record<string, ReviewModelTier> | null
): Promise<void> {
  return invoke<void>("rerequest_authored_team_reviews", {
    repoUrl,
    prNumber,
    reviewerIds,
    reviewerTiers: reviewerTiers ?? null,
  });
}
