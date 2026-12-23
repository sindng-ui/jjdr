import { describe, expect, it } from "vitest";
import type {
  AutoReviewJob,
  MyAuthoredOpenPr,
  ReviewAssignmentStatus,
  ReviewRequestWithAssignments,
} from "../types/domain";
import {
  getWorktreeReviewTonePalette,
  resolveTerminalHeaderPrBadge,
  resolveWorktreeOutgoingReviewStatus,
  selectWorktreeAuthoredReview,
} from "./worktreeReviewStatus";

function makeReview(
  prNumber: number,
  branch: string,
  repoUrl: string,
  statuses: Array<{ id: string; status: ReviewAssignmentStatus }>,
  updatedMs = 1_000
): ReviewRequestWithAssignments {
  return {
    request: {
      request_id: `req-${prNumber}-${updatedMs}`,
      repo_url: repoUrl,
      pr_number: prNumber,
      pr_url: `https://${repoUrl}/pull/${prNumber}`,
      pr_title: `PR #${prNumber} title`,
      base_branch: "main",
      head_branch: branch,
      head_sha: "abcdef12",
      author_id: "me",
      created_ms: updatedMs,
      updated_ms: updatedMs,
    },
    assignments: statuses.map((s) => ({
      request_id: `req-${prNumber}-${updatedMs}`,
      reviewer_id: s.id,
      status: s.status,
      updated_ms: updatedMs,
    })),
  };
}

