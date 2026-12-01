import React from "react";
import { ListTree, X } from "lucide-react";
import type { MarkdownHeading } from "../../../utils/markdownRenderer";

interface MarkdownTocPanelProps {
  headings: MarkdownHeading[];
  activeId?: string | null;
  onJumpHeading: (id: string) => void;
  onClose: () => void;
}

export const MarkdownTocPanel = React.memo(function MarkdownTocPanel({
  headings,
  activeId,
  onJumpHeading,
  onClose,
}: MarkdownTocPanelProps) {
  return (
    <aside
      className="w-60 shrink-0 h-full overflow-y-auto flex flex-col"
      style={{
        background: "var(--modal-footer)",
        borderRight: "1px solid var(--divider)",
      }}
    >
      <div
        className="px-3.5 py-2.5 flex items-center justify-between gap-2 shrink-0"
        style={{ borderBottom: "1px solid var(--divider)" }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <ListTree
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: "var(--accent)" }}
          />
          <span
            className="text-[11px] font-bold uppercase tracking-wider truncate"
            style={{ color: "var(--text-secondary)" }}
          >
            Contents ({headings.length})
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="목차 닫기"
          className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
          style={{ color: "var(--text-muted)" }}
        >
          <X className="w-3 h-3" />
        </button>
      </div>

      <nav className="p-2 space-y-0.5 flex-1 min-h-0 overflow-y-auto">
        {headings.map((h) => {
          const indentPx = Math.max(0, Math.min(h.level - 1, 4)) * 12;
          const isActive = activeId === h.id;
          return (
            <button
              key={h.id}
              type="button"
              onClick={() => onJumpHeading(h.id)}
              title={h.text}
              style={{
                paddingLeft: `${10 + indentPx}px`,
                background: isActive ? "var(--accent-soft)" : "transparent",
                color: isActive
                  ? "var(--accent)"
                  : h.level <= 2
                  ? "var(--text-primary)"
                  : "var(--text-secondary)",
                fontWeight: h.level === 1 ? 700 : h.level === 2 ? 600 : 400,
              }}
              className="w-full text-left pr-2.5 py-1.5 rounded-lg text-[11.5px] leading-snug truncate hover:bg-black/10 transition-colors cursor-pointer"
            >
              {h.text}
            </button>
          );
        })}
      </nav>
    </aside>
  );
});
