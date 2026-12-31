import { beforeEach, describe, expect, it } from "vitest";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import type {
  EnrichedSession,
  MatrixProjectLane,
  ProjectConfig,
  TerminalInfo,
  WorktreeInfo,
} from "../types/domain";
import { computeDashboard } from "../workers/dashboardLogic";
import {
  applyAttachedDetachOutcome,
  buildRadarSelectionPatch,
  findFallbackLiveRadarTarget,
  pickInitialRadarCard,
  resolveRadarCardLiveAddress,
  resolveRadarEntrySyncPatch,
} from "./radarTerminalPolicy";

function mkTerm(partial: Partial<TerminalInfo>): TerminalInfo {
  return {
    address: "t1",
    name: null,
    labels: {},
    argv: ["codex", "--no-daemon", "--no-alt-screen"],
    cwd: "K:/repo/app-wt-a",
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

function mkProj(id: string, name: string): ProjectConfig {
  return {
    id,
    name,
    repo_path: `K:/repo/${name}`,
    color: "#58a6ff",
    default_branch: "main",
    default_agent: "codex",
    bootstrap: { copy_files: [] },
    group: "Work",
  };
}

function mkWt(path: string, branch: string, isMain = false): WorktreeInfo {
  return {
    path,
    head: "abc",
    branch,
    is_main: isMain,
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

function mkSession(
  term: TerminalInfo,
  overrides: Partial<EnrichedSession> = {}
): EnrichedSession {
  return {
    address: term.address,
    terminal: term,
    bucket: "running",
    priorityScore: 0,
    isStuck: false,
    stuckMinutes: 0,
    unackedDone: false,
    projectId: "p1",
    projectName: "app",
    projectColor: "#58a6ff",
    projectGroup: "Work",
    worktreePath: term.labels["jjdr.worktree"] || term.cwd,
    branch: "feat/a",
    worktree: null,
    previewLines: [],
    queuedCount: 0,
    agentLabel: term.labels["jjdr.agent"] || "codex",
    elapsedMs: 5_000,
    ...overrides,
  };
}

describe("radarTerminalPolicy", () => {
  beforeEach(() => {
    useUiStore.setState({
      viewMode: "radar",
      docTerminalSplitMode: false,
      selectedProjectId: null,
      selectedCardKey: null,
      selectedAddress: null,
      attachedAddress: null,
      terminalDrawerOpen: false,
      radarGlancePinned: false,
      lastSessionByCardKey: {},
    });
  });

  it("resolves live address with 0ms raw terminals fallback and ignores finished terminals", () => {
    const liveRaw = mkTerm({
      address: "t-live",
      labels: { "jjdr.project": "p1", "jjdr.worktree": "k:/repo/app-wt-a" },
      state: "live",
    });
    const deadRaw = mkTerm({
      address: "t-dead",
      labels: { "jjdr.project": "p1", "jjdr.worktree": "k:/repo/app-wt-b" },
      state: "finished",
    });

    // Worker hasn't computed sessions yet -> raw map still returns live terminal in 0ms
    expect(
      resolveRadarCardLiveAddress({
        preferredSession: null,
        fallbackSession: null,
        terminals: { "t-live": liveRaw, "t-dead": deadRaw },
        worktreePath: "K:/repo/app-wt-a",
        projectId: "p1",
      })
    ).toBe("t-live");

    // Stale computed session says live, but raw terminal is already finished -> rejected
    const staleSess = mkSession({ ...deadRaw, state: "live" });
    expect(
      resolveRadarCardLiveAddress({
        preferredSession: staleSess,
        terminals: { "t-dead": deadRaw },
        worktreePath: "K:/repo/app-wt-b",
        projectId: "p1",
      })
    ).toBeNull();
  });

  it("builds Terminal-First selection patches for Live, Standby, and pinned-Glance navigation", () => {
    expect(
      buildRadarSelectionPatch({
        cardKey: "wt::p1::k:/repo/app-wt-a",
        liveAddress: "t-live",
        preferTerminal: true,
      })
    ).toEqual({
      cardKey: "wt::p1::k:/repo/app-wt-a",
      address: "t-live",
      attach: true,
      remember: true,
    });

    expect(
      buildRadarSelectionPatch({
        cardKey: "wt::p1::k:/repo/app-wt-standby",
        liveAddress: null,
        preferTerminal: true,
      })
    ).toEqual({
      cardKey: "wt::p1::k:/repo/app-wt-standby",
      address: null,
      closeDrawer: true,
    });

    expect(
      buildRadarSelectionPatch({
        cardKey: "wt::p1::k:/repo/app-wt-a",
        liveAddress: "t-live",
        preferTerminal: false,
      })
    ).toEqual({
      cardKey: "wt::p1::k:/repo/app-wt-a",
      address: "t-live",
    });
  });

  it("picks the first live card on Radar entry even when earlier cards are Standby, and falls back to Standby when 0 live", () => {
    const p1 = mkProj("p1", "app");
    const wtMain = mkWt("K:/repo/app", "main", true);
    const wtStandby = mkWt("K:/repo/app-wt-standby", "feat/standby");
    const wtLive = mkWt("K:/repo/app-wt-live", "feat/live");
    const tLive = mkTerm({
      address: "t-live",
      cwd: wtLive.path,
      labels: { "jjdr.project": "p1", "jjdr.worktree": wtLive.path },
    });
    const lane: MatrixProjectLane = {
      project: p1,
      cells: [
        { worktree: wtMain, sessions: [], topBucket: "idle" },
        { worktree: wtStandby, sessions: [], topBucket: "idle" },
        { worktree: wtLive, sessions: [mkSession(tLive)], topBucket: "running" },
      ],
    };

    const picked = pickInitialRadarCard({
      autoReviewItems: [],
      userLanes: [lane],
      unassigned: [],
      rootCardMode: "header_chip",
      terminals: { "t-live": tLive },
      lastSessionByCardKey: {},
    });
    expect(picked).toMatchObject({
      key: "wt::p1::k:/repo/app-wt-live",
      addr: "t-live",
      isLive: true,
    });

    // When 0 live sessions exist, falls back to first visible Standby card (preferring non-root under header_chip)
    const standbyPicked = pickInitialRadarCard({
      autoReviewItems: [],
      userLanes: [
        {
          project: p1,
          cells: [
            { worktree: wtMain, sessions: [], topBucket: "idle" },
            { worktree: wtStandby, sessions: [], topBucket: "idle" },
          ],
        },
      ],
      unassigned: [],
      rootCardMode: "header_chip",
      terminals: {},
      lastSessionByCardKey: {},
    });
    expect(standbyPicked).toMatchObject({
      key: "wt::p1::k:/repo/app-wt-standby",
      addr: null,
      isLive: false,
    });
  });

  it("auto-attaches live selected card on Zen-All-Clear -> Radar entry, respects radarGlancePinned, and re-aligns stale project filters", () => {
    const p1 = mkProj("p1", "app");
    const wtA = mkWt("K:/repo/app-wt-a", "feat/a");
    const tA = mkTerm({
      address: "t-a",
      cwd: wtA.path,
      labels: { "jjdr.project": "p1", "jjdr.worktree": wtA.path },
    });
    const lane: MatrixProjectLane = {
      project: p1,
      cells: [{ worktree: wtA, sessions: [mkSession(tA)], topBucket: "running" }],
    };
    const initialCard = pickInitialRadarCard({
      autoReviewItems: [],
      userLanes: [lane],
      unassigned: [],
      rootCardMode: "header_chip",
      terminals: { "t-a": tA },
      lastSessionByCardKey: {},
    });

    // 1) Returning from Zen All Clear (selectedCardKey set, drawer closed, NOT pinned) -> auto-attaches live terminal
    expect(
      resolveRadarEntrySyncPatch({
        selectedCardKey: "wt::p1::k:/repo/app-wt-a",
        selectedProjectId: null,
        isDrawerOpen: false,
        radarGlancePinned: false,
        initialCard,
        autoReviewItems: [],
        userLanes: [lane],
        unassigned: [],
        terminals: { "t-a": tA },
        lastSessionByCardKey: {},
      })
    ).toEqual({
      cardKey: "wt::p1::k:/repo/app-wt-a",
      address: "t-a",
      attach: true,
      remember: true,
    });

    // 2) Explicitly pinned Glance -> NEVER snaps terminal back open
    expect(
      resolveRadarEntrySyncPatch({
        selectedCardKey: "wt::p1::k:/repo/app-wt-a",
        selectedProjectId: null,
        isDrawerOpen: false,
        radarGlancePinned: true,
        initialCard,
        autoReviewItems: [],
        userLanes: [lane],
        unassigned: [],
        terminals: { "t-a": tA },
        lastSessionByCardKey: {},
      })
    ).toBeNull();

    // 3) Stale selection from another project under active project filter -> re-aligns & attaches
    expect(
      resolveRadarEntrySyncPatch({
        selectedCardKey: "wt::p2::k:/repo/other",
        selectedProjectId: "p1",
        isDrawerOpen: true,
        radarGlancePinned: false,
        initialCard,
        autoReviewItems: [],
        userLanes: [lane],
        unassigned: [],
        terminals: { "t-a": tA },
        lastSessionByCardKey: {},
      })
    ).toEqual({
      cardKey: "wt::p1::k:/repo/app-wt-a",
      address: "t-a",
      attach: true,
      remember: true,
    });
  });

  it("finds same-project live fallback on teardown and applies Radar vs non-Radar detach outcomes cleanly", () => {
    const p1 = mkProj("p1", "app");
    const p2 = mkProj("p2", "other");
    const wtA = mkWt("K:/repo/app-wt-a", "feat/a");
    const wtB = mkWt("K:/repo/app-wt-b", "feat/b");
    const wtOther = mkWt("K:/repo/other-wt", "feat/x");

    const tA = mkTerm({
      address: "t-a",
      cwd: wtA.path,
      labels: { "jjdr.project": "p1", "jjdr.worktree": wtA.path },
    });
    const tB = mkTerm({
      address: "t-b",
      cwd: wtB.path,
      labels: { "jjdr.project": "p1", "jjdr.worktree": wtB.path },
    });
    const tOther = mkTerm({
      address: "t-other",
      cwd: wtOther.path,
      labels: { "jjdr.project": "p2", "jjdr.worktree": wtOther.path },
    });

    const computed = computeDashboard({
      terminals: [tA, tB, tOther],
      previews: {},
      projects: [p1, p2],
      worktreesByProject: { p1: [wtA, wtB], p2: [wtOther] },
      ackTurns: {},
      queuedPrompts: {},
      stuckMinutesThreshold: 5,
      searchQuery: "",
      activeGroup: "All",
      nowMs: 10_000,
    });

    // Prefers same-project fallback (t-b) over other-project (t-other)
    const fb = findFallbackLiveRadarTarget({
      matrixLanes: computed.matrixLanes,
      unassignedSessions: computed.unassignedSessions,
      terminals: { "t-a": tA, "t-b": tB, "t-other": tOther },
      lastSessionByCardKey: {},
      excludeNormPaths: new Set(["k:/repo/app-wt-a"]),
      excludeAddresses: new Set(["t-a"]),
      preferredProjectId: "p1",
    });
    expect(fb).toEqual({
      cardKey: "wt::p1::k:/repo/app-wt-b",
      address: "t-b",
    });

    // Returns null when all live targets are excluded
    expect(
      findFallbackLiveRadarTarget({
        matrixLanes: computed.matrixLanes,
        unassignedSessions: computed.unassignedSessions,
        terminals: { "t-a": tA },
        lastSessionByCardKey: {},
        excludeNormPaths: new Set(["k:/repo/app-wt-a"]),
        excludeAddresses: new Set(["t-a"]),
      })
    ).toBeNull();

    // applyAttachedDetachOutcome: keep_finished keeps terminal open in Radar
    useAppStore.setState({
      computed,
      terminals: { "t-a": { ...tA, state: "finished" }, "t-b": tB, "t-other": tOther },
      removingWorktreePaths: {},
    });
    useUiStore.setState({
      viewMode: "radar",
      attachedAddress: "t-a",
      terminalDrawerOpen: true,
      selectedCardKey: "wt::p1::k:/repo/app-wt-a",
    });
    applyAttachedDetachOutcome({
      outcome: { action: "keep_finished" },
      curAttached: "t-a",
      prevTerminal: tA,
    });
    expect(useUiStore.getState().attachedAddress).toBe("t-a");
    expect(useUiStore.getState().terminalDrawerOpen).toBe(true);

    // applyAttachedDetachOutcome: close_drawer in Radar switches smoothly to fallback t-b
    applyAttachedDetachOutcome({
      outcome: { action: "close_drawer" },
      curAttached: "t-a",
      prevTerminal: tA,
    });
    expect(useUiStore.getState().attachedAddress).toBe("t-b");
    expect(useUiStore.getState().selectedCardKey).toBe("wt::p1::k:/repo/app-wt-b");
    expect(useUiStore.getState().terminalDrawerOpen).toBe(true);

    // applyAttachedDetachOutcome: detach in Radar when 0 live left closes drawer unpinned
    useAppStore.setState({ terminals: {} });
    applyAttachedDetachOutcome({
      outcome: { action: "detach" },
      curAttached: "t-b",
      prevTerminal: tB,
    });
    expect(useUiStore.getState().attachedAddress).toBeNull();
    expect(useUiStore.getState().terminalDrawerOpen).toBe(false);
    expect(useUiStore.getState().radarGlancePinned).toBe(false);
  });

  it("heals evicted savedBoardFocus attachedAddress on Radar entry and respects allowAutoAttachSelected=false", () => {
    const p1 = mkProj("p1", "app");
    const wtA = mkWt("K:/repo/app-wt-a", "feat/a");
    const wtB = mkWt("K:/repo/app-wt-b", "feat/b");
    const tB = mkTerm({
      address: "t-b",
      cwd: wtB.path,
      labels: { "jjdr.project": "p1", "jjdr.worktree": wtB.path },
    });
    const lane: MatrixProjectLane = {
      project: p1,
      cells: [
        { worktree: wtA, sessions: [], topBucket: "idle" },
        { worktree: wtB, sessions: [mkSession(tB)], topBucket: "running" },
      ],
    };

    // 1) Evicted attachedAddress (GC'd while away in Zen) heals smoothly to live fallback t-b
    expect(
      resolveRadarEntrySyncPatch({
        selectedCardKey: "wt::p1::k:/repo/app-wt-a",
        selectedProjectId: null,
        isDrawerOpen: true,
        attachedAddress: "t-evicted",
        isHealthConnected: true,
        radarGlancePinned: false,
        initialCard: null,
        autoReviewItems: [],
        userLanes: [lane],
        unassigned: [],
        terminals: { "t-b": tB },
        lastSessionByCardKey: {},
      })
    ).toEqual({
      cardKey: "wt::p1::k:/repo/app-wt-b",
      address: "t-b",
      attach: true,
      remember: true,
    });

    // 2) Evicted attachedAddress with 0 live sessions anywhere closes drawer cleanly to Glance
    expect(
      resolveRadarEntrySyncPatch({
        selectedCardKey: "wt::p1::k:/repo/app-wt-a",
        selectedProjectId: null,
        isDrawerOpen: true,
        attachedAddress: "t-evicted",
        isHealthConnected: true,
        radarGlancePinned: false,
        initialCard: null,
        autoReviewItems: [],
        userLanes: [
          { project: p1, cells: [{ worktree: wtA, sessions: [], topBucket: "idle" }] },
        ],
        unassigned: [],
        terminals: {},
        lastSessionByCardKey: {},
      })
    ).toEqual({
      cardKey: "wt::p1::k:/repo/app-wt-a",
      address: null,
      closeDrawer: true,
    });

    // 3) allowAutoAttachSelected=false prevents steady-state ticks from reopening a closed drawer
    expect(
      resolveRadarEntrySyncPatch({
        selectedCardKey: "wt::p1::k:/repo/app-wt-b",
        selectedProjectId: null,
        isDrawerOpen: false,
        attachedAddress: null,
        isHealthConnected: true,
        radarGlancePinned: false,
        allowAutoAttachSelected: false,
        initialCard: null,
        autoReviewItems: [],
        userLanes: [lane],
        unassigned: [],
        terminals: { "t-b": tB },
        lastSessionByCardKey: {},
      })
    ).toBeNull();
  });
});
