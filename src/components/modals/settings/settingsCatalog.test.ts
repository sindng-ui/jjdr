import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AppSettings } from "../../../types/domain";
import type { SettingsTabId } from "../../../store/uiStoreTypes";
import { useUiStore } from "../../../store/useUiStore";
import { handleGlobalEscapeKey } from "../../../utils/escapeCascade";
import { normalizeTeamSettings } from "../../../utils/teamSettings";
import {
  SETTINGS_CATEGORY_GROUPS,
  SETTINGS_SEARCH_ITEMS,
  SETTINGS_TAB_CATALOG,
  computeUnsavedSettingsTabs,
  filterSettingsSearchItems,
  getSettingsTabMeta,
  normalizeSettingsTabId,
} from "./settingsCatalog";

function makeBaseSettings(): AppSettings {
  return {
    theme: "aurora",
    radar_density: "balanced",
    app_mode: "full",
    stuck_minutes: 10,
    notify_on_blocked: true,
    notify_on_done: false,
    show_merge_overlap: true,
    bg_overlay_enabled: false,
    bg_overlay_position: "bottom_right",
    bg_overlay_duration_secs: 10,
    root_card_mode: "header_chip",
    symbol_index_enabled: false,
    terminal_scrollback_lines: 20_000,
    terminal_attach_history_lines: 10_000,
    bg_power_save_enabled: true,
    low_power_animations: false,
    worktree_root_dir: null,
    worktree_root_apply_to_auto_review: true,
    hdd_low_io_mode: true,
    codex_yolo_mode: "bypass",
    prompt_presets: [
      { id: "p1", label: "Run Tests", prompt: "npm test" },
    ],
    team: normalizeTeamSettings(undefined),
  };
}

