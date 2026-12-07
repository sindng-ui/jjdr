import { describe, expect, it } from "vitest";
import type { EnrichedSession } from "../types/domain";
import { buildLivingPillPayload } from "./bgOverlay";

function makeSession(overrides: Partial<EnrichedSession> = {}): EnrichedSession {
  return {
    address: "term-1",
    terminal: {
      address: "term-1",
      name: "worker-1",
      labels: {},
      argv: ["claude"],
      cwd: "C:/repo",
      state: "live",
      created_ms: 1000,
      screen: "",
      cols: 120,
      rows: 30,
      status: { state: "done" },
      turn: 1,
      title: "claude",
      keep: true,
    },
    previewLines: ["All tests passed."],
    bucket: "ready",
    priorityScore: 10,
    isStuck: false,
    stuckMinutes: 0,
    unackedDone: false,
    elapsedMs: 12000,
    projectId: "proj-1",
    projectName: "jjdr",
    projectColor: "#38bdf8",
    projectGroup: "Default",
    worktreePath: "C:/repo",
    branch: "feat/pill",
    worktree: null,
    queuedCount: 0,
    agentLabel: "claude",
    ...overrides,
  };
}

describe("buildLivingPillPayload", () => {
  it("returns alert mode with smart chips for undismissed actionable session", () => {
    const ready = makeSession({ bucket: "ready" });
    const payload = buildLivingPillPayload({
      allSessions: [ready],
      runningSessions: [],
      needsYouCount: 0,
      readyCount: 1,
      authoredReviews: [],
      autoReviewJobs: [],
      timeoutAlerts: [],
      dismissedAlertStamp: null,
      position: "top_center",
      theme: "aurora",
    });

    expect(payload.mode).toBe("alert");
    expect(payload.can_quick_reply).toBe(true);
    expect((payload.smart_chips ?? []).length).toBeGreaterThan(0);
  });

  it("collapses to pill mode when no actionable sessions exist", () => {
    const running = makeSession({
      bucket: "running",
      terminal: {
        ...makeSession().terminal,
        status: { state: "working", msg: "Running vitest" },
      },
    });
    const payload = buildLivingPillPayload({
      allSessions: [running],
      runningSessions: [running],
      needsYouCount: 0,
      readyCount: 0,
      authoredReviews: [],
      autoReviewJobs: [],
      timeoutAlerts: [],
      dismissedAlertStamp: null,
      position: "top_center",
      theme: "aurora",
    });

    expect(payload.mode).toBe("pill");
    expect(payload.running_count).toBe(1);
    expect(payload.running_items?.[0].digest).toBe("Running vitest");
    expect(payload.low_power_animations).toBe(false);
  });

  it("propagates lowPowerAnimations and prefers precomputed session.liveDigest", () => {
    const running = makeSession({
      bucket: "running",
      liveDigest: "Precomputed worker digest",
      previewLines: ["ignored raw preview line"],
      terminal: {
        ...makeSession().terminal,
        status: { state: "working", msg: "Working..." },
      },
    });
    const payload = buildLivingPillPayload({
      allSessions: [running],
      runningSessions: [running],
      needsYouCount: 0,
      readyCount: 0,
      authoredReviews: [],
      autoReviewJobs: [],
      timeoutAlerts: [],
      dismissedAlertStamp: null,
      position: "top_center",
      theme: "aurora",
      lowPowerAnimations: true,
    });

    expect(payload.low_power_animations).toBe(true);
    expect(payload.running_items?.[0].digest).toBe("Precomputed worker digest");
  });

  it("keeps alert stamp stable across volatile preview tail updates and suppresses permission alerts during Auto-Approve", () => {
    const blockedA = makeSession({
      bucket: "needs_you",
      previewLines: ["⠋ Spinner frame 1"],
      terminal: {
        ...makeSession().terminal,
        status: { state: "blocked", kind: "permission" },
        status_ms: 5000,
      },
    });
    const blockedB = makeSession({
      bucket: "needs_you",
      previewLines: ["⠙ Spinner frame 2"],
      terminal: {
        ...makeSession().terminal,
        status: { state: "blocked", kind: "permission" },
        status_ms: 5000,
      },
    });

    const p1 = buildLivingPillPayload({
      allSessions: [blockedA],
      runningSessions: [],
      needsYouCount: 1,
      readyCount: 0,
      authoredReviews: [],
      autoReviewJobs: [],
      timeoutAlerts: [],
      dismissedAlertStamp: null,
      position: "top_center",
      theme: "aurora",
      autoApproveEnabled: false,
    });
    const p2 = buildLivingPillPayload({
      allSessions: [blockedB],
      runningSessions: [],
      needsYouCount: 1,
      readyCount: 0,
      authoredReviews: [],
      autoReviewJobs: [],
      timeoutAlerts: [],
      dismissedAlertStamp: p1.stamp,
      position: "top_center",
      theme: "aurora",
      autoApproveEnabled: false,
    });
    expect(p1.stamp).toBe(p2.stamp);
    expect(p2.mode).toBe("pill");

    const suppressed = buildLivingPillPayload({
      allSessions: [blockedA],
      runningSessions: [],
      needsYouCount: 1,
      readyCount: 0,
      authoredReviews: [],
      autoReviewJobs: [],
      timeoutAlerts: [],
      dismissedAlertStamp: null,
      position: "top_center",
      theme: "aurora",
      autoApproveEnabled: true,
    });
    expect(suppressed.mode).toBe("pill");
  });
});
