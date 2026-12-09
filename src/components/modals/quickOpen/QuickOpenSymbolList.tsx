import React from "react";
import { Settings } from "lucide-react";
import type { SymbolKind } from "../../../types/domain";
import type {
  SymbolKindFilterGroup,
  WorkspaceSymbolMatch,
} from "../../../types/codeIntelligence";

interface QuickOpenSymbolListProps {
  symbolIndexEnabled: boolean;
  loading: boolean;
  queryText: string;
  kindFilter: SymbolKindFilterGroup;
  matches: WorkspaceSymbolMatch[];
  activeIdx: number;
  onChangeKindFilter: (next: SymbolKindFilterGroup) => void;
  onHoverIdx: (idx: number) => void;
  onSelectSymbol: (item: WorkspaceSymbolMatch) => void;
  onOpenSymbolSettings: () => void;
}

const KIND_TABS: ReadonlyArray<{ id: SymbolKindFilterGroup; label: string }> = [
  { id: "all", label: "전체" },
  { id: "type", label: "타입" },
  { id: "fn", label: "함수/메서드" },
  { id: "member", label: "필드/멤버" },
];

const KIND_COLOR: Partial<Record<SymbolKind, string>> = {
  class: "#38bdf8",
  struct: "#38bdf8",
  interface: "#34d399",
  record: "#38bdf8",
  enum: "#fbbf24",
  trait: "#34d399",
  namespace: "#a78bfa",
  module: "#a78bfa",
  method: "#c084fc",
  function: "#93c5fd",
  constructor: "#c084fc",
  property: "#7dd3fc",
  field: "#7dd3fc",
  enum_member: "#fbbf24",
  macro: "#f472b6",
};

export const QuickOpenSymbolList = React.memo(function QuickOpenSymbolList({
  symbolIndexEnabled,
  loading,
  queryText,
  kindFilter,
  matches,
  activeIdx,
  onChangeKindFilter,
  onHoverIdx,
  onSelectSymbol,
  onOpenSymbolSettings,
}: QuickOpenSymbolListProps) {
  if (!symbolIndexEnabled) {
    return (
      <div className="py-10 px-6 text-center flex flex-col items-center gap-3">
        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
          워크스페이스 심볼 검색(Ctrl+T / #)을 사용하려면 심볼 인덱싱을 켜주세요.
        </p>
        <button
          type="button"
          onClick={onOpenSymbolSettings}
          className="jjdr-primary-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
        >
          <Settings className="w-3.5 h-3.5" />
          <span>Settings → General에서 심볼 인덱싱 켜기</span>
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <div
        className="px-3 py-1.5 flex items-center gap-1.5"
        style={{ borderBottom: "1px solid var(--divider)" }}
      >
        {KIND_TABS.map((tab) => {
          const active = kindFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChangeKindFilter(tab.id)}
              className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-medium cursor-pointer ${
                active ? "jjdr-pill-active font-semibold" : "jjdr-pill"
              }`}
              style={active ? undefined : { color: "var(--text-muted)" }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {loading && matches.length === 0 ? (
        <div className="py-10 text-center text-xs" style={{ color: "var(--text-muted)" }}>
          심볼 검색 중...
        </div>
      ) : matches.length === 0 ? (
        <div className="py-10 text-center text-xs" style={{ color: "var(--text-muted)" }}>
          {queryText
            ? "일치하는 심볼이 없습니다. (예: #ClassName, #Scope::Method, #WSM)"
            : "심볼 이름을 입력하세요 (예: #Player, #Inventory::AddItem)..."}
        </div>
      ) : (
        matches.map((sym, idx) => {
          const isActive = idx === activeIdx;
          const color = KIND_COLOR[sym.kind] ?? "#93c5fd";
          return (
            <div
              key={`${sym.relative_path}:${sym.line}:${sym.name}:${idx}`}
              data-file-idx={idx}
              onMouseEnter={() => onHoverIdx(idx)}
              onClick={() => onSelectSymbol(sym)}
              className="px-3 py-2 rounded-xl cursor-pointer transition-colors flex flex-col gap-0.5"
              style={
                isActive
                  ? { background: "var(--accent-soft)", color: "var(--text-primary)" }
                  : { color: "var(--text-secondary)" }
              }
            >
              <div className="flex items-center justify-between gap-2 min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="text-[10px] font-mono-code font-bold px-1.5 py-0.5 rounded shrink-0"
                    style={{ background: "var(--pill-bg)", color }}
                  >
                    {sym.kind}
                  </span>
                  <span className="text-xs font-mono-code font-semibold truncate">
                    {sym.scope ? (
                      <>
                        <span style={{ color: "var(--text-muted)" }}>{sym.scope}.</span>
                        {sym.name}
                      </>
                    ) : (
                      sym.name
                    )}
                  </span>
                </div>
                <span
                  className="text-[10.5px] font-mono-code truncate shrink-0 max-w-[45%]"
                  style={{ color: "var(--text-faint)" }}
                >
                  {sym.relative_path}:{sym.line}
                </span>
              </div>
              {sym.preview && (
                <div
                  className="text-[11px] font-mono-code truncate pl-1"
                  style={{ color: "var(--text-muted)" }}
                >
                  {sym.preview}
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
});
