import { describe, expect, it } from "vitest";
import type { MyAuthoredOpenPr, WorktreeCardMeta } from "../types/domain";
import { normalizeWorktreeMetaEntry } from "../store/appStoreHelpers";
import {
  buildWorktreeMetaWithPrOverride,
  getWorktreePrBadgeMode,
  resolveWorktreePrBadge,
  selectWorktreeMatchedOpenPr,
} from "./worktreePrBadge";

const OPEN_PR_120: MyAuthoredOpenPr = {
  repo_url: "https://github.com/acme/app",
  project_ids: ["proj-1"],
  pr_number: 120,
  pr_url: "https://github.com/acme/app/pull/120",
  pr_title: "Fix auth token refresh",
  head_branch: "feat/auth",
  author_id: "me",
  updated_ms: 1_000,
};

const OPEN_PR_456: MyAuthoredOpenPr = {
  repo_url: "https://github.com/acme/app",
  project_ids: ["proj-1"],
  pr_number: 456,
  pr_url: "https://github.com/acme/app/pull/456",
  pr_title: "Refactor checkout flow",
  head_branch: "feat/checkout",
  author_id: "me",
  updated_ms: 2_000,
};

describe("worktreePrBadge", () => {
  it("shows auto-detected PR badge by default and suppresses duplicate title prefixes", () => {
    const auto = resolveWorktreePrBadge({
      isMain: false,
      worktreePath: "k:/repo/wt-auth",
      titleText: "feat/auth",
      matchedOpenPr: OPEN_PR_120,
    });
    expect(auto).toEqual({
      prNumber: 120,
      source: "auto",
      prTitle: "Fix auth token refresh",
      prUrl: "https://github.com/acme/app/pull/120",
      tooltip: "내 PR #120 · Fix auth token refresh (클릭하여 변경)",
    });

    expect(
      resolveWorktreePrBadge({
        isMain: false,
        worktreePath: "k:/repo/wt-auth",
        titleText: "#120 auth fix",
        matchedOpenPr: OPEN_PR_120,
      })
    ).toBeNull();

    expect(
      resolveWorktreePrBadge({
        isMain: false,
        worktreePath: "k:/repo/wt-auth",
        titleText: "PR #120 auth fix",
        matchedOpenPr: OPEN_PR_120,
      })
    ).toBeNull();
  });

  it("overrides auto-detected PR with manual pr_number and enriches title/url if present in open PRs", () => {
    const meta: WorktreeCardMeta = { pr_number: 456 };
    const resolved = resolveWorktreePrBadge({
      isMain: false,
      worktreePath: "k:/repo/wt-auth",
      titleText: "PR #120 reused branch",
      cardMeta: meta,
      matchedOpenPr: OPEN_PR_456,
    });
    expect(resolved).toEqual({
      prNumber: 456,
      source: "manual",
      prTitle: "Refactor checkout flow",
      prUrl: "https://github.com/acme/app/pull/456",
      tooltip: "수동 PR #456 · Refactor checkout flow (클릭하여 변경)",
    });
  });

  it("supports manual PR number that is not in myOpenPrs", () => {
    const resolved = resolveWorktreePrBadge({
      isMain: false,
      worktreePath: "k:/repo/wt-auth",
      titleText: "feat/auth",
      cardMeta: { pr_number: 999 },
      matchedOpenPr: OPEN_PR_120,
    });
    expect(resolved).toEqual({
      prNumber: 999,
      source: "manual",
      prTitle: null,
      prUrl: null,
      tooltip: "수동 PR #999 (클릭하여 변경)",
    });
  });

  it("hides auto-detected PR badge when pr_badge_hidden is true", () => {
    expect(
      resolveWorktreePrBadge({
        isMain: false,
        worktreePath: "k:/repo/wt-auth",
        titleText: "feat/auth",
        cardMeta: { pr_badge_hidden: true },
        matchedOpenPr: OPEN_PR_120,
      })
    ).toBeNull();
  });

  it("returns null for main worktree, project-badge rows, and auto-review worktrees", () => {
    expect(
      resolveWorktreePrBadge({
        isMain: true,
        worktreePath: "k:/repo",
        titleText: "main",
        cardMeta: { pr_number: 120 },
      })
    ).toBeNull();

    expect(
      resolveWorktreePrBadge({
        isMain: false,
        worktreePath: "k:/repo/jjdr-rev-pr120-a1b2c3",
        titleText: "review",
        cardMeta: { pr_number: 120 },
      })
    ).toBeNull();

    expect(
      resolveWorktreePrBadge({
        isMain: false,
        worktreePath: "k:/repo/wt-auth",
        titleText: "feat/auth",
        cardMeta: { pr_number: 120 },
        showProjectBadge: true,
      })
    ).toBeNull();
  });

  it("preserves existing metadata across auto/manual/hidden transitions and normalizes cleanly", () => {
    const initial: WorktreeCardMeta = {
      display_name: "결제 작업",
      note: "QA 대기",
      mission_kind: "fix",
      pr_number: 120,
      pr_url: "https://github.com/acme/app/pull/120",
    };

    const hidden = buildWorktreeMetaWithPrOverride(initial, "hidden");
    expect(getWorktreePrBadgeMode(hidden)).toBe("hidden");
    expect(normalizeWorktreeMetaEntry(hidden)).toEqual({
      display_name: "결제 작업",
      note: "QA 대기",
      mission_kind: "fix",
      pr_number: null,
      pr_url: null,
      pr_badge_hidden: true,
    });

    const manual = buildWorktreeMetaWithPrOverride(
      hidden,
      "manual",
      "456",
      "https://github.com/acme/app/pull/456"
    );
    expect(getWorktreePrBadgeMode(manual)).toBe("manual");
    expect(normalizeWorktreeMetaEntry(manual)).toEqual({
      display_name: "결제 작업",
      note: "QA 대기",
      mission_kind: "fix",
      pr_number: 456,
      pr_url: "https://github.com/acme/app/pull/456",
    });

    const auto = buildWorktreeMetaWithPrOverride(manual, "auto");
    expect(getWorktreePrBadgeMode(auto)).toBe("auto");
    expect(normalizeWorktreeMetaEntry(auto)).toEqual({
      display_name: "결제 작업",
      note: "QA 대기",
      mission_kind: "fix",
      pr_number: null,
      pr_url: null,
    });

    // Entry containing only pr_badge_hidden: true is preserved by normalization
    expect(
      normalizeWorktreeMetaEntry({ pr_badge_hidden: true })
    ).toEqual({
      display_name: null,
      note: null,
      mission_kind: null,
      pr_number: null,
      pr_url: null,
      pr_badge_hidden: true,
    });
  });

  it("selects matched open PR for manual override or branch auto-detection without whole-list leak", () => {
    const byBranch = { "proj-1::feat/auth": OPEN_PR_120 };
    const list = [OPEN_PR_120, OPEN_PR_456];

    expect(
      selectWorktreeMatchedOpenPr(false, "proj-1", "feat/auth", undefined, list, byBranch)
    ).toBe(OPEN_PR_120);

    expect(
      selectWorktreeMatchedOpenPr(
        false,
        "proj-1",
        "feat/auth",
        { pr_number: 456 },
        list,
        byBranch
      )
    ).toBe(OPEN_PR_456);

    expect(
      selectWorktreeMatchedOpenPr(
        false,
        "proj-1",
        "feat/auth",
        { pr_badge_hidden: true },
        list,
        byBranch
      )
    ).toBeUndefined();
  });
});
