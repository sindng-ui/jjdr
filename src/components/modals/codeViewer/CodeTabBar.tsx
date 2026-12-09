import React from "react";
import { ArrowLeftRight, FileCode2, X } from "lucide-react";
import type { CodeViewerTab } from "../../../hooks/useCodeViewerTabs";

interface CodeTabBarProps {
  tabs: CodeViewerTab[];
  activeTabId: string;
  isCppFile: boolean;
  onSelectTab: (tab: CodeViewerTab) => void;
  onCloseTab: (tabId: string) => void;
  onToggleCompanion: () => void;
}

export const CodeTabBar = React.memo(function CodeTabBar({
  tabs,
  activeTabId,
  isCppFile,
  onSelectTab,
  onCloseTab,
  onToggleCompanion,
}: CodeTabBarProps) {
  if (tabs.length <= 1 && !isCppFile) return null;

  return (
    <div
      className="px-3 py-1 flex items-center justify-between gap-2 shrink-0 overflow-hidden"
      style={{
        background: "var(--modal-footer)",
        borderBottom: "1px solid var(--divider)",
      }}
    >
      <div className="flex items-center gap-1 overflow-x-auto min-w-0 flex-1">
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const baseName = tab.target.relativePath.split("/").pop() ?? tab.target.relativePath;
          return (
            <div
              key={tab.id}
              onClick={() => onSelectTab(tab)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  onCloseTab(tab.id);
                }
              }}
              title={tab.target.relativePath}
              className={`group inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-mono-code cursor-pointer shrink-0 max-w-[200px] transition-colors ${
                active ? "jjdr-pill-active font-semibold" : "hover:bg-white/[0.06]"
              }`}
              style={active ? undefined : { color: "var(--text-muted)" }}
            >
              <FileCode2 className="w-3 h-3 shrink-0" />
              <span className="truncate">{baseName}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }}
                title="탭 닫기 (Ctrl+W)"
                className="p-0.5 rounded hover:bg-black/20 opacity-60 group-hover:opacity-100 cursor-pointer"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </div>
          );
        })}
      </div>

      {isCppFile && (
        <button
          type="button"
          onClick={onToggleCompanion}
          title="헤더(.h) ↔ 소스(.cpp) 전환 (Alt+O)"
          className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-mono-code shrink-0 cursor-pointer"
          style={{ color: "var(--accent)" }}
        >
          <ArrowLeftRight className="w-3 h-3" />
          <span>.h↔.cpp (Alt+O)</span>
        </button>
      )}
    </div>
  );
});
