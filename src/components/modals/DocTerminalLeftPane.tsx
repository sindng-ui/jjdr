import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Clock,
  FileCode2,
  FileText,
  FolderGit2,
  GitBranch,
  LogOut,
  Search,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { listDirtyWorktreeFiles } from "../../services/tauriSymbolSearchBridge";
import { normalizePath } from "../../workers/dashboardLogic";
import { isMarkdownFile } from "../../utils/fileTypes";
import { readRecentFiles, recordRecentFile } from "../../utils/quickOpenMode";
import { joinFsPath } from "../../utils/workspaceSearch";
import {
  resolveSmartActiveWorktreeScope,
  toggleDocTerminalSplitMode,
  type ActiveWorktreeScope,
} from "../../utils/docSplitWorkspace";
import { MarkdownViewerModal } from "./MarkdownViewerModal";
import { CodeViewerModal } from "./CodeViewerModal";

/**
 * Lazy-loaded left pane for Alt+W Document | Terminal split workspace mode.
 * Renders the active Markdown or Code viewer inline, or a quick Dirty/MRU file
 * picker when no document is currently open.
 */
export const DocTerminalLeftPane = React.memo(function DocTerminalLeftPane() {
  const markdownViewerTarget = useUiStore((s) => s.markdownViewerTarget);
  const codeViewerTarget = useUiStore((s) => s.codeViewerTarget);
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const selectedCardKey = useUiStore((s) => s.selectedCardKey);
  const openQuickOpen = useUiStore((s) => s.openQuickOpen);
  const setMarkdownViewerTarget = useUiStore((s) => s.setMarkdownViewerTarget);
  const setCodeViewerTarget = useUiStore((s) => s.setCodeViewerTarget);
  const projectsCount = useAppStore((s) => s.projects.length);

  const [dirtyPaths, setDirtyPaths] = useState<string[]>([]);
  const [recentPaths, setRecentPaths] = useState<string[]>([]);

  const hasOpenDoc = Boolean(markdownViewerTarget || codeViewerTarget);

  const scope = useMemo<ActiveWorktreeScope | null>(
    () => resolveSmartActiveWorktreeScope(),
    // Re-evaluate when attached terminal, selected card, or project list changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [attachedAddress, selectedCardKey, projectsCount]
  );

  const scopeProjectId = scope?.projectId ?? "";
  const scopeWorktreePath = scope?.worktreePath ?? "";

  useEffect(() => {
    if (hasOpenDoc || !scopeProjectId || !scopeWorktreePath) {
      setDirtyPaths([]);
      setRecentPaths([]);
      return;
    }
    let cancelled = false;
    const normWt = normalizePath(scopeWorktreePath);
    const mru = readRecentFiles()
      .filter(
        (r) =>
          r.projectId === scopeProjectId && normalizePath(r.rootPath) === normWt
      )
      .map((r) => r.relativePath)
      .slice(0, 10);
    setRecentPaths(mru);

    void listDirtyWorktreeFiles(scopeWorktreePath)
      .then((list) => {
        if (!cancelled) setDirtyPaths(list.slice(0, 10));
      })
      .catch(() => {
        if (!cancelled) setDirtyPaths([]);
      });
    return () => {
      cancelled = true;
    };
  }, [hasOpenDoc, scopeProjectId, scopeWorktreePath]);

  const handleOpenRelativeFile = useCallback(
    (relPath: string) => {
      if (!scope) return;
      const absPath = joinFsPath(scope.worktreePath, relPath);
      recordRecentFile({
        projectId: scope.projectId,
        rootPath: scope.worktreePath,
        relativePath: relPath,
      });
      const base = {
        absolutePath: absPath,
        relativePath: relPath,
        projectName: `${scope.projectName} / ${scope.branch}`,
        rootPath: scope.worktreePath,
      };
      if (isMarkdownFile(relPath)) {
        setMarkdownViewerTarget(base);
      } else {
        setCodeViewerTarget({
          ...base,
          projectId: scope.projectId,
          repoPath: scope.repoPath,
        });
      }
    },
    [scope, setMarkdownViewerTarget, setCodeViewerTarget]
  );

  if (markdownViewerTarget) {
    return <MarkdownViewerModal inlineMode />;
  }
  if (codeViewerTarget) {
    return <CodeViewerModal inlineMode />;
  }

  return (
    <div
      className="jjdr-modal relative w-full h-full rounded-[18px] overflow-hidden flex flex-col"
      style={{
        background: "var(--modal-bg)",
        border: "1px solid var(--modal-border)",
      }}
    >
      {/* Header */}
      <div
        className="px-4 py-3 flex items-center justify-between gap-2 shrink-0"
        style={{ borderBottom: "1px solid var(--divider)" }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <FileText className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
          <span
            className="text-sm font-bold truncate"
            style={{ color: "var(--text-primary)" }}
          >
            문서 뷰어
          </span>
          {scope && (
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono-code truncate"
              style={{
                background: "var(--pill-bg)",
                border: "1px solid var(--pill-border)",
                color: "var(--text-secondary)",
              }}
              title={scope.worktreePath}
            >
              <FolderGit2 className="w-3 h-3 shrink-0" style={{ color: "var(--accent)" }} />
              <span className="truncate">
                {scope.projectName} / {scope.branch}
              </span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => openQuickOpen("files")}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
            style={{ color: "var(--accent)" }}
            title="파일 검색하여 열기 (Ctrl+P)"
          >
            <Search className="w-3 h-3" />
            <span>파일 열기</span>
            <kbd className="font-mono-code text-[10px] opacity-75">Ctrl+P</kbd>
          </button>
          <button
            type="button"
            onClick={() => toggleDocTerminalSplitMode()}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
            title="좌문서|우터미널 모드 나가기 (Alt+W)"
          >
            <LogOut className="w-3 h-3" />
            <span>Alt+W</span>
          </button>
        </div>
      </div>

      {/* Empty Workspace Quick Picker */}
      <div className="flex-1 min-h-0 overflow-y-auto px-6 py-6 flex flex-col gap-5">
        <div
          className="rounded-2xl p-5 flex flex-col items-center text-center gap-3"
          style={{
            background: "var(--card-bg)",
            border: "1px solid var(--card-border)",
          }}
        >
          <div className="text-sm font-bold" style={{ color: "var(--text-primary)" }}>
            좌문서 | 우터미널 워크스페이스
          </div>
          <p className="text-xs leading-relaxed max-w-md" style={{ color: "var(--text-muted)" }}>
            <kbd className="font-mono-code font-semibold" style={{ color: "var(--text-primary)" }}>
              Ctrl+P
            </kbd>
            를 눌러 코드나 마크다운 문서를 열면 왼쪽에 바로 표시됩니다. 우측 AI 터미널과 나란히 보면서 작업하세요.
          </p>
          <button
            type="button"
            onClick={() => openQuickOpen("files")}
            className="jjdr-primary-btn inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" />
            <span>Ctrl+P로 파일 검색하여 열기</span>
          </button>
        </div>

        {dirtyPaths.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div
              className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider px-1"
              style={{ color: "var(--text-muted)" }}
            >
              <GitBranch className="w-3.5 h-3.5" style={{ color: "var(--warn-fg)" }} />
              <span>변경된 파일 (Git Dirty)</span>
            </div>
            <div className="flex flex-col gap-1">
              {dirtyPaths.map((rel) => {
                const isMd = isMarkdownFile(rel);
                return (
                  <button
                    key={`dirty-${rel}`}
                    type="button"
                    onClick={() => handleOpenRelativeFile(rel)}
                    className="jjdr-pill w-full text-left px-3 py-2 rounded-xl flex items-center gap-2 text-xs font-mono-code cursor-pointer truncate"
                    title={rel}
                  >
                    {isMd ? (
                      <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                    ) : (
                      <FileCode2 className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--warn-fg)" }} />
                    )}
                    <span className="truncate">{rel}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {recentPaths.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div
              className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider px-1"
              style={{ color: "var(--text-muted)" }}
            >
              <Clock className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
              <span>최근 열어본 파일</span>
            </div>
            <div className="flex flex-col gap-1">
              {recentPaths.map((rel) => {
                const isMd = isMarkdownFile(rel);
                return (
                  <button
                    key={`recent-${rel}`}
                    type="button"
                    onClick={() => handleOpenRelativeFile(rel)}
                    className="jjdr-pill w-full text-left px-3 py-2 rounded-xl flex items-center gap-2 text-xs font-mono-code cursor-pointer truncate"
                    title={rel}
                  >
                    {isMd ? (
                      <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                    ) : (
                      <FileCode2 className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
                    )}
                    <span className="truncate">{rel}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
