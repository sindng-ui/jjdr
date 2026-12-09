import React, { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ListTree, Search, X } from "lucide-react";
import type { OutlineSymbol, SymbolKind } from "../../../types/domain";

interface CodeOutlineSidebarProps {
  symbols: OutlineSymbol[];
  loading: boolean;
  activeLine: number;
  onJumpLine: (line: number) => void;
  onClose: () => void;
}

const KIND_COLOR: Partial<Record<SymbolKind, string>> = {
  class: "#38bdf8",
  struct: "#38bdf8",
  interface: "#34d399",
  enum: "#fbbf24",
  trait: "#34d399",
  method: "#c084fc",
  function: "#93c5fd",
  constructor: "#c084fc",
  property: "#7dd3fc",
  field: "#7dd3fc",
};

export const CodeOutlineSidebar = React.memo(function CodeOutlineSidebar({
  symbols,
  loading,
  activeLine,
  onJumpLine,
  onClose,
}: CodeOutlineSidebarProps) {
  const [filter, setFilter] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return symbols;
    return symbols.filter((s) => s.name.toLowerCase().includes(q));
  }, [symbols, filter]);

  const useVirt = filtered.length > 100;
  const virtualizer = useVirtualizer({
    count: useVirt ? filtered.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 26,
    overscan: 12,
  });

  return (
    <aside
      className="w-[235px] shrink-0 flex flex-col min-h-0 overflow-hidden"
      style={{
        background: "var(--modal-footer)",
        borderLeft: "1px solid var(--divider)",
      }}
    >
      <div
        className="px-3 py-2 flex items-center justify-between gap-1.5 shrink-0"
        style={{ borderBottom: "1px solid var(--divider)" }}
      >
        <div className="flex items-center gap-1.5 text-[11px] font-semibold">
          <ListTree className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
          <span style={{ color: "var(--text-primary)" }}>Outline</span>
          <span className="font-mono-code text-[10px]" style={{ color: "var(--text-faint)" }}>
            ({symbols.length})
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="사이드바 닫기"
          className="p-0.5 rounded hover:bg-black/15 cursor-pointer"
          style={{ color: "var(--text-muted)" }}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div
        className="px-2.5 py-1.5 flex items-center gap-1.5 shrink-0"
        style={{ borderBottom: "1px solid var(--divider)" }}
      >
        <Search className="w-3 h-3 shrink-0" style={{ color: "var(--text-faint)" }} />
        <input
          type="text"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="심볼 필터..."
          className="flex-1 bg-transparent outline-none text-[11px] font-mono-code"
          style={{ color: "var(--text-primary)" }}
        />
      </div>

      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto py-1">
        {loading ? (
          <div className="py-8 text-center text-[11px]" style={{ color: "var(--text-muted)" }}>
            분석 중...
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-8 text-center text-[11px]" style={{ color: "var(--text-muted)" }}>
            심볼 없음
          </div>
        ) : useVirt ? (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((vRow) => {
              const sym = filtered[vRow.index];
              const end = sym.end_line ?? sym.line;
              const isCurrent = activeLine >= sym.line && activeLine <= end;
              const color = KIND_COLOR[sym.kind] ?? "#93c5fd";
              return (
                <button
                  key={`${sym.name}:${sym.line}:${vRow.index}`}
                  type="button"
                  onClick={() => onJumpLine(sym.line)}
                  className="w-full px-2.5 py-1 text-left flex items-center justify-between gap-1.5 text-[11px] font-mono-code cursor-pointer hover:bg-white/[0.05]"
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    height: `${vRow.size}px`,
                    transform: `translateY(${vRow.start}px)`,
                    background: isCurrent ? "var(--accent-soft)" : "transparent",
                    color: isCurrent ? "var(--text-primary)" : "var(--text-secondary)",
                  }}
                >
                  <span className="truncate flex items-center gap-1.5 min-w-0">
                    <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: color }} />
                    <span className="truncate">{sym.name}</span>
                  </span>
                  <span className="text-[10px] shrink-0 tabular-nums" style={{ color: "var(--text-faint)" }}>
                    :{sym.line}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          filtered.map((sym, idx) => {
            const end = sym.end_line ?? sym.line;
            const isCurrent = activeLine >= sym.line && activeLine <= end;
            const color = KIND_COLOR[sym.kind] ?? "#93c5fd";
            return (
              <button
                key={`${sym.name}:${sym.line}:${idx}`}
                type="button"
                onClick={() => onJumpLine(sym.line)}
                className="w-full px-2.5 py-1 text-left flex items-center justify-between gap-1.5 text-[11px] font-mono-code cursor-pointer hover:bg-white/[0.05]"
                style={{
                  background: isCurrent ? "var(--accent-soft)" : "transparent",
                  color: isCurrent ? "var(--text-primary)" : "var(--text-secondary)",
                }}
              >
                <span className="truncate flex items-center gap-1.5 min-w-0">
                  <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: color }} />
                  <span className="truncate">{sym.name}</span>
                </span>
                <span className="text-[10px] shrink-0 tabular-nums" style={{ color: "var(--text-faint)" }}>
                  :{sym.line}
                </span>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
});