describe("settingsCatalog", () => {
  it("defines all 8 tabs once under valid category groups", () => {
    const expectedIds: SettingsTabId[] = [
      "appearance",
      "general",
      "ai",
      "bridges",
      "team",
      "storage",
      "performance",
      "system",
    ];
    const groupIds = new Set(SETTINGS_CATEGORY_GROUPS.map((g) => g.id));
    const tabIds = SETTINGS_TAB_CATALOG.map((t) => t.id);

    expect(new Set(tabIds).size).toBe(expectedIds.length);
    expect(tabIds).toEqual(expectedIds);
    for (const tab of SETTINGS_TAB_CATALOG) {
      expect(groupIds.has(tab.group)).toBe(true);
      expect(tab.label.length).toBeGreaterThan(0);
      expect(tab.headerTitle.length).toBeGreaterThan(0);
      expect(getSettingsTabMeta(tab.id).id).toBe(tab.id);
    }
  });

  it("ensures all search items have unique IDs, valid tabs, and settings-* anchors", () => {
    const validTabs = new Set(SETTINGS_TAB_CATALOG.map((t) => t.id));
    const seenIds = new Set<string>();

    for (const item of SETTINGS_SEARCH_ITEMS) {
      expect(seenIds.has(item.id)).toBe(false);
      seenIds.add(item.id);
      expect(validTabs.has(item.tab)).toBe(true);
      expect(item.anchorId.startsWith("settings-")).toBe(true);
    }
  });

  it("matches Korean and English queries to exact tabs and anchors", () => {
    expect(filterSettingsSearchItems("")).toEqual([]);
    expect(filterSettingsSearchItems("   ")).toEqual([]);

    const expectTopHit = (
      query: string,
      tab: SettingsTabId,
      anchorId: string
    ) => {
      const hits = filterSettingsSearchItems(query);
      expect(
        hits.some((h) => h.tab === tab && h.anchorId === anchorId),
        `Expected query "${query}" to match ${tab}#${anchorId}`
      ).toBe(true);
    };

    expectTopHit("hdd", "storage", "settings-worktree-storage");
    expectTopHit("dev drive", "storage", "settings-worktree-storage");
    expectTopHit("codex yolo", "ai", "settings-codex-yolo");
    expectTopHit("daybreak", "ai", "settings-codex-daybreak");
    expectTopHit("프리셋", "ai", "settings-prompt-presets");
    expectTopHit("심볼", "performance", "settings-symbol-index");
    expectTopHit("scrollback", "performance", "settings-performance");
    expectTopHit("베타", "system", "settings-updates");
    expectTopHit("업데이트", "system", "settings-updates");
    expectTopHit("merge overlap", "appearance", "settings-radar-badges");
    expectTopHit("리뷰 전용", "general", "settings-app-mode");
    expectTopHit("gemini", "bridges", "settings-gemini-bridge");
    expectTopHit("etag", "team", "settings-team-review");
  });

  it("falls back unknown or legacy tab IDs to appearance", () => {
    expect(normalizeSettingsTabId("integrations")).toBe("appearance");
    expect(normalizeSettingsTabId("unknown")).toBe("appearance");
    expect(normalizeSettingsTabId(null)).toBe("appearance");
    expect(normalizeSettingsTabId("storage")).toBe("storage");
    expect(normalizeSettingsTabId("performance")).toBe("performance");
  });

  it("detects unsaved Save-button fields per tab while ignoring immediate-save & Zen-only fields", () => {
    const saved = makeBaseSettings();
    const identical = makeBaseSettings();
    expect([...computeUnsavedSettingsTabs(saved, identical)]).toEqual([]);

    // Immediate-save fields must NOT mark tabs dirty
    const immediateOnly: AppSettings = {
      ...saved,
      theme: "kyoto_paper",
      terminal_scrollback_lines: 35_000,
      symbol_index_enabled: true,
      bg_overlay_enabled: true,
      bg_overlay_position: "top_center",
      bg_overlay_duration_secs: 60,
      // Zen-managed team prompt template is not persisted by SettingsModal
      team: {
        ...normalizeTeamSettings(saved.team),
        review_prompt_template: "custom zen prompt",
      },
    };
    expect([...computeUnsavedSettingsTabs(saved, immediateOnly)]).toEqual([]);

    // Appearance: show_merge_overlap
    expect(
      computeUnsavedSettingsTabs(saved, { ...saved, show_merge_overlap: false })
        .has("appearance")
    ).toBe(true);

    // General: app_mode / stuck_minutes / notify_on_blocked
    expect(
      computeUnsavedSettingsTabs(saved, { ...saved, app_mode: "review_only" })
        .has("general")
    ).toBe(true);
    expect(
      computeUnsavedSettingsTabs(saved, { ...saved, stuck_minutes: 20 })
        .has("general")
    ).toBe(true);

    // AI: codex_yolo_mode & prompt_presets
    expect(
      computeUnsavedSettingsTabs(saved, {
        ...saved,
        codex_yolo_mode: "workspace_write",
      }).has("ai")
    ).toBe(true);
    expect(
      computeUnsavedSettingsTabs(saved, {
        ...saved,
        prompt_presets: [...(saved.prompt_presets ?? []), { id: "p2", label: "Build", prompt: "npm run build" }],
      }).has("ai")
    ).toBe(true);

    // Team: SettingsModal-managed infra fields
    expect(
      computeUnsavedSettingsTabs(saved, {
        ...saved,
        team: { ...normalizeTeamSettings(saved.team), poll_interval_secs: 180 },
      }).has("team")
    ).toBe(true);

    // Storage: worktree_root_dir & hdd_low_io_mode
    expect(
      computeUnsavedSettingsTabs(saved, {
        ...saved,
        worktree_root_dir: "V:\\wt",
      }).has("storage")
    ).toBe(true);
    expect(
      computeUnsavedSettingsTabs(saved, {
        ...saved,
        hdd_low_io_mode: false,
      }).has("storage")
    ).toBe(true);
  });

  it("ensures every search anchor exists in modal TSX and SettingsModal preserves immediate-save isolation", () => {
    const modalsRoot = path.resolve(process.cwd(), "src/components/modals");
    const collectTsx = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectTsx(full));
        else if (entry.name.endsWith(".tsx")) out.push(full);
      }
      return out;
    };
    const allModalSource = collectTsx(modalsRoot)
      .map((f) => fs.readFileSync(f, "utf8"))
      .join("\n");

    for (const item of SETTINGS_SEARCH_ITEMS) {
      expect(
        allModalSource.includes(`id="${item.anchorId}"`),
        `Missing DOM anchor id="${item.anchorId}" for search item "${item.id}"`
      ).toBe(true);
    }

    const settingsModalSrc = fs.readFileSync(
      path.join(modalsRoot, "SettingsModal.tsx"),
      "utf8"
    );
    expect(settingsModalSrc).toContain("persistImmediatePatch");
    expect(settingsModalSrc).toContain("...useAppStore.getState().settings");
    expect(settingsModalSrc).toContain("update_channel: latestState.update_channel");
    expect(settingsModalSrc).toContain("unsavedTabsKey");
    expect(settingsModalSrc).toContain("document.getElementById(activeAnchorTarget)");
  });

  it("yields Escape to clear SettingsSidebar search query before closing SettingsModal", () => {
    const prevOpen = useUiStore.getState().settingsOpen;
    const fakeEvent = {
      key: "Escape",
      preventDefault: () => {},
    } as unknown as KeyboardEvent;

    try {
      useUiStore.getState().setSettingsOpen(true);

      const searchInputWithQuery = {
        tagName: "INPUT",
        dataset: { jjdrSettingsSearch: "true" },
        value: "codex",
      } as unknown as HTMLElement;
      expect(
        handleGlobalEscapeKey(fakeEvent, searchInputWithQuery, true, false)
      ).toBe(false);
      expect(useUiStore.getState().settingsOpen).toBe(true);

      const emptySearchInput = {
        tagName: "INPUT",
        dataset: { jjdrSettingsSearch: "true" },
        value: "",
      } as unknown as HTMLElement;
      expect(
        handleGlobalEscapeKey(fakeEvent, emptySearchInput, true, false)
      ).toBe(true);
      expect(useUiStore.getState().settingsOpen).toBe(false);

      useUiStore.getState().setSettingsOpen(true);
      const otherEl = {
        tagName: "DIV",
        dataset: {},
      } as unknown as HTMLElement;
      expect(handleGlobalEscapeKey(fakeEvent, otherEl, false, false)).toBe(true);
      expect(useUiStore.getState().settingsOpen).toBe(false);
    } finally {
      useUiStore.getState().setSettingsOpen(prevOpen);
    }
  });
});
