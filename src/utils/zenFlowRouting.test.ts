import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import type { EnrichedSession, ReviewRequestWithAssignments } from "../types/domain";
import type { FlowState } from "../types/flow";

vi.mock("../services/tauriBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/tauriBridge")>();
  return {
    ...actual,
    acknowledgeGeminiSession: vi.fn().mockResolvedValue(undefined),
  };
});

import {
  acknowledgeWorktreeFlowSessions,
  isFlowRecentlyDispatched,
  markFlowDispatched,
  partitionZenInboxSessions,
  resetFlowDispatchedForTests,
  shouldFlowSessionAutoOpenInZen,
} from "./zenFlowRouting";

function makeFlow(overrides: Partial<FlowState> = {}): FlowState {
  return {
    version: 1,
    id: "f1",
    project_id: "p1",
    branch: "feat/flow-x",
    goal: "Build feature",
    current_stage: "plan",
    stages: {
      plan: { status: "awaiting_approval", doc_file: "01-plan.md", doc_revision: 1 },
      build: { status: "pending", doc_file: null, doc_revision: 0 },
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

function makeSession(
  worktreePath: string,
  bucket: "needs_you" | "ready",
  opts: {
    address?: string;
    permission?: boolean;
    turn?: number;
  } = {}
): EnrichedSession {
  const address = opts.address ?? `term-${worktreePath}`;
  return {
    address,
    projectId: "p1",
    projectName: "jjdr",
    projectColor: "#ec4899",
    worktreePath,
    branch: "feat/flow-x",
    agentLabel: "agy",
    bucket,
    elapsedMs: 1000,
    previewLines: ["Done"],
    terminal: {
      address,
      name: address,
      labels: { "jjdr.worktree": worktreePath, "jjdr.agent": "agy" },
      argv: ["agy"],
      cwd: worktreePath,
      state: "live",
      created_ms: 1000,
      screen: "",
      cols: 120,
      rows: 40,
      turn: opts.turn ?? 2,
      title: "agy",
      keep: true,
      status: opts.permission
        ? { state: "blocked", kind: "permission", msg: "Allow npm test?" }
        : bucket === "needs_you"
        ? { state: "blocked", kind: "question", msg: "Which option?" }
        : { state: "done", msg: "Completed" },
      status_ms: 2000,
    },
  } as unknown as EnrichedSession;
}

describe("zenFlowRouting", () => {
  beforeEach(() => {
    resetFlowDispatchedForTests();
    useAppStore.setState({
      terminals: {},
      previews: {},
      ackTurns: {},
      ackedSnapshots: {},
      autoReviewJobs: [],
      autoReviewJobsByWorktree: {},
      computed: {
        ...useAppStore.getState().computed,
        allSessions: [],
      },
    });
    useUiStore.setState({
      zenDismissedStamps: {},
      zenRecentAckedAt: {},
    });
  });

  it("partitionZenInboxSessions keeps ALL Flow worktrees out of Quick Pebble Slip pools", () => {
    const quickNeeds = makeSession("K:\\repo-wt-quick-1", "needs_you", { permission: true });
    const flowPerm = makeSession("K:\\repo-wt-flow-1", "needs_you", { permission: true });
    const quickReady = makeSession("K:\\repo-wt-quick-2", "ready");
    const flowReady = makeSession("K:\\repo-wt-flow-2", "ready");

    const flows = {
      "k:/repo-wt-flow-1": makeFlow({ id: "f1" }),
      "k:/repo-wt-flow-2": makeFlow({ id: "f2" }),
    };

    const res = partitionZenInboxSessions(
      [quickNeeds, flowPerm],
      [quickReady, flowReady],
      flows
    );

    expect(res.quickNeedsYou).toEqual([quickNeeds]);
    expect(res.quickReady).toEqual([quickReady]);
    expect(res.flowNeedsYou).toEqual([flowPerm]);
    expect(res.flowReady).toEqual([flowReady]);
  });

  it("shouldFlowSessionAutoOpenInZen opens Flow mode for permission/question/gate and suppresses non-actionable states", () => {
    const permSess = makeSession("K:\\repo-wt-flow", "needs_you", { permission: true });
    const readySess = makeSession("K:\\repo-wt-flow", "ready");

    // 1. Permission approval opens Flow mode directly (no Zen stamp!)
    expect(
      shouldFlowSessionAutoOpenInZen({ session: permSess, flow: makeFlow() })
    ).toBe(true);

    // 2. Plan/Build awaiting approval opens Flow mode
    expect(
      shouldFlowSessionAutoOpenInZen({ session: readySess, flow: makeFlow() })
    ).toBe(true);

    // 3. Autopilot running suppresses auto-open
    expect(
      shouldFlowSessionAutoOpenInZen({
        session: readySess,
        flow: makeFlow({
          autopilot: { enabled: true, status: "running", auto_resumable: false, self_review_fix_attempts: 0 },
        }),
      })
    ).toBe(false);

    // 4. Recently dispatched grace window suppresses stale ready bounce
    expect(
      shouldFlowSessionAutoOpenInZen({
        session: readySess,
        flow: makeFlow(),
        isRecentlyDispatched: true,
      })
    ).toBe(false);

    // 5. Freshly created plan(pending) suppresses boot ready
    expect(
      shouldFlowSessionAutoOpenInZen({
        session: readySess,
        flow: makeFlow({
          current_stage: "plan",
          stages: {
            ...makeFlow().stages,
            plan: { status: "pending", doc_file: "01-plan.md", doc_revision: 0 },
          },
        }),
      })
    ).toBe(false);

    // 6. Code Review while waiting_review suppresses ready (e.g. right after reviewer assignment / PR finish)
    const waitingReview: ReviewRequestWithAssignments = {
      request: {
        request_id: "r1",
        repo_url: "https://github.com/org/repo",
        pr_number: 42,
        pr_url: "https://github.com/org/repo/pull/42",
        pr_title: "feat",
        head_branch: "feat/flow-x",
        base_branch: "main",
        head_sha: "abc",
        created_ms: 1000,
        updated_ms: 2000,
        has_unrequested_new_commit: false,
      },
      assignments: [
        {
          reviewer_id: "alice",
          status: "requested",
          updated_ms: 2000,
        },
      ],
    } as unknown as ReviewRequestWithAssignments;

    expect(
      shouldFlowSessionAutoOpenInZen({
        session: readySess,
        flow: makeFlow({ current_stage: "code_review", pr_number: 42 }),
        authoredReview: waitingReview,
        teamEnabled: true,
        trackOutgoing: true,
      })
    ).toBe(false);

    // 7. Code Review with changes_requested DOES open Flow mode
    const feedbackReview = {
      ...waitingReview,
      assignments: [{ reviewer_id: "alice", status: "changes_requested", updated_ms: 3000 }],
    } as unknown as ReviewRequestWithAssignments;

    expect(
      shouldFlowSessionAutoOpenInZen({
        session: readySess,
        flow: makeFlow({ current_stage: "code_review", pr_number: 42 }),
        authoredReview: feedbackReview,
        teamEnabled: true,
        trackOutgoing: true,
      })
    ).toBe(true);

    // 8. Cleanup done suppresses ready
    expect(
      shouldFlowSessionAutoOpenInZen({
        session: readySess,
        flow: makeFlow({
          current_stage: "cleanup",
          stages: {
            ...makeFlow().stages,
            cleanup: { status: "done", doc_file: "05-summary.md", doc_revision: 0 },
          },
        }),
      })
    ).toBe(false);
  });

  it("tracks bounded dispatch grace TTL via markFlowDispatched / isFlowRecentlyDispatched", () => {
    markFlowDispatched("K:\\repo-wt-grace", 10_000);
    expect(isFlowRecentlyDispatched("k:/repo-wt-grace", 12_000)).toBe(true);
    expect(isFlowRecentlyDispatched("k:/repo-wt-grace", 16_500)).toBe(false);
  });

  it("acknowledgeWorktreeFlowSessions acks computed ready sessions AND raw done terminals", () => {
    const computedReady = makeSession("K:\\repo-wt-ack", "ready", {
      address: "t-computed",
      turn: 3,
    });
    const rawDoneTerminal = {
      address: "t-raw-done",
      name: "t-raw-done",
      labels: { "jjdr.worktree": "k:/repo-wt-ack", "jjdr.agent": "codex" },
      argv: ["codex"],
      cwd: "K:\\repo-wt-ack",
      state: "live" as const,
      created_ms: 1000,
      screen: "",
      cols: 120,
      rows: 40,
      turn: 4,
      title: "codex",
      keep: true,
      status: { state: "done" as const, msg: "PR created" },
      status_ms: 3000,
    };

    useAppStore.setState({
      terminals: { "t-raw-done": rawDoneTerminal },
      previews: { "t-raw-done": { address: "t-raw-done", lines: ["PR created"], updated_ms: 3000 } },
      computed: {
        ...useAppStore.getState().computed,
        allSessions: [computedReady],
      },
    });

    const count = acknowledgeWorktreeFlowSessions("K:\\repo-wt-ack", {
      includeNonPermNeedsYou: true,
    });

    expect(count).toBe(2);
    expect(useAppStore.getState().ackTurns["t-computed"]).toBe(3);
    expect(useAppStore.getState().ackTurns["t-raw-done"]).toBe(4);
    expect(
      useUiStore.getState().zenDismissedStamps["wt::p1::k:/repo-wt-ack"]
    ).toBeTruthy();

    // Calling again for an already-acked raw done terminal must be a 0-cost no-op
    useAppStore.setState({
      computed: {
        ...useAppStore.getState().computed,
        allSessions: [],
      },
    });
    expect(
      acknowledgeWorktreeFlowSessions("K:\\repo-wt-ack", {
        includeNonPermNeedsYou: true,
      })
    ).toBe(0);
  });
});
