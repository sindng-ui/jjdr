import { describe, expect, it } from "vitest";
import { buildZenHeroBriefing } from "./zenHeroBriefing";
import type {
  AutoReviewJob,
  EnrichedSession,
  TerminalInfo,
  WorktreeCardMeta,
  WorktreeInfo,
} from "../types/domain";
import type { EffectiveMission } from "./missionDetector";

function mkWorktree(partial: Partial<WorktreeInfo> = {}): WorktreeInfo {
  return {
    path: "K:/repo/jjdr-wt-feat",
    head: "abc1234",
    branch: "feat/zen-inbox-v2",
    is_main: false,
    is_bare: false,
    is_detached: false,
    is_merged: false,
    dirty_count: 3,
    added_lines: 184,
    deleted_lines: 62,
    changed_files: ["a.ts", "b.ts", "c.ts"],
    overlap_files: [],
    ...partial,
  };
}

function mkSession(partial: Partial<EnrichedSession> = {}): EnrichedSession {
  const terminal: TerminalInfo = {
    address: "t-1",
    name: null,
    labels: {},
    argv: ["claude"],
    cwd: "K:/repo/jjdr-wt-feat",
    state: "live",
    created_ms: 1_000_000,
    screen: "exact",
    cols: 120,
    rows: 30,
    turn: 2,
    title: "",
    keep: true,
    status: { state: "done", msg: "Refactored card and passed 42 tests." },
  };
  return {
    address: "t-1",
    terminal,
    bucket: "ready",
    priorityScore: 0,
    isStuck: false,
    stuckMinutes: 0,
    unackedDone: true,
    projectId: "p1",
    projectName: "jjdr",
    projectColor: "#7c8cf8",
    projectGroup: "Work",
    worktreePath: "K:/repo/jjdr-wt-feat",
    branch: "feat/zen-inbox-v2",
    worktree: mkWorktree(),
    previewLines: [],
    queuedCount: 0,
    agentLabel: "claude",
    elapsedMs: 360_000,
    ...partial,
  };
}

const EMPTY_MISSION: EffectiveMission = {
  kind: null,
  prNumber: null,
  prUrl: null,
  isAutoKind: false,
  isAutoPr: false,
  hasAny: false,
  sourceLabel: "none",
};

