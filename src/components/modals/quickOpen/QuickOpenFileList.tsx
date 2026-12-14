import React, { useCallback } from "react";
import { Code2, ExternalLink, FileCode2, FileJson, FileText } from "lucide-react";
import type { FileMatchItem } from "../../../services/tauriBridge";
import { isMarkdownFile } from "../../../utils/fileTypes";

function splitPathParts(relPath: string): { fileName: string; dirPath: string } {
  const idx = relPath.lastIndexOf("/");
  if (idx === -1) return { fileName: relPath, dirPath: "" };
  return {
    fileName: relPath.slice(idx + 1),
    dirPath: relPath.slice(0, idx),
  };
}

function renderFileIcon(relPath: string) {
  const lower = relPath.toLowerCase();
  if (isMarkdownFile(lower)) {
    return (
      <FileText className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
    );
  }
  if (
    lower.endsWith(".json") ||
    lower.endsWith(".toml") ||
    lower.endsWith(".yaml") ||
    lower.endsWith(".yml")
  ) {
    return (
      <FileJson className="w-4 h-4 shrink-0" style={{ color: "var(--warn-fg)" }} />
    );
  }
  return (
    <FileCode2 className="w-4 h-4 shrink-0" style={{ color: "var(--text-muted)" }} />
  );
}

interface QuickOpenFileRowProps {
  path: string;
  idx: number;
  isActive: boolean;
  onHoverIdx: (idx: number) => void;
  onOpenFile: (relPath: string, isShift: boolean) => void;
  onOpenVsCode: (relPath: string) => void;
}

const QuickOpenFileRow = React.memo(function QuickOpenFileRow({
  path,
  idx,
  isActive,
  onHoverIdx,
  onOpenFile,
  onOpenVsCode,
}: QuickOpenFileRowProps) {
  const isMd = isMarkdownFile(path);
  const { fileName, dirPath } = splitPathParts(path);
  const handleHover = useCallback(() => onHoverIdx(idx), [onHoverIdx, idx]);
  const handleClick = useCallback(
    (e: React.MouseEvent) => onOpenFile(path, e.shiftKey),
    [onOpenFile, path]
  );

  return (
    <div
      data-file-idx={idx}
      onMouseEnter={handleHover}
      onClick={handleClick}
      className="group flex items-center justify-between gap-3 px-3 py-2 rounded-xl cursor-pointer transition-colors"
      style={
        isActive
          ? {
              background: "var(--accent-soft)",
              color: "var(--text-primary)",
            }
          : { color: "var(--text-secondary)" }
      }
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        {renderFileIcon(path)}
        <span
          className="text-xs font-mono-code font-semibold shrink-0"
          style={{ color: "var(--text-primary)" }}
        >
          {fileName}
        </span>
        {dirPath && (
          <span
            className="text-[11px] font-mono-code truncate"
            style={{ color: "var(--text-faint)" }}
          >
            {dirPath}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {isMd && (
          <span
            className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
            style={{
              background: "var(--accent-soft)",
              color: "var(--accent)",
            }}
          >
            MD 뷰어
          </span>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenFile(path, true);
          }}
          title="기본 앱으로 열기 (Shift+Enter)"
          className="opacity-0 group-hover:opacity-100 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] hover:bg-black/15 transition-opacity cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          <ExternalLink className="w-3 h-3" />
          <span>기본 앱</span>
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenVsCode(path);
          }}
          title="VS Code에서 열기"
          className="opacity-0 group-hover:opacity-100 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] hover:bg-black/15 transition-opacity cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          <Code2 className="w-3 h-3" />
          <span>VS Code</span>
        </button>
      </div>
    </div>
  );
});

interface QuickOpenFileListProps {
  matches: FileMatchItem[];
  activeIdx: number;
  onHoverIdx: (idx: number) => void;
  onOpenFile: (relPath: string, isShift: boolean) => void;
  onOpenVsCode: (relPath: string) => void;
}

export const QuickOpenFileList = React.memo(function QuickOpenFileList({
  matches,
  activeIdx,
  onHoverIdx,
  onOpenFile,
  onOpenVsCode,
}: QuickOpenFileListProps) {
  return (
    <>
      {matches.map((item, idx) => (
        <QuickOpenFileRow
          key={item.path}
          path={item.path}
          idx={idx}
          isActive={idx === activeIdx}
          onHoverIdx={onHoverIdx}
          onOpenFile={onOpenFile}
          onOpenVsCode={onOpenVsCode}
        />
      ))}
    </>
  );
});
