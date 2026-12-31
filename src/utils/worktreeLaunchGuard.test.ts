import { describe, expect, it } from "vitest";
import type {
  EnrichedSession,
  StateBatchPayload,
  TerminalInfo,
} from "../types/domain";
import {
  findLiveTerminalForWorktree,
  resolveAttachedDetachOutcome,
  resolveWorktreeLaunchArgv,
  resolveWorktreeLaunchLabel,
} from "./worktreeLaunchGuard";

function mkTerm(partial: Partial<TerminalInfo>): TerminalInfo {
  return {
    address: "t1",
    name: null,
    labels: {},
    argv: ["codex", "--no-daemon", "--no-alt-screen"],
    cwd: "K:\\repo\\app-wt-a",
    state: "live",
    created_ms: 1_000,
    screen: "exact",
    cols: 120,
    rows: 30,
    turn: 0,
    title: "",
    keep: true,
    ...partial,
  };
}

function mkBatch(partial: Partial<StateBatchPayload> = {}): StateBatchPayload {
  return {
    full_sync: false,
    terminals: [],
    removed_addresses: [],
    previews: [],
    health: {
      connected: true,
      hc_found: true,
      version: "0.1.17",
      core_name: "herdr",
      error: null,
      hint: null,
    },
    seq: 10,
    ...partial,
  };
}

function mkSession(term: TerminalInfo, projectId: string | null = "p1"): EnrichedSession {
  return {
    address: term.address,
    terminal: term,
    bucket: "idle",
    priorityScore: 0,
    isStuck: false,
    stuckMinutes: 0,
    unackedDone: false,
    projectId,
    projectName: "app",
    projectColor: "#58a6ff",
    projectGroup: "Work",
    worktreePath: term.labels["jjdr.worktree"] || term.cwd,
    branch: "feat/a",
    worktree: null,
    previewLines: [],
    queuedCount: 0,
    agentLabel: term.labels["jjdr.agent"] || term.argv[0] || "shell",
    elapsedMs: 1_000,
  };
}

