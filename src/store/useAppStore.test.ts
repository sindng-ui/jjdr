import { beforeEach, describe, expect, it } from "vitest";
import { useAppStore } from "./useAppStore";
import type { AutoMissionInfo, TerminalInfo } from "../types/domain";

function makeTerminal(address: string, state: "live" | "finished" = "live"): TerminalInfo {
  return {
    address,
    name: null,
    labels: {},
    argv: ["claude"],
    cwd: "K:/repo/app",
    state,
    created_ms: 1_000,
    screen: "exact",
    cols: 120,
    rows: 30,
    turn: 2,
    title: "",
    keep: true,
  };
}

describe("useAppStore pruning and bounded maps", () => {
  beforeEach(() => {
    useAppStore.setState({
      terminals: {},
      previews: {},
      ackTurns: {},
      ackedSnapshots: {},
      queuedPrompts: {},
      lastAgentByWorktree: {},
      autoMissionByWorktree: {},
    });
  });

  it("removes ackTurns on removed_addresses and caps long-running maps", () => {
    const seededAckTurns: Record<string, number> = {};
    for (let i = 0; i < 310; i++) {
      seededAckTurns[`term-${i}`] = i;
    }
    seededAckTurns["stale-term"] = 5;

    useAppStore.setState({
      terminals: {
        "stale-term": makeTerminal("stale-term", "live"),
      },
      ackTurns: seededAckTurns,
      ackedSnapshots: {
        "stale-term": {
          turn: 5,
          digest: "d",
        },
      },
    });

    useAppStore.getState().applyBatch({
      full_sync: false,
      terminals: [],
      removed_addresses: ["stale-term"],
      previews: [],
      health: useAppStore.getState().health,
      seq: 1,
    });

    const state = useAppStore.getState();
    expect(state.ackTurns["stale-term"]).toBeUndefined();
    expect(state.ackedSnapshots["stale-term"]).toBeUndefined();
    expect(Object.keys(state.ackTurns).length).toBeLessThanOrEqual(300);
    expect(state.ackTurns["term-309"]).toBe(309);
  });

  it("caps autoMissionByWorktree at 150 entries during prompt recording", () => {
    const seeded: Record<string, AutoMissionInfo> = {};
    for (let i = 0; i < 155; i++) {
      seeded[`k:/repo/wt-${i}`] = {
        kind: "dev",
        prNumber: null,
        prUrl: null,
        updatedAt: 1000 + i,
        source: "prompt",
      };
    }
    useAppStore.setState({ autoMissionByWorktree: seeded });

    useAppStore
      .getState()
      .recordWorktreePromptMission("k:/repo/wt-new", "Fix PR #12 auth bug");

    const map = useAppStore.getState().autoMissionByWorktree;
    expect(Object.keys(map).length).toBeLessThanOrEqual(150);
    expect(map["k:/repo/wt-new"]).toBeDefined();
    expect(map["k:/repo/wt-0"]).toBeUndefined();
  });

  it("preserves exact object references on no-op applyBatch and no-op mergeWorktreeMeta", () => {
    const t = makeTerminal("term-stable", "live");
    useAppStore.setState({
      terminals: { "term-stable": t },
      previews: {
        "term-stable": {
          address: "term-stable",
          lines: ["ok"],
          updated_ms: 100,
        },
      },
      worktreeMeta: {
        "k:/repo/wt-1": { display_name: "Alpha" },
      },
    });

    const before = useAppStore.getState();
    before.applyBatch({
      full_sync: false,
      terminals: [],
      removed_addresses: [],
      previews: [],
      health: { ...before.health },
      seq: 2,
    });
    const afterBatch = useAppStore.getState();
    expect(afterBatch.terminals).toBe(before.terminals);
    expect(afterBatch.previews).toBe(before.previews);
    expect(afterBatch.health).toBe(before.health);

    afterBatch.mergeWorktreeMeta({});
    expect(useAppStore.getState().worktreeMeta).toBe(afterBatch.worktreeMeta);
    // Identical non-empty meta entry must also preserve reference equality (0-rerender)
    afterBatch.mergeWorktreeMeta({ "k:/repo/wt-1": { display_name: "Alpha" } });
    expect(useAppStore.getState().worktreeMeta).toBe(afterBatch.worktreeMeta);
    // Mutating a field updates worktreeMeta cleanly
    afterBatch.mergeWorktreeMeta({ "k:/repo/wt-1": { display_name: "Beta" } });
    expect(useAppStore.getState().worktreeMeta["k:/repo/wt-1"]?.display_name).toBe("Beta");

    // No-op setWorktreeMeta (deleting absent key or setting identical entry) preserves reference
    const beforeSetMeta = useAppStore.getState().worktreeMeta;
    useAppStore.getState().setWorktreeMeta("k:/repo/not-present", null);
    expect(useAppStore.getState().worktreeMeta).toBe(beforeSetMeta);
    useAppStore.getState().setWorktreeMeta("k:/repo/wt-1", { display_name: "Beta" });
    expect(useAppStore.getState().worktreeMeta).toBe(beforeSetMeta);
  });

  it("survives 500 churn cycles with bounded ackTurns, ackedSnapshots, and autoMissionByWorktree", () => {
    for (let i = 0; i < 500; i++) {
      const addr = `churn-${i}`;
      const wt = `k:/repo/wt-churn-${i % 180}`;
      useAppStore.getState().applyBatch({
        full_sync: false,
        terminals: [
          makeTerminal(addr, "live"),
        ],
        removed_addresses: [],
        previews: [
          { address: addr, lines: [`Working on PR #${i + 1}`], updated_ms: 1_000 + i },
        ],
        health: useAppStore.getState().health,
        seq: i + 1,
      });
      useAppStore.getState().acknowledgeSession(addr, 1, `digest-${i}`);
      useAppStore.getState().recordWorktreePromptMission(wt, `Fix PR #${i + 1}`);
      if (i >= 5) {
        const gone = `churn-${i - 5}`;
        useAppStore.getState().applyBatch({
          full_sync: false,
          terminals: [],
          removed_addresses: [gone],
          previews: [],
          health: useAppStore.getState().health,
          seq: i + 1000,
        });
      }
    }

    const finalState = useAppStore.getState();
    expect(Object.keys(finalState.ackTurns).length).toBeLessThanOrEqual(300);
    expect(Object.keys(finalState.ackedSnapshots).length).toBeLessThanOrEqual(5);
    expect(Object.keys(finalState.autoMissionByWorktree).length).toBeLessThanOrEqual(
      150
    );
  });

  it("caps ackTurns/ackedSnapshots at 300 and lastAgentByWorktree at 200 on direct actions", () => {
    for (let i = 0; i < 350; i++) {
      useAppStore.getState().acknowledgeTurn(`direct-turn-${i}`, i + 1);
      useAppStore.getState().acknowledgeSession(`direct-sess-${i}`, i + 1, `d-${i}`);
    }
    for (let i = 0; i < 250; i++) {
      useAppStore.getState().recordLastAgent(`k:/repo/wt-agent-${i}`, ["claude"]);
    }

    const state = useAppStore.getState();
    expect(Object.keys(state.ackTurns).length).toBeLessThanOrEqual(300);
    expect(Object.keys(state.ackedSnapshots).length).toBeLessThanOrEqual(300);
    expect(Object.keys(state.lastAgentByWorktree).length).toBeLessThanOrEqual(200);
  });

  it("cleans up metadata on batch worktree removal, caps worktreeMeta/queuedPrompts, and skips no-op setComputed", () => {
    useAppStore.setState({
      autoMissionByWorktree: {
        "k:/repo/wt-a": {
          kind: "dev",
          prNumber: 1,
          prUrl: null,
          source: "prompt",
          updatedAt: 100,
        },
        "k:/repo/wt-keep": {
          kind: "fix",
          prNumber: 2,
          prUrl: null,
          source: "prompt",
          updatedAt: 101,
        },
      },
      lastAgentByWorktree: {
        "k:/repo/wt-a": ["claude"],
        "k:/repo/wt-keep": ["codex"],
      },
      worktreeMeta: {
        "k:/repo/wt-a": { display_name: "RemoveMe" },
        "k:/repo/wt-keep": { display_name: "KeepMe" },
      },
    });

    useAppStore.getState().finishWorktreesRemovingBatch(["k:/repo/wt-a"], {});
    const afterBatch = useAppStore.getState();
    expect(afterBatch.autoMissionByWorktree["k:/repo/wt-a"]).toBeUndefined();
    expect(afterBatch.lastAgentByWorktree["k:/repo/wt-a"]).toBeUndefined();
    expect(afterBatch.worktreeMeta["k:/repo/wt-a"]).toBeUndefined();
    expect(afterBatch.worktreeMeta["k:/repo/wt-keep"]?.display_name).toBe("KeepMe");

    // Cap per-terminal queued prompts at 20
    for (let i = 0; i < 25; i++) {
      useAppStore.getState().enqueuePrompt("t-cap", `prompt-${i}`);
    }
    expect(useAppStore.getState().queuedPrompts["t-cap"]?.length).toBe(20);
    expect(useAppStore.getState().queuedPrompts["t-cap"]?.[19]).toBe("prompt-24");

    // No-op setComputed must NOT notify subscribers
    let notifyCount = 0;
    const unsub = useAppStore.subscribe(() => {
      notifyCount += 1;
    });
    const curComputed = useAppStore.getState().computed;
    useAppStore.getState().setComputed({
      ...curComputed,
      allSessions: [...curComputed.allSessions],
      sessions: [...curComputed.sessions],
      byBucket: { ...curComputed.byBucket },
      matrixLanes: [...curComputed.matrixLanes],
      unassignedSessions: [...curComputed.unassignedSessions],
      counts: { ...curComputed.counts },
      globalCounts: { ...curComputed.globalCounts },
      groups: [...curComputed.groups],
    });
    unsub();
    expect(notifyCount).toBe(0);
  });

  it("keeps computedStructureToken stable across preview/elapsed deltas and skips no-op applyBatch & team setters", () => {
    const t = makeTerminal("term-token", "live");
    useAppStore.getState().setComputed({
      ...useAppStore.getState().computed,
      allSessions: [
        {
          address: "term-token",
          terminal: t,
          bucket: "running",
          priorityScore: 1,
          isStuck: false,
          stuckMinutes: 0,
          unackedDone: false,
          projectId: null,
          projectName: "External",
          projectColor: "#fff",
          projectGroup: "Default",
          worktreePath: t.cwd,
          branch: "main",
          worktree: null,
          previewLines: ["line1"],
          liveDigest: "line1",
          queuedCount: 0,
          agentLabel: "Claude",
          elapsedMs: 5_000,
        },
      ],
    });
    const tokenAfterStruct = useAppStore.getState().computedStructureToken;

    useAppStore.getState().applyComputedPreviewDelta({
      "term-token": { previewLines: ["line2"], liveDigest: "line2" },
    });
    expect(useAppStore.getState().computedStructureToken).toBe(tokenAfterStruct);

    useAppStore.getState().applyComputedElapsedDelta({
      "term-token": { elapsedMs: 65_000, isStuck: false, stuckMinutes: 1 },
    });
    expect(useAppStore.getState().computedStructureToken).toBe(tokenAfterStruct);
    expect(useAppStore.getState().computed.allSessions[0]?.elapsedMs).toBe(65_000);

    // No-op applyBatch must NOT notify subscribers
    let notifications = 0;
    const unsub = useAppStore.subscribe(() => {
      notifications += 1;
    });
    useAppStore.getState().applyBatch({
      full_sync: false,
      terminals: [],
      removed_addresses: [],
      previews: [],
      health: { ...useAppStore.getState().health },
      seq: 99,
    });
    expect(notifications).toBe(0);

    // Identical teamSnapshot must NOT notify subscribers
    const snap = {
      enabled: true,
      state: "active" as const,
      github_id: "alice",
      watched_repos: ["org/a", "org/b"],
      poll_interval_secs: 60,
      etag_hit_count: 5,
      total_poll_requests: 10,
      rate_limit_remaining: 4990,
      last_poll_ms: 12345,
      last_error: null,
    };
    useAppStore.getState().setTeamSnapshot(snap);
    expect(notifications).toBe(1);
    useAppStore.getState().setTeamSnapshot({ ...snap });
    expect(notifications).toBe(1);

    // Auto-review job updating `worktree_path` (same updated_ms/phase) must rebuild worktree index
    const baseJob = {
      request_id: "req-wt-1",
      repo_url: "github.com/org/repo",
      project_id: "p1",
      project_name: "repo",
      repo_path: "K:/repo",
      pr_number: 77,
      pr_url: "https://github.com/org/repo/pull/77",
      pr_title: "Add feature",
      base_branch: "main",
      head_branch: "feat/x",
      head_sha: "abc123",
      author_id: "alice",
      agent_id: "claude",
      model: "claude-sonnet",
      phase: "creating_wt" as const,
      fallback_used: false,
      resume_attempts: 0,
      created_ms: 1000,
      updated_ms: 1000,
      worktree_path: null as string | null,
    };
    useAppStore.getState().setAutoReviewJobs([baseJob]);
    expect(useAppStore.getState().autoReviewJobsByWorktree["k:/repo-rev-pr77-abc"]).toBeUndefined();
    useAppStore.getState().setAutoReviewJobs([
      { ...baseJob, worktree_path: "K:/repo-rev-pr77-abc" },
    ]);
    expect(
      useAppStore.getState().autoReviewJobsByWorktree["k:/repo-rev-pr77-abc"]?.request_id
    ).toBe("req-wt-1");

    // Deferring 10m auto-ack mutates only `ready_for_ack_since_ms` (same updated_ms/phase)
    // and must trigger a store update, while identical fields keep reference equality.
    const readyJob = {
      ...baseJob,
      phase: "ready_for_ack" as const,
      review_verified: true,
      completion_evidence: "gh_and_md",
      ready_for_ack_since_ms: 10_000,
    };
    useAppStore.getState().setAutoReviewJobs([readyJob]);
    const refAfterReady = useAppStore.getState().autoReviewJobs;
    useAppStore.getState().setAutoReviewJobs([{ ...readyJob }]);
    expect(useAppStore.getState().autoReviewJobs).toBe(refAfterReady);
    useAppStore.getState().setAutoReviewJobs([
      { ...readyJob, ready_for_ack_since_ms: 610_000 },
    ]);
    expect(useAppStore.getState().autoReviewJobs).not.toBe(refAfterReady);
    expect(useAppStore.getState().autoReviewJobs[0]?.ready_for_ack_since_ms).toBe(610_000);
    unsub();
  });
});
