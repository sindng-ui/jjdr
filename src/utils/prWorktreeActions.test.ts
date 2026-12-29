import { describe, expect, it } from "vitest";
import {
  buildReviewCommentFixPrompt,
  buildReviewFixQuickDispatchTarget,
  findLatestActionableCommentReviewer,
  findWorktreeMatchForPr,
} from "./prWorktreeActions";
import type {
  EnrichedSession,
  MatrixProjectLane,
  ProjectConfig,
  ReviewAssignmentView,
} from "../types/domain";

describe("prWorktreeActions", () => {
  it("prioritizes changes_requested over commented and picks most recent", () => {
    const assignments = [
      {
        request_id: "r1",
        reviewer_id: "alice",
        status: "commented",
        updated_ms: 2000,
      },
      {
        request_id: "r1",
        reviewer_id: "bob",
        status: "changes_requested",
        updated_ms: 1000,
      },
      {
        request_id: "r1",
        reviewer_id: "carol",
        status: "approved",
        updated_ms: 3000,
      },
    ] as ReviewAssignmentView[];
    expect(findLatestActionableCommentReviewer(assignments)?.reviewer_id).toBe(
      "bob"
    );
  });

  it("matches a worktree cell by repo leaf and branch when no live session exists", () => {
    const lanes = [
      {
        project: {
          id: "proj-jjdr",
          name: "jjdr",
          repo_path: "k:/repos/jjdr",
        },
        cells: [
          {
            worktree: {
              path: "k:/repos/jjdr-wt/feat-nav",
              branch: "feat/nav",
            },
          },
        ],
      },
    ] as unknown as MatrixProjectLane[];

    const match = findWorktreeMatchForPr(
      "https://github.com/org/jjdr.git",
      "feat/nav",
      lanes,
      [] as EnrichedSession[]
    );
    expect(match).not.toBeNull();
    expect(match?.projectId).toBe("proj-jjdr");
    expect(match?.worktreePath).toBe("k:/repos/jjdr-wt/feat-nav");
    expect(match?.session).toBeNull();
  });

  it("builds a clear Korean fix prompt with PR number, URL, and reviewer ID", () => {
    const prompt = buildReviewCommentFixPrompt(
      418,
      "https://github.com/org/jjdr/pull/418",
      "kim"
    );
    expect(prompt).toContain("PR #418");
    expect(prompt).toContain("@kim");
    expect(prompt).toContain("gh pr view 418 --comments");
  });

  it("renders a custom pre-defined comment fix prompt template with metadata variables", () => {
    const prompt = buildReviewCommentFixPrompt(
      418,
      "https://github.com/org/jjdr/pull/418",
      "@kim",
      {
        template:
          "[{{repo_name}}] PR #{{pr_number}} ({{pr_title}}) by @{{reviewer}} on {{head_branch}}->{{base_branch}}: {{pr_url}}",
        prTitle: "fix: ime shift enter",
        headBranch: "fix/ime",
        baseBranch: "main",
        repoName: "jjdr",
      }
    );
    expect(prompt).toBe(
      "[jjdr] PR #418 (fix: ime shift enter) by @kim on fix/ime->main: https://github.com/org/jjdr/pull/418"
    );
  });

  it("formats multiple reviewers cleanly in @{{reviewer}} templates without double @", () => {
    const prompt = buildReviewCommentFixPrompt(
      420,
      "https://github.com/org/jjdr/pull/420",
      ["@alice", "bob", "alice"],
      { template: "PR #{{pr_number}} review by @{{reviewer}} ({{reviewer}})" }
    );
    expect(prompt).toBe("PR #420 review by @alice, @bob (alice, bob)");
  });

  it("injects configured code_review fix skill in external comment-fix quick dispatch target", () => {
    const project = {
      id: "p1",
      name: "jjdr",
      repo_path: "k:/repos/jjdr",
      color: "#fff",
      default_branch: "main",
      default_agent: "codex --no-daemon",
      flow_stage_skills: { code_review: "/pr-fix" },
      flow_skill_chain_mode: "direct_slash",
    } as unknown as ProjectConfig;

    const { target } = buildReviewFixQuickDispatchTarget({
      repoUrl: "https://github.com/org/jjdr",
      prNumber: 421,
      prUrl: "https://github.com/org/jjdr/pull/421",
      prTitle: "fix: review loop",
      headBranch: "fix/loop",
      baseBranch: "main",
      headSha: "abc1234",
      assignments: [
        {
          request_id: "r1",
          reviewer_id: "alice",
          status: "changes_requested",
          updated_ms: 2000,
        } as ReviewAssignmentView,
      ],
      projects: [project],
      matrixLanes: [],
      allSessions: [],
    });
    expect(target.initialPrompt).toMatch(/^\/pr-fix /);
    expect(target.initialPrompt).toContain("PR #421");
  });
});
