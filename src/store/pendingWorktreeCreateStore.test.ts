import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_PENDING_CREATIONS,
  usePendingWorktreeCreateStore,
} from "./pendingWorktreeCreateStore";
import { useAppStore } from "./useAppStore";

describe("usePendingWorktreeCreateStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    usePendingWorktreeCreateStore.getState().resetForTests();
    useAppStore.setState({
      settings: {
        ...useAppStore.getState().settings,
        low_power_animations: false,
      },
    });
  });

  afterEach(() => {
    usePendingWorktreeCreateStore.getState().resetForTests();
    vi.useRealTimers();
  });

  it("starts, updates phase, and removes creations while preserving unaffected project references", () => {
    const store = usePendingWorktreeCreateStore.getState();
    const idA = store.startCreation({
      projectId: "proj-a",
      branchName: "feat/alpha",
      baseBranch: "main",
      agentLabel: "agy",
      prNumber: 42,
    });
    const idB = store.startCreation({
      projectId: "proj-b",
      branchName: "fix/beta",
    });

    const listBBefore = usePendingWorktreeCreateStore.getState().byProjectId["proj-b"];
    expect(usePendingWorktreeCreateStore.getState().byProjectId["proj-a"]).toHaveLength(1);
    expect(usePendingWorktreeCreateStore.getState().byProjectId["proj-a"][0]).toMatchObject({
      id: idA,
      branchName: "feat/alpha",
      phase: "git_worktree",
      status: "creating",
      prNumber: 42,
    });

    store.updatePhase(idA, "bootstrap");
    expect(usePendingWorktreeCreateStore.getState().byProjectId["proj-a"][0].phase).toBe(
      "bootstrap"
    );
    // Project B array reference is untouched (zero re-render for unrelated project nests)
    expect(usePendingWorktreeCreateStore.getState().byProjectId["proj-b"]).toBe(
      listBBefore
    );

    store.updatePhase(idA, "launching_ai");
    store.updatePhase(idA, "syncing");
    expect(usePendingWorktreeCreateStore.getState().byProjectId["proj-a"][0].phase).toBe(
      "syncing"
    );

    store.removeCreation(idA);
    expect(usePendingWorktreeCreateStore.getState().byProjectId["proj-a"]).toBeUndefined();
    expect(
      usePendingWorktreeCreateStore.getState().byProjectId["proj-a"] ??
        EMPTY_PENDING_CREATIONS
    ).toBe(EMPTY_PENDING_CREATIONS);

    store.removeCreation(idB);
    expect(usePendingWorktreeCreateStore.getState().byProjectId).toEqual({});
  });

  it("flashes failed state, transitions to exiting, and removes cleanly (or dismisses immediately)", () => {
    const store = usePendingWorktreeCreateStore.getState();
    const id1 = store.startCreation({
      projectId: "proj-a",
      branchName: "feat/conflict",
    });

    store.failCreation(id1, "fatal: branch 'feat/conflict' already exists\nmore details");
    const failed = usePendingWorktreeCreateStore.getState().byProjectId["proj-a"][0];
    expect(failed.status).toBe("failed");
    expect(failed.exiting).toBe(false);
    expect(failed.errorMessage).toBe("fatal: branch 'feat/conflict' already exists");

    // Phase updates are ignored once failed
    store.updatePhase(id1, "launching_ai");
    expect(usePendingWorktreeCreateStore.getState().byProjectId["proj-a"][0].status).toBe(
      "failed"
    );

    // After 1800ms it enters exiting animation; after 250ms more it is removed
    vi.advanceTimersByTime(1800);
    expect(usePendingWorktreeCreateStore.getState().byProjectId["proj-a"][0].exiting).toBe(
      true
    );
    vi.advanceTimersByTime(250);
    expect(usePendingWorktreeCreateStore.getState().byProjectId["proj-a"]).toBeUndefined();

    // Immediate manual dismiss cancels timers and removes at once
    const id2 = store.startCreation({
      projectId: "proj-a",
      branchName: "feat/manual-dismiss",
    });
    store.failCreation(id2, "git error");
    store.removeCreation(id2);
    expect(usePendingWorktreeCreateStore.getState().byProjectId["proj-a"]).toBeUndefined();
    vi.advanceTimersByTime(5000);
    expect(usePendingWorktreeCreateStore.getState().byProjectId["proj-a"]).toBeUndefined();
  });

  it("enforces the global 20-entry cap across projects", () => {
    const store = usePendingWorktreeCreateStore.getState();
    for (let i = 0; i < 25; i++) {
      vi.advanceTimersByTime(10);
      store.startCreation({
        projectId: i % 2 === 0 ? "proj-a" : "proj-b",
        branchName: `feat/wt-${i}`,
      });
    }
    const map = usePendingWorktreeCreateStore.getState().byProjectId;
    const total = Object.values(map).reduce((sum, list) => sum + list.length, 0);
    expect(total).toBe(20);
  });

  it("clears failure timers cleanly when global cap evicts an older failed entry", () => {
    const store = usePendingWorktreeCreateStore.getState();
    const oldestFailedId = store.startCreation({
      projectId: "proj-a",
      branchName: "feat/oldest-failed",
    });
    store.failCreation(oldestFailedId, "branch conflict");

    // Push 20 newer entries so the oldest failed entry is evicted by global cap
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(10);
      store.startCreation({
        projectId: "proj-b",
        branchName: `feat/newer-${i}`,
      });
    }

    const beforeTimers = usePendingWorktreeCreateStore.getState().byProjectId;
    expect(beforeTimers["proj-a"]).toBeUndefined();
    expect(beforeTimers["proj-b"]).toHaveLength(20);

    // Advance well past the 1800ms + 250ms failure timers — evicted entry's timers were cleared
    vi.advanceTimersByTime(5000);
    const afterTimers = usePendingWorktreeCreateStore.getState().byProjectId;
    expect(afterTimers["proj-a"]).toBeUndefined();
    expect(afterTimers["proj-b"]).toHaveLength(20);
  });
});