describe("worktreeReviewStatus", () => {
  it("prioritizes waiting > changes_requested > dismissed > commented > approved cleanly", () => {
    // S10: Waiting takes priority when any reviewer is still requested
    const waitingWithChanges = resolveWorktreeOutgoingReviewStatus(
      makeReview(10, "feat/a", "github.com/org/jjdr", [
        { id: "alice", status: "requested" },
        { id: "bob", status: "changes_requested" },
      ])
    );
    expect(waitingWithChanges?.kind).toBe("waiting");
    expect(waitingWithChanges?.compactChipLabel).toBe("1/2");
    expect(waitingWithChanges?.tone).toBe("run");
    expect(waitingWithChanges?.tooltip).toContain("@bob 수정요청");
    expect(waitingWithChanges?.tooltip).toContain("@alice 대기");

    const changes = resolveWorktreeOutgoingReviewStatus(
      makeReview(15, "feat/a2", "github.com/org/jjdr", [
        { id: "alice", status: "approved" },
        { id: "bob", status: "changes_requested" },
      ])
    );
    expect(changes?.kind).toBe("changes_requested");
    expect(changes?.compactChipLabel).toBe("수정");
    expect(changes?.tone).toBe("action");
    expect(changes?.tooltip).toContain("@bob 수정요청");

    // S11: Dismissed surfaces as warn "해제" instead of disappearing (null)
    const dismissed = resolveWorktreeOutgoingReviewStatus(
      makeReview(16, "feat/dismissed", "github.com/org/jjdr", [
        { id: "alice", status: "dismissed" },
      ])
    );
    expect(dismissed?.kind).toBe("dismissed");
    expect(dismissed?.shortLabel).toBe("해제");
    expect(dismissed?.tone).toBe("warn");

    const waitingSingle = resolveWorktreeOutgoingReviewStatus(
      makeReview(11, "feat/b", "github.com/org/jjdr", [
        { id: "alice", status: "requested" },
      ])
    );
    expect(waitingSingle?.kind).toBe("waiting");
    expect(waitingSingle?.compactChipLabel).toBe("리뷰중");
    expect(waitingSingle?.tone).toBe("run");

    const waitingMulti = resolveWorktreeOutgoingReviewStatus(
      makeReview(12, "feat/c", "github.com/org/jjdr", [
        { id: "alice", status: "requested" },
        { id: "bob", status: "commented" },
      ])
    );
    expect(waitingMulti?.kind).toBe("waiting");
    expect(waitingMulti?.compactChipLabel).toBe("1/2");
    expect(waitingMulti?.shortLabel).toBe("대기 1/2");

    const commented = resolveWorktreeOutgoingReviewStatus(
      makeReview(13, "feat/d", "github.com/org/jjdr", [
        { id: "alice", status: "approved" },
        { id: "bob", status: "commented" },
      ])
    );
    expect(commented?.kind).toBe("commented");
    expect(commented?.compactChipLabel).toBe("코멘트");
    expect(commented?.tone).toBe("ready");
    expect(getWorktreeReviewTonePalette(commented!.tone)).toEqual({
      bg: "var(--ready-soft)",
      border: "var(--ready-border)",
      fg: "var(--ready-fg)",
    });
    expect(getWorktreeReviewTonePalette("action").fg).toBe("var(--action-fg)");
    expect(getWorktreeReviewTonePalette("run").fg).toBe("var(--run-fg)");
    expect(getWorktreeReviewTonePalette("warn").fg).toBe("var(--warn-fg)");

    const approved = resolveWorktreeOutgoingReviewStatus(
      makeReview(14, "feat/e", "github.com/org/jjdr", [
        { id: "alice", status: "approved" },
        { id: "bob", status: "approved" },
      ])
    );
    expect(approved?.kind).toBe("approved");
    expect(approved?.compactChipLabel).toBe("✓");
    expect(approved?.shortLabel).toBe("승인");
    expect(approved?.tone).toBe("ready");
  });

  it("matches outgoing review by PR number or branch with repo isolation and 0-cost when team disabled", () => {
    const revJjdr = makeReview(42, "feat/ui", "github.com/org/jjdr", [
      { id: "alice", status: "requested" },
    ]);
    const revOther = makeReview(42, "feat/ui", "github.com/org/other-app", [
      { id: "bob", status: "changes_requested" },
    ]);
    const state = {
      settings: { team: { enabled: true } },
      authoredReviewsByPr: { 42: [revOther, revJjdr] },
      authoredReviewsByBranch: { "feat/ui": [revOther, revJjdr] },
    };

    const matched = selectWorktreeAuthoredReview(state, {
      isMain: false,
      project: { name: "jjdr", repo_path: "K:/work/jjdr" },
      branch: "feat/ui",
      prNumber: 42,
    });
    expect(matched?.request.repo_url).toBe("github.com/org/jjdr");

    expect(
      selectWorktreeAuthoredReview(
        { ...state, settings: { team: { enabled: false } } },
        {
          isMain: false,
          project: { name: "jjdr", repo_path: "K:/work/jjdr" },
          branch: "feat/ui",
          prNumber: 42,
        }
      )
    ).toBeNull();

    expect(
      selectWorktreeAuthoredReview(state, {
        isMain: true,
        project: { name: "jjdr", repo_path: "K:/work/jjdr" },
        branch: "main",
        prNumber: 42,
      })
    ).toBeNull();
  });

  it("resolves terminal header PR badge for auto-review, manual, hidden, and auto-detected worktrees", () => {
    const autoJob: AutoReviewJob = {
      request_id: "job-1",
      repo_url: "github.com/org/jjdr",
      project_id: "p1",
      project_name: "jjdr",
      repo_path: "K:/work/jjdr",
      pr_number: 512,
      pr_url: "https://github.com/org/jjdr/pull/512",
      pr_title: "Auto Review PR",
      base_branch: "main",
      head_branch: "feat/x",
      head_sha: "abc",
      author_id: "bob",
      agent_id: "claude",
      model: "",
      phase: "reviewing",
      fallback_used: false,
      resume_attempts: 0,
      created_ms: 100,
      updated_ms: 100,
    };

    const autoBadge = resolveTerminalHeaderPrBadge({
      isMain: false,
      projectId: "p1",
      worktreePath: "K:/work/jjdr-rev-pr512-abc",
      autoReviewJob: autoJob,
    });
    expect(autoBadge?.prNumber).toBe(512);
    expect(autoBadge?.isAutoReview).toBe(true);
    expect(autoBadge?.canEdit).toBe(false);

    const openPr: MyAuthoredOpenPr = {
      repo_url: "github.com/org/jjdr",
      project_ids: ["p1"],
      pr_number: 88,
      pr_url: "https://github.com/org/jjdr/pull/88",
      pr_title: "My PR",
      head_branch: "feat/my",
      author_id: "me",
      updated_ms: 200,
    };
    const rev = makeReview(88, "feat/my", "github.com/org/jjdr", [
      { id: "alice", status: "changes_requested" },
    ]);

    const regularBadge = resolveTerminalHeaderPrBadge({
      isMain: false,
      projectId: "p1",
      worktreePath: "K:/work/jjdr-wt-my",
      matchedOpenPr: openPr,
      authoredReview: rev,
    });
    expect(regularBadge?.prNumber).toBe(88);
    expect(regularBadge?.canEdit).toBe(true);
    expect(regularBadge?.reviewStatus?.kind).toBe("changes_requested");

    const hiddenBadge = resolveTerminalHeaderPrBadge({
      isMain: false,
      projectId: "p1",
      worktreePath: "K:/work/jjdr-wt-my",
      cardMeta: { pr_badge_hidden: true },
      matchedOpenPr: openPr,
      authoredReview: rev,
    });
    expect(hiddenBadge).toBeNull();
  });
});
