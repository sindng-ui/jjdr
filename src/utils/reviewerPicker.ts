import type { ReviewRequestWithAssignments } from "../types/domain";
import { normalizeGithubHandle, normalizeRepoKey } from "./teamReviews";

/**
 * Resolves normalized, deduplicated favorite GitHub reviewer handles for quick-pick chips.
 * Excludes only `myGithubId` and `prAuthorId`.
 *
 * Invariant: NEVER filter out `already_requested` reviewers here — users rely on favorite chips
 * staying visible even on PRs with existing requests (e.g. tier upgrades, re-requests, CODEOWNERS).
 */
export function resolveFavoriteQuickPicks(
  favoriteHandles: readonly string[],
  myGithubId?: string | null,
  prAuthorId?: string | null
): string[] {
  const me = normalizeGithubHandle(myGithubId);
  const prAuthor = normalizeGithubHandle(prAuthorId);
  const seen = new Set<string>();
  const out: string[] = [];

  for (const raw of favoriteHandles) {
    const norm = normalizeGithubHandle(raw);
    if (!norm || norm === me || norm === prAuthor || seen.has(norm)) {
      continue;
    }
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

/**
 * Determines the initial expansion state of the full repository reviewers list when the modal opens.
 * - 0 favorites -> expanded (`true`) so new repos immediately show assignable teammates and stay open
 *   while the user pins their first several favorites in the same modal session.
 * - 1+ favorites -> collapsed (`false`) for a clean favorites-first modal with 0-DOM / 0-API overhead.
 */
export function resolveInitialAllReviewersExpanded(
  favoriteQuickPicksCount: number
): boolean {
  return favoriteQuickPicksCount === 0;
}

/**
 * Determines whether the full repository reviewers panel (`ReviewerCandidateList`) should be mounted.
 */
export function shouldShowAllReviewersPanel(opts: {
  hasFavorites: boolean;
  userExpandedAll: boolean;
  query: string;
}): boolean {
  return (
    !opts.hasFavorites ||
    opts.userExpandedAll ||
    opts.query.trim().length > 0
  );
}

/**
 * Determines whether `listRepoReviewers` should be lazily fetched now.
 * Returns `false` while the modal is synchronizing a newly opened/switched target or while
 * the full directory panel is collapsed (0 GitHub API calls on normal opens).
 */
export function shouldLazyFetchRepoReviewers(opts: {
  isTargetSynced?: boolean;
  showAllPanel: boolean;
  hasLoadedRepoList: boolean;
  loadingList: boolean;
}): boolean {
  return (
    opts.isTargetSynced !== false &&
    opts.showAllPanel &&
    !opts.hasLoadedRepoList &&
    !opts.loadingList
  );
}

/**
 * Returns a stable sorted comma-joined key of lowercase reviewer handles currently
 * requested via jjdr (`status === "requested"`) on the matching PR in `authoredReviews`.
 *
 * Intentionally ignores raw GitHub `pr.requested_reviewers` (CODEOWNERS / PR-creation defaults)
 * so default reviewers are never mislabeled as already requested in jjdr.
 */
export function collectJjdrRequestedReviewers(
  authoredReviews: readonly ReviewRequestWithAssignments[],
  repoUrl: string,
  prNumber: number
): string {
  const candRepo = normalizeRepoKey(repoUrl);
  if (!candRepo || authoredReviews.length === 0) return "";
  let matched: ReviewRequestWithAssignments | null = null;
  for (const r of authoredReviews) {
    if (
      r.request.pr_number === prNumber &&
      normalizeRepoKey(r.request.repo_url) === candRepo
    ) {
      if (!matched || r.request.created_ms > matched.request.created_ms) {
        matched = r;
      }
    }
  }
  if (!matched) return "";
  const ids: string[] = [];
  for (const a of matched.assignments) {
    if (a.status === "requested") {
      const norm = normalizeGithubHandle(a.reviewer_id);
      if (norm && !ids.includes(norm)) {
        ids.push(norm);
      }
    }
  }
  if (ids.length === 0) return "";
  ids.sort();
  return ids.join(",");
}

/**
 * Builds an O(1) lookup map from `${normalizeRepoKey(repo_url)}#${pr_number}` to sorted
 * lowercase reviewer handles currently in `status === "requested"` in jjdr `authoredReviews`.
 */
export function buildJjdrRequestedByPrMap(
  authoredReviews: readonly ReviewRequestWithAssignments[]
): Map<string, string[]> {
  const latestCreatedByKey = new Map<string, number>();
  const out = new Map<string, string[]>();
  for (const item of authoredReviews) {
    const repoKey = normalizeRepoKey(item.request.repo_url);
    if (!repoKey) continue;
    const key = `${repoKey}#${item.request.pr_number}`;
    const prevCreated = latestCreatedByKey.get(key);
    if (prevCreated !== undefined && item.request.created_ms <= prevCreated) {
      continue;
    }
    latestCreatedByKey.set(key, item.request.created_ms);
    const ids: string[] = [];
    for (const a of item.assignments) {
      if (a.status === "requested") {
        const norm = normalizeGithubHandle(a.reviewer_id);
        if (norm && !ids.includes(norm)) {
          ids.push(norm);
        }
      }
    }
    if (ids.length > 0) {
      ids.sort();
      out.set(key, ids);
    } else {
      out.delete(key);
    }
  }
  return out;
}
