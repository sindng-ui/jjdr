import { afterEach, describe, expect, it } from "vitest";
import type {
  MyAuthoredOpenPr,
  ProjectConfig,
  ReviewRequestWithAssignments,
} from "../types/domain";
import {
  capCollapsedRepos,
  countMergedAllOpenPrs,
  groupOutgoingPrsByRepo,
  MAX_COLLAPSED_REPOS,
  MAX_PERSISTED_REPO_ORDER,
  mergeManualRepoOrder,
  mergeOutgoingAndOpenPrs,
  moveRepoInOrder,
  OUTGOING_PRS_VIEW_PREFS_KEY,
  readOutgoingPrsViewPrefs,
  sortOutgoingRepoGroups,
  writeOutgoingPrsViewPrefs,
} from "./outgoingOpenPrs";

function makeReview(
  repoUrl: string,
  prNumber: number,
  updatedMs: number,
  status: "requested" | "changes_requested" | "approved" = "requested"
): ReviewRequestWithAssignments {
  return {
    request: {
      request_id: `gh:${repoUrl}#${prNumber}@abc`,
      repo_url: repoUrl,
      pr_number: prNumber,
      pr_url: `https://${repoUrl.replace(/^https?:\/\//, "")}/pull/${prNumber}`,
      pr_title: `Review PR #${prNumber}`,
      base_branch: "main",
      head_branch: `feat/pr-${prNumber}`,
      head_sha: "abc1234",
      author_id: "me",
      created_ms: updatedMs - 1000,
      updated_ms: updatedMs,
    },
    assignments: [
      {
        request_id: `gh:${repoUrl}#${prNumber}@abc`,
        reviewer_id: "alice",
        status,
        updated_ms: updatedMs,
      },
    ],
  };
}

function makeOpenPr(
  repoUrl: string,
  prNumber: number,
  updatedMs: number,
  projectIds: string[] = []
): MyAuthoredOpenPr {
  return {
    repo_url: repoUrl,
    project_ids: projectIds,
    pr_number: prNumber,
    pr_url: `https://${repoUrl.replace(/^https?:\/\//, "")}/pull/${prNumber}`,
    pr_title: `Open PR #${prNumber}`,
    head_branch: `feat/open-${prNumber}`,
    author_id: "me",
    updated_ms: updatedMs,
  };
}

function makeProject(
  id: string,
  name: string,
  repoPath: string,
  color: string
): ProjectConfig {
  return {
    id,
    name,
    repo_path: repoPath,
    color,
    default_branch: "main",
    default_agent: "claude",
    bootstrap: { copy_files: [] },
    group: "default",
  };
}

