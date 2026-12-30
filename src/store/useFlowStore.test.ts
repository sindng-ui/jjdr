import { beforeEach, describe, expect, it } from "vitest";
import type { FlowState } from "../types/flow";
import { MAX_TRACKED_FLOWS, useFlowStore } from "./useFlowStore";

function mkFlow(id: string, updatedMs: number): FlowState {
  return {
    version: 1,
    id,
    project_id: "p1",
    branch: `feat/${id}`,
    goal: `Goal ${id}`,
    current_stage: "plan",
    stages: {
      plan: { status: "active", doc_file: "01-plan.md", doc_revision: 0 },
      build: { status: "pending", doc_file: null, doc_revision: 0 },
      self_review: { status: "pending", doc_file: "02-self-review.md", doc_revision: 0 },
      pr: { status: "pending", doc_file: "03-pr-draft.md", doc_revision: 0 },
      code_review: { status: "pending", doc_file: "04-pr-log.md", doc_revision: 0 },
      cleanup: { status: "pending", doc_file: "05-summary.md", doc_revision: 0 },
    },
    waiting_for_answer: false,
    created_ms: updatedMs,
    updated_ms: updatedMs,
  };
}

describe("useFlowStore", () => {
  beforeEach(() => {
    useFlowStore.setState({
      flowsByWorktree: {},
      activeFlowWorkspace: null,
      promoteFlowTarget: null,
      flowArchiveModalOpen: false,
    });
  });

  it("avoids unnecessary state replacement when upserting an identical flow", () => {
    const f1 = mkFlow("a", 100);
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-a", f1);
    const ref1 = useFlowStore.getState().flowsByWorktree;

    useFlowStore.getState().upsertFlow("K:/repo/wt-a/", { ...f1 });
    const ref2 = useFlowStore.getState().flowsByWorktree;
    expect(ref2).toBe(ref1);
  });

  it("prunes removed worktrees and caps total tracked flows at MAX_TRACKED_FLOWS", () => {
    const batch: Record<string, FlowState> = {};
    for (let i = 0; i < MAX_TRACKED_FLOWS + 15; i += 1) {
      batch[`/repo/wt-${i}`] = mkFlow(`id-${i}`, i + 1);
    }
    useFlowStore.getState().mergeScannedFlows(batch);
    expect(Object.keys(useFlowStore.getState().flowsByWorktree).length).toBe(
      MAX_TRACKED_FLOWS
    );

    const valid = new Set(["/repo/wt-314"]);
    useFlowStore.getState().mergeScannedFlows({}, valid);
    expect(Object.keys(useFlowStore.getState().flowsByWorktree)).toEqual([
      "/repo/wt-314",
    ]);
  });

  it("rejects older updated_ms snapshots, tracks preset updates, and batch-removes flows with dangling UI refs", () => {
    const newer = mkFlow("same", 500);
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-1", newer);
    const refAfterNewer = useFlowStore.getState().flowsByWorktree;

    // Older snapshot with same flow id must be ignored
    const older = { ...mkFlow("same", 200), goal: "Stale goal" };
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-1", older);
    expect(useFlowStore.getState().flowsByWorktree).toBe(refAfterNewer);
    expect(useFlowStore.getState().flowsByWorktree["k:/repo/wt-1"].goal).toBe(
      "Goal same"
    );

    // Preset change on same/newer timestamp must trigger update
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-1", {
      ...newer,
      preset: "hotfix",
      updated_ms: 600,
    });
    expect(useFlowStore.getState().flowsByWorktree["k:/repo/wt-1"].preset).toBe(
      "hotfix"
    );

    // review_tracker mutation must trigger store update while identical tracker preserves reference
    const withTracker: FlowState = {
      ...newer,
      preset: "hotfix",
      updated_ms: 650,
      review_tracker: {
        current_round: 1,
        request_count: 1,
        feedback_count: 0,
        fix_count: 0,
        events: [
          {
            id: "req-1",
            kind: "requested",
            round: 1,
            ts_ms: 650,
            reviewers: ["alice"],
            summary: "R1",
          },
        ],
      },
    };
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-1", withTracker);
    const refAfterTracker = useFlowStore.getState().flowsByWorktree;
    expect(
      useFlowStore.getState().flowsByWorktree["k:/repo/wt-1"].review_tracker
        ?.request_count
    ).toBe(1);
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-1", { ...withTracker });
    expect(useFlowStore.getState().flowsByWorktree).toBe(refAfterTracker);

    // removeFlows clears multiple worktrees plus dangling activeFlowWorkspace & promoteFlowTarget
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-2", mkFlow("two", 700));
    useFlowStore.getState().setActiveFlowWorkspace({
      worktreePath: "K:\\repo\\wt-1",
      projectId: "p1",
      projectName: "jjdr",
      branch: "feat/same",
      viewingStage: "plan",
      browseAllFiles: false,
      editingDoc: false,
      docVersionTick: 0,
    });
    useFlowStore.getState().setPromoteFlowTarget({
      projectId: "p1",
      projectName: "jjdr",
      worktreePath: "K:\\repo\\wt-2",
      branch: "feat/two",
      address: null,
    });

    useFlowStore.getState().removeFlows(["K:\\repo\\wt-1", "K:\\repo\\wt-2"]);
    expect(useFlowStore.getState().flowsByWorktree).toEqual({});
    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();
    expect(useFlowStore.getState().promoteFlowTarget).toBeNull();
  });

  it("tracks custom_stages equality and pipelineConfigTarget cleanly", () => {
    const base = mkFlow("custom", 100);
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-c", base);
    const withCustom: FlowState = {
      ...base,
      updated_ms: 100,
      custom_stages: [
        {
          id: "c_design",
          label: "설계",
          mode: "doc_gate",
          doc_file: "c-design.md",
          allow_code_edits: false,
          skip_in_hotfix: true,
        },
      ],
    };
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-c", withCustom);
    const refAfter = useFlowStore.getState().flowsByWorktree;
    expect(
      useFlowStore.getState().flowsByWorktree["k:/repo/wt-c"].custom_stages?.length
    ).toBe(1);
    // Identical custom_stages preserves reference
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-c", {
      ...withCustom,
      custom_stages: [{ ...withCustom.custom_stages![0] }],
    });
    expect(useFlowStore.getState().flowsByWorktree).toBe(refAfter);

    useFlowStore.getState().setPipelineConfigTarget({ projectId: "p1", worktreePath: "K:\\repo\\wt-c" });
    expect(useFlowStore.getState().pipelineConfigTarget?.projectId).toBe("p1");
    useFlowStore.getState().setPipelineConfigTarget(null);
    expect(useFlowStore.getState().pipelineConfigTarget).toBeNull();
  });

  it("clears individual zenAutoOpenedStamps entries cleanly on clearZenAutoOpened", () => {
    useFlowStore.getState().markZenAutoOpened("wt::p1::a", "stamp-1");
    useFlowStore.getState().markZenAutoOpened("wt::p1::b", "stamp-2");
    useFlowStore.getState().clearZenAutoOpened("wt::p1::a");
    expect(useFlowStore.getState().zenAutoOpenedStamps["wt::p1::a"]).toBeUndefined();
    expect(useFlowStore.getState().zenAutoOpenedStamps["wt::p1::b"]).toBe("stamp-2");
    const refBefore = useFlowStore.getState().zenAutoOpenedStamps;
    useFlowStore.getState().clearZenAutoOpened("wt::p1::missing");
    expect(useFlowStore.getState().zenAutoOpenedStamps).toBe(refBefore);
  });

  it("tracks autopilot state equality and cleans up countdowns on removeFlow", () => {
    const base = mkFlow("ap", 100);
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-ap", base);
    const withAp: FlowState = {
      ...base,
      updated_ms: 100,
      autopilot: {
        enabled: true,
        status: "running",
        auto_resumable: false,
        self_review_fix_attempts: 0,
      },
    };
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-ap", withAp);
    const refAfter = useFlowStore.getState().flowsByWorktree;
    expect(useFlowStore.getState().flowsByWorktree["k:/repo/wt-ap"].autopilot?.status).toBe("running");

    // Identical autopilot preserves reference
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-ap", {
      ...withAp,
      autopilot: { ...withAp.autopilot! },
    });
    expect(useFlowStore.getState().flowsByWorktree).toBe(refAfter);

    useFlowStore.getState().setAutopilotCountdown("K:\\repo\\wt-ap", {
      targetStage: "build",
      targetLabel: "구현",
      deadlineMs: 999_999,
      actionKind: "dispatch_stage",
    });
    expect(useFlowStore.getState().autopilotCountdownByWt["k:/repo/wt-ap"]?.targetStage).toBe("build");
    useFlowStore.getState().removeFlow("K:\\repo\\wt-ap");
    expect(useFlowStore.getState().autopilotCountdownByWt["k:/repo/wt-ap"]).toBeUndefined();
  });
});
