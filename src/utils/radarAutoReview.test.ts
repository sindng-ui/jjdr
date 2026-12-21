import { describe, expect, it } from "vitest";
import {
  extractAutoReviewPrNumberFromPath,
  isAutoReviewWorktreePath,
  partitionRadarLanesForAutoReview,
  resolveAutoReviewRowStatus,
} from "./radarAutoReview";
import type { AutoReviewJob, MatrixProjectLane } from "../types/domain";

describe("radarAutoReview", () => {
  it("recognizes ephemeral auto-review worktree paths and extracts PR numbers", () => {
    expect(isAutoReviewWorktreePath("K:/repo/jjdr-rev-pr412-ab12cd99")).toBe(true);
    expect(isAutoReviewWorktreePath("K:\\repo\\jjdr-rev-pr7-deadbeef\\")).toBe(true);
    expect(isAutoReviewWorktreePath("K:/repo/jjdr-feature-auth")).toBe(false);
    expect(extractAutoReviewPrNumberFromPath("K:/repo/jjdr-rev-pr412-ab12cd99")).toBe(412);
    expect(extractAutoReviewPrNumberFromPath("K:\\repo\\jjdr-rev-pr7-deadbeef\\")).toBe(7);
    expect(extractAutoReviewPrNumberFromPath("K:/repo/jjdr-feature-auth")).toBeNull();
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

  it("keeps cleaning_up and acked auto-review worktrees continuously visible until removed", () => {
    const wtPath = "K:/repo/jjdr-rev-pr99-a1b2c3";
    const lane = {
      project: { id: "p1", name: "jjdr", color: "#38bdf8", repo_path: "K:/repo/jjdr" },
      cells: [
        { worktree: { path: wtPath, branch: "pr-99", is_main: false }, sessions: [] },
      ],
    } as unknown as MatrixProjectLane;

    const cleaningJob = {
      request_id: "r1",
      phase: "cleaning_up",
      cleanup_stage: "deleting_worktree",
      worktree_path: wtPath,
      updated_ms: 100,
    } as unknown as AutoReviewJob;

    const { autoReviewItems: duringClean } = partitionRadarLanesForAutoReview(
      [lane],
      { "k:/repo/jjdr-rev-pr99-a1b2c3": cleaningJob },
      {}
    );
    expect(duringClean).toHaveLength(1);
    expect(resolveAutoReviewRowStatus(duringClean[0].job, false)).toMatchObject({
      label: "Worktree 삭제 중",
      spinning: true,
      isCleaning: true,
    });

    const retryingJob = {
      ...cleaningJob,
      phase: "acked",
      worktree_path: null,
      cleanup_worktree_path: wtPath,
      cleanup_stage: "retrying_delete",
    } as unknown as AutoReviewJob;

    const { autoReviewItems: duringRetry } = partitionRadarLanesForAutoReview(
      [lane],
      { "k:/repo/jjdr-rev-pr99-a1b2c3": retryingJob },
      {}
    );
    expect(duringRetry).toHaveLength(1);
    expect(resolveAutoReviewRowStatus(duringRetry[0].job, false)).toMatchObject({
      label: "삭제 재시도 중",
      spinning: true,
      isCleaning: true,
    });
  });

  it("resolves Korean status labels for optimistic ack, delete failure, gh_missing, and orphan standby", () => {
    expect(resolveAutoReviewRowStatus(null, true)).toMatchObject({
      label: "세션 종료 중",
      spinning: true,
      isCleaning: true,
    });
    expect(
      resolveAutoReviewRowStatus(
        { phase: "acked", cleanup_stage: "delete_failed" } as AutoReviewJob,
        false
      )
    ).toMatchObject({ label: "삭제 실패", tone: "action", spinning: false });
    expect(
      resolveAutoReviewRowStatus(
        { phase: "failed", completion_evidence: "gh_missing" } as AutoReviewJob,
        false
      )
    ).toMatchObject({ label: "GH 미등록", tone: "action", isCleaning: false });
    expect(resolveAutoReviewRowStatus(null, false, false)).toMatchObject({
      label: "정리 대기 중",
      spinning: false,
    });
  });
});
