import React, { useMemo } from "react";
import { Code2, ExternalLink } from "lucide-react";
import type { WorkspaceTextMatch } from "../../../types/domain";
import {
  splitHighlightSegments,
  type WorkspaceSearchHighlightOptions,
} from "../../../utils/workspaceSearch";

interface WorkspaceSearchRowProps {
  match: WorkspaceTextMatch;
  index: number;
  isActive: boolean;
  size: number;
  start: number;
  query: string;
  searchOpts: WorkspaceSearchHighlightOptions;
  onHover: (idx: number) => void;
  onOpen: (match: WorkspaceTextMatch, isShift: boolean) => void;
  onOpenVsCode: (match: WorkspaceTextMatch) => void;
}

export const WorkspaceSearchRow = React.memo(function WorkspaceSearchRow({
  match,
  index,
  isActive,
  size,
  start,
  query,
  searchOpts,
  onHover,
  onOpen,
  onOpenVsCode,
}: WorkspaceSearchRowProps) {
  const segments = useMemo(
    () => splitHighlightSegments(match.line_text, query, searchOpts),
    [match.line_text, query, searchOpts]
  );

  return (
    <div
      data-ws-idx={index}
      onMouseEnter={() => onHover(index)}
      onClick={(e) => onOpen(match, e.shiftKey)}
      className="px-4 py-2 flex items-center justify-between gap-3 cursor-pointer"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: `${size}px`,
        transform: `translateY(${start}px)`,
        background: isActive ? "var(--accent-soft)" : "transparent",
        borderBottom: "1px solid rgba(255, 255, 255, 0.05)",
      }}
    >
      <div className="min-w-0 flex-1 flex flex-col gap-0.5">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="text-xs font-mono-code font-semibold truncate"
            style={{ color: "var(--accent)" }}
          >
            {match.relative_path}
          </span>
          <span
            className="text-[11px] font-mono-code tabular-nums shrink-0"
            style={{ color: "var(--text-muted)" }}
          >
            :{match.line}
          </span>
        </div>
        <div
          className="text-[11.5px] font-mono-code truncate"
          style={{ color: "var(--text-primary)" }}
        >
          {segments.map((seg, i) =>
            seg.matched ? (
              <mark
                key={i}
                className="px-0.5 rounded-sm font-semibold"
                style={{
                  background: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                {seg.text}
              </mark>
            ) : (
              <React.Fragment key={i}>{seg.text}</React.Fragment>
            )
          )}
        </div>
      </div>
      <div
        className="flex items-center gap-1 shrink-0"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => onOpenVsCode(match)}
          title={`VS Code에서 열기 (${match.line}번 줄)`}
          className="jjdr-pill p-1.5 rounded-full cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          <Code2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onOpen(match, true)}
          title="기본 앱으로 열기 (Shift+Enter)"
          className="jjdr-pill p-1.5 rounded-full cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          <ExternalLink className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
});
