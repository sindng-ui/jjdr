import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import { getDirtyWorktreeFilesCached } from "../../utils/dirtyFilesCache";
import { normalizePath } from "../../workers/dashboardLogic";
import { isMarkdownFile } from "../../utils/fileTypes";
import { hasBlockingModalOpen } from "../../utils/modalGuard";
import { readRecentFiles, recordRecentFile } from "../../utils/quickOpenMode";
import { joinFsPath } from "../../utils/workspaceSearch";
import {
  closeDocTerminalSplitMode,
  resolveSmartActiveWorktreeScope,
  returnToFlowFromBrowseFiles,
  type ActiveWorktreeScope,
} from "../../utils/docSplitWorkspace";
import { openFlowWorkspace } from "../../utils/flowWorkspace";

const MarkdownViewerModal = lazy(() =>
  import("./MarkdownViewerModal").then((m) => ({
    default: m.MarkdownViewerModal,
  }))
);

const CodeViewerModal = lazy(() =>
  import("./CodeViewerModal").then((m) => ({
    default: m.CodeViewerModal,
  }))
);

const FlowLeftPaneShell = lazy(() =>
  import("../flow/FlowLeftPaneShell").then((m) => ({
    default: m.FlowLeftPaneShell,
  }))
);

interface DocPickerRowProps {
  idx: number;
  rel: string;
  isActive: boolean;
  codeIconColor: string;
  onHover: (idx: number) => void;
  onOpen: (rel: string) => void;
}

const DocPickerRow = React.memo(function DocPickerRow({
  idx,
  rel,
  isActive,
  codeIconColor,
  onHover,
  onOpen,
}: DocPickerRowProps) {
  const isMd = isMarkdownFile(rel);
  const handleMouseEnter = useCallback(() => onHover(idx), [onHover, idx]);
  const handleClick = useCallback(() => onOpen(rel), [onOpen, rel]);

  return (
    <button
      type="button"
      data-doc-picker-idx={idx}
      onMouseEnter={handleMouseEnter}
      onClick={handleClick}
      className={`jjdr-pill ${isActive ? "jjdr-pill-active" : ""} w-full text-left px-3 py-2 rounded-xl flex items-center gap-2 text-xs font-mono-code cursor-pointer truncate`}
      title={rel}
    >
      {isMd ? (
        <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent)" }} />
      ) : (
        <FileCode2 className="w-3.5 h-3.5 shrink-0" style={{ color: codeIconColor }} />
      )}
      <span className="truncate">{rel}</span>
    </button>
  );
});

