import { describe, expect, it } from "vitest";
import type { EnrichedSession } from "../../types/domain";
import {
  buildAutoReviewTimeoutBgOverlayPayload,
  buildBgOverlayPayload,
  buildPreviewBgOverlayPayload,
  DEFAULT_BG_OVERLAY_DURATION_SECS,
  MAX_BG_OVERLAY_DURATION_SECS,
  MIN_BG_OVERLAY_DURATION_SECS,
  normalizeBgOverlayDurationSecs,
  normalizeBgOverlayPosition,
  selectTopBgOverlayCandidate,
} from "../bgOverlay";

function mkSession(overrides: Partial<EnrichedSession> = {}): EnrichedSession {
  return {
    address: "t1",
    terminal: {
      address: "t1",
      name: "t1",
      labels: {},
      argv: ["claude"],
      cwd: "K:/repo/wt-a",
      state: "live",
      created_ms: 1000,
      screen: "",
      cols: 120,
      rows: 30,
      status: { state: "done", msg: "Finished build" },
      status_ms: 2000,
      turn: 3,
      title: "",
      keep: false,
    },
    bucket: "ready",
    priorityScore: 500,
    isStuck: false,
    stuckMinutes: 0,
    unackedDone: true,
    projectId: "p1",
    projectName: "alpha",
    projectColor: "#38bdf8",
    projectGroup: "Default",
    worktreePath: "K:/repo/wt-a",
    branch: "feat/a",
    worktree: null,
    previewLines: ["All tests passed"],
    queuedCount: 0,
    agentLabel: "claude",
    elapsedMs: 12_000,
    ...overrides,
  };
}

describe("bgOverlay helpers", () => {
  it("normalizes invalid position values to top_center", () => {
    expect(normalizeBgOverlayPosition("top_center")).toBe("top_center");
    expect(normalizeBgOverlayPosition("bottom_center")).toBe("bottom_center");
    expect(normalizeBgOverlayPosition("bottom_right")).toBe("bottom_right");
    expect(normalizeBgOverlayPosition("unknown")).toBe("top_center");
    expect(normalizeBgOverlayPosition(undefined)).toBe("top_center");
  });

  it("prioritizes needs_you strictly above ready and deduplicates per worktree", () => {
    const readyHigh = mkSession({
      address: "t1",
      bucket: "ready",
      priorityScore: 999,
      worktreePath: "K:/repo/wt-ready",
      branch: "feat/ready",
    });
    const blocked = mkSession({
      address: "t2",
      bucket: "needs_you",
      priorityScore: 100,
      worktreePath: "K:/repo/wt-blocked",
      branch: "feat/blocked",
      terminal: {
        ...mkSession().terminal,
        address: "t2",
        status: { state: "blocked", kind: "permission", msg: "Approve rm?" },
      },
    });
    const blockedSibling = mkSession({
      address: "t3",
      bucket: "needs_you",
      priorityScore: 50,
      worktreePath: "K:/repo/wt-blocked",
      branch: "feat/blocked",
    });
    const running = mkSession({
      address: "t4",
      bucket: "running",
      priorityScore: 9999,
      worktreePath: "K:/repo/wt-run",
    });

    const { top, pendingCount } = selectTopBgOverlayCandidate([
      readyHigh,
      blocked,
      blockedSibling,
      running,
    ]);

    expect(top?.address).toBe("t2");
    expect(pendingCount).toBe(2); // wt-blocked + wt-ready (deduped sibling, excluded running)
  });

  it("builds payload with approval badge and fallback preview when queue is empty", () => {
    const blocked = mkSession({
      address: "t2",
      bucket: "needs_you",
      terminal: {
        ...mkSession().terminal,
        address: "t2",
        status: { state: "blocked", kind: "permission", msg: "Allow tool run?" },
      },
    });
    const payload = buildBgOverlayPayload(blocked, 3, "top_center", "aurora");
    expect(payload.badge).toBe("APPROVAL");
    expect(payload.is_approval).toBe(true);
    expect(payload.pending_count).toBe(3);
    expect(payload.message).toBe("Allow tool run?");

    const preview = buildPreviewBgOverlayPayload([], "bottom_right", "nordic", undefined, 45);
    expect(preview.is_preview).toBe(true);
    expect(preview.position).toBe("bottom_right");
    expect(preview.theme).toBe("nordic");
    expect(preview.duration_secs).toBe(45);
  });

  it("clamps overlay duration secs strictly within 5..3600s with default 10s", () => {
    expect(normalizeBgOverlayDurationSecs(undefined)).toBe(DEFAULT_BG_OVERLAY_DURATION_SECS);
    expect(normalizeBgOverlayDurationSecs(1)).toBe(MIN_BG_OVERLAY_DURATION_SECS);
    expect(normalizeBgOverlayDurationSecs(9999)).toBe(MAX_BG_OVERLAY_DURATION_SECS);
    expect(normalizeBgOverlayDurationSecs(120)).toBe(120);
  });

  it("builds auto-review 1h+ timeout HUD payload with live elapsed minutes and stable stamp", () => {
    const startedMs = 1_000_000;
    const nowMs = startedMs + 75 * 60_000;
    const payload = buildAutoReviewTimeoutBgOverlayPayload(
      {
        id: "timeout:req-1:1000000",
        requestId: "req-1",
        projectId: "proj-1",
        repoUrl: "https://github.com/org/repo",
        prNumber: 42,
        prTitle: "Fix BG HUD timeout",
        prUrl: "https://github.com/org/repo/pull/42",
        authorId: "alice",
        phase: "reviewing",
        startedMs,
        elapsedMs: 60 * 60_000,
        terminalAddress: "term-42",
        worktreePath: "K:/repo/wt-42",
      },
      2,
      "top_center",
      "aurora",
      30,
      nowMs
    );

    expect(payload.card_key).toBe("__auto_review_timeout__:42");
    expect(payload.address).toBe("term-42");
    expect(payload.bucket).toBe("needs_you");
    expect(payload.badge).toBe("REVIEW 1H+");
    expect(payload.project_name).toBe("PR #42");
    expect(payload.branch).toBe("Fix BG HUD timeout");
    expect(payload.agent_label).toBe("@alice");
    expect(payload.message).toContain("75분째");
    expect(payload.pending_count).toBe(2);
    expect(payload.is_approval).toBe(true);
    expect(payload.is_preview).toBe(false);
    expect(payload.stamp).toBe("auto-review-timeout|timeout:req-1:1000000");
    expect(payload.duration_secs).toBe(30);
  });
});
