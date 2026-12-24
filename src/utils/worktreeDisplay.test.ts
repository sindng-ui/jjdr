import { describe, expect, it } from "vitest";
import type { AutoReviewJob, WorktreeInfo } from "../types/domain";
import {
  extractWorktreeFolderSlug,
  isUnexpectedDetachedWorktree,
  resolveWorktreeDisplay,
  shortCommitSha,
  suggestRecoveryBranchName,
} from "./worktreeDisplay";

function mkWt(overrides: Partial<WorktreeInfo> = {}): WorktreeInfo {
  return {
    path: "K:/repos/jjdr-wt-feat-login",
    head: "abcdef1234567890abcdef1234567890abcdef12",
    branch: "feat/login",
    is_main: false,
    is_bare: false,
    is_detached: false,
    is_merged: false,
    dirty_count: 0,
    added_lines: 0,
    deleted_lines: 0,
    changed_files: [],
    overlap_files: [],
    rebase_branch: null,
    ...overrides,
  };
}

describe("worktreeDisplay", () => {
  it("formats shortCommitSha and rejects null OIDs", () => {
    expect(shortCommitSha("ABCDEF1234567890")).toBe("abcdef1");
    expect(shortCommitSha("0000000000000000000000000000000000000000")).toBe("");
    expect(shortCommitSha("")).toBe("");
    expect(shortCommitSha(null)).toBe("");
  });

  it("extracts folder slug cleanly after -wt- or falls back to basename", () => {
    expect(extractWorktreeFolderSlug("K:/repos/jjdr-wt-feat-login")).toBe("feat-login");
    expect(extractWorktreeFolderSlug("K:\\repos\\jjdr-wt-fix-123\\")).toBe("fix-123");
    expect(extractWorktreeFolderSlug("K:/repos/jjdr")).toBe("jjdr");
  });

  it("suggests recovery branch name preferring usable session hint over folder slug and sha", () => {
    expect(
      suggestRecoveryBranchName("K:/repos/jjdr-wt-feat-login", "feat/login", "abcdef12")
    ).toBe("feat/login");
    expect(
      suggestRecoveryBranchName("K:/repos/jjdr-wt-feat-login", "(external)", "abcdef12")
    ).toBe("feat-login");
    expect(
      suggestRecoveryBranchName("K:/repos/jjdr-wt-feat-login", "pr-42", "abcdef12")
    ).toBe("feat-login");
    expect(suggestRecoveryBranchName("", null, "abcdef123456")).toBe("recover/abcdef1");
    expect(suggestRecoveryBranchName("", null, "")).toBe("recover/detached");
  });

  it("distinguishes unexpectedly detached user worktrees from rebasing and auto-review", () => {
    expect(isUnexpectedDetachedWorktree(mkWt({ is_detached: true, branch: "" }), false)).toBe(true);
    expect(
      isUnexpectedDetachedWorktree(
        mkWt({ is_detached: true, branch: "feat/x", rebase_branch: "feat/x" }),
        false
      )
    ).toBe(false);
    expect(isUnexpectedDetachedWorktree(mkWt({ is_detached: true, branch: "" }), true)).toBe(false);
    expect(isUnexpectedDetachedWorktree(mkWt({ is_detached: false }), false)).toBe(false);
  });

  it("never renders (detached) for auto-review worktrees across meta, job, path, and bare fallbacks", () => {
    const wt = mkWt({
      path: "K:/repos/jjdr-rev-pr77-abc123",
      branch: "",
      is_detached: true,
    });
    const job = {
      request_id: "r1",
      pr_number: 77,
      pr_title: "Refactor auth",
    } as AutoReviewJob;

    const withMeta = resolveWorktreeDisplay({
      worktree: wt,
      displayName: "PR #77 · Refactor auth",
      isAutoReview: true,
      autoReviewJob: job,
    });
    expect(withMeta.titleText).toBe("PR #77 · Refactor auth");
    expect(withMeta.branchSubtitle).toBe("PR #77 · @abcdef1");
    expect(withMeta.tooltipText).not.toContain("(detached)");
    expect(withMeta.isUnexpectedDetached).toBe(false);

    const withJobOnly = resolveWorktreeDisplay({
      worktree: wt,
      displayName: "",
      isAutoReview: true,
      autoReviewJob: job,
    });
    expect(withJobOnly.titleText).toBe("PR #77 · Refactor auth");
    expect(withJobOnly.branchSubtitle).toBe("PR #77 · @abcdef1");

    const withPathOnly = resolveWorktreeDisplay({
      worktree: wt,
      displayName: "",
      isAutoReview: true,
      autoReviewJob: null,
    });
    expect(withPathOnly.titleText).toBe("PR #77 (임시 리뷰)");
    expect(withPathOnly.branchSubtitle).toBe("PR #77 · @abcdef1");
  });

  it("renders rebasing worktree with original branch and rebase subtitle without detached warning", () => {
    const res = resolveWorktreeDisplay({
      worktree: mkWt({
        branch: "feat/rebase-me",
        is_detached: true,
        rebase_branch: "feat/rebase-me",
      }),
      isAutoReview: false,
    });
    expect(res.titleText).toBe("feat/rebase-me");
    expect(res.branchSubtitle).toBe("feat/rebase-me (rebase 중)");
    expect(res.isRebasing).toBe(true);
    expect(res.isUnexpectedDetached).toBe(false);
  });

  it("renders unexpectedly detached user worktree with folder/session fallback and HEAD 분리 subtitle", () => {
    const res = resolveWorktreeDisplay({
      worktree: mkWt({
        path: "K:/repos/jjdr-wt-feat-pay",
        branch: "",
        is_detached: true,
      }),
      isAutoReview: false,
      sessionBranchHint: "feat/pay",
    });
    expect(res.titleText).toBe("feat/pay");
    expect(res.branchSubtitle).toBe("HEAD 분리 (@abcdef1)");
    expect(res.sessionNameBranch).toBe("feat/pay");
    expect(res.isUnexpectedDetached).toBe(true);
  });
});