const DocWorkspaceHomePicker = React.memo(function DocWorkspaceHomePicker({
  isActive,
}: {
  isActive: boolean;
}) {
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const selectedCardKey = useUiStore((s) => s.selectedCardKey);
  const openQuickOpen = useUiStore((s) => s.openQuickOpen);
  const quickFileOpen = useUiStore((s) => s.quickFileOpen);
  const workspaceSearchOpen = useUiStore((s) => s.workspaceSearchOpen);
  const setMarkdownViewerTarget = useUiStore((s) => s.setMarkdownViewerTarget);
  const setCodeViewerTarget = useUiStore((s) => s.setCodeViewerTarget);
  const projectsCount = useAppStore((s) => s.projects.length);

  const [dirtyPaths, setDirtyPaths] = useState<string[]>([]);
  const [recentPaths, setRecentPaths] = useState<string[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const pickerContainerRef = useRef<HTMLDivElement>(null);
  const navByKeyboardRef = useRef(false);

  const selectableItems = useMemo(
    () => [
      ...dirtyPaths.map((rel) => ({ section: "dirty" as const, rel })),
      ...recentPaths.map((rel) => ({ section: "recent" as const, rel })),
    ],
    [dirtyPaths, recentPaths]
  );

  const scope = useMemo<ActiveWorktreeScope | null>(
    () => resolveSmartActiveWorktreeScope(),
    // Re-evaluate when attached terminal, selected card, or project list changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [attachedAddress, selectedCardKey, projectsCount]
  );

  const scopeProjectId = scope?.projectId ?? "";
  const scopeWorktreePath = scope?.worktreePath ?? "";

  useEffect(() => {
    if (!scopeProjectId || !scopeWorktreePath) {
      setDirtyPaths((prev) => (prev.length === 0 ? prev : []));
      setRecentPaths((prev) => (prev.length === 0 ? prev : []));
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

    void getDirtyWorktreeFilesCached(scopeWorktreePath)
      .then((list) => {
        if (!cancelled) setDirtyPaths(list.slice(0, 10));
      })
      .catch(() => {
        if (!cancelled) {
          setDirtyPaths((prev) => (prev.length === 0 ? prev : []));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [scopeProjectId, scopeWorktreePath, isActive]);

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

  const handleOpenQuickFiles = useCallback(() => {
    openQuickOpen("files");
  }, [openQuickOpen]);

  const handleExitSplit = useCallback(() => {
    closeDocTerminalSplitMode();
  }, []);

  const handleHoverRow = useCallback((idx: number) => {
    setActiveIdx((prev) => (prev === idx ? prev : idx));
  }, []);

  // Reset active selection when changing scope
  useEffect(() => {
    setActiveIdx(0);
  }, [scopeWorktreePath]);

  // Clamp activeIdx when list length shrinks
  useEffect(() => {
    setActiveIdx((prev) =>
      selectableItems.length === 0
        ? 0
        : Math.min(prev, selectableItems.length - 1)
    );
  }, [selectableItems.length]);

  // Move focus to workspace home container on entry, Esc return, or search modal dismissal
  useEffect(() => {
    if (!isActive || quickFileOpen || workspaceSearchOpen) return;
    if (!hasBlockingModalOpen(useUiStore.getState())) {
      pickerContainerRef.current?.focus({ preventScroll: true });
    }
  }, [isActive, quickFileOpen, workspaceSearchOpen]);

  const activeIdxRef = useRef(activeIdx);
  activeIdxRef.current = activeIdx;
  const selectableItemsRef = useRef(selectableItems);
  selectableItemsRef.current = selectableItems;
  const handleOpenRelativeFileRef = useRef(handleOpenRelativeFile);
  handleOpenRelativeFileRef.current = handleOpenRelativeFile;

  // Keyboard list navigation (ArrowUp/ArrowDown + Enter) registered once per mount
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isActiveRef.current) return;
      if (e.isComposing || e.keyCode === 229) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (hasBlockingModalOpen(useUiStore.getState())) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest(".xterm") !== null) return;
      if (
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable)
      ) {
        return;
      }
      const items = selectableItemsRef.current;
      const total = items.length;
      if (total === 0) return;

      if (e.key === "ArrowDown") {
        e.preventDefault();
        navByKeyboardRef.current = true;
        setActiveIdx((i) => (i + 1) % total);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        navByKeyboardRef.current = true;
        setActiveIdx((i) => (i - 1 + total) % total);
        return;
      }
      if (e.key === "Enter") {
        if (el?.tagName === "BUTTON" && !el.hasAttribute("data-doc-picker-idx")) {
          return;
        }
        const picked = items[activeIdxRef.current];
        if (!picked) return;
        e.preventDefault();
        handleOpenRelativeFileRef.current(picked.rel);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Keep active row visible on keyboard navigation only (no hover layout reflow)
  useEffect(() => {
    if (!navByKeyboardRef.current) return;
    navByKeyboardRef.current = false;
    const row = pickerContainerRef.current?.querySelector<HTMLElement>(
      `[data-doc-picker-idx="${activeIdx}"]`
    );
    row?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]);

  return (
    <div
      ref={pickerContainerRef}
      tabIndex={-1}
      className="jjdr-modal relative w-full h-full rounded-[18px] overflow-hidden flex flex-col outline-none"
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
            onClick={handleOpenQuickFiles}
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
            onClick={handleExitSplit}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
            title="좌문서|우터미널 모드 나가기 (Alt+W / Esc)"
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
          <div className="text-[11px] font-mono-code" style={{ color: "var(--text-faint)" }}>
            ↑↓ 선택 · Enter 열기 · Esc 목록 복귀 / 나가기
          </div>
          <button
            type="button"
            onClick={handleOpenQuickFiles}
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
              {dirtyPaths.map((rel, i) => (
                <DocPickerRow
                  key={`dirty-${rel}`}
                  idx={i}
                  rel={rel}
                  isActive={i === activeIdx}
                  codeIconColor="var(--warn-fg)"
                  onHover={handleHoverRow}
                  onOpen={handleOpenRelativeFile}
                />
              ))}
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
              {recentPaths.map((rel, i) => {
                const idx = dirtyPaths.length + i;
                return (
                  <DocPickerRow
                    key={`recent-${rel}`}
                    idx={idx}
                    rel={rel}
                    isActive={idx === activeIdx}
                    codeIconColor="var(--text-secondary)"
                    onHover={handleHoverRow}
                    onOpen={handleOpenRelativeFile}
                  />
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

/**
 * Lazy-loaded left pane for Alt+W Document | Terminal split workspace mode.
 * Keeps `DocWorkspaceHomePicker` CSS-hidden while an inline doc is open so
 * returning via Esc is 0ms without re-mounting or re-running git status.
 */
export const DocTerminalLeftPane = React.memo(function DocTerminalLeftPane() {
  const hasMarkdownDoc = useUiStore((s) => s.markdownViewerTarget !== null);
  const hasCodeDoc = useUiStore((s) => s.codeViewerTarget !== null);
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const selectedCardKey = useUiStore((s) => s.selectedCardKey);
  const projectsCount = useAppStore((s) => s.projects.length);
  const activeFlowWorkspace = useFlowStore((s) => s.activeFlowWorkspace);

  const scope = useMemo<ActiveWorktreeScope | null>(
    () => resolveSmartActiveWorktreeScope(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [attachedAddress, selectedCardKey, projectsCount]
  );

  const effectiveWtPath =
    activeFlowWorkspace && !activeFlowWorkspace.browseAllFiles
      ? activeFlowWorkspace.worktreePath
      : scope?.worktreePath || activeFlowWorkspace?.worktreePath || "";
  const normEffectiveWt = effectiveWtPath ? normalizePath(effectiveWtPath) : "";
  const activeFlow = useFlowStore((s) =>
    normEffectiveWt ? s.flowsByWorktree[normEffectiveWt] ?? null : null
  );

  const showFlowShell = Boolean(
    activeFlow &&
      activeFlowWorkspace &&
      normalizePath(activeFlowWorkspace.worktreePath) === normEffectiveWt &&
      !activeFlowWorkspace.browseAllFiles
  );
  const isDocOpen = hasMarkdownDoc || hasCodeDoc;
  const isReturningToSameFlow = Boolean(
    activeFlowWorkspace &&
      normalizePath(activeFlowWorkspace.worktreePath) === normEffectiveWt &&
      activeFlowWorkspace.browseAllFiles
  );

  const handleSwitchToFlow = useCallback(() => {
    if (!activeFlow || !effectiveWtPath) return;
    const latestWs = useFlowStore.getState().activeFlowWorkspace;
    if (
      latestWs &&
      normalizePath(latestWs.worktreePath) === normEffectiveWt &&
      latestWs.browseAllFiles
    ) {
      returnToFlowFromBrowseFiles(latestWs.worktreePath);
    } else {
      openFlowWorkspace({
        projectId: scope?.projectId || activeFlow.project_id,
        projectName: scope?.projectName || "Project",
        worktreePath: effectiveWtPath,
        branch: scope?.branch || activeFlow.branch,
        address: attachedAddress,
        stage: activeFlow.current_stage,
        returnToZenInbox: useUiStore.getState().viewMode === "zen",
      });
    }
  }, [activeFlow, effectiveWtPath, normEffectiveWt, scope, attachedAddress]);

  if (showFlowShell && activeFlow) {
    return (
      <Suspense fallback={null}>
        <FlowLeftPaneShell
          key={normEffectiveWt}
          flow={activeFlow}
          worktreePath={effectiveWtPath}
          projectId={activeFlowWorkspace?.projectId || scope?.projectId || activeFlow.project_id}
          projectName={activeFlowWorkspace?.projectName || scope?.projectName || "Project"}
          branch={activeFlowWorkspace?.branch || scope?.branch || activeFlow.branch}
        />
      </Suspense>
    );
  }

  return (
    <>
      {activeFlow && (
        <div className="mb-1.5 px-1 flex items-center justify-end">
          <button
            type="button"
            onClick={handleSwitchToFlow}
            className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer"
            style={{ color: "var(--accent)" }}
            title="Flow 문서 · 결재 화면으로 전환 (Alt+Shift+W)"
          >
            <span>
              {isReturningToSameFlow
                ? "← Flow 문서 · 결재로 돌아가기 (Alt+Shift+W)"
                : "Flow 문서 · 결재로 전환 (Alt+Shift+W)"}
            </span>
          </button>
        </div>
      )}
      <div
        className={isDocOpen ? "hidden" : "contents"}
        aria-hidden={isDocOpen}
      >
        <DocWorkspaceHomePicker isActive={!isDocOpen} />
      </div>
      {hasMarkdownDoc ? (
        <Suspense fallback={null}>
          <MarkdownViewerModal inlineMode />
        </Suspense>
      ) : hasCodeDoc ? (
        <Suspense fallback={null}>
          <CodeViewerModal inlineMode />
        </Suspense>
      ) : null}
    </>
  );
});
