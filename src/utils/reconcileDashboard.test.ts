import { describe, expect, it } from "vitest";
import { computeDashboard } from "../workers/dashboardLogic";
import { reconcileDashboardResult } from "./reconcileDashboard";
import type { ProjectConfig, TerminalInfo, WorktreeInfo } from "../types/domain";

function makeProject(id: string): ProjectConfig {
  return {
    id,
    name: id,
    repo_path: `K:/repos/${id}`,
    color: "#60a5fa",
    default_branch: "main",
    default_agent: "claude",
    verify_command: null,
    bootstrap: { copy_files: [], setup_command: null },
    group: "Default",
  };
}

function makeWorktree(path: string, branch: string): WorktreeInfo {
  return {
    path,
    head: "abc123",
    branch,
    is_main: true,
    is_bare: false,
    is_detached: false,
    is_merged: false,
    dirty_count: 0,
    added_lines: 0,
    deleted_lines: 0,
    changed_files: [],
    overlap_files: [],
  };
}

function makeTerminal(addr: string, projId: string, cwd: string, msg: string): TerminalInfo {
  return {
    address: addr,
    name: addr,
    state: "live",
    cwd,
    argv: ["claude"],
    title: "claude",
    screen: "",
    cols: 120,
    rows: 30,
    turn: 1,
    created_ms: 1_000_000,
    status_ms: 1_000_000,
    status: { state: "working", msg },
    labels: { "jjdr.project": projId, "jjdr.worktree": cwd },
    keep: true,
  };
}

describe("reconcileDashboardResult", () => {
  it("preserves identical references for unchanged lanes and cells when one terminal updates", () => {
    const projects = [makeProject("p1"), makeProject("p2")];
    const worktreesByProject = {
      p1: [makeWorktree("K:/repos/p1", "main")],
      p2: [makeWorktree("K:/repos/p2", "main")],
    };
    const t1 = makeTerminal("t1", "p1", "K:/repos/p1", "Running tests");
    const t2 = makeTerminal("t2", "p2", "K:/repos/p2", "Idle work");

    const base = computeDashboard({
      terminals: [t1, t2],
      previews: {
        t1: { address: "t1", lines: ["line 1"], updated_ms: 10 },
        t2: { address: "t2", lines: ["steady"], updated_ms: 10 },
      },
      projects,
      worktreesByProject,
      ackTurns: {},
      queuedPrompts: {},
      stuckMinutesThreshold: 5,
      searchQuery: "",
      activeGroup: "All",
      nowMs: 1_120_000, // 2m elapsed
    });

    // Next tick 10s later (still "2m"), only t1 preview changes
    const nextRaw = computeDashboard({
      terminals: [{ ...t1 }, { ...t2 }],
      previews: {
        t1: { address: "t1", lines: ["line 1", "line 2"], updated_ms: 20 },
        t2: { address: "t2", lines: ["steady"], updated_ms: 10 },
      },
      projects: projects.map((p) => ({ ...p })),
      worktreesByProject: {
        p1: [{ ...worktreesByProject.p1[0] }],
        p2: [{ ...worktreesByProject.p2[0] }],
      },
      ackTurns: {},
      queuedPrompts: {},
      stuckMinutesThreshold: 5,
      searchQuery: "",
      activeGroup: "All",
      nowMs: 1_130_000, // still "2m"
    });

    const reconciled = reconcileDashboardResult(base, nextRaw);

    // Unchanged project p2 lane & cell & session keep exact identity
    expect(reconciled.matrixLanes[1]).toBe(base.matrixLanes[1]);
    expect(reconciled.matrixLanes[1].cells[0]).toBe(base.matrixLanes[1].cells[0]);
    expect(reconciled.matrixLanes[1].cells[0].sessions[0]).toBe(
      base.matrixLanes[1].cells[0].sessions[0]
    );
    // Counts and groups unchanged -> exact identity
    expect(reconciled.counts).toBe(base.counts);
    expect(reconciled.globalCounts).toBe(base.globalCounts);
    expect(reconciled.groups).toBe(base.groups);
    // Changed project p1 gets new lane reference
    expect(reconciled.matrixLanes[0]).not.toBe(base.matrixLanes[0]);
    expect(reconciled.matrixLanes[0].cells[0].sessions[0].previewLines).toEqual([
      "line 1",
      "line 2",
    ]);
  });

  it("returns the exact previous root object when nothing visible changed", () => {
    const projects = [makeProject("p1")];
    const worktreesByProject = { p1: [makeWorktree("K:/repos/p1", "main")] };
    const t1 = makeTerminal("t1", "p1", "K:/repos/p1", "Working");

    const r1 = computeDashboard({
      terminals: [t1],
      previews: {},
      projects,
      worktreesByProject,
      ackTurns: {},
      queuedPrompts: {},
      stuckMinutesThreshold: 5,
      searchQuery: "",
      activeGroup: "All",
      nowMs: 1_120_000,
    });
    const r2 = computeDashboard({
      terminals: [{ ...t1 }],
      previews: {},
      projects: [{ ...projects[0] }],
      worktreesByProject: { p1: [{ ...worktreesByProject.p1[0] }] },
      ackTurns: {},
      queuedPrompts: {},
      stuckMinutesThreshold: 5,
      searchQuery: "",
      activeGroup: "All",
      nowMs: 1_125_000,
    });

    expect(reconcileDashboardResult(r1, r2)).toBe(r1);
  });

  it("replaces worktree cell reference when rebase_branch changes", () => {
    const projects = [makeProject("p1")];
    const wtBase = {
      ...makeWorktree("K:/repos/p1-wt-feat", "feat/login"),
      is_main: false,
      is_detached: true,
      rebase_branch: "feat/login",
    };
    const r1 = computeDashboard({
      terminals: [],
      previews: {},
      projects,
      worktreesByProject: { p1: [wtBase] },
      ackTurns: {},
      queuedPrompts: {},
      stuckMinutesThreshold: 5,
      searchQuery: "",
      activeGroup: "All",
      nowMs: 1_120_000,
    });
    const r2 = computeDashboard({
      terminals: [],
      previews: {},
      projects,
      worktreesByProject: { p1: [{ ...wtBase, rebase_branch: null }] },
      ackTurns: {},
      queuedPrompts: {},
      stuckMinutesThreshold: 5,
      searchQuery: "",
      activeGroup: "All",
      nowMs: 1_120_000,
    });
    const reconciled = reconcileDashboardResult(r1, r2);
    expect(reconciled).not.toBe(r1);
    expect(reconciled.matrixLanes[0].cells[0].worktree.rebase_branch).toBeNull();
  });
});
