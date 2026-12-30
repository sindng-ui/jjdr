import { describe, expect, it } from "vitest";
import {
  resolveFavoriteQuickPicks,
  resolveInitialAllReviewersExpanded,
  shouldLazyFetchRepoReviewers,
  shouldShowAllReviewersPanel,
} from "./reviewerPicker";

describe("reviewerPicker pure helpers", () => {
  it("resolveFavoriteQuickPicks preserves all favorite reviewers (never hiding already-requested), deduplicates, and excludes self/author", () => {
    const picks = resolveFavoriteQuickPicks(
      ["@Alice", "bob", "ALICE", "my-id", "prAuthor", "  ", "@carol"],
      "MY-ID",
      "@PRAuthor"
    );
    expect(picks).toEqual(["alice", "bob", "carol"]);

    // Even when all favorites are already requested on the PR, resolveFavoriteQuickPicks
    // must keep returning them so quick-pick chips remain visible for tier changes / re-requests.
    expect(resolveFavoriteQuickPicks(["alice", "bob"], "me", "me")).toEqual([
      "alice",
      "bob",
    ]);
  });

  it("resolveInitialAllReviewersExpanded expands only when there are 0 favorites", () => {
    expect(resolveInitialAllReviewersExpanded(0)).toBe(true);
    expect(resolveInitialAllReviewersExpanded(1)).toBe(false);
    expect(resolveInitialAllReviewersExpanded(4)).toBe(false);
  });

  it("shouldShowAllReviewersPanel hides full directory by default when favorites exist and expands on search, explicit toggle, or 0 favorites", () => {
    // Favorites exist, default closed
    expect(
      shouldShowAllReviewersPanel({
        hasFavorites: true,
        userExpandedAll: false,
        query: "",
      })
    ).toBe(false);

    // Whitespace-only query stays collapsed
    expect(
      shouldShowAllReviewersPanel({
        hasFavorites: true,
        userExpandedAll: false,
        query: "   ",
      })
    ).toBe(false);

    // Any non-empty search auto-expands
    expect(
      shouldShowAllReviewersPanel({
        hasFavorites: true,
        userExpandedAll: false,
        query: "al",
      })
    ).toBe(true);
    expect(
      shouldShowAllReviewersPanel({
        hasFavorites: true,
        userExpandedAll: false,
        query: "  a  ",
      })
    ).toBe(true);

    // Explicit expand stays open even when query is empty
    expect(
      shouldShowAllReviewersPanel({
        hasFavorites: true,
        userExpandedAll: true,
        query: "",
      })
    ).toBe(true);

    // Zero favorites always shows full directory so user can pick and pin favorites
    expect(
      shouldShowAllReviewersPanel({
        hasFavorites: false,
        userExpandedAll: false,
        query: "",
      })
    ).toBe(true);
  });

  it("shouldLazyFetchRepoReviewers avoids GitHub API calls while unsynced or collapsed and fetches once on first expand", () => {
    expect(
      shouldLazyFetchRepoReviewers({
        isTargetSynced: false,
        showAllPanel: true,
        hasLoadedRepoList: false,
        loadingList: false,
      })
    ).toBe(false);

    expect(
      shouldLazyFetchRepoReviewers({
        isTargetSynced: true,
        showAllPanel: false,
        hasLoadedRepoList: false,
        loadingList: false,
      })
    ).toBe(false);

    expect(
      shouldLazyFetchRepoReviewers({
        isTargetSynced: true,
        showAllPanel: true,
        hasLoadedRepoList: false,
        loadingList: false,
      })
    ).toBe(true);

    expect(
      shouldLazyFetchRepoReviewers({
        isTargetSynced: true,
        showAllPanel: true,
        hasLoadedRepoList: true,
        loadingList: false,
      })
    ).toBe(false);

    expect(
      shouldLazyFetchRepoReviewers({
        isTargetSynced: true,
        showAllPanel: true,
        hasLoadedRepoList: false,
        loadingList: true,
      })
    ).toBe(false);
  });
});
