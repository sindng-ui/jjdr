import { describe, expect, it } from "vitest";
import type { ReviewRequestWithAssignments } from "../types/domain";
import {
  buildCommentFixCopyPrompt,
  buildCommentFixCopyPromptFromAlert,
} from "./commentFixCopy";

describe("commentFixCopy", () => {
  it("builds a clipboard prompt targeting actionable comment reviewers", () => {
    const item: ReviewRequestWithAssignments = {
      request: {
        request_id: "gh:repo#42",
        repo_url: "github.com/org/app",
        pr_number: 42,
        pr_url: "https://github.com/org/app/pull/42",
        pr_title: "Fix auth refresh",
        base_branch: "main",
        head_branch: "feat/auth",
        head_sha: "abc123",
        author_id: "me",
        created_ms: 1000,
        updated_ms: 2000,
      },
      assignments: [
        {
          request_id: "gh:repo#42",
          reviewer_id: "alice",
          status: "approved",
          updated_ms: 2000,
        },
        {
          request_id: "gh:repo#42",
          reviewer_id: "bob",
          status: "changes_requested",
          updated_ms: 2500,
        },
      ],
    };

    const prompt = buildCommentFixCopyPrompt(item);
    expect(prompt).toContain("PR #42");
    expect(prompt).toContain("https://github.com/org/app/pull/42");
    expect(prompt).toContain("@bob");
  });

  it("builds a clipboard prompt from a review comment alert", () => {
    const prompt = buildCommentFixCopyPromptFromAlert({
      id: "alert-1",
      repoUrl: "github.com/org/app",
      prNumber: 99,
      prUrl: "https://github.com/org/app/pull/99",
      prTitle: "Cleanup poller",
      headBranch: "fix/poller",
      reviewerId: "carol",
      status: "commented",
      updatedMs: 3000,
    });
    expect(prompt).toContain("PR #99");
    expect(prompt).toContain("@carol");
  });
});
