import { describe, expect, it } from "vitest";
import type { ReviewRequestWithAssignments } from "../types/domain";
import {
  diffAuthoredReviewAlerts,
  formatReviewAlertNotification,
  makeAssignmentKey,
  recordNotifiedHighWater,
  shouldCompleteResumeRebaseline,
  type NotifiedVerdictHighWater,
  type SeenVerdict,
} from "./useReviewCommentNotifier";

function mkReviewItem(
  reviewerStatus: "requested" | "commented" | "approved" | "changes_requested",
  updatedMs: number,
  reviewerId = "bob",
  prNumber = 42
): ReviewRequestWithAssignments {
  return {
    request: {
      request_id: `gh:github.com/org/app#${prNumber}@sha1`,
      repo_url: "github.com/org/app",
      pr_number: prNumber,
      pr_url: `https://github.com/org/app/pull/${prNumber}`,
      pr_title: "Fix flaky notifier",
      base_branch: "main",
      head_branch: "feat/fix",
      head_sha: "sha1",
      author_id: "alice",
      created_ms: 1_000,
      updated_ms: updatedMs,
    },
    assignments: [
      {
        request_id: `gh:github.com/org/app#${prNumber}@sha1`,
        reviewer_id: reviewerId,
        status: reviewerStatus,
        detail: reviewerStatus === "commented" ? "PR comment posted" : null,
        updated_ms: updatedMs,
      },
    ],
  };
}

describe("useReviewCommentNotifier deduplication & approval copy", () => {
  it("prevents duplicate popups when status flaps requested <-> commented at the same timestamp", () => {
    const seen = new Map<string, SeenVerdict>();
    const highWater = new Map<string, NotifiedVerdictHighWater>();
    const key = makeAssignmentKey("github.com/org/app", 42, "bob");

    // 1. Initial baseline: requested at T=1000
    const initial = [mkReviewItem("requested", 1000)];
    seen.set(key, { status: "requested", updatedMs: 1000 });
    recordNotifiedHighWater(highWater, initial);

    // 2. First comment arrives at T=2000 -> alerts ONCE
    const commentedSnap = [mkReviewItem("commented", 2000)];
    const firstAlerts = diffAuthoredReviewAlerts(seen, commentedSnap, highWater);
    expect(firstAlerts).toHaveLength(1);
    expect(firstAlerts[0].status).toBe("commented");
    seen.set(key, { status: "commented", updatedMs: 2000 });
    recordNotifiedHighWater(highWater, commentedSnap);

    // 3. Flaps back to requested at T=2500 -> highWater must NOT be cleared
    seen.set(key, { status: "requested", updatedMs: 2500 });
    expect(diffAuthoredReviewAlerts(seen, [mkReviewItem("requested", 2500)], highWater)).toEqual([]);

    // 4. Flaps back to the exact same comment at T=2000 -> MUST NOT alert again!
    const flapBackAlerts = diffAuthoredReviewAlerts(seen, commentedSnap, highWater);
    expect(flapBackAlerts).toEqual([]);
  });

  it("allows formal escalation (approved/changes_requested) and genuine newer comments", () => {
    const seen = new Map<string, SeenVerdict>();
    const highWater = new Map<string, NotifiedVerdictHighWater>();
    const key = makeAssignmentKey("github.com/org/app", 42, "bob");

    const c1 = [mkReviewItem("commented", 2000)];
    seen.set(key, { status: "commented", updatedMs: 2000 });
    recordNotifiedHighWater(highWater, c1);

    // Same timestamp formal upgrade -> alerts once
    const approvedSameTs = [mkReviewItem("approved", 2000)];
    const upgraded = diffAuthoredReviewAlerts(seen, approvedSameTs, highWater);
    expect(upgraded).toHaveLength(1);
    expect(upgraded[0].status).toBe("approved");
    seen.set(key, { status: "approved", updatedMs: 2000 });
    recordNotifiedHighWater(highWater, approvedSameTs);

    // Re-emitting approved at T=2000 -> suppressed
    expect(diffAuthoredReviewAlerts(seen, approvedSameTs, highWater)).toEqual([]);

    // Newer round comment at T=5000 -> alerts once
    const round2 = [mkReviewItem("commented", 5000)];
    const r2Alerts = diffAuthoredReviewAlerts(seen, round2, highWater);
    expect(r2Alerts).toHaveLength(1);
    expect(r2Alerts[0].updatedMs).toBe(5000);

    // S8: Same-round follow-up comment keeping `changes_requested` status with newer updated_ms alerts once
    const ch1 = [mkReviewItem("changes_requested", 6000)];
    seen.set(key, { status: "changes_requested", updatedMs: 6000 });
    recordNotifiedHighWater(highWater, ch1);
    const chFollowup = [mkReviewItem("changes_requested", 7500)];
    const chAlerts = diffAuthoredReviewAlerts(seen, chFollowup, highWater);
    expect(chAlerts).toHaveLength(1);
    expect(chAlerts[0].status).toBe("changes_requested");
    expect(chAlerts[0].updatedMs).toBe(7500);
  });

  it("formats distinct Korean notifications for approved, changes_requested, and commented", () => {
    const approvedMsg = formatReviewAlertNotification({
      reviewerId: "bob",
      prNumber: 77,
      status: "approved",
      detail: null,
    });
    expect(approvedMsg.label).toBe("리뷰 승인");
    expect(approvedMsg.headline).toContain("리뷰를 승인했습니다");
    expect(approvedMsg.hudMessage).toContain("리뷰를 승인했습니다");

    const changesMsg = formatReviewAlertNotification({
      reviewerId: "bob",
      prNumber: 77,
      status: "changes_requested",
      detail: "fix lint",
    });
    expect(changesMsg.label).toBe("수정 요청");
    expect(changesMsg.headline).toContain("수정을 요청했습니다");

    const commentMsg = formatReviewAlertNotification({
      reviewerId: "bob",
      prNumber: 77,
      status: "commented",
      detail: null,
    });
    expect(commentMsg.label).toBe("리뷰 코멘트");
    expect(commentMsg.headline).toContain("리뷰 코멘트를 남겼습니다");
  });

  it("defers resume re-baseline until post-resume snapshot arrives so pre-existing comments do not storm", () => {
    // Still empty right after switching receiving_only -> both (same lastPollMs): wait!
    expect(shouldCompleteResumeRebaseline(0, 10_000, 10_000)).toBe(false);
    expect(shouldCompleteResumeRebaseline(0, 0, 0)).toBe(false);

    // Non-empty snapshot arrived -> complete silent re-baseline immediately
    expect(shouldCompleteResumeRebaseline(2, 10_000, 10_000)).toBe(true);

    // Fresh poll completed with 0 open authored PRs (lastPollMs advanced) -> complete baseline
    expect(shouldCompleteResumeRebaseline(0, 15_000, 10_000)).toBe(true);
  });
});
