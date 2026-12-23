import { describe, expect, it } from "vitest";
import {
  classifyOutgoingReviewStage,
  groupOutgoingReviewsByStage,
  parsePrNumberOrUrl,
  partitionIncomingAutoReviews,
  partitionOutgoingReviews,
  shouldAutoReturnFromReviews,
  sortIncomingAutoReviews,
  sortOutgoingReviews,
  summarizeTeamReviews,
} from "./zenReviews";
import type {
  AutoReviewJob,
  ReviewAssignmentStatus,
  ReviewRequestWithAssignments,
} from "../types/domain";

function makeJob(
  id: string,
  phase: AutoReviewJob["phase"],
  updated_ms = 1000
): AutoReviewJob {
  return {
    request_id: id,
    repo_url: "github.corp.local/team/jjdr",
    project_id: "p1",
    project_name: "jjdr",
    repo_path: "K:/repos/jjdr",
    pr_number: 10,
    pr_url: "https://github.corp.local/team/jjdr/pull/10",
    pr_title: "Test PR",
    base_branch: "main",
    head_branch: "feat/test",
    head_sha: "abc1234",
    author_id: "alice",
    agent_id: "gemini",
    model: "gemini-3.1-pro-preview",
    phase,
    fallback_used: false,
    resume_attempts: 0,
    created_ms: 1000,
    updated_ms,
  };
}

function makeAuthored(
  id: string,
  statuses: Array<{ reviewer: string; status: ReviewAssignmentStatus }>,
  created_ms = 1000
): ReviewRequestWithAssignments {
  return {
    request: {
      request_id: id,
      repo_url: "github.corp.local/team/jjdr",
      pr_number: 10,
      pr_url: "https://github.corp.local/team/jjdr/pull/10",
      pr_title: "Authored PR",
      base_branch: "main",
      head_branch: "feat/out",
      head_sha: "deadbeef",
      author_id: "me",
      created_ms,
      updated_ms: created_ms,
    },
    assignments: statuses.map((s) => ({
      request_id: id,
      reviewer_id: s.reviewer,
      status: s.status,
      updated_ms: created_ms,
    })),
  };
}