describe("outgoingOpenPrs", () => {
  afterEach(() => {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(OUTGOING_PRS_VIEW_PREFS_KEY);
    }
  });

  it("merges and deduplicates jjdr reviews and myOpenPrs across URL variants", () => {
    const reviews = [
      makeReview("https://github.com/Acme/Alpha.git", 10, 5_000),
      makeReview("github.com/acme/gamma", 99, 2_000),
    ];
    const openPrs = [
      makeOpenPr("github.com/acme/alpha", 10, 5_500, ["p-alpha"]),
      makeOpenPr("github.com/acme/alpha", 11, 6_000, ["p-alpha"]),
      makeOpenPr("github.com/acme/beta", 20, 4_000),
    ];

    const merged = mergeOutgoingAndOpenPrs(reviews, openPrs);
    expect(merged).toHaveLength(4);
    expect(countMergedAllOpenPrs(reviews, openPrs)).toBe(4);

    const pr10 = merged.find((i) => i.prNumber === 10);
    expect(pr10?.kind).toBe("jjdr");
    expect(merged.find((i) => i.prNumber === 11)?.kind).toBe("unrequested");
    expect(merged.find((i) => i.prNumber === 99)?.kind).toBe("jjdr");
    expect(merged.find((i) => i.prNumber === 20)?.kind).toBe("unrequested");

    // S3: Merged updatedMs reflects newer reviewer assignment activity even when request.updated_ms is older
    const staleReqReview = makeReview("github.com/acme/delta", 77, 1_000, "approved");
    staleReqReview.assignments[0].updated_ms = 9_500;
    const mergedWithFreshComment = mergeOutgoingAndOpenPrs([staleReqReview], []);
    expect(mergedWithFreshComment[0]?.updatedMs).toBe(9_500);
  });

  it("groups PRs by repo, resolves local project name/color, and orders jjdr items before unrequested", () => {
    const projects = [
      makeProject("p-alpha", "Alpha App", "C:\\work\\alpha-repo", "#38bdf8"),
      makeProject("p-beta", "Beta", "C:\\work\\beta", "#a855f7"),
    ];
    const merged = mergeOutgoingAndOpenPrs(
      [
        makeReview("github.com/acme/alpha", 1, 1_000, "approved"),
        makeReview("github.com/acme/alpha", 2, 2_000, "changes_requested"),
      ],
      [
        makeOpenPr("github.com/acme/alpha", 3, 9_000, ["p-alpha"]),
        makeOpenPr("github.com/acme/alpha", 4, 8_000, ["p-alpha"]),
        makeOpenPr("github.com/acme/beta", 5, 3_000),
        makeOpenPr("github.com/acme/remote-only", 6, 4_000),
      ]
    );

    const groups = groupOutgoingPrsByRepo(merged, projects);
    expect(groups).toHaveLength(3);

    const alpha = groups.find((g) => g.repoKey === "github.com/acme/alpha")!;
    expect(alpha.displayName).toBe("Alpha App");
    expect(alpha.projectColor).toBe("#38bdf8");
    expect(alpha.jjdrCount).toBe(2);
    expect(alpha.unrequestedCount).toBe(2);
    expect(alpha.latestUpdatedMs).toBe(9_000);
    // jjdr (changes_requested #2 -> approved #1) before unrequested (#3 -> #4)
    expect(alpha.items.map((i) => i.prNumber)).toEqual([2, 1, 3, 4]);

    const beta = groups.find((g) => g.repoKey === "github.com/acme/beta")!;
    expect(beta.displayName).toBe("Beta");
    expect(beta.projectColor).toBe("#a855f7");

    const remote = groups.find(
      (g) => g.repoKey === "github.com/acme/remote-only"
    )!;
    expect(remote.displayName).toBe("remote-only");
    expect(remote.ownerRepo).toBe("acme/remote-only");
    expect(remote.projectColor).toBeNull();
  });

  it("preserves local project_ids match even when a repo has only jjdr-requested PRs", () => {
    const projects = [
      makeProject("p-custom", "My Custom Name", "C:\\work\\renamed-dir", "#22c55e"),
    ];
    const merged = mergeOutgoingAndOpenPrs(
      [makeReview("github.com/acme/legacy-repo", 42, 7_000, "requested")],
      [makeOpenPr("github.com/acme/legacy-repo", 42, 7_000, ["p-custom"])]
    );
    const groups = groupOutgoingPrsByRepo(merged, projects);
    expect(groups).toHaveLength(1);
    expect(groups[0].displayName).toBe("My Custom Name");
    expect(groups[0].projectColor).toBe("#22c55e");
    expect(groups[0].jjdrCount).toBe(1);
    expect(groups[0].unrequestedCount).toBe(0);
  });

  it("supports all 6 repo sort modes including custom manual order with unseen repos", () => {
    const merged = mergeOutgoingAndOpenPrs(
      [
        makeReview("github.com/acme/charlie", 1, 2_000, "requested"),
        makeReview("github.com/acme/charlie", 2, 2_500, "requested"),
      ],
      [
        makeOpenPr("github.com/acme/alpha", 10, 5_000),
        makeOpenPr("github.com/acme/beta", 20, 3_000),
        makeOpenPr("github.com/acme/beta", 21, 3_100),
        makeOpenPr("github.com/acme/beta", 22, 3_200),
      ]
    );
    const groups = groupOutgoingPrsByRepo(merged, []);

    expect(
      sortOutgoingRepoGroups(groups, "recent", []).map((g) => g.displayName)
    ).toEqual(["alpha", "beta", "charlie"]);

    expect(
      sortOutgoingRepoGroups(groups, "name", []).map((g) => g.displayName)
    ).toEqual(["alpha", "beta", "charlie"]);

    expect(
      sortOutgoingRepoGroups(groups, "count", []).map((g) => g.displayName)
    ).toEqual(["beta", "charlie", "alpha"]);

    expect(
      sortOutgoingRepoGroups(groups, "review_first", []).map((g) => g.displayName)
    ).toEqual(["charlie", "alpha", "beta"]);

    expect(
      sortOutgoingRepoGroups(groups, "unrequested_first", []).map(
        (g) => g.displayName
      )
    ).toEqual(["beta", "alpha", "charlie"]);

    // Custom order: charlie first, then unseen repos sorted by recent (alpha > beta)
    expect(
      sortOutgoingRepoGroups(groups, "custom", [
        "github.com/acme/charlie",
      ]).map((g) => g.displayName)
    ).toEqual(["charlie", "alpha", "beta"]);
  });

  it("moves repos up/down safely and merges manual order with bounded cap", () => {
    expect(moveRepoInOrder(["a", "b", "c"], "b", "up")).toEqual(["b", "a", "c"]);
    expect(moveRepoInOrder(["a", "b", "c"], "b", "down")).toEqual(["a", "c", "b"]);
    expect(moveRepoInOrder(["a", "b", "c"], "a", "up")).toEqual(["a", "b", "c"]);
    expect(moveRepoInOrder(["a", "b", "c"], "c", "down")).toEqual(["a", "b", "c"]);

    // Preserves temporarily-absent repos behind visible order
    expect(mergeManualRepoOrder(["b", "a"], ["c", "a", "d"])).toEqual([
      "b",
      "a",
      "c",
      "d",
    ]);

    const huge = Array.from({ length: 130 }, (_, i) => `repo-${i}`);
    expect(mergeManualRepoOrder(huge, [])).toHaveLength(MAX_PERSISTED_REPO_ORDER);

    const hugeCollapsed: Record<string, true> = {};
    for (let i = 0; i < 130; i++) hugeCollapsed[`repo-${i}`] = true;
    expect(Object.keys(capCollapsedRepos(hugeCollapsed))).toHaveLength(
      MAX_COLLAPSED_REPOS
    );
  });

  it("reads and writes localStorage view preferences safely with fallback", () => {
    const storageMap = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
      removeItem: (k: string) => {
        storageMap.delete(k);
      },
    };
    const origWindow = globalThis.window;
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: fakeStorage,
    };
    try {
      expect(readOutgoingPrsViewPrefs()).toEqual({
        repoSort: "recent",
        manualRepoOrder: [],
        collapsedRepos: {},
      });

      writeOutgoingPrsViewPrefs({
        repoSort: "custom",
        manualRepoOrder: ["r1", "r2"],
        collapsedRepos: { r1: true },
      });
      expect(readOutgoingPrsViewPrefs()).toEqual({
        repoSort: "custom",
        manualRepoOrder: ["r1", "r2"],
        collapsedRepos: { r1: true },
      });

      fakeStorage.setItem(OUTGOING_PRS_VIEW_PREFS_KEY, "{broken json");
      expect(readOutgoingPrsViewPrefs().repoSort).toBe("recent");
    } finally {
      (globalThis as unknown as { window: unknown }).window = origWindow;
    }
  });
});
