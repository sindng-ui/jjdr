import { describe, expect, it } from "vitest";
import { computeDashboard, type DashboardComputeInput } from "./dashboardLogic";
import {
  createDashboardWorkerDispatcher,
  createDashboardWorkerSession,
  patchDashboardPreviews,
} from "./dashboardIncremental";
import { applyPreviewDeltaToComputed } from "../store/appStoreHelpers";
import type { ProjectConfig, TerminalInfo, WorktreeInfo } from "../types/domain";

function makeTerminal(partial: Partial<TerminalInfo>): TerminalInfo {
  return {
    address: "t1",
    name: null,
    labels: {},
    argv: ["claude"],
    cwd: "K:/repo/app-wt-auth",
    state: "live",
    created_ms: 1_000_000,
    screen: "exact",
    cols: 120,
    rows: 30,
    turn: 0,
    title: "",
    keep: true,
    ...partial,
  };
}

function makeBaseInput(): DashboardComputeInput {
  const project: ProjectConfig = {
    id: "p1",
    name: "jjdr",
    repo_path: "K:/repo/jjdr",
    color: "#58a6ff",
    default_branch: "main",
    default_agent: "claude",
    bootstrap: { copy_files: [], setup_command: null },
    group: "Default",
  };
  const wt: WorktreeInfo = {
    path: "K:/repo/app-wt-auth",
    head: "aaa",
    branch: "feat/auth",
    is_main: false,
    is_bare: false,
    is_detached: false,
    is_merged: false,
    dirty_count: 0,
    added_lines: 0,
    deleted_lines: 0,
    changed_files: [],
    overlap_files: [],
  };
  const t1 = makeTerminal({
    address: "t1",
    status: { state: "working", progress: 40 },
    status_ms: 1_990_000,
  });
  const t2 = makeTerminal({
    address: "t2",
    cwd: "K:/external/tool",
    status: { state: "idle" },
    status_ms: 1_990_000,
  });

  return {
    terminals: [t1, t2],
    previews: {
      t1: { address: "t1", lines: ["step 1", "working..."], updated_ms: 1_995_000 },
      t2: { address: "t2", lines: ["ready prompt"], updated_ms: 1_995_000 },
    },
    projects: [project],
    worktreesByProject: { p1: [wt] },
    worktreeMeta: {},
    worktreeOrderByProject: {},
    ackTurns: {},
    ackedSnapshots: {},
    queuedPrompts: {},
    activeGroup: "All",
    selectedProjectId: null,
    searchQuery: "",
    stuckMinutesThreshold: 5,
    nowMs: 2_000_000,
  };
}