describe("zenReviews utilities", () => {
  it("auto-return triggers only on genuinely NEW Inbox cards and prunes resolved baseline keys", () => {
    const initial = new Set(["card-a", "card-b"]);
    const stay = shouldAutoReturnFromReviews(initial, ["card-a", "card-b"]);
    expect(stay.shouldReturn).toBe(false);
    expect(stay.newlyArrivedKey).toBeNull();

    const arrived = shouldAutoReturnFromReviews(initial, ["card-a", "card-c"]);
    expect(arrived.shouldReturn).toBe(true);
    expect(arrived.newlyArrivedKey).toBe("card-c");
    expect(arrived.nextBaselineKeys.has("card-b")).toBe(false);
  });

  it("summarizes outgoing GitHub review statuses and incoming auto-review jobs", () => {
    const authored: ReviewRequestWithAssignments[] = [
      makeAuthored("req-pending", [{ reviewer: "bob", status: "requested" }]),
      makeAuthored("req-changes", [{ reviewer: "charlie", status: "changes_requested" }]),
      makeAuthored("req-done", [{ reviewer: "dave", status: "approved" }]),
    ];
    const jobs: AutoReviewJob[] = [
      makeJob("j-ready", "ready_for_ack"),
      makeJob("j-run", "reviewing"),
      makeJob("j-fail", "failed"),
      makeJob("j-ack", "acked"),
    ];

    const summary = summarizeTeamReviews(authored, jobs);
    expect(summary.outgoingActive).toBe(1);
    expect(summary.outgoingAttention).toBe(1);
    expect(summary.outgoingCompleted).toBe(1);
    expect(summary.incomingReady).toBe(1);
    expect(summary.incomingActive).toBe(1);
    expect(summary.incomingFailed).toBe(1);
    expect(summary.hasAttention).toBe(true);
    expect(summary.totalBadgeCount).toBe(5);

    // S10: A single PR with both `requested` and `changes_requested` counts ONCE as waiting
    const mixedSummary = summarizeTeamReviews(
      [
        makeAuthored("req-mixed", [
          { reviewer: "bob", status: "requested" },
          { reviewer: "charlie", status: "changes_requested" },
        ]),
      ],
      []
    );
    expect(mixedSummary.outgoingActive).toBe(1);
    expect(mixedSummary.outgoingAttention).toBe(0);
    expect(mixedSummary.totalBadgeCount).toBe(1);
  });

  it("sorts and partitions outgoing and incoming reviews cleanly", () => {
    const now = Date.now();
    const authored = [
      makeAuthored("done-today", [{ reviewer: "a", status: "approved" }], now - 60_000),
      makeAuthored("pending", [{ reviewer: "b", status: "requested" }], now - 30_000),
      makeAuthored("changes", [{ reviewer: "c", status: "changes_requested" }], now - 10_000),
    ];

    const sortedOut = sortOutgoingReviews(authored);
    expect(sortedOut.map((x) => x.request.request_id)).toEqual([
      "changes",
      "pending",
      "done-today",
    ]);

    // S3: sortOutgoingReviews respects newer assignment.updated_ms when request.updated_ms is older
    const olderReqFreshReply = makeAuthored(
      "fresh-reply",
      [{ reviewer: "d", status: "commented" }],
      now - 100_000
    );
    olderReqFreshReply.assignments[0].updated_ms = now - 5_000;
    const newerReqOlderReply = makeAuthored(
      "older-reply",
      [{ reviewer: "e", status: "commented" }],
      now - 50_000
    );
    expect(
      sortOutgoingReviews([newerReqOlderReply, olderReqFreshReply]).map(
        (x) => x.request.request_id
      )
    ).toEqual(["fresh-reply", "older-reply"]);

    const partOut = partitionOutgoingReviews(authored, now);
    expect(partOut.active.map((x) => x.request.request_id)).toEqual([
      "changes",
      "pending",
    ]);
    expect(partOut.completed.map((x) => x.request.request_id)).toEqual(["done-today"]);
    expect(partOut.completedTodayCount).toBe(1);

    const jobs = [
      makeJob("acked", "acked", now - 20_000),
      makeJob("reviewing", "reviewing", now - 10_000),
      makeJob("ready", "ready_for_ack", now - 5_000),
    ];
    const sortedIn = sortIncomingAutoReviews(jobs);
    expect(sortedIn.map((j) => j.request_id)).toEqual([
      "ready",
      "reviewing",
      "acked",
    ]);
    const partIn = partitionIncomingAutoReviews(jobs, now);
    expect(partIn.active.length).toBe(2);
    expect(partIn.completed.length).toBe(1);
    expect(partIn.completedTodayCount).toBe(1);
  });

  it("parses PR numbers and GitHub/GHE PR URLs", () => {
    expect(parsePrNumberOrUrl("42")).toBe(42);
    expect(parsePrNumberOrUrl("#42")).toBe(42);
    expect(parsePrNumberOrUrl("https://github.corp.com/org/repo/pull/123/files")).toBe(123);
    expect(parsePrNumberOrUrl("not-a-pr")).toBeNull();
  });

  it("groups outgoing PRs into 3 priority stages (waiting -> action_needed -> other)", () => {
    const waitingMixed = makeAuthored(
      "wait-mixed",
      [
        { reviewer: "alice", status: "requested" },
        { reviewer: "bob", status: "changes_requested" },
      ],
      2000
    );
    const waitingSingle = makeAuthored(
      "wait-single",
      [{ reviewer: "alice", status: "requested" }],
      5000
    );
    const actionCommented = makeAuthored(
      "act-comment",
      [
        { reviewer: "alice", status: "approved" },
        { reviewer: "bob", status: "commented" },
      ],
      6000
    );
    const actionChanges = makeAuthored(
      "act-changes",
      [
        { reviewer: "alice", status: "commented" },
        { reviewer: "bob", status: "changes_requested" },
      ],
      3000
    );
    const otherApproved = makeAuthored(
      "other-approved",
      [{ reviewer: "alice", status: "approved" }],
      4000
    );
    const otherEmpty = makeAuthored("other-empty", [], 1000);
    const otherDismissed = makeAuthored(
      "other-dismissed",
      [{ reviewer: "alice", status: "dismissed" }],
      7000
    );

    expect(classifyOutgoingReviewStage(waitingMixed)).toBe("waiting");
    expect(classifyOutgoingReviewStage(actionCommented)).toBe("action_needed");
    expect(classifyOutgoingReviewStage(actionChanges)).toBe("action_needed");
    expect(classifyOutgoingReviewStage(otherApproved)).toBe("other");
    expect(classifyOutgoingReviewStage(otherEmpty)).toBe("other");
    // S11: Dismissed belongs in action_needed (needs re-request), never buried in "승인 완료 · 기타"
    expect(classifyOutgoingReviewStage(otherDismissed)).toBe("action_needed");

    const groups = groupOutgoingReviewsByStage([
      otherEmpty,
      actionCommented,
      waitingMixed,
      otherApproved,
      actionChanges,
      waitingSingle,
      otherDismissed,
    ]);

    expect(groups.map((g) => [g.key, g.label])).toEqual([
      ["waiting", "리뷰 받는 중"],
      ["action_needed", "확인 · 수정 필요"],
      ["other", "승인 완료 · 기타"],
    ]);
    expect(groups[0].items.map((x) => x.request.request_id)).toEqual([
      "wait-single",
      "wait-mixed",
    ]);
    expect(groups[1].items.map((x) => x.request.request_id)).toEqual([
      "act-changes",
      "other-dismissed",
      "act-comment",
    ]);
    expect(groups[2].items.map((x) => x.request.request_id)).toEqual([
      "other-approved",
      "other-empty",
    ]);
  });

  it("omits empty stages when grouping outgoing PRs", () => {
    const onlyWaiting = [
      makeAuthored("w1", [{ reviewer: "alice", status: "requested" }], 1000),
    ];
    const groups = groupOutgoingReviewsByStage(onlyWaiting);
    expect(groups.length).toBe(1);
    expect(groups[0].key).toBe("waiting");
  });
});
