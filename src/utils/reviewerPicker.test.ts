import { describe, expect, it } from "vitest";
import type { ReviewRequestWithAssignments } from "../types/domain";
import {
  buildJjdrRequestedByPrMap,
  collectJjdrRequestedReviewers,
  resolveFavoriteQuickPicks,
  resolveInitialAllReviewersExpanded,
  shouldLazyFetchRepoReviewers,
  shouldShowAllReviewersPanel,
} from "./reviewerPicker";

function makeAuthoredReview(opts: {
  repoUrl: string;
  prNumber: number;
  createdMs?: number;
  assignments: Array<{
    reviewer_id: string;
    status: "requested" | "commented" | "approved" | "changes_requested" | "dismissed";
  }>;
}): ReviewRequestWithAssignments {
  const created = opts.createdMs ?? 1000;
  return {
    request: {
      request_id: `gh:${opts.repoUrl}#${opts.prNumber}@sha`,
      repo_url: opts.repoUrl,
      pr_number: opts.prNumber,
      pr_url: `https://${opts.repoUrl}/pull/${opts.prNumber}`,
      pr_title: `PR #${opts.prNumber}`,
      base_branch: "main",
      head_branch: "feat/test",
      head_sha: "abc1234",
      author_id: "me",
      created_ms: created,
      updated_ms: created,
    },
    assignments: opts.assignments.map((a) => ({
      request_id: `gh:${opts.repoUrl}#${opts.prNumber}@sha`,
      reviewer_id: a.reviewer_id,
      status: a.status,
      updated_ms: created,
    })),
  };
}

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

  it("collectJjdrRequestedReviewers returns only jjdr status=requested handles and ignores untracked/completed PRs", () => {
    const reviews: ReviewRequestWithAssignments[] = [
      makeAuthoredReview({
        repoUrl: "github.com/Org/Repo",
        prNumber: 42,
        createdMs: 1000,
        assignments: [
          { reviewer_id: "old-reviewer", status: "requested" },
        ],
      }),
      makeAuthoredReview({
        repoUrl: "https://github.com/org/repo.git",
        prNumber: 42,
        createdMs: 2000,
        assignments: [
          { reviewer_id: "@Bob", status: "requested" },
          { reviewer_id: "alice", status: "requested" },
          { reviewer_id: "ALICE", status: "requested" },
          { reviewer_id: "carol", status: "commented" },
          { reviewer_id: "dave", status: "approved" },
          { reviewer_id: "erin", status: "changes_requested" },
          { reviewer_id: "frank", status: "dismissed" },
        ],
      }),
    ];

    // Untracked PR (e.g., newly created PR with GitHub CODEOWNERS defaults) -> ""
    expect(collectJjdrRequestedReviewers(reviews, "github.com/org/repo", 99)).toBe("");
    expect(collectJjdrRequestedReviewers([], "github.com/org/repo", 42)).toBe("");

    // Normalized repo URL matches latest created_ms entry, sorted & deduplicated requested-only handles
    expect(
      collectJjdrRequestedReviewers(
        reviews,
        "https://GITHUB.COM/Org/Repo/",
        42
      )
    ).toBe("alice,bob");
  });

  it("buildJjdrRequestedByPrMap maps only status=requested reviewers and clears superseded entries", () => {
    const reviews: ReviewRequestWithAssignments[] = [
      makeAuthoredReview({
        repoUrl: "github.com/org/app",
        prNumber: 10,
        createdMs: 1000,
        assignments: [
          { reviewer_id: "Bob", status: "requested" },
          { reviewer_id: "alice", status: "requested" },
          { reviewer_id: "carol", status: "approved" },
        ],
      }),
      makeAuthoredReview({
        repoUrl: "github.com/org/app",
        prNumber: 11,
        createdMs: 1000,
        assignments: [{ reviewer_id: "alice", status: "requested" }],
      }),
      // Newer entry for PR #11 where all reviewers already completed -> key must be omitted
      makeAuthoredReview({
        repoUrl: "https://github.com/Org/App.git",
        prNumber: 11,
        createdMs: 2000,
        assignments: [{ reviewer_id: "alice", status: "commented" }],
      }),
    ];

    const map = buildJjdrRequestedByPrMap(reviews);
    expect(map.get("github.com/org/app#10")).toEqual(["alice", "bob"]);
    expect(map.has("github.com/org/app#11")).toBe(false);
    expect(map.size).toBe(1);
  });
});
