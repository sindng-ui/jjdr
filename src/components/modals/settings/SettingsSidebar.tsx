import React, { useMemo, useState } from "react";
import {
  Gauge,
  HardDrive,
  Palette,
  Plug,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import type { SettingsTabId } from "../../../store/uiStoreTypes";
import {
  SETTINGS_CATEGORY_GROUPS,
  SETTINGS_TAB_CATALOG,
  filterSettingsSearchItems,
  getSettingsTabMeta,
  type SettingsTabIconKey,
} from "./settingsCatalog";

const ICON_MAP: Record<
  SettingsTabIconKey,
  React.ComponentType<{ className?: string; style?: React.CSSProperties }>
> = {
  palette: Palette,
  sliders: SlidersHorizontal,
  sparkles: Sparkles,
  plug: Plug,
  users: Users,
  hard_drive: HardDrive,
  gauge: Gauge,
  settings: Settings,
};

const SETTINGS_GROUPED_TABS = SETTINGS_CATEGORY_GROUPS.map((group) => ({
  group,
  tabs: SETTINGS_TAB_CATALOG.filter((t) => t.group === group.id),
}));

interface SettingsSidebarProps {
  activeTab: SettingsTabId;
  teamState: string;
  unsavedTabs: ReadonlySet<SettingsTabId>;
  onSelectTab: (tab: SettingsTabId) => void;
  onJumpToSearchItem: (tab: SettingsTabId, anchorId: string) => void;
}

export const SettingsSidebar = React.memo(function SettingsSidebar({
  activeTab,
  teamState,
  unsavedTabs,
  onSelectTab,
  onJumpToSearchItem,
}: SettingsSidebarProps) {
  const [query, setQuery] = useState("");

  const searchResults = useMemo(
    () => filterSettingsSearchItems(query),
    [query]
  );
  const isSearching = query.trim().length > 0;

  const teamDotColor =
    teamState === "active"
      ? "var(--ready-fg)"
      : teamState === "paused"
      ? "var(--warn-fg)"
      : teamState === "error"
      ? "var(--action-fg)"
      : "var(--text-faint)";

  return (
    <aside
      className="w-[228px] shrink-0 flex flex-col min-h-0"
      style={{
        background: "var(--sidebar-bg, var(--input-bg))",
        borderRight: "1px solid var(--divider)",
      }}
    >
      {/* Quick Search Box */}
      <div
        className="p-2.5 shrink-0"
        style={{ borderBottom: "1px solid var(--divider)" }}
      >
        <div
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <Search
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
          <input
            type="text"
            value={query}
            data-jjdr-settings-search="true"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query.length > 0) {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
              }
            }}
            placeholder="설정 검색... (Codex, HDD)"
            aria-label="설정 항목 검색"
            className="flex-1 min-w-0 bg-transparent text-[11.5px] outline-none"
            style={{ color: "var(--text-primary)" }}
          />
          {query.length > 0 && (
            <button
              type="button"
              onClick={() => setQuery("")}
              title="검색어 지우기"
              className="p-0.5 rounded-full hover:bg-black/10 cursor-pointer shrink-0"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Grouped Navigation or Search Results */}
      <nav className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2.5">
        {isSearching ? (
          searchResults.length === 0 ? (
            <div
              className="px-2.5 py-6 text-center text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              일치하는 설정이 없습니다
            </div>
          ) : (
            <div className="space-y-1">
              <div
                className="text-[10px] font-bold uppercase tracking-wider px-2 pb-0.5"
                style={{ color: "var(--text-faint)" }}
              >
                검색 결과 ({searchResults.length})
              </div>
              {searchResults.map((item) => {
                const tabMeta = getSettingsTabMeta(item.tab);
                const TabIcon = ICON_MAP[tabMeta.iconKey];
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onJumpToSearchItem(item.tab, item.anchorId);
                      setQuery("");
                    }}
                    className="w-full text-left rounded-xl px-2.5 py-2 cursor-pointer transition-colors hover:bg-black/5 space-y-0.5"
                    style={{
                      background: "var(--input-bg)",
                      border: "1px solid var(--divider)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className="text-[11.5px] font-bold truncate"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {item.title}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 text-[10px]">
                      <TabIcon
                        className="w-2.5 h-2.5 shrink-0"
                        style={{ color: "var(--accent)" }}
                      />
                      <span
                        className="font-semibold shrink-0"
                        style={{ color: "var(--accent)" }}
                      >
                        {tabMeta.label}
                      </span>
                      <span
                        className="truncate"
                        style={{ color: "var(--text-muted)" }}
                      >
                        · {item.subtitle}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )
        ) : (
          SETTINGS_GROUPED_TABS.map(({ group, tabs }) => (
              <div key={group.id} className="space-y-1">
                <div
                  className="text-[10px] font-bold tracking-wider px-2.5 pt-1 pb-0.5"
                  style={{ color: "var(--text-faint)" }}
                >
                  {group.label}
                </div>
                {tabs.map((meta) => {
                  const Icon = ICON_MAP[meta.iconKey];
                  const active = activeTab === meta.id;
                  const hasUnsaved = unsavedTabs.has(meta.id);
                  return (
                    <button
                      key={meta.id}
                      type="button"
                      onClick={() => onSelectTab(meta.id)}
                      className="w-full text-left rounded-xl px-2.5 py-2 cursor-pointer flex items-start gap-2 transition-colors"
                      style={{
                        background: active
                          ? "var(--accent-soft)"
                          : "transparent",
                        border: `1px solid ${
                          active ? "var(--accent)" : "transparent"
                        }`,
                      }}
                    >
                      <Icon
                        className="w-3.5 h-3.5 mt-0.5 shrink-0"
                        style={{
                          color: active ? "var(--accent)" : "var(--text-muted)",
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span
                            className="text-[11.5px] font-bold truncate"
                            style={{
                              color: active
                                ? "var(--text-primary)"
                                : "var(--text-secondary)",
                            }}
                          >
                            {meta.label}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            {hasUnsaved && (
                              <span
                                className="w-1.5 h-1.5 rounded-full"
                                style={{ background: "var(--warn-fg)" }}
                                title="미저장 변경 사항 있음"
                              />
                            )}
                            {meta.id === "team" && (
                              <span
                                className="w-2 h-2 rounded-full"
                                style={{ background: teamDotColor }}
                                title={`GitHub Auto-Review: ${teamState}`}
                              />
                            )}
                          </div>
                        </div>
                        <div
                          className="text-[10px] mt-0.5 truncate"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {meta.desc}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
          ))
        )}
      </nav>
    </aside>
  );
});
