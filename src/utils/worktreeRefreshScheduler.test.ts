import { describe, expect, it } from "vitest";
import type { WorktreeInfo } from "../types/domain";
import {
  computeNextPeriodicWorktreePollMs,
  computePostScanCooldownMs,
  computeWorktreesMapSignature,
  DEFAULT_PERIODIC_WORKTREE_POLL_MS,
  MAX_POST_SCAN_COOLDOWN_MS,
} from "./worktreeRefreshScheduler";

function makeWt(overrides: Partial<WorktreeInfo> = {}): WorktreeInfo {
  return {
    path: "k:/repo/wt-a",
    head: "abc123",
    branch: "feat/demo",
    is_main: false,
    is_bare: false,
    is_detached: false,
    is_merged: false,
    dirty_count: 1,
    added_lines: 10,
    deleted_lines: 2,
    changed_files: ["src/a.ts"],
    overlap_files: [],
    rebase_branch: null,
    ...overrides,
  };
}

describe("worktreeRefreshScheduler", () => {
  it("computes duration-aware post-scan cooldown bounded by base and 60s max", () => {
    expect(computePostScanCooldownMs(500, 12_000)).toBe(12_000);
    expect(computePostScanCooldownMs(10_000, 12_000)).toBe(20_000);
    expect(computePostScanCooldownMs(45_000, 12_000)).toBe(MAX_POST_SCAN_COOLDOWN_MS);
    expect(computePostScanCooldownMs(-50, 10_000)).toBe(10_000);
  });

  it("backs off periodic worktree poll interval under slow scans", () => {
    expect(computeNextPeriodicWorktreePollMs(800)).toBe(
      DEFAULT_PERIODIC_WORKTREE_POLL_MS
    );
    expect(computeNextPeriodicWorktreePollMs(4_000)).toBe(90_000);
    expect(computeNextPeriodicWorktreePollMs(9_999)).toBe(90_000);
    expect(computeNextPeriodicWorktreePollMs(10_000)).toBe(120_000);
  });

  it("produces deterministic lightweight signatures sensitive to worktree mutations", () => {
    const a = computeWorktreesMapSignature({
      p2: [makeWt({ path: "k:/p2/main", is_main: true })],
      p1: [makeWt()],
    });
    const b = computeWorktreesMapSignature({
      p1: [makeWt()],
      p2: [makeWt({ path: "k:/p2/main", is_main: true })],
    });
    expect(a).toBe(b);

    const changed = computeWorktreesMapSignature({
      p1: [makeWt({ dirty_count: 2 })],
      p2: [makeWt({ path: "k:/p2/main", is_main: true })],
    });
    expect(changed).not.toBe(a);
    expect(computeWorktreesMapSignature({})).toBe("");
  });
});
