import React, { useEffect, useMemo, useRef, useState } from "react";
import { HelpCircle, Keyboard, Play, Search, Settings, X } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { openWorktreeInVscode } from "../../utils/openWorktreeVscode";
import type { ShortcutGuideTabId } from "../../types/codeIntelligence";
import {
  SHORTCUT_GUIDE_ITEMS,
  SHORTCUT_GUIDE_TABS,
  type ShortcutQuickActionId,
} from "../../utils/shortcutGuideData";

export const ShortcutGuideModal = React.memo(function ShortcutGuideModal() {
  const open = useUiStore((s) => s.shortcutGuideOpen);
  const initialTab = useUiStore((s) => s.shortcutGuideTab);
  const setOpen = useUiStore((s) => s.setShortcutGuideOpen);
  const openQuickOpen = useUiStore((s) => s.openQuickOpen);
  const setWorkspaceSearchOpen = useUiStore((s) => s.setWorkspaceSearchOpen);
  const setCommandPaletteOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const openSettingsAt = useUiStore((s) => s.openSettingsAt);

  const symbolIndexEnabled = useAppStore(
    (s) => s.settings.symbol_index_enabled ?? false
  );

  const [activeTab, setActiveTab] = useState<ShortcutGuideTabId>(initialTab);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setQuery("");
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open, initialTab]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return SHORTCUT_GUIDE_ITEMS.filter((it) => it.tab === activeTab);
    }
    return SHORTCUT_GUIDE_ITEMS.filter(
      (it) =>
        it.title.toLowerCase().includes(q) ||
        it.summary.toLowerCase().includes(q) ||
        it.keywords.toLowerCase().includes(q) ||
        it.keys.some((k) => k.toLowerCase().includes(q))
    );
  }, [activeTab, query]);

  const runQuickAction = (actionId: ShortcutQuickActionId) => {
    setOpen(false);
    if (actionId === "open_quick_file") openQuickOpen("files");
    else if (actionId === "open_in_vscode") void openWorktreeInVscode();
    else if (actionId === "open_workspace_symbol") openQuickOpen("symbols");
    else if (actionId === "open_workspace_search") setWorkspaceSearchOpen(true);
    else if (actionId === "open_command_palette") setCommandPaletteOpen(true);
    else if (actionId === "open_symbol_settings")
      openSettingsAt("performance", "settings-symbol-index");
  };

  if (!open) return null;

  return (
    <div
      onClick={() => setOpen(false)}
      className="fixed inset-0 z-[65] flex items-center justify-center p-4"
      style={{ background: "var(--modal-overlay)" }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="jjdr-modal w-full max-w-3xl h-[min(78vh,680px)] rounded-[22px] overflow-hidden flex flex-col"
      >
        {/* Header */}
        <div
          className="px-5 py-3.5 flex items-center justify-between gap-3 shrink-0"
          style={{
            background: "var(--modal-footer)",
            borderBottom: "1px solid var(--divider)",
          }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Keyboard className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
            <span
              className="text-sm font-bold truncate"
              style={{ color: "var(--text-primary)" }}
            >
              단축키 & 코드 탐색 가이드
            </span>
            <kbd
              className="text-[10px] font-mono-code px-2 py-0.5 rounded-full shrink-0"
              style={{
                background: "var(--pill-bg)",
                border: "1px solid var(--pill-border)",
                color: "var(--text-muted)",
              }}
            >
              Ctrl+/ · ?
            </kbd>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => runQuickAction("open_symbol_settings")}
              className="jjdr-pill inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono-code cursor-pointer"
              style={{
                color: symbolIndexEnabled ? "var(--ready-fg)" : "var(--warn-fg)",
              }}
              title="심볼 인덱싱 설정으로 이동"
            >
              <Settings className="w-3 h-3" />
              <span>심볼 인덱싱: {symbolIndexEnabled ? "ON" : "OFF"}</span>
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              title="닫기 (Esc)"
              className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Search + Category Tabs */}
        <div
          className="px-5 py-2.5 flex flex-col gap-2.5 shrink-0"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-2">
            <Search className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setOpen(false);
                }
              }}
              placeholder="단축키 또는 기능 검색 (예: 참조, F12, 도킹, Python, 분할)..."
              className="flex-1 bg-transparent text-xs outline-none"
              style={{ color: "var(--text-primary)" }}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="p-0.5 rounded-full hover:bg-black/15 cursor-pointer"
                style={{ color: "var(--text-muted)" }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {!query.trim() && (
            <div className="flex items-center gap-1.5 flex-wrap">
              {SHORTCUT_GUIDE_TABS.map((t) => {
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveTab(t.id)}
                    className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                      active ? "jjdr-pill-active font-semibold" : "jjdr-pill"
                    }`}
                    style={active ? undefined : { color: "var(--text-secondary)" }}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Items List */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-2">
          {filteredItems.length === 0 ? (
            <div
              className="py-12 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              일치하는 단축키나 기능이 없습니다.
            </div>
          ) : (
            filteredItems.map((item) => (
              <div
                key={item.id}
                className="px-4 py-3 rounded-2xl flex items-start justify-between gap-3"
                style={{
                  background: "var(--pill-bg)",
                  border: "1px solid var(--divider)",
                }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap mb-1">
                    <span
                      className="text-xs font-bold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {item.title}
                    </span>
                    <div className="flex items-center gap-1 flex-wrap">
                      {item.keys.map((k) => (
                        <kbd
                          key={k}
                          className="text-[10.5px] font-mono-code font-semibold px-2 py-0.5 rounded-md"
                          style={{
                            background: "var(--accent-soft)",
                            color: "var(--accent)",
                            border: "1px solid var(--accent-border)",
                          }}
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </div>
                  <p
                    className="text-[11.5px] leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {item.summary}
                  </p>
                </div>

                {item.actionId && (
                  <button
                    type="button"
                    onClick={() => runQuickAction(item.actionId!)}
                    className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0 cursor-pointer hover:opacity-90"
                    style={{ color: "var(--accent)" }}
                  >
                    <Play className="w-3 h-3" />
                    <span>{item.actionLabel ?? "실행"}</span>
                  </button>
                )}
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div
          className="px-5 py-2 flex items-center justify-between text-[11px] shrink-0"
          style={{
            background: "var(--modal-footer)",
            borderTop: "1px solid var(--divider)",
            color: "var(--text-faint)",
          }}
        >
          <span className="inline-flex items-center gap-1.5">
            <HelpCircle className="w-3.5 h-3.5" />
            지원 심볼 언어: C# · C/C++ · TypeScript/JS · Rust · Python
          </span>
          <span className="font-mono-code">Esc 닫기</span>
        </div>
      </div>
    </div>
  );
});
