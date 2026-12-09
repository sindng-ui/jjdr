import React from "react";
import { Clock, FileCode2, GitCommit } from "lucide-react";

interface QuickOpenEmptyStateProps {
  recentPaths: string[];
  dirtyPaths: string[];
  activeIdx: number;
  onHoverIdx: (idx: number) => void;
  onOpenPath: (relPath: string, isShift: boolean) => void;
}

export const QuickOpenEmptyState = React.memo(function QuickOpenEmptyState({
  recentPaths,
  dirtyPaths,
  activeIdx,
  onHoverIdx,
  onOpenPath,
}: QuickOpenEmptyStateProps) {
  if (recentPaths.length === 0 && dirtyPaths.length === 0) return null;

  let cursor = 0;

  return (
    <div className="space-y-2 pb-1">
      {dirtyPaths.length > 0 && (
        <div>
          <div
            className="px-3 py-1 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide"
            style={{ color: "var(--warn-fg)" }}
          >
            <GitCommit className="w-3 h-3" />
            <span>현재 워크트리 변경 파일 ({dirtyPaths.length})</span>
          </div>
          {dirtyPaths.map((relPath) => {
            const idx = cursor++;
            const isActive = idx === activeIdx;
            const fileName = relPath.split("/").pop() ?? relPath;
            const dirPath = relPath.includes("/")
              ? relPath.slice(0, relPath.lastIndexOf("/"))
              : "";
            return (
              <div
                key={`dirty:${relPath}`}
                data-file-idx={idx}
                onMouseEnter={() => onHoverIdx(idx)}
                onClick={(e) => onOpenPath(relPath, e.shiftKey)}
                className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl cursor-pointer transition-colors"
                style={
                  isActive
                    ? { background: "var(--accent-soft)", color: "var(--text-primary)" }
                    : { color: "var(--text-secondary)" }
                }
              >
                <div className="flex items-center gap-2 min-w-0">
                  <FileCode2 className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--warn-fg)" }} />
                  <span className="text-xs font-mono-code font-semibold shrink-0">{fileName}</span>
                  {dirPath && (
                    <span
                      className="text-[11px] font-mono-code truncate"
                      style={{ color: "var(--text-faint)" }}
                    >
                      {dirPath}
                    </span>
                  )}
                </div>
                <span
                  className="text-[10px] font-mono-code px-1.5 py-0.5 rounded-full shrink-0"
                  style={{ background: "var(--warn-soft)", color: "var(--warn-fg)" }}
                >
                  modified
                </span>
              </div>
            );
          })}
        </div>
      )}

      {recentPaths.length > 0 && (
        <div>
          <div
            className="px-3 py-1 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide"
            style={{ color: "var(--text-muted)" }}
          >
            <Clock className="w-3 h-3" />
            <span>최근 열어본 파일</span>
          </div>
          {recentPaths.map((relPath) => {
            const idx = cursor++;
            const isActive = idx === activeIdx;
            const fileName = relPath.split("/").pop() ?? relPath;
            const dirPath = relPath.includes("/")
              ? relPath.slice(0, relPath.lastIndexOf("/"))
              : "";
            return (
              <div
                key={`recent:${relPath}`}
                data-file-idx={idx}
                onMouseEnter={() => onHoverIdx(idx)}
                onClick={(e) => onOpenPath(relPath, e.shiftKey)}
                className="flex items-center gap-2 px-3 py-1.5 rounded-xl cursor-pointer transition-colors min-w-0"
                style={
                  isActive
                    ? { background: "var(--accent-soft)", color: "var(--text-primary)" }
                    : { color: "var(--text-secondary)" }
                }
              >
                <FileCode2 className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
                <span className="text-xs font-mono-code font-semibold shrink-0">{fileName}</span>
                {dirPath && (
                  <span
                    className="text-[11px] font-mono-code truncate"
                    style={{ color: "var(--text-faint)" }}
                  >
                    {dirPath}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
