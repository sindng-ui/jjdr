import { describe, expect, it } from "vitest";
import {
  isAutoReviewWorktreePath,
  partitionRadarLanesForAutoReview,
} from "./radarAutoReview";
import type { MatrixProjectLane } from "../types/domain";

describe("radarAutoReview", () => {
  it("recognizes ephemeral auto-review worktree paths", () => {
    expect(isAutoReviewWorktreePath("K:/repo/jjdr-rev-pr412-ab12cd99")).toBe(true);
    expect(isAutoReviewWorktreePath("K:\\repo\\jjdr-rev-pr7-deadbeef\\")).toBe(true);
    expect(isAutoReviewWorktreePath("K:/repo/jjdr-feature-auth")).toBe(false);
  });

  it("extracts auto-review worktrees into top-level list and removes them from user lanes", () => {
    const lane = {
      project: { id: "p1", name: "jjdr", color: "#38bdf8", repo_path: "K:/repo/jjdr" },
      cells: [
        { worktree: { path: "K:/repo/jjdr", branch: "main", is_main: true }, sessions: [] },
        { worktree: { path: "K:/repo/jjdr-feat", branch: "feat", is_main: false }, sessions: [] },
        { worktree: { path: "K:/repo/jjdr-rev-pr99-a1b2c3", branch: "pr-99", is_main: false }, sessions: [] },
      ],
    } as unknown as MatrixProjectLane;

    const { autoReviewItems, userLanes } = partitionRadarLanesForAutoReview(
      [lane],
      {},
      {}
    );
    expect(autoReviewItems).toHaveLength(1);
    expect(autoReviewItems[0].cell.worktree.branch).toBe("pr-99");
    expect(userLanes[0].cells).toHaveLength(2);
    expect(userLanes[0].cells.map((c) => c.worktree.branch)).toEqual(["main", "feat"]);
  });

  it("preserves original lane object reference when no cells are separated or removed", () => {
    const untouchedLane = {
      project: { id: "p2", name: "app", color: "#34d399", repo_path: "K:/repo/app" },
      cells: [
        { worktree: { path: "K:/repo/app", branch: "main", is_main: true }, sessions: [] },
        { worktree: { path: "K:/repo/app-feat", branch: "feat", is_main: false }, sessions: [] },
      ],
    } as unknown as MatrixProjectLane;

    const { userLanes } = partitionRadarLanesForAutoReview([untouchedLane], {}, {});
    expect(userLanes[0]).toBe(untouchedLane);
  });
});
