import { describe, expect, it } from "vitest";
import type { ReviewRequestWithAssignments } from "../types/domain";
import { buildChillOutgoingSummary } from "./zenChillOverview";
import {
  getChillReviewerChipStyle,
  getChillStripOuterBorder,
  resolveChillOutgoingRowKind,
  splitChillOutgoingStages,
  summarizeChillOutgoingStageCounts,
} from "./zenChillOutgoing";

function makeReview(
  prNumber: number,
  updatedMs: number,
  assignments: ReviewRequestWithAssignments["assignments"]
): ReviewRequestWithAssignments {
  return {
    request: {
      request_id: `req-${prNumber}`,
      repo_url: "https://github.com/org/jjdr",
      pr_number: prNumber,
      pr_url: `https://github.com/org/jjdr/pull/${prNumber}`,
      pr_title: `PR #${prNumber}`,
      base_branch: "main",
      head_branch: `feat/pr-${prNumber}`,
      head_sha: "abc1234",
      author_id: "me",
      created_ms: 1000,
      updated_ms: updatedMs,
    },
    assignments,
  };
}

describe("zenChillOutgoing", () => {
  it("resolves row kind accurately across single and mixed reviewer statuses", () => {
    const summary = buildChillOutgoingSummary(
      [
        makeReview(101, 5000, [
          { request_id: "req-101", reviewer_id: "a", status: "changes_requested", updated_ms: 5000 },
          { request_id: "req-101", reviewer_id: "b", status: "requested", updated_ms: 5000 },
        ]),
        makeReview(102, 5000, [
          { request_id: "req-102", reviewer_id: "a", status: "commented", updated_ms: 5000 },
          { request_id: "req-102", reviewer_id: "b", status: "requested", updated_ms: 5000 },
        ]),
        makeReview(103, 5000, [
          { request_id: "req-103", reviewer_id: "a", status: "approved", updated_ms: 5000 },
          { request_id: "req-103", reviewer_id: "b", status: "commented", updated_ms: 5000 },
        ]),
        makeReview(104, 5000, [
          { request_id: "req-104", reviewer_id: "a", status: "approved", updated_ms: 5000 },
          { request_id: "req-104", reviewer_id: "b", status: "approved", updated_ms: 5000 },
        ]),
        makeReview(105, 5000, [
          { request_id: "req-105", reviewer_id: "a", status: "dismissed", updated_ms: 5000 },
        ]),
      ],
      [],
      6000
    );

    const kindByPr = new Map(
      summary.items.map((item) => [item.prNumber, resolveChillOutgoingRowKind(item)])
    );

    // S10: Waiting takes priority while any reviewer is still requested
    expect(kindByPr.get(101)).toBe("waiting");
    expect(kindByPr.get(102)).toBe("waiting");
    expect(kindByPr.get(103)).toBe("commented");
    expect(kindByPr.get(104)).toBe("approved");
    expect(kindByPr.get(105)).toBe("neutral");
  });

  it("splits into ready_for_action above waiting with deterministic priority and timestamp sorting", () => {
    const summary = buildChillOutgoingSummary(
      [
        makeReview(201, 1000, [
          { request_id: "req-201", reviewer_id: "a", status: "approved", updated_ms: 1000 },
        ]),
        makeReview(202, 2000, [
          { request_id: "req-202", reviewer_id: "a", status: "commented", updated_ms: 2000 },
        ]),
        makeReview(203, 1500, [
          { request_id: "req-203", reviewer_id: "a", status: "changes_requested", updated_ms: 1500 },
        ]),
        makeReview(204, 3000, [
          { request_id: "req-204", reviewer_id: "a", status: "commented", updated_ms: 3000 },
        ]),
        makeReview(205, 4000, [
          { request_id: "req-205", reviewer_id: "a", status: "requested", updated_ms: 4000 },
        ]),
        makeReview(206, 2000, [
          { request_id: "req-206", reviewer_id: "a", status: "changes_requested", updated_ms: 2000 },
          { request_id: "req-206", reviewer_id: "b", status: "requested", updated_ms: 2000 },
        ]),
        makeReview(207, 5000, [
          { request_id: "req-207", reviewer_id: "a", status: "requested", updated_ms: 5000 },
        ]),
      ],
      [],
      6000
    );

    const split = splitChillOutgoingStages(summary.items);
    expect(split.hasBothGroups).toBe(true);
    expect(split.groups.map((g) => `${g.key}:${g.label}`)).toEqual([
      "ready_for_action:확인 · 액션",
      "waiting:리뷰 받는 중",
    ]);
    // Action group: changes_requested (#203) -> newer commented (#204) -> older commented (#202) -> approved (#201)
    expect(split.actionItems.map((i) => i.prNumber)).toEqual([203, 204, 202, 201]);
    // Waiting group: changes_requested-mixed (#206) -> newer waiting (#207) -> older waiting (#205)
    expect(split.waitingItems.map((i) => i.prNumber)).toEqual([206, 207, 205]);
  });

  it("sets hasBothGroups=false when only one stage is present", () => {
    const waitingOnly = buildChillOutgoingSummary(
      [
        makeReview(301, 2000, [
          { request_id: "req-301", reviewer_id: "a", status: "requested", updated_ms: 2000 },
        ]),
      ],
      [],
      3000
    );
    const waitingSplit = splitChillOutgoingStages(waitingOnly.items);
    expect(waitingSplit.hasBothGroups).toBe(false);
    expect(waitingSplit.groups).toHaveLength(1);
    expect(waitingSplit.groups[0].key).toBe("waiting");

    const actionOnly = buildChillOutgoingSummary(
      [
        makeReview(302, 2000, [
          { request_id: "req-302", reviewer_id: "a", status: "approved", updated_ms: 2000 },
        ]),
      ],
      [],
      3000
    );
    const actionSplit = splitChillOutgoingStages(actionOnly.items);
    expect(actionSplit.hasBothGroups).toBe(false);
    expect(actionSplit.groups).toHaveLength(1);
    expect(actionSplit.groups[0].key).toBe("ready_for_action");
  });

  it("summarizes waiting, nonAttentionWaiting, checkReady (commented), and approved stage counts", () => {
    const summary = buildChillOutgoingSummary(
      [
        makeReview(401, 1000, [
          { request_id: "req-401", reviewer_id: "a", status: "requested", updated_ms: 1000 },
        ]),
        makeReview(402, 1000, [
          { request_id: "req-402", reviewer_id: "a", status: "commented", updated_ms: 1000 },
          { request_id: "req-402", reviewer_id: "b", status: "approved", updated_ms: 1000 },
        ]),
        makeReview(403, 1000, [
          { request_id: "req-403", reviewer_id: "a", status: "approved", updated_ms: 1000 },
        ]),
        makeReview(404, 1000, [
          { request_id: "req-404", reviewer_id: "a", status: "changes_requested", updated_ms: 1000 },
        ]),
        makeReview(405, 1000, [
          { request_id: "req-405", reviewer_id: "a", status: "changes_requested", updated_ms: 1000 },
          { request_id: "req-405", reviewer_id: "b", status: "requested", updated_ms: 1000 },
        ]),
      ],
      [],
      2000
    );

    expect(summarizeChillOutgoingStageCounts(summary.items)).toEqual({
      waitingCount: 2,
      nonAttentionWaitingCount: 2,
      checkReadyCount: 1,
      approvedCount: 1,
    });
  });

  it("maps reviewer chip styles cleanly without overlapping approved and commented", () => {
    const popRequested = getChillReviewerChipStyle("requested", "popover");
    const popApproved = getChillReviewerChipStyle("approved", "popover");
    const popCommented = getChillReviewerChipStyle("commented", "popover");
    expect(popRequested.fg).toBe("var(--warn-fg)");
    expect(popApproved.fg).toBe("var(--ready-fg)");
    expect(popApproved.icon).toBe("check");
    expect(popCommented.fg).toBe("var(--text-primary)");
    expect(popCommented.icon).toBe("comment");
    expect(popCommented.fg).not.toBe(popApproved.fg);

    const scenicRequested = getChillReviewerChipStyle("requested", "scenic");
    const scenicApproved = getChillReviewerChipStyle("approved", "scenic");
    const scenicCommented = getChillReviewerChipStyle("commented", "scenic");
    expect(scenicRequested.fg).toBe("#fde68a");
    expect(scenicApproved.fg).toBe("#a7f3d0");
    expect(scenicApproved.icon).toBe("check");
    expect(scenicCommented.fg).toBe("#f1f5f9");
    expect(scenicCommented.icon).toBe("comment");

    expect(getChillStripOuterBorder("approved", false, true)).not.toBe(
      getChillStripOuterBorder("commented", false, true)
    );
    expect(getChillStripOuterBorder("waiting", false, false)).toBe(
      "var(--warn-border)"
    );
  });
});
