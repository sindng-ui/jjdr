import { describe, expect, it } from "vitest";
import type { EnrichedSession } from "../types/domain";
import {
  buildWorkspaceTabSlots,
  clampRadarNavWidthPx,
  clampSplitHorizontalRatio,
  clampSplitPaneRatio,
  computeEffectiveMaxRadarNavWidthPx,
  DEFAULT_RADAR_NAV_WIDTH_PX,
  DEFAULT_SPLIT_HORIZONTAL_RATIO,
  DEFAULT_SPLIT_PANE_RATIO,
  getCycledWorkspaceTab,
  MAX_RADAR_NAV_WIDTH_PX,
  MAX_SPLIT_HORIZONTAL_RATIO,
  MAX_SPLIT_PANE_RATIO,
  MIN_RADAR_NAV_WIDTH_PX,
  MIN_SPLIT_HORIZONTAL_RATIO,
  MIN_SPLIT_PANE_RATIO,
  resolvePrimaryAddressForTab,
  type TabSplitEntry,
} from "./terminalSplit";

function makeSession(
  address: string,
  agentLabel: string,
  createdMs: number
): EnrichedSession {
  return {
    address,
    projectId: "proj-1",
    projectName: "jjdr",
    projectGroup: "Default",
    projectColor: "#6366f1",
    worktreePath: "k:/repo/wt1",
    worktree: null,
    branch: "feat/radar-v2",
    bucket: "running",
    priorityScore: 50,
    unackedDone: false,
    agentLabel,
    elapsedMs: 1000,
    isStuck: false,
    stuckMinutes: 0,
    previewLines: [],
    queuedCount: 0,
    terminal: {
      address,
      name: `${agentLabel}-${address}`,
      cwd: "k:/repo/wt1",
      state: "live",
      created_ms: createdMs,
    } as EnrichedSession["terminal"],
  };
}

describe("terminalSplit", () => {
  it("clamps radar nav width and split pane ratio safely", () => {
    expect(clampRadarNavWidthPx(120)).toBe(MIN_RADAR_NAV_WIDTH_PX);
    expect(clampRadarNavWidthPx(999)).toBe(MAX_RADAR_NAV_WIDTH_PX);
    expect(MAX_RADAR_NAV_WIDTH_PX).toBe(840);
    expect(clampRadarNavWidthPx(Number.NaN)).toBe(DEFAULT_RADAR_NAV_WIDTH_PX);
    expect(computeEffectiveMaxRadarNavWidthPx(1400)).toBe(840);
    expect(computeEffectiveMaxRadarNavWidthPx(1000)).toBe(620);
    expect(computeEffectiveMaxRadarNavWidthPx(500)).toBe(MIN_RADAR_NAV_WIDTH_PX);

    expect(clampSplitPaneRatio(0.05)).toBe(MIN_SPLIT_PANE_RATIO);
    expect(clampSplitPaneRatio(0.95)).toBe(MAX_SPLIT_PANE_RATIO);
    expect(clampSplitPaneRatio(Number.NaN)).toBe(DEFAULT_SPLIT_PANE_RATIO);

    expect(clampSplitHorizontalRatio(0.05)).toBe(MIN_SPLIT_HORIZONTAL_RATIO);
    expect(clampSplitHorizontalRatio(0.95)).toBe(MAX_SPLIT_HORIZONTAL_RATIO);
    expect(clampSplitHorizontalRatio(Number.NaN)).toBe(DEFAULT_SPLIT_HORIZONTAL_RATIO);
  });

  it("folds paired companion shells into their parent AI tabs without duplicating tab chips", () => {
    const ai1 = makeSession("local:1", "claude", 100);
    const sh1 = makeSession("local:2", "shell", 200);
    const ai2 = makeSession("local:3", "gemini", 300);
    const sh2 = makeSession("local:4", "shell", 400);
    const soloSh = makeSession("local:5", "shell", 500);

    const splits: Record<string, TabSplitEntry> = {
      "local:1": { shellAddress: "local:2", open: true },
      "local:3": { shellAddress: "local:4", open: false },
    };

    const slots = buildWorkspaceTabSlots([ai1, sh1, ai2, sh2, soloSh], splits);

    expect(slots).toHaveLength(3);
    expect(slots[0].primary.address).toBe("local:1");
    expect(slots[0].splitShell?.address).toBe("local:2");
    expect(slots[0].splitOpen).toBe(true);

    expect(slots[1].primary.address).toBe("local:3");
    expect(slots[1].splitShell?.address).toBe("local:4");
    expect(slots[1].splitOpen).toBe(false);

    expect(slots[2].primary.address).toBe("local:5");
    expect(slots[2].splitShell).toBeNull();
    expect(slots[2].splitOpen).toBe(false);
  });

  it("promotes an orphaned companion shell back to a standalone tab when its parent AI exits", () => {
    const sh1 = makeSession("local:2", "shell", 200);
    const splits: Record<string, TabSplitEntry> = {
      "local:dead": { shellAddress: "local:2", open: true },
    };

    const slots = buildWorkspaceTabSlots([sh1], splits);
    expect(slots).toHaveLength(1);
    expect(slots[0].primary.address).toBe("local:2");
    expect(slots[0].splitShell).toBeNull();
  });

  it("resolves a companion shell address back to its parent primary tab and cycles workspace tabs", () => {
    const ai1 = makeSession("local:1", "claude", 100);
    const sh1 = makeSession("local:2", "shell", 200);
    const ai2 = makeSession("local:3", "gemini", 300);
    const splits: Record<string, TabSplitEntry> = {
      "local:1": { shellAddress: "local:2", open: true },
    };
    const tabs = [ai1, sh1, ai2];
    const slots = buildWorkspaceTabSlots(tabs, splits);

    expect(resolvePrimaryAddressForTab(tabs, splits, "local:2")).toBe("local:1");
    expect(resolvePrimaryAddressForTab(tabs, splits, "local:3")).toBe("local:3");

    expect(getCycledWorkspaceTab(slots, "local:1", 1)?.primary.address).toBe("local:3");
    expect(getCycledWorkspaceTab(slots, "local:3", 1)?.primary.address).toBe("local:1");
    expect(getCycledWorkspaceTab(slots, "local:2", 1)?.primary.address).toBe("local:3");
  });

  it("preserves horizontal vs vertical split direction per tab slot", () => {
    const ai1 = makeSession("local:1", "claude", 100);
    const sh1 = makeSession("local:2", "shell", 200);
    const slots = buildWorkspaceTabSlots([ai1, sh1], {
      "local:1": { shellAddress: "local:2", open: true, direction: "horizontal" },
    });
    expect(slots).toHaveLength(1);
    expect(slots[0].splitOpen).toBe(true);
    expect(slots[0].splitDirection).toBe("horizontal");
  });
});
