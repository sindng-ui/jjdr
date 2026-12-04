import { describe, expect, it } from "vitest";
import {
  AUTO_REVIEW_TIMEOUT_MS,
  computeNextTimeoutCheckDelayMs,
  findTimedOutAutoReviewJobs,
  isPendingCommentAutoReview,
  makeAutoReviewTimeoutKey,
} from "./autoReviewTimeout";
import type { AutoReviewJob } from "../types/domain";

function makeJob(overrides: Partial<AutoReviewJob>): AutoReviewJob {
  return {
    request_id: "req-1",
    project_id: "proj-1",
    repo_url: "github.com/acme/jjdr",
    pr_number: 42,
    pr_title: "Add feature",
    pr_url: "https://github.com/acme/jjdr/pull/42",
    author_id: "teammate",
    head_sha: "abc123",
    head_branch: "feat/x",
    base_branch: "main",
    phase: "reviewing",
    created_ms: 1_000_000,
    updated_ms: 1_000_000,
    requested_at_ms: 1_000_000,
    ...overrides,
  } as AutoReviewJob;
}

describe("autoReviewTimeout", () => {
  it("flags reviewing job after 1 hour and ignores already-commented or acked jobs", () => {
    const start = 1_000_000;
    const afterOneHour = start + AUTO_REVIEW_TIMEOUT_MS + 5_000;
    const jobs = [
      makeJob({ request_id: "r1", phase: "reviewing", created_ms: start }),
      makeJob({
        request_id: "r2",
        phase: "ready_for_ack",
        completion_evidence: "gh_and_md",
        created_ms: start,
      }),
      makeJob({
        request_id: "r3",
        phase: "ready_for_ack",
        completion_evidence: "md_only",
        created_ms: start,
      }),
      makeJob({ request_id: "r4", phase: "acked", created_ms: start }),
    ];

    const alerts = findTimedOutAutoReviewJobs(jobs, new Set(), afterOneHour);
    expect(alerts.map((a) => a.requestId)).toEqual(["r1", "r3"]);
  });

  it("returns null timer delay when no pending jobs exist (zero idle timers)", () => {
    const doneJob = makeJob({ phase: "ready_for_ack", completion_evidence: "gh_only" });
    expect(isPendingCommentAutoReview(doneJob)).toBe(false);
    expect(computeNextTimeoutCheckDelayMs([doneJob], new Set(), 2_000_000)).toBeNull();

    const active = makeJob({ phase: "reviewing", created_ms: 1_000_000 });
    const notified = new Set([makeAutoReviewTimeoutKey(active)]);
    expect(computeNextTimeoutCheckDelayMs([active], notified, 2_000_000)).toBeNull();
  });
});
