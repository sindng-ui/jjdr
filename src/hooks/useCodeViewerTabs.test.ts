import { describe, expect, it } from "vitest";
import {
  closeCodeTab,
  MAX_CODE_TABS,
  upsertCodeTab,
  type CodeViewerTab,
} from "./useCodeViewerTabs";

function makeTarget(i: number) {
  return {
    absolutePath: `C:/repo/file${i}.ts`,
    relativePath: `file${i}.ts`,
    projectName: "jjdr / main",
    rootPath: "C:/repo",
  };
}

describe("useCodeViewerTabs", () => {
  it("enforces MAX_CODE_TABS LRU eviction and clean tab closing", () => {
    let tabs: CodeViewerTab[] = [];
    for (let i = 1; i <= MAX_CODE_TABS + 3; i++) {
      tabs = upsertCodeTab(tabs, makeTarget(i), i * 100);
    }
    expect(tabs.length).toBe(MAX_CODE_TABS);
    // Oldest tabs (1, 2, 3) were evicted
    expect(tabs.some((t) => t.id === "C:/repo/file1.ts")).toBe(false);
    expect(tabs.some((t) => t.id === `C:/repo/file${MAX_CODE_TABS + 3}.ts`)).toBe(true);

    const closed = closeCodeTab(tabs, tabs[0].id, tabs[0].id);
    expect(closed.tabs.length).toBe(MAX_CODE_TABS - 1);
    expect(closed.nextActive).not.toBeNull();
  });

  it("preserves exact array reference on no-op upsert to prevent infinite render loops", () => {
    const t1 = makeTarget(1);
    const tabs1 = upsertCodeTab([], t1, 100);
    const tabs2 = upsertCodeTab(tabs1, { ...t1 }, 999);
    expect(tabs2).toBe(tabs1);

    const tabs3 = upsertCodeTab(tabs1, { ...t1, initialLine: 42 }, 1000);
    expect(tabs3).not.toBe(tabs1);
    expect(tabs3[0].activeLine).toBe(42);
  });
});
