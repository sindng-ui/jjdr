import { describe, expect, it } from "vitest";
import {
  detectPossiblyMisconfiguredCodeReviewSkill,
  getStageSkillPlaceholder,
  getStageSkillRoleHint,
  resolveCodeReviewLoopPhase,
} from "./flowCodeReviewLoop";

describe("flowCodeReviewLoop", () => {
  it("resolves the 3-step repeating code review loop phases accurately", () => {
    expect(
      resolveCodeReviewLoopPhase({
        assignmentCount: 0,
        prReviewState: "none",
        hasUnrequestedNewCommit: false,
      })
    ).toEqual({
      phase: "request_review",
      activeStep: 1,
      awaitingPushAfterFix: false,
    });

    expect(
      resolveCodeReviewLoopPhase({
        assignmentCount: 2,
        prReviewState: "waiting",
        hasUnrequestedNewCommit: false,
      })
    ).toEqual({
      phase: "waiting_review",
      activeStep: 1,
      awaitingPushAfterFix: false,
    });

    expect(
      resolveCodeReviewLoopPhase({
        assignmentCount: 2,
        prReviewState: "feedback",
        hasUnrequestedNewCommit: false,
        events: [
          {
            id: "1",
            kind: "feedback_received",
            round: 1,
            ts_ms: 1000,
            reviewers: ["alice"],
            summary: "feedback",
          },
        ],
      })
    ).toEqual({
      phase: "needs_fix",
      activeStep: 2,
      awaitingPushAfterFix: false,
    });

    // After dispatching AI fix but before push is observed
    expect(
      resolveCodeReviewLoopPhase({
        assignmentCount: 2,
        prReviewState: "feedback",
        hasUnrequestedNewCommit: false,
        events: [
          {
            id: "1",
            kind: "feedback_received",
            round: 1,
            ts_ms: 1000,
            reviewers: ["alice"],
            summary: "feedback",
          },
          {
            id: "2",
            kind: "fix_dispatched",
            round: 1,
            ts_ms: 2000,
            reviewers: ["alice"],
            summary: "fix",
          },
        ],
      })
    ).toEqual({
      phase: "needs_fix",
      activeStep: 2,
      awaitingPushAfterFix: true,
    });

    // Once fixes are pushed, Step 3 (`ready_rerequest`) takes priority
    expect(
      resolveCodeReviewLoopPhase({
        assignmentCount: 2,
        prReviewState: "feedback",
        hasUnrequestedNewCommit: true,
      })
    ).toEqual({
      phase: "ready_rerequest",
      activeStep: 3,
      awaitingPushAfterFix: false,
    });

    expect(
      resolveCodeReviewLoopPhase({
        assignmentCount: 2,
        prReviewState: "approved",
        hasUnrequestedNewCommit: false,
      })
    ).toEqual({
      phase: "approved",
      activeStep: 0,
      awaitingPushAfterFix: false,
    });
  });

  it("warns gently when a reviewing skill is entered in code_review, but allows fix skills", () => {
    expect(detectPossiblyMisconfiguredCodeReviewSkill("/pr-review")).not.toBeNull();
    expect(detectPossiblyMisconfiguredCodeReviewSkill("code-review")).not.toBeNull();
    expect(detectPossiblyMisconfiguredCodeReviewSkill("/final-check")).not.toBeNull();

    expect(detectPossiblyMisconfiguredCodeReviewSkill("/pr-fix")).toBeNull();
    expect(detectPossiblyMisconfiguredCodeReviewSkill("review-comment-fix")).toBeNull();
    expect(detectPossiblyMisconfiguredCodeReviewSkill("address-pr-feedback")).toBeNull();
    expect(detectPossiblyMisconfiguredCodeReviewSkill("")).toBeNull();

    expect(getStageSkillPlaceholder("code_review")).toContain("/pr-fix");
    expect(getStageSkillRoleHint("code_review")).toContain("지적사항 수정");
  });
});
