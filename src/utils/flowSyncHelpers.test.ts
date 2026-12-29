import { describe, expect, it } from "vitest";
import type { FlowState } from "../types/flow";
import {
  computeActionGateConfirmDelayMs,
  shouldCheckFlowStageDoc,
  shouldSyncRunningFlowStage,
} from "./flowSyncHelpers";

function mkFlow(overrides: Partial<FlowState> = {}): FlowState {
  return {
    version: 1,
    id: "flow-sync-1",
    project_id: "p1",
    branch: "feat/sync",
    goal: "Implement feature",
    current_stage: "build",
    stages: {
      plan: { status: "done", doc_file: "01-plan.md", doc_revision: 1 },
      build: { status: "active", doc_file: null, doc_revision: 0 },
      self_review: { status: "pending", doc_file: "02-self-review.md", doc_revision: 0 },
      pr: { status: "pending", doc_file: "03-pr-draft.md", doc_revision: 0 },
      code_review: { status: "pending", doc_file: "04-pr-log.md", doc_revision: 0 },
      cleanup: { status: "pending", doc_file: "05-summary.md", doc_revision: 0 },
    },
    waiting_for_answer: false,
    created_ms: 1000,
    updated_ms: 2000,
    ...overrides,
  };
}

describe("flowSyncHelpers", () => {
  it("heals stale waiting_for_answer and stale ActionGate awaiting_approval when AI is running", () => {
    const waitingPlan = mkFlow({
      current_stage: "plan",
      waiting_for_answer: true,
      stages: {
        ...mkFlow().stages,
        plan: { status: "active", doc_file: "01-plan.md", doc_revision: 0 },
      },
    });
    expect(shouldSyncRunningFlowStage(waitingPlan, "running")).toBe(true);
    expect(shouldSyncRunningFlowStage(waitingPlan, "idle")).toBe(false);

    const staleBuild = mkFlow({
      current_stage: "build",
      stages: {
        ...mkFlow().stages,
        build: { status: "awaiting_approval", doc_file: null, doc_revision: 0 },
      },
    });
    expect(shouldSyncRunningFlowStage(staleBuild, "running")).toBe(true);
    expect(shouldSyncRunningFlowStage(staleBuild, "ready")).toBe(false);

    // DocGate awaiting_approval must NOT auto-revert via shouldSyncRunningFlowStage
    const awaitingPlan = mkFlow({
      current_stage: "plan",
      stages: {
        ...mkFlow().stages,
        plan: { status: "awaiting_approval", doc_file: "01-plan.md", doc_revision: 1 },
      },
    });
    expect(shouldSyncRunningFlowStage(awaitingPlan, "running")).toBe(false);
  });

  it("blocks needs_you -> idle false completion on ActionGate while preserving running -> idle/ready and doc_gate edges", () => {
    const activeBuild = mkFlow({ current_stage: "build" });

    // Permission/question dismissal (`needs_you -> idle`) must NOT prematurely trigger build completion
    expect(
      shouldCheckFlowStageDoc({
        flow: activeBuild,
        prevBucket: "needs_you",
        curBucket: "idle",
        hasLiveAiInWt: true,
      })
    ).toBe(false);

    // Real AI turn completion (`running -> idle` / `running -> ready`) triggers confirmation check
    expect(
      shouldCheckFlowStageDoc({
        flow: activeBuild,
        prevBucket: "running",
        curBucket: "idle",
        hasLiveAiInWt: true,
      })
    ).toBe(true);
    expect(
      shouldCheckFlowStageDoc({
        flow: activeBuild,
        prevBucket: "running",
        curBucket: "ready",
        hasLiveAiInWt: true,
      })
    ).toBe(true);

    // Dead AI session on ActionGate must NOT mark completion (should show interrupted recovery instead)
    expect(
      shouldCheckFlowStageDoc({
        flow: activeBuild,
        prevBucket: "running",
        curBucket: "idle",
        hasLiveAiInWt: false,
      })
    ).toBe(false);

    // DocGate (`plan`) still allows `needs_you -> idle` because Rust checks real file mtime on disk
    const activePlan = mkFlow({
      current_stage: "plan",
      stages: {
        ...mkFlow().stages,
        plan: { status: "active", doc_file: "01-plan.md", doc_revision: 0 },
      },
    });
    expect(
      shouldCheckFlowStageDoc({
        flow: activePlan,
        prevBucket: "needs_you",
        curBucket: "idle",
        hasLiveAiInWt: true,
      })
    ).toBe(true);
  });

  it("computes ActionGate confirmation grace delay cleanly for ready vs idle edges", () => {
    // Mature stage (>2.5s) transitioning to explicit `ready`: 650ms so fresh preview lands before question check
    expect(computeActionGateConfirmDelayMs("ready", 1_000, 5_000)).toBe(650);
    // Brand-new stage (<2.5s) transitioning to `ready`: waits remaining boot grace (>= 1200ms)
    expect(computeActionGateConfirmDelayMs("ready", 1_000, 1_500)).toBe(2000);
    // Ambiguous `idle` edge on mature stage: minimum 1200ms anti-flicker grace
    expect(computeActionGateConfirmDelayMs("idle", 1_000, 10_000)).toBe(1200);
  });
});
