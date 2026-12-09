import React, { useMemo } from "react";
import { ChevronRight } from "lucide-react";
import type { OutlineSymbol } from "../../../types/domain";

interface CodeBreadcrumbsProps {
  relativePath: string;
  outlineSymbols: OutlineSymbol[];
  activeLine: number;
  onJumpLine: (line: number) => void;
}

export const CodeBreadcrumbs = React.memo(function CodeBreadcrumbs({
  relativePath,
  outlineSymbols,
  activeLine,
  onJumpLine,
}: CodeBreadcrumbsProps) {
  const activeChain = useMemo(() => {
    if (outlineSymbols.length === 0) return [];
    // Find symbols whose [line .. end_line] encloses `activeLine`
    const enclosing = outlineSymbols.filter((s) => {
      const end = s.end_line ?? s.line;
      return s.line <= activeLine && activeLine <= end;
    });
    if (enclosing.length > 0) {
      return enclosing.sort((a, b) => a.line - b.line).slice(-3);
    }
    // Fallback: closest preceding symbol
    let nearest: OutlineSymbol | null = null;
    for (const s of outlineSymbols) {
      if (s.line <= activeLine) nearest = s;
      else break;
    }
    return nearest ? [nearest] : [];
  }, [outlineSymbols, activeLine]);

  if (activeChain.length === 0) return null;

  return (
    <div
      className="px-5 py-1 flex items-center gap-1 text-[11px] font-mono-code shrink-0 overflow-x-auto"
      style={{
        background: "var(--input-bg)",
        borderBottom: "1px solid var(--divider)",
        color: "var(--text-muted)",
      }}
    >
      <span className="truncate max-w-[240px]" style={{ color: "var(--text-faint)" }}>
        {relativePath.split("/").pop()}
      </span>
      {activeChain.map((sym, idx) => (
        <React.Fragment key={`${sym.name}:${sym.line}:${idx}`}>
          <ChevronRight className="w-3 h-3 shrink-0 opacity-60" />
          <button
            type="button"
            onClick={() => onJumpLine(sym.line)}
            className="hover:underline cursor-pointer truncate max-w-[200px]"
            style={{
              color: idx === activeChain.length - 1 ? "var(--accent)" : "var(--text-secondary)",
            }}
          >
            {sym.name}
          </button>
        </React.Fragment>
      ))}
    </div>
  );
});
