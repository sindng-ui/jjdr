import { describe, expect, it } from "vitest";
import {
  DISPATCH_HANDOFF_GRACE_MS,
  resolveFlowPaneMode,
  type FlowPaneModeInput,
} from "./flowViewState";

function makeInput(overrides: Partial<FlowPaneModeInput> = {}): FlowPaneModeInput {
  return {
    needsGoalEntry: false,
    editingDoc: false,
    hasDocFilename: false,
    hasCodeDoc: false,
    hasMarkdownDoc: false,
    viewingStage: "build",
    viewingStatus: "active",
    viewingDocUpdatedMs: 0,
    isViewingCurrentStage: true,
    peekPlanDuringBuild: false,
    isAiRunning: false,
    dispatchPending: false,
    waitingForAnswer: false,
    ...overrides,
  };
}

describe("resolveFlowPaneMode", () => {
  it("exports a sane dispatch handoff grace window", () => {
    expect(DISPATCH_HANDOFF_GRACE_MS).toBe(6_000);
  });

  it("renders working_hero immediately on Plan -> Build handoff before AI flips running", () => {
    // Even if 01-plan.md was still loaded in markdown viewer for one frame
    const mode = resolveFlowPaneMode(
      makeInput({
        viewingStage: "build",
        viewingStatus: "active",
        hasMarkdownDoc: true,
        isAiRunning: false,
        dispatchPending: true,
      })
    );
    expect(mode).toBe("working_hero");
  });

  it("renders working_hero immediately on Self-Review -> PR Draft handoff", () => {
    const mode = resolveFlowPaneMode(
      makeInput({
        viewingStage: "pr",
        viewingStatus: "active",
        hasDocFilename: true,
        hasMarkdownDoc: false,
        isAiRunning: false,
        dispatchPending: true,
      })
    );
    expect(mode).toBe("working_hero");
  });

  it("renders working_hero immediately on PR Create dispatch inside stage pr", () => {
    const mode = resolveFlowPaneMode(
      makeInput({
        viewingStage: "pr",
        viewingStatus: "active",
        hasDocFilename: false,
        hasMarkdownDoc: false,
        isAiRunning: false,
        dispatchPending: true,
      })
    );
    expect(mode).toBe("working_hero");
  });

  it("hides stale markdown_viewer immediately on Plan Revise / Self-Review Fix dispatch", () => {
    const planRevise = resolveFlowPaneMode(
      makeInput({
        viewingStage: "plan",
        viewingStatus: "awaiting_approval",
        viewingDocUpdatedMs: 1_700_000_000_000,
        hasDocFilename: true,
        hasMarkdownDoc: true,
        isAiRunning: false,
        dispatchPending: true,
      })
    );
    expect(planRevise).toBe("working_hero");

    const selfReviewFix = resolveFlowPaneMode(
      makeInput({
        viewingStage: "self_review",
        viewingStatus: "awaiting_approval",
        viewingDocUpdatedMs: 1_700_000_000_000,
        hasDocFilename: true,
        hasMarkdownDoc: true,
        isAiRunning: false,
        dispatchPending: true,
      })
    );
    expect(selfReviewFix).toBe("working_hero");
  });

  it("renders decision_hero when Build is completed and AI is idle", () => {
    const mode = resolveFlowPaneMode(
      makeInput({
        viewingStage: "build",
        viewingStatus: "awaiting_approval",
        isAiRunning: false,
        dispatchPending: false,
      })
    );
    expect(mode).toBe("decision_hero");
  });

  it("renders loading_doc when Plan doc is ready on backend but viewer has not mounted yet", () => {
    const mode = resolveFlowPaneMode(
      makeInput({
        viewingStage: "plan",
        viewingStatus: "awaiting_approval",
        viewingDocUpdatedMs: 1_700_000_000_000,
        hasDocFilename: true,
        hasMarkdownDoc: false,
        isAiRunning: false,
        dispatchPending: false,
      })
    );
    expect(mode).toBe("loading_doc");
  });

  it("renders markdown_viewer when user peeks 01-plan.md during active Build", () => {
    const mode = resolveFlowPaneMode(
      makeInput({
        viewingStage: "build",
        viewingStatus: "active",
        hasMarkdownDoc: true,
        peekPlanDuringBuild: true,
        isAiRunning: true,
        dispatchPending: false,
      })
    );
    expect(mode).toBe("markdown_viewer");
  });

  it("keeps goal_entry, doc_editor, and code_viewer above working_hero", () => {
    expect(
      resolveFlowPaneMode(makeInput({ needsGoalEntry: true, isAiRunning: true }))
    ).toBe("goal_entry");
    expect(
      resolveFlowPaneMode(
        makeInput({
          viewingStage: "plan",
          editingDoc: true,
          hasDocFilename: true,
          isAiRunning: true,
        })
      )
    ).toBe("doc_editor");
    expect(
      resolveFlowPaneMode(makeInput({ hasCodeDoc: true, isAiRunning: true }))
    ).toBe("code_viewer");
  });

  it("keeps Stage 5 (code_review) and Stage 6 (cleanup) on decision_hero unless explicitDocPreview is true", () => {
    // Even if 04-pr-log.md is loaded, code_review stays on workspace unless user explicitly clicked preview
    expect(
      resolveFlowPaneMode(
        makeInput({
          viewingStage: "code_review",
          viewingStatus: "active",
          hasDocFilename: true,
          hasMarkdownDoc: true,
          explicitDocPreview: false,
          isAiRunning: false,
        })
      )
    ).toBe("decision_hero");

    expect(
      resolveFlowPaneMode(
        makeInput({
          viewingStage: "code_review",
          viewingStatus: "active",
          hasDocFilename: true,
          hasMarkdownDoc: true,
          explicitDocPreview: true,
          isAiRunning: false,
        })
      )
    ).toBe("markdown_viewer");

    // Stage 6 cleanup stays on Cleanup Workspace even if 05-summary.md exists until user opens it
    expect(
      resolveFlowPaneMode(
        makeInput({
          viewingStage: "cleanup",
          viewingStatus: "awaiting_approval",
          hasDocFilename: true,
          hasMarkdownDoc: true,
          explicitDocPreview: false,
          isAiRunning: false,
        })
      )
    ).toBe("decision_hero");

    expect(
      resolveFlowPaneMode(
        makeInput({
          viewingStage: "cleanup",
          viewingStatus: "awaiting_approval",
          hasDocFilename: true,
          hasMarkdownDoc: true,
          explicitDocPreview: true,
          isAiRunning: false,
        })
      )
    ).toBe("markdown_viewer");
  });

  it("renders working_hero while Stage 4 PR detection probe is active", () => {
    expect(
      resolveFlowPaneMode(
        makeInput({
          viewingStage: "pr",
          viewingStatus: "active",
          hasDocFilename: false,
          hasMarkdownDoc: false,
          isAiRunning: false,
          dispatchPending: false,
          prDetecting: true,
        })
      )
    ).toBe("working_hero");
  });
});