describe("dashboardIncremental", () => {
  it("patches previewLines incrementally without altering unaffected session/lane references", () => {
    const baseInput = makeBaseInput();
    const session = createDashboardWorkerSession();

    const initial = session({ id: 1, kind: "full", payload: baseInput });
    expect(initial).not.toBeNull();
    if (!initial) return;

    const updatedPreview = {
      address: "t1",
      lines: ["step 1", "step 2 complete"],
      updated_ms: 2_001_000,
    };
    const nextInput: DashboardComputeInput = {
      ...baseInput,
      previews: {
        ...baseInput.previews,
        t1: updatedPreview,
      },
      nowMs: baseInput.nowMs,
    };

    const patched = session({
      id: 2,
      kind: "patch_previews",
      changedPreviews: { t1: updatedPreview },
      nowMs: baseInput.nowMs,
    });
    const oracle = computeDashboard(nextInput);

    expect(patched).not.toBeNull();
    if (!patched) return;

    expect(patched.counts).toBe(initial.counts);
    expect(patched.globalCounts).toBe(initial.globalCounts);
    expect(patched.groups).toBe(initial.groups);
    expect(patched.allSessions).toEqual(oracle.allSessions);
    expect(patched.byBucket).toEqual(oracle.byBucket);
    expect(patched.matrixLanes).toEqual(oracle.matrixLanes);

    const unchangedT2 = initial.allSessions.find((s) => s.address === "t2");
    const patchedT2 = patched.allSessions.find((s) => s.address === "t2");
    expect(patchedT2).toBe(unchangedT2);
  });

  it("applies compute_delta patches incrementally against cached worker input", () => {
    const baseInput = makeBaseInput();
    const session = createDashboardWorkerSession();
    session({ id: 1, kind: "full", payload: baseInput });

    const deltaResult = session({
      id: 2,
      kind: "compute_delta",
      patch: { activeGroup: "MissingGroup" },
      nowMs: 2_002_000,
    });

    const oracle = computeDashboard({
      ...baseInput,
      activeGroup: "MissingGroup",
      nowMs: 2_002_000,
    });
    expect(deltaResult).toEqual(oracle);
  });

  it("falls back to full compute (returns null) when preview text changes bucket/stuck classification", () => {
    const baseInput = makeBaseInput();
    // Mark t1 as auto-review folder-trust pending (stays running while trust prompt visible)
    baseInput.terminals[0] = makeTerminal({
      address: "t1",
      created_ms: 1_900_000,
      labels: { "jjdr.role": "auto_review" },
      status: { state: "blocked", kind: "permission", msg: "Waiting" },
      status_ms: 1_990_000,
    });
    baseInput.previews.t1 = {
      address: "t1",
      lines: ["Do you trust the files in this folder?"],
      updated_ms: 1_995_000,
    };

    const session = createDashboardWorkerSession();
    const initial = session({ id: 1, kind: "full", payload: baseInput });
    expect(initial).not.toBeNull();
    if (!initial) return;
    expect(initial.allSessions[0]?.bucket).toBe("running");

    // Once preview text clears the auto-review trust prompt, bucket moves to needs_you
    const nextPreview = {
      address: "t1",
      lines: ["Approve rm -rf command?"],
      updated_ms: 2_003_000,
    };
    const nextInput: DashboardComputeInput = {
      ...baseInput,
      previews: { ...baseInput.previews, t1: nextPreview },
      nowMs: 2_003_000,
    };
    expect(
      patchDashboardPreviews(initial, nextInput, { t1: nextPreview }, [], 2_003_000)
    ).toBeNull();

    const handled = session({
      id: 2,
      kind: "patch_previews",
      changedPreviews: { t1: nextPreview },
      nowMs: 2_003_000,
    });
    expect(handled).toEqual(computeDashboard(nextInput));
    expect(handled?.allSessions[0]?.bucket).toBe("needs_you");
  });

  it("keeps referential stability and stays well within budget across 50 multi-AI sessions", () => {
    const projects: ProjectConfig[] = [];
    const worktreesByProject: Record<string, WorktreeInfo[]> = {};
    const terminals: TerminalInfo[] = [];
    const previews: Record<string, { address: string; lines: string[]; updated_ms: number }> = {};

    for (let p = 0; p < 5; p++) {
      const pid = `p-${p}`;
      projects.push({
        id: pid,
        name: `proj-${p}`,
        repo_path: `K:/repo/proj-${p}`,
        color: "#58a6ff",
        default_branch: "main",
        default_agent: "claude",
        bootstrap: { copy_files: [], setup_command: null },
        group: "Default",
      });
      worktreesByProject[pid] = [];
      for (let w = 0; w < 10; w++) {
        const wtPath = `K:/repo/proj-${p}/wt-${w}`;
        worktreesByProject[pid].push({
          path: wtPath,
          head: "aaa",
          branch: `feat/${w}`,
          is_main: w === 0,
          is_bare: false,
          is_detached: false,
          is_merged: false,
          dirty_count: 0,
          added_lines: 0,
          deleted_lines: 0,
          changed_files: [],
          overlap_files: [],
        });
        const addr = `term-${p}-${w}`;
        terminals.push(
          makeTerminal({
            address: addr,
            cwd: wtPath,
            labels: { "jjdr.project": pid, "jjdr.worktree": wtPath },
            status: { state: w % 2 === 0 ? "working" : "idle" },
            status_ms: 1_990_000,
          })
        );
        previews[addr] = {
          address: addr,
          lines: [`[${addr}] ready line 1`, `[${addr}] ready line 2`],
          updated_ms: 1_995_000,
        };
      }
    }

    const session = createDashboardWorkerSession();
    const initial = session({
      id: 1,
      kind: "full",
      payload: {
        terminals,
        previews,
        projects,
        worktreesByProject,
        worktreeMeta: {},
        worktreeOrderByProject: {},
        ackTurns: {},
        ackedSnapshots: {},
        queuedPrompts: {},
        activeGroup: "All",
        selectedProjectId: null,
        searchQuery: "",
        stuckMinutesThreshold: 5,
        nowMs: 2_000_000,
      },
    });
    expect(initial).not.toBeNull();
    if (!initial) return;
    expect(initial.allSessions).toHaveLength(50);

    const changedPreview = {
      address: "term-0-0",
      lines: ["[term-0-0] updated line 1", "[term-0-0] streaming token..."],
      updated_ms: 2_000_280,
    };

    const t0 = performance.now();
    const patched = session({
      id: 2,
      kind: "patch_previews",
      changedPreviews: { "term-0-0": changedPreview },
      nowMs: 2_000_280,
    });
    const elapsedMs = performance.now() - t0;

    expect(patched).not.toBeNull();
    if (!patched) return;
    // Sanity timing ceiling to catch accidental O(N^2) regressions
    expect(elapsedMs).toBeLessThan(100);
    expect(patched.counts).toBe(initial.counts);
    expect(patched.globalCounts).toBe(initial.globalCounts);
    expect(patched.groups).toBe(initial.groups);

    // Every untouched lane (p-1 .. p-4) must keep exact object identity
    for (let i = 1; i < 5; i++) {
      expect(patched.matrixLanes[i]).toBe(initial.matrixLanes[i]);
    }
    // Untouched cells in p-0 (wt-1 .. wt-9) keep exact identity
    for (let c = 1; c < 10; c++) {
      expect(patched.matrixLanes[0].cells[c]).toBe(initial.matrixLanes[0].cells[c]);
    }
    // 49 unaffected sessions keep exact object reference identity
    const initByAddr = new Map(initial.allSessions.map((s) => [s.address, s]));
    for (const s of patched.allSessions) {
      if (s.address === "term-0-0") {
        expect(s.previewLines).toEqual(changedPreview.lines);
      } else {
        expect(s).toBe(initByAddr.get(s.address));
      }
    }
  });

  it("dispatches compact preview_delta with precomputed liveDigest and preserves unaffected references on main thread", () => {
    const baseInput = makeBaseInput();
    const dispatch = createDashboardWorkerDispatcher();

    const first = dispatch({ id: 1, kind: "full", payload: baseInput });
    expect(first?.kind).toBe("full");
    if (!first || first.kind !== "full") return;
    expect(first.result.allSessions[0]?.liveDigest).toBe("working...");

    const updatedPreview = {
      address: "t1",
      lines: ["step 1", "⠋ Compiling rust crate jjdr"],
      updated_ms: 2_005_000,
    };
    const deltaResp = dispatch({
      id: 2,
      kind: "patch_previews",
      changedPreviews: { t1: updatedPreview },
      nowMs: 2_005_000,
    });

    expect(deltaResp?.kind).toBe("preview_delta");
    if (!deltaResp || deltaResp.kind !== "preview_delta") return;
    expect(deltaResp.updates.t1?.liveDigest).toBe("Compiling rust crate jjdr");

    const applied = applyPreviewDeltaToComputed(first.result, deltaResp.updates);
    expect(applied.counts).toBe(first.result.counts);
    expect(applied.globalCounts).toBe(first.result.globalCounts);
    expect(applied.allSessions.find((s) => s.address === "t1")?.liveDigest).toBe(
      "Compiling rust crate jjdr"
    );
    expect(applied.allSessions.find((s) => s.address === "t2")).toBe(
      first.result.allSessions.find((s) => s.address === "t2")
    );
  });

  it("handles tick_elapsed with noop when unchanged and elapsed_delta only for changed sessions", () => {
    const baseInput = makeBaseInput();
    const dispatch = createDashboardWorkerDispatcher();
    const first = dispatch({ id: 1, kind: "full", payload: baseInput });
    expect(first?.kind).toBe("full");

    // 200ms later: still in the same formatted second bucket ("10s"), so noop
    const noopResp = dispatch({
      id: 2,
      kind: "tick_elapsed",
      nowMs: baseInput.nowMs + 200,
    });
    expect(noopResp).toEqual({ id: 2, kind: "noop" });

    // 2 minutes later: formatted elapsed changes -> elapsed_delta emitted
    const deltaResp = dispatch({
      id: 3,
      kind: "tick_elapsed",
      nowMs: baseInput.nowMs + 120_000,
    });
    expect(deltaResp?.kind).toBe("elapsed_delta");
    if (!deltaResp || deltaResp.kind !== "elapsed_delta") return;
    expect(deltaResp.updates.t1?.elapsedMs).toBeGreaterThanOrEqual(130_000);
  });

  it("propagates liveDigestStage and holds last valid digest across brief noise-only screens on the same turn", () => {
    const baseInput = makeBaseInput();
    const dispatch = createDashboardWorkerDispatcher();
    const first = dispatch({ id: 1, kind: "full", payload: baseInput });
    expect(first?.kind).toBe("full");

    // 1. Valid Claude tool invocation populates liveDigest + liveDigestStage ("reading")
    const readResp = dispatch({
      id: 2,
      kind: "patch_previews",
      changedPreviews: {
        t1: {
          address: "t1",
          lines: ["● Read(src/utils/liveDigest.ts)", "  ⎿  Read 59 lines"],
          updated_ms: 2_002_000,
        },
      },
      nowMs: 2_002_000,
    });
    expect(readResp?.kind).toBe("preview_delta");
    if (!readResp || readResp.kind !== "preview_delta") return;
    expect(readResp.updates.t1?.liveDigest).toBe("Read(src/utils/liveDigest.ts)");
    expect(readResp.updates.t1?.liveDigestStage).toBe("reading");

    // 2. 2s later on same turn, screen momentarily only shows horizontal dividers -> anti-flicker hold preserves digest
    const noiseResp = dispatch({
      id: 3,
      kind: "patch_previews",
      changedPreviews: {
        t1: {
          address: "t1",
          lines: ["------------------------------------------", "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌"],
          updated_ms: 2_004_000,
        },
      },
      nowMs: 2_004_000,
    });
    expect(noiseResp?.kind).toBe("preview_delta");
    if (!noiseResp || noiseResp.kind !== "preview_delta") return;
    expect(noiseResp.updates.t1?.liveDigest).toBe("Read(src/utils/liveDigest.ts)");
    expect(noiseResp.updates.t1?.liveDigestStage).toBe("reading");

    // 3. After >6s expiry with still noise-only screen -> hold expires cleanly to null
    const expiredResp = dispatch({
      id: 4,
      kind: "patch_previews",
      changedPreviews: {
        t1: {
          address: "t1",
          lines: ["──────────────────────────────────────────"],
          updated_ms: 2_010_000,
        },
      },
      nowMs: 2_010_000,
    });
    expect(expiredResp?.kind).toBe("preview_delta");
    if (!expiredResp || expiredResp.kind !== "preview_delta") return;
    expect(expiredResp.updates.t1?.liveDigest).toBeNull();
    expect(expiredResp.updates.t1?.liveDigestStage).toBeNull();
  });
});