describe("worktreeLaunchGuard", () => {
  it("finds live terminals from raw map prioritizing preferredAddress, then AI over shell, and filtering standalone/finished/other projects", () => {
    const shell = mkTerm({
      address: "t-sh",
      argv: ["pwsh.exe"],
      labels: {
        "jjdr.project": "p1",
        "jjdr.worktree": "k:/repo/app-wt-a",
        "jjdr.agent": "shell",
      },
      created_ms: 500,
    });
    const ai = mkTerm({
      address: "t-codex",
      argv: ["codex", "--no-daemon"],
      labels: {
        "jjdr.project": "p1",
        "jjdr.worktree": "K:\\repo\\app-wt-a\\",
        "jjdr.agent": "codex",
      },
      created_ms: 1_500,
    });
    const finished = mkTerm({
      address: "t-dead",
      state: "finished",
      labels: { "jjdr.project": "p1", "jjdr.worktree": "k:/repo/app-wt-a" },
      created_ms: 100,
    });
    const standalone = mkTerm({
      address: "t-ext",
      labels: {
        "jjdr.role": "standalone_shell",
        "jjdr.worktree": "k:/repo/app-wt-a",
      },
      created_ms: 200,
    });
    const otherProj = mkTerm({
      address: "t-other",
      labels: {
        "jjdr.project": "p2",
        "jjdr.worktree": "k:/repo/app-wt-a",
        "jjdr.agent": "claude",
      },
      created_ms: 300,
    });

    const terminals = {
      [shell.address]: shell,
      [ai.address]: ai,
      [finished.address]: finished,
      [standalone.address]: standalone,
      [otherProj.address]: otherProj,
    };

    expect(
      findLiveTerminalForWorktree(terminals, "k:/repo/app-wt-a", { projectId: "p1" })
        ?.address
    ).toBe("t-codex");
    expect(
      findLiveTerminalForWorktree(terminals, "K:\\repo\\app-wt-a", {
        projectId: "p1",
        preferredAddress: "t-sh",
      })?.address
    ).toBe("t-sh");
    expect(
      findLiveTerminalForWorktree(
        { [shell.address]: shell, [finished.address]: finished },
        "k:/repo/app-wt-a",
        { projectId: "p1", aiOnly: true }
      )
    ).toBeNull();
    expect(
      findLiveTerminalForWorktree(
        { [shell.address]: shell, [standalone.address]: standalone },
        "k:/repo/app-wt-a",
        { projectId: "p1" }
      )?.address
    ).toBe("t-sh");
  });

  it("prefers worktree lastAgentByWorktree over project default_agent (preventing unexpected gemini launches on codex worktrees)", () => {
    const lastAgentByWorktree = {
      "k:/repo/app-wt-a": ["codex", "--no-daemon", "--no-alt-screen"],
      "k:/repo/app-wt-sh": ["pwsh.exe"],
    };

    expect(
      resolveWorktreeLaunchArgv({
        worktreePath: "K:\\repo\\app-wt-a",
        projectDefaultAgent: "gemini",
        lastAgentByWorktree,
      })
    ).toEqual(["codex", "--no-daemon", "--no-alt-screen"]);

    expect(
      resolveWorktreeLaunchLabel({
        worktreePath: "K:\\repo\\app-wt-a",
        projectDefaultAgent: "gemini",
        lastAgentByWorktree,
      })
    ).toBe("codex");

    // Explicit customAgent overrides both recorded and project defaults
    expect(
      resolveWorktreeLaunchArgv({
        worktreePath: "K:\\repo\\app-wt-a",
        projectDefaultAgent: "gemini",
        lastAgentByWorktree,
        customAgent: "claude --continue",
      })
    ).toEqual(["claude", "--continue"]);

    // Plain shell entries in lastAgentByWorktree are ignored in favor of project default
    expect(
      resolveWorktreeLaunchArgv({
        worktreePath: "K:\\repo\\app-wt-sh",
        projectDefaultAgent: "gemini",
        lastAgentByWorktree,
      })
    ).toEqual(["gemini"]);

    // Falls back to "agy" when both recorded and project default are empty
    expect(
      resolveWorktreeLaunchArgv({
        worktreePath: "K:\\repo\\app-wt-empty",
        projectDefaultAgent: "",
        lastAgentByWorktree,
      })
    ).toEqual(["agy"]);
  });

  it("keeps live tab attached on non-lifecycle states and switches via raw terminals on explicit finish/remove", () => {
    const codex = mkTerm({
      address: "t-codex",
      labels: {
        "jjdr.project": "p1",
        "jjdr.worktree": "k:/repo/app-wt-a",
        "jjdr.agent": "codex",
      },
    });
    const agySibling = mkTerm({
      address: "t-agy",
      argv: ["agy"],
      labels: {
        "jjdr.project": "p1",
        "jjdr.worktree": "k:/repo/app-wt-a",
        "jjdr.agent": "agy",
      },
      created_ms: 2_000,
    });

    // Non-lifecycle status words ("done", "working", "") MUST NEVER eject the attached terminal
    for (const badState of ["done", "working", "idle", "blocked", ""]) {
      const outcome = resolveAttachedDetachOutcome({
        batch: mkBatch({
          terminals: [{ ...codex, state: badState as TerminalInfo["state"] }],
        }),
        curAttached: "t-codex",
        prevTerminal: codex,
        terminals: { "t-codex": { ...codex, state: badState as TerminalInfo["state"] } },
        allSessions: [mkSession(codex)],
        removingWorktreePaths: {},
      });
      expect(outcome).toEqual({ action: "keep" });
    }

    // Explicit "finished" falls back to raw terminals when computed.allSessions is stale/empty
    expect(
      resolveAttachedDetachOutcome({
        batch: mkBatch({ terminals: [{ ...codex, state: "finished" }] }),
        curAttached: "t-codex",
        prevTerminal: codex,
        terminals: {
          "t-codex": { ...codex, state: "finished" },
          "t-agy": agySibling,
        },
        allSessions: [],
        removingWorktreePaths: {},
      })
    ).toEqual({ action: "switch", address: "t-agy" });

    // Removing worktree closes drawer cleanly
    expect(
      resolveAttachedDetachOutcome({
        batch: mkBatch({ removed_addresses: ["t-codex"] }),
        curAttached: "t-codex",
        prevTerminal: codex,
        terminals: {},
        allSessions: [mkSession(codex)],
        removingWorktreePaths: { "k:/repo/app-wt-a": true },
      })
    ).toEqual({ action: "close_drawer" });

    // Explicit finish with no live sibling detaches outside Radar (legacy queue/zen compatibility)
    expect(
      resolveAttachedDetachOutcome({
        batch: mkBatch({ terminals: [{ ...codex, state: "finished" }] }),
        curAttached: "t-codex",
        prevTerminal: codex,
        terminals: { "t-codex": { ...codex, state: "finished" } },
        allSessions: [mkSession(codex)],
        removingWorktreePaths: {},
      })
    ).toEqual({ action: "detach" });

    // In Radar mode (not docSplit), explicit finish with no sibling retains screen via keep_finished
    expect(
      resolveAttachedDetachOutcome({
        batch: mkBatch({ terminals: [{ ...codex, state: "finished" }] }),
        curAttached: "t-codex",
        prevTerminal: codex,
        terminals: { "t-codex": { ...codex, state: "finished" } },
        allSessions: [mkSession(codex)],
        removingWorktreePaths: {},
        viewMode: "radar",
        docTerminalSplitMode: false,
      })
    ).toEqual({ action: "keep_finished" });

    // In Radar mode, explicit finish STILL switches when a live sibling tab exists
    expect(
      resolveAttachedDetachOutcome({
        batch: mkBatch({ terminals: [{ ...codex, state: "finished" }] }),
        curAttached: "t-codex",
        prevTerminal: codex,
        terminals: {
          "t-codex": { ...codex, state: "finished" },
          "t-agy": agySibling,
        },
        allSessions: [],
        removingWorktreePaths: {},
        viewMode: "radar",
        docTerminalSplitMode: false,
      })
    ).toEqual({ action: "switch", address: "t-agy" });

    // In Radar mode, explicit removal (e.g., auto-review cleanup or 5m GC) detaches for fallback
    expect(
      resolveAttachedDetachOutcome({
        batch: mkBatch({ removed_addresses: ["t-codex"] }),
        curAttached: "t-codex",
        prevTerminal: codex,
        terminals: {},
        allSessions: [mkSession(codex)],
        removingWorktreePaths: {},
        viewMode: "radar",
        docTerminalSplitMode: false,
      })
    ).toEqual({ action: "detach" });

    // Outside Radar (zen/queue/docSplit), explicit finish still detaches cleanly
    expect(
      resolveAttachedDetachOutcome({
        batch: mkBatch({ terminals: [{ ...codex, state: "finished" }] }),
        curAttached: "t-codex",
        prevTerminal: codex,
        terminals: { "t-codex": { ...codex, state: "finished" } },
        allSessions: [mkSession(codex)],
        removingWorktreePaths: {},
        viewMode: "radar",
        docTerminalSplitMode: true,
      })
    ).toEqual({ action: "detach" });

    // Connected full_sync that drops curAttached switches to live sibling or detaches
    expect(
      resolveAttachedDetachOutcome({
        batch: mkBatch({ full_sync: true, terminals: [agySibling] }),
        curAttached: "t-codex",
        prevTerminal: codex,
        terminals: { "t-agy": agySibling },
        allSessions: [],
        removingWorktreePaths: {},
      })
    ).toEqual({ action: "switch", address: "t-agy" });

    expect(
      resolveAttachedDetachOutcome({
        batch: mkBatch({ full_sync: true, terminals: [] }),
        curAttached: "t-codex",
        prevTerminal: codex,
        terminals: {},
        allSessions: [],
        removingWorktreePaths: {},
      })
    ).toEqual({ action: "detach" });

    // Disconnected full_sync (transient daemon reconnect) MUST keep attached tab
    expect(
      resolveAttachedDetachOutcome({
        batch: mkBatch({
          full_sync: true,
          terminals: [],
          health: {
            connected: false,
            hc_found: true,
            version: null,
            core_name: null,
            error: "reconnecting",
            hint: null,
          },
        }),
        curAttached: "t-codex",
        prevTerminal: codex,
        terminals: {},
        allSessions: [],
        removingWorktreePaths: {},
      })
    ).toEqual({ action: "keep" });
  });
});