describe("buildZenHeroBriefing", () => {
  it("builds a clean Ready briefing with large PR metadata, non-duplicate subline, and never leaks raw worktreePath", () => {
    const meta: WorktreeCardMeta = {
      display_name: "Zen Inbox 승인 카드 개편",
      note: "Zero-Blur 60fps 유지",
    };
    const mission: EffectiveMission = {
      kind: "dev",
      prNumber: 142,
      prUrl: "https://github.com/org/jjdr/pull/142",
      isAutoKind: true,
      isAutoPr: true,
      hasAny: true,
      sourceLabel: "auto",
    };

    const res = buildZenHeroBriefing({
      session: mkSession(),
      cardMeta: meta,
      mission,
    });

    expect(res.tone).toBe("ready");
    expect(res.stateLabel).toBe("READY");
    expect(res.stampWord).toBe("CLEARED");
    expect(res.title).toBe("Zen Inbox 승인 카드 개편");
    expect(res.subline).toBe("feat/zen-inbox-v2 · Zero-Blur 60fps 유지");
    expect(res.subline).not.toContain("K:/repo");
    expect(res.prNumber).toBe(142);
    expect(res.prUrl).toBe("https://github.com/org/jjdr/pull/142");
    expect(res.isCommandStyle).toBe(false);
    expect(res.hasDiff).toBe(true);
    expect(res.diffAdded).toBe(184);
    expect(res.diffDeleted).toBe(62);
    expect(res.diffFiles).toBe(3);
  });

  it("avoids duplicating branch name in subline when no display_name is configured", () => {
    const res = buildZenHeroBriefing({
      session: mkSession({ worktree: mkWorktree({ is_main: true }) }),
      mission: EMPTY_MISSION,
    });

    expect(res.title).toBe("feat/zen-inbox-v2");
    expect(res.subline).toBe("ROOT");
    expect(res.prNumber).toBeNull();
  });

  it("classifies permission approval cards as APPROVAL with APPROVED stamp and command styling", () => {
    const base = mkSession();
    const res = buildZenHeroBriefing({
      session: {
        ...base,
        bucket: "needs_you",
        terminal: {
          ...base.terminal,
          status: {
            state: "blocked",
            kind: "permission",
            msg: "$ cargo test --package payment-core",
          },
        },
      },
      mission: { ...EMPTY_MISSION, prNumber: 318, hasAny: true },
    });

    expect(res.tone).toBe("approval");
    expect(res.stateLabel).toBe("APPROVAL");
    expect(res.stampWord).toBe("APPROVED");
    expect(res.isCommandStyle).toBe(true);
    expect(res.summaryText).toBe("$ cargo test --package payment-core");
  });

  it("prioritizes autoReviewJob PR title, number, author, and GitHub verification badge", () => {
    const job = {
      request_id: "r1",
      repo_url: "https://github.com/org/core",
      project_id: "p2",
      project_name: "core-engine",
      repo_path: "K:/repo/core",
      pr_number: 891,
      pr_url: "https://github.com/org/core/pull/891",
      pr_title: "Worker snapshot cache memory cap",
      base_branch: "main",
      head_branch: "pr-891-rev",
      head_sha: "deadbeef",
      author_id: "jihoon",
      review_verified: true,
    } as unknown as AutoReviewJob;

    const res = buildZenHeroBriefing({
      session: mkSession({ branch: "pr-891-rev" }),
      mission: EMPTY_MISSION,
      autoReviewJob: job,
    });

    expect(res.tone).toBe("auto_review");
    expect(res.stateLabel).toBe("AUTO-REVIEW");
    expect(res.title).toBe("Worker snapshot cache memory cap");
    expect(res.subline).toBe("pr-891-rev");
    expect(res.prNumber).toBe(891);
    expect(res.autoReviewAuthor).toBe("jihoon");
    expect(res.autoReviewVerified).toBe(true);
  });

  it("classifies merged non-main worktrees as MERGED with canDismissMerged=true", () => {
    const res = buildZenHeroBriefing({
      session: mkSession({
        worktree: mkWorktree({ is_main: false, is_merged: true, dirty_count: 0, added_lines: 0, deleted_lines: 0, changed_files: [] }),
      }),
      mission: EMPTY_MISSION,
    });

    expect(res.tone).toBe("merged");
    expect(res.stateLabel).toBe("MERGED");
    expect(res.canDismissMerged).toBe(true);
    expect(res.hasDiff).toBe(false);
  });

  it("uses Worker liveDigest when available and strips decorative separator lines from previewLines fallback", () => {
    const base = mkSession();
    const withDigest = buildZenHeroBriefing({
      session: {
        ...base,
        terminal: { ...base.terminal, status: { state: "done", msg: null } },
        liveDigest: "Built release bundle in 1.8s",
        previewLines: ["raw noise"],
      },
      mission: EMPTY_MISSION,
    });
    expect(withDigest.summaryText).toBe("Built release bundle in 1.8s");

    const withCleanTail = buildZenHeroBriefing({
      session: {
        ...base,
        terminal: { ...base.terminal, status: { state: "done", msg: null } },
        liveDigest: null,
        previewLines: [
          "Line 1",
          "────────────────────",
          "Tests: 42 passed",
          "====================",
          "Ready for commit",
          "   ",
        ],
      },
      mission: EMPTY_MISSION,
    });
    expect(withCleanTail.summaryText).toBe(
      "Line 1\nTests: 42 passed\nReady for commit"
    );
  });
});
