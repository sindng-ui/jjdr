import { normalizeGithubHandle } from "./teamReviews";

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
