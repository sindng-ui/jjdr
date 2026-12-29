import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  getFileSymbolOutline,
  getSymbolIndexStatus,
  listenSymbolIndexProgress,
  lookupSymbolDefinitions,
  openInVsCode,
  openWithDefaultApp,
  readTextFile,
  type TextFileContent,
} from "../../services/tauriBridge";
import {
  getFileDiffGutter,
  resolveCompanionFile,
  resolveImportPath,
} from "../../services/tauriSymbolSearchBridge";
import type {
  OutlineSymbol,
  SymbolIndexStatus,
  SymbolMatch,
} from "../../types/domain";
import type { FileDiffGutterResult } from "../../types/codeIntelligence";
import { detectCodeLanguage } from "../../utils/codeHighlighter";
import { useCodeViewerFind } from "../../hooks/useCodeViewerFind";
import {
  extractSymbolClickTarget,
  resolveClickColumnInLineElement,
} from "../../utils/symbolClickTarget";
import {
  useCodeNavigationHistory,
  type CodeNavLocation,
} from "../../hooks/useCodeNavigationHistory";
import {
  closeCodeTab,
  useCodeViewerTabs,
  type CodeViewerTab,
} from "../../hooks/useCodeViewerTabs";
import { useCodeViewerShortcuts } from "../../hooks/useCodeViewerShortcuts";
import { useCodeViewerAnalysis } from "../../hooks/useCodeViewerAnalysis";
import { useResizableModalWidth } from "../../hooks/useResizableModalWidth";
import { joinFsPath } from "../../utils/workspaceSearch";
import { closeDocTerminalSplitMode, toggleDocTerminalSplitMode } from "../../utils/docSplitWorkspace";
import { CodeViewerHeader } from "./codeViewer/CodeViewerHeader";
import { CodeViewerBody, type CodeViewerBodyHandle } from "./codeViewer/CodeViewerBody";
import { CodeTabBar } from "./codeViewer/CodeTabBar";
import { CodeBreadcrumbs } from "./codeViewer/CodeBreadcrumbs";
import { CodeOutlineSidebar } from "./codeViewer/CodeOutlineSidebar";
import { CodeFindBar } from "./codeViewer/CodeFindBar";
import { CodeGotoLineBar } from "./codeViewer/CodeGotoLineBar";
import { CodeViewerOverlays } from "./codeViewer/CodeViewerOverlays";
import { SymbolPeekDrawer } from "./codeViewer/SymbolPeekDrawer";
import "../../styles/codeViewer.css";

const CPP_EXT_RE = /\.(c|cc|cpp|cxx|h|hh|hpp|hxx|inl)$/i;

export interface CodeViewerModalProps {
  inlineMode?: boolean;
}

export const CodeViewerModal = React.memo(function CodeViewerModal({
  inlineMode = false,
}: CodeViewerModalProps) {
  const target = useUiStore((s) => s.codeViewerTarget);
  const setTarget = useUiStore((s) => s.setCodeViewerTarget);
  const openQuickOpen = useUiStore((s) => s.openQuickOpen);
  const openShortcutGuide = useUiStore((s) => s.openShortcutGuide);
  const showToast = useUiStore((s) => s.showToast);
  const symbolIndexEnabled = useAppStore(
    (s) => s.settings.symbol_index_enabled ?? false
  );

  const modalContainerRef = useRef<HTMLDivElement>(null);
  const { widthPx, resizing, startResize, resetWidth } =
    useResizableModalWidth(modalContainerRef);
  const navHistory = useCodeNavigationHistory();
  const { reset: resetNavHistory } = navHistory;
  const {
    tabs,
    setTabs,
    openOrFocusTab,
    updateTabLine,
    getCachedEntry,
    putCachedContent,
    putCachedOutline,
    putCachedGutter,
    invalidateCachedContent,
    resetTabs,
  } = useCodeViewerTabs();

  const [fileData, setFileData] = useState<TextFileContent | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wordWrap, setWordWrap] = useState(false);
  const [activeLine, setActiveLine] = useState<number>(1);
  const [landedLine, setLandedLine] = useState<number | null>(null);
  const [selectedWord, setSelectedWord] = useState<string | null>(null);
  const [diffGutter, setDiffGutter] = useState<FileDiffGutterResult | null>(null);

  // In-file Find (Ctrl+F) & Goto Line (Ctrl+G)
  const [gotoOpen, setGotoOpen] = useState(false);
  const findInputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<CodeViewerBodyHandle>(null);
  const scrollToRowIndex = useCallback((idx: number) => {
    bodyRef.current?.scrollToIndex(idx, { align: "center" });
  }, []);
  const fileReqGenRef = useRef(0);
  const appliedInitialJumpRef = useRef<string | null>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  const activeLineRef = useRef(activeLine);
  activeLineRef.current = activeLine;
  const fileDataRef = useRef(fileData);
  fileDataRef.current = fileData;

  // Symbol jump, Outline, Peek & Hover
  const [symbolStatus, setSymbolStatus] = useState<SymbolIndexStatus | null>(null);
  const [pickerState, setPickerState] = useState<{ token: string; matches: SymbolMatch[] } | null>(null);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [outlineSidebarOpen, setOutlineSidebarOpen] = useState(false);
  const [outlineSymbols, setOutlineSymbols] = useState<OutlineSymbol[]>([]);
  const [outlineLoading, setOutlineLoading] = useState(false);

  const {
    peekState,
    setPeekState,
    hoverState,
    cancelHover,
    openPeekTab,
    handleLineMouseMove,
    resetAnalysis,
  } = useCodeViewerAnalysis(target, activeLine, symbolIndexEnabled);

  const lastLoadedPathRef = useRef<string | null>(null);

  const lang = useMemo(
    () => (target ? detectCodeLanguage(target.relativePath) : "plain"),
    [target]
  );
  const isCppFile = Boolean(target && CPP_EXT_RE.test(target.relativePath));

  const {
    findOpen,
    setFindOpen,
    findQuery,
    setFindQuery,
    findCase,
    findWord,
    findRegexMode,
    findCursor,
    findRegex,
    findRegexError,
    matchLineIndices,
    matchLineSet,
    activeMatchLine,
    handleCloseFind,
    handleToggleFindCase,
    handleToggleFindWord,
    handleToggleFindRegex,
    handleFindJump,
    resetFind,
  } = useCodeViewerFind(lines, scrollToRowIndex);

  const loadFile = useCallback(
    async (absPath: string, forceReload = false, reqGen?: number) => {
      const gen = reqGen ?? ++fileReqGenRef.current;
      if (!forceReload) {
        const cached = getCachedEntry(absPath);
        if (cached) {
          if (gen !== fileReqGenRef.current) return;
          setFileData(cached.data);
          setLines(cached.lines);
          setError(null);
          setLoading(false);
          lastLoadedPathRef.current = absPath;
          return;
        }
      } else {
        invalidateCachedContent(absPath);
      }
      setLoading(true);
      setError(null);
      try {
        const data = await readTextFile(absPath);
        if (gen !== fileReqGenRef.current) return;
        const entry = putCachedContent(absPath, data);
        setFileData(entry.data);
        setLines(entry.lines);
        lastLoadedPathRef.current = absPath;
      } catch (err) {
        if (gen !== fileReqGenRef.current) return;
        setError(String(err));
        setFileData(null);
        setLines([]);
      } finally {
        if (gen === fileReqGenRef.current) {
          setLoading(false);
        }
      }
    },
    [getCachedEntry, invalidateCachedContent, putCachedContent]
  );

  // Invalidate any in-flight file/outline/gutter requests on unmount
  useEffect(() => {
    return () => {
      fileReqGenRef.current += 1;
    };
  }, []);

  const loadSidecars = useCallback(
    (absPath: string, relPath: string, rootPath: string, gen: number, force = false) => {
      const cached = force ? null : getCachedEntry(absPath);
      if (cached?.outline !== undefined) {
        setOutlineSymbols(cached.outline);
        setOutlineLoading(false);
      } else {
        setOutlineSymbols([]);
        setOutlineLoading(true);
        void getFileSymbolOutline(absPath, relPath)
          .then((syms) => { putCachedOutline(absPath, syms); if (gen === fileReqGenRef.current) setOutlineSymbols(syms); })
          .catch(() => { if (gen === fileReqGenRef.current) setOutlineSymbols([]); })
          .finally(() => { if (gen === fileReqGenRef.current) setOutlineLoading(false); });
      }
      if (cached?.gutter !== undefined) {
        setDiffGutter(cached.gutter);
      } else {
        void getFileDiffGutter(rootPath, relPath)
          .then((g) => { putCachedGutter(absPath, g); if (gen === fileReqGenRef.current) setDiffGutter(g); })
          .catch(() => { if (gen === fileReqGenRef.current) setDiffGutter(null); });
      }
    },
    [getCachedEntry, putCachedOutline, putCachedGutter]
  );

  // Sync target -> tabs, file content, outline, and git diff gutter
  useEffect(() => {
    if (!target) {
      fileReqGenRef.current += 1;
      appliedInitialJumpRef.current = null;
      setFileData(null);
      setLines([]);
      lastLoadedPathRef.current = null;
      resetFind();
      setGotoOpen(false);
      setPickerState(null);
      setOutlineOpen(false);
      resetAnalysis();
      setSelectedWord(null);
      setLandedLine(null);
      setDiffGutter(null);
      modalContainerRef.current?.classList.remove("ctrl-jump-ready");
      resetNavHistory();
      resetTabs();
      return;
    }
    openOrFocusTab(target);
    if (lastLoadedPathRef.current !== target.absolutePath) {
      const gen = ++fileReqGenRef.current;
      appliedInitialJumpRef.current = null;
      setSelectedWord(null);
      cancelHover();
      void loadFile(target.absolutePath, false, gen);
      loadSidecars(target.absolutePath, target.relativePath, target.rootPath, gen);
    }
  }, [
    target, loadFile, loadSidecars, openOrFocusTab,
    resetNavHistory, resetTabs, resetAnalysis, resetFind, cancelHover,
  ]);

  // Subscribe to symbol index status
  useEffect(() => {
    if (!target?.projectId || !symbolIndexEnabled) {
      setSymbolStatus(null);
      return;
    }
    const pid = target.projectId;
    let cancelled = false;
    void getSymbolIndexStatus(pid)
      .then((st) => {
        if (!cancelled && st) setSymbolStatus(st);
      })
      .catch(() => {});
    let unlisten: (() => void) | null = null;
    void listenSymbolIndexProgress((ev) => {
      if (!cancelled && ev.project_id === pid) setSymbolStatus(ev);
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [target?.projectId, symbolIndexEnabled]);

  const scrollToLineNumber = useCallback(
    (lineNo: number) => {
      if (lineNo < 1 || lines.length === 0) return;
      const idx = Math.min(Math.max(0, lineNo - 1), lines.length - 1);
      setActiveLine(idx + 1);
      setLandedLine(idx);
      const curTarget = targetRef.current;
      if (curTarget) updateTabLine(curTarget.absolutePath, idx + 1);
      bodyRef.current?.scrollToIndex(idx, { align: "center" });
    },
    [lines.length, updateTabLine]
  );

  useEffect(() => {
    if (!resizing) bodyRef.current?.measure();
  }, [wordWrap, resizing]);

  useEffect(() => {
    if (!target?.initialLine || loading || lines.length === 0) return;
    if (lastLoadedPathRef.current !== target.absolutePath) return;
    const jumpKey = `${target.absolutePath}:${target.initialLine}`;
    if (appliedInitialJumpRef.current === jumpKey) return;
    appliedInitialJumpRef.current = jumpKey;
    const targetLine = target.initialLine;
    const raf = requestAnimationFrame(() => scrollToLineNumber(targetLine));
    return () => cancelAnimationFrame(raf);
  }, [target?.absolutePath, target?.initialLine, loading, lines.length, scrollToLineNumber]);

  const makeCurrentNavLocation = useCallback((): CodeNavLocation | null => {
    const curTarget = targetRef.current;
    if (!curTarget) return null;
    return {
      absolutePath: curTarget.absolutePath,
      relativePath: curTarget.relativePath,
      projectName: curTarget.projectName,
      rootPath: curTarget.rootPath,
      projectId: curTarget.projectId,
      repoPath: curTarget.repoPath,
      line: activeLineRef.current,
    };
  }, []);

  const navigateToLocation = useCallback(
    (next: CodeNavLocation, recordHistory: boolean) => {
      if (!target) return;
      if (recordHistory) {
        const cur = makeCurrentNavLocation();
        if (cur) navHistory.pushLocation(cur, next);
      }
      if (next.absolutePath === target.absolutePath) {
        scrollToLineNumber(next.line);
        return;
      }
      setTarget({
        absolutePath: next.absolutePath,
        relativePath: next.relativePath,
        projectName: next.projectName,
        rootPath: next.rootPath,
        projectId: next.projectId,
        repoPath: next.repoPath,
        initialLine: next.line,
        initialCol: next.col,
      });
    },
    [target, makeCurrentNavLocation, navHistory, scrollToLineNumber, setTarget]
  );

  const handleGoBack = useCallback(() => {
    const cur = makeCurrentNavLocation();
    if (!cur) return;
    const prev = navHistory.goBack(cur);
    if (prev) navigateToLocation(prev, false);
  }, [makeCurrentNavLocation, navHistory, navigateToLocation]);

  const handleGoForward = useCallback(() => {
    const cur = makeCurrentNavLocation();
    if (!cur) return;
    const next = navHistory.goForward(cur);
    if (next) navigateToLocation(next, false);
  }, [makeCurrentNavLocation, navHistory, navigateToLocation]);

  const buildTargetNav = useCallback(
    (rel: string, line: number, col?: number): CodeNavLocation | null => {
      const cur = targetRef.current;
      if (!cur) return null;
      return {
        absolutePath: joinFsPath(cur.rootPath, rel),
        relativePath: rel,
        projectName: cur.projectName,
        rootPath: cur.rootPath,
        projectId: cur.projectId,
        repoPath: cur.repoPath,
        line,
        col,
      };
    },
    []
  );

  const handleToggleCompanion = useCallback(async () => {
    const cur = targetRef.current;
    if (!cur) return;
    const partner = await resolveCompanionFile(cur.rootPath, cur.relativePath).catch(() => null);
    if (!partner) {
      showToast("짝꿍 헤더/소스 파일을 찾지 못했습니다.", "info", 1500);
      return;
    }
    const nav = buildTargetNav(partner.relative_path, 1);
    if (nav) navigateToLocation({ ...nav, absolutePath: partner.absolute_path }, true);
  }, [buildTargetNav, navigateToLocation, showToast]);

  const triggerSymbolOrIncludeJump = useCallback(
    async (lineNo: number, rawLine: string, col: number) => {
      if (!target) return;
      const extracted = extractSymbolClickTarget(rawLine, col);
      if (!extracted) return;

      if (extracted.kind === "include" || extracted.kind === "import") {
        const resolved = await resolveImportPath(
          target.rootPath,
          target.relativePath,
          extracted.token
        ).catch(() => null);
        if (!resolved) {
          showToast(`파일을 찾지 못했습니다: ${extracted.token}`, "info", 1800);
          return;
        }
        navigateToLocation(
          {
            absolutePath: resolved.absolute_path,
            relativePath: resolved.relative_path,
            projectName: target.projectName,
            rootPath: target.rootPath,
            projectId: target.projectId,
            repoPath: target.repoPath,
            line: 1,
          },
          true
        );
        return;
      }

      if (!symbolIndexEnabled) {
        showToast(
          "심볼 점프는 꺼져 있습니다. Settings → General에서 심볼 인덱싱을 켜주세요.",
          "info",
          2400
        );
        return;
      }
      if (!target.projectId) return;

      const matches = await lookupSymbolDefinitions({
        projectId: target.projectId,
        worktreePath: target.rootPath,
        currentRelPath: target.relativePath,
        currentLine: lineNo,
        symbolName: extracted.token,
        qualifier: extracted.qualifier,
        limit: 25,
      }).catch(() => [] as SymbolMatch[]);

      // Smart behavior: if clicked directly on the sole definition, open References Peek!
      if (
        matches.length === 1 &&
        matches[0].relative_path.toLowerCase() === target.relativePath.toLowerCase() &&
        matches[0].line === lineNo
      ) {
        void openPeekTab(extracted.token, "references");
        return;
      }

      if (matches.length === 0) {
        showToast(`정의를 찾지 못했습니다: ${extracted.token}`, "info", 1600);
        return;
      }

      if (matches.length === 1) {
        const m = matches[0];
        navigateToLocation(
          {
            absolutePath: joinFsPath(target.rootPath, m.relative_path),
            relativePath: m.relative_path,
            projectName: target.projectName,
            rootPath: target.rootPath,
            projectId: target.projectId,
            repoPath: target.repoPath,
            line: m.line,
            col: m.col,
          },
          true
        );
        return;
      }

      setPickerState({ token: extracted.token, matches });
    },
    [target, symbolIndexEnabled, navigateToLocation, openPeekTab, showToast]
  );

  const getActiveSymbolToken = useCallback((): string | null => {
    const sel = window.getSelection()?.toString().trim() ?? "";
    if (sel && /^[A-Za-z_][A-Za-z0-9_]*$/.test(sel)) return sel;
    if (selectedWord) return selectedWord;
    const lineText = lines[activeLine - 1] ?? "";
    const m = /[A-Za-z_][A-Za-z0-9_]*/.exec(lineText);
    return m ? m[0] : null;
  }, [selectedWord, lines, activeLine]);

  const clearPicker = useCallback(() => setPickerState(null), []);
  const clearPeek = useCallback(() => setPeekState(null), [setPeekState]);
  const handleToggleCompanionVoid = useCallback(
    () => void handleToggleCompanion(),
    [handleToggleCompanion]
  );
  const handleOpenPeekVoid = useCallback(
    (tok: string, tab: "references" | "implementations" | "incoming" | "outgoing") =>
      void openPeekTab(tok, tab),
    [openPeekTab]
  );
  const handleJumpDefinitionVoid = useCallback(
    (ln: number, raw: string, col: number) => void triggerSymbolOrIncludeJump(ln, raw, col),
    [triggerSymbolOrIncludeJump]
  );

  const handleToggleSplitWorkspace = useCallback(() => { if (inlineMode) closeDocTerminalSplitMode(); else toggleDocTerminalSplitMode(); }, [inlineMode]);
  const handleOpenQuickFile = useCallback(() => openQuickOpen("files"), [openQuickOpen]);

  useCodeViewerShortcuts({
    target,
    inlineMode,
    modalContainerRef,
    findInputRef,
    tabs,
    setTabs,
    invalidateCachedContent,
    setTarget,
    activeLine,
    hasHover: Boolean(hoverState),
    hasPicker: Boolean(pickerState),
    outlineOpen,
    gotoOpen,
    hasPeek: Boolean(peekState),
    findOpen,
    clearHover: cancelHover,
    clearPicker,
    setOutlineOpen,
    setGotoOpen,
    clearPeek,
    setFindOpen,
    toggleDocked: handleToggleSplitWorkspace,
    onToggleCompanion: handleToggleCompanionVoid,
    onGoBack: handleGoBack,
    onGoForward: handleGoForward,
    getActiveSymbolToken,
    onOpenPeek: handleOpenPeekVoid,
    onJumpDefinition: handleJumpDefinitionVoid,
  });

  const handleLineClick = useCallback(
    (e: React.MouseEvent<HTMLSpanElement>, idx: number, rawLine: string) => {
      const lineNo = idx + 1;
      setActiveLine(lineNo);
      const col = resolveClickColumnInLineElement(e.currentTarget, e.clientX, e.clientY);
      if (col !== null) {
        const extracted = extractSymbolClickTarget(rawLine, col);
        if (extracted?.kind === "symbol") setSelectedWord(extracted.token);
        else setSelectedWord(null);
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          void triggerSymbolOrIncludeJump(lineNo, rawLine, col);
        }
      }
    },
    [triggerSymbolOrIncludeJump]
  );

  const handleSelectTab = useCallback(
    (tab: CodeViewerTab) => {
      setTarget({ ...tab.target, initialLine: tab.activeLine });
    },
    [setTarget]
  );

  const handleCloseTab = useCallback(
    (tabId: string) => {
      const curTarget = targetRef.current;
      if (!curTarget) return;
      invalidateCachedContent(tabId);
      const res = closeCodeTab(tabs, tabId, curTarget.absolutePath);
      setTabs(res.tabs);
      setTarget(res.nextActive ? res.nextActive.target : null);
    },
    [tabs, invalidateCachedContent, setTabs, setTarget]
  );

  const handleOpenOutline = useCallback(() => {
    setPickerState(null);
    setOutlineOpen(true);
  }, []);
  const handleToggleOutlineSidebar = useCallback(
    () => setOutlineSidebarOpen((v) => !v),
    []
  );
  const handleToggleFind = useCallback(() => {
    setFindOpen((v) => !v);
    requestAnimationFrame(() => findInputRef.current?.focus());
  }, []);
  const handleToggleWordWrap = useCallback(() => setWordWrap((w) => !w), []);
  const handleOpenShortcutGuide = useCallback(
    () => openShortcutGuide("code"),
    [openShortcutGuide]
  );
  const handleReload = useCallback(() => {
    const cur = targetRef.current;
    if (!cur) return;
    const gen = ++fileReqGenRef.current;
    void loadFile(cur.absolutePath, true, gen);
    loadSidecars(cur.absolutePath, cur.relativePath, cur.rootPath, gen, true);
  }, [loadFile, loadSidecars]);
  const handleCopyAll = useCallback(() => {
    const fd = fileDataRef.current;
    if (!fd) return;
    void navigator.clipboard
      .writeText(fd.content)
      .then(() => showToast("코드 원문이 복사되었습니다.", "success", 1600));
  }, [showToast]);
  const handleOpenDefaultApp = useCallback(() => {
    const cur = targetRef.current;
    if (!cur) return;
    void openWithDefaultApp(cur.absolutePath).catch((err) =>
      showToast(String(err), "error")
    );
  }, [showToast]);
  const handleOpenVsCode = useCallback(() => {
    const cur = targetRef.current;
    if (!cur) return;
    void openInVsCode(cur.absolutePath, activeLineRef.current).catch((err) =>
      showToast(String(err), "error")
    );
  }, [showToast]);
  const handleCloseModal = useCallback(() => setTarget(null), [setTarget]);
  const handleCopyLineRef = useCallback(
    (ln: number) => {
      const cur = targetRef.current;
      if (!cur) return;
      setActiveLine(ln);
      const refStr = `${cur.relativePath}:${ln}`;
      void navigator.clipboard
        .writeText(refStr)
        .then(() => showToast(`복사됨: ${refStr}`, "success", 1400));
    },
    [showToast]
  );
  const handleCloseOutlineSidebar = useCallback(() => setOutlineSidebarOpen(false), []);
  const handleCloseGoto = useCallback(() => setGotoOpen(false), []);

  if (!target) return null;

  const isDockedActive = Boolean(inlineMode);
  const dockStyle: React.CSSProperties | undefined = isDockedActive
    ? undefined
    : { width: `${widthPx}px`, maxWidth: "96vw" };

  const innerContent = (
    <div
      ref={modalContainerRef}
      data-viewer-find-open={findOpen ? "true" : undefined}
      tabIndex={-1}
      style={dockStyle}
      className={`jjdr-modal jjdr-code-viewer relative outline-none ${
        isDockedActive ? "w-full h-full rounded-[18px]" : "h-[88vh] rounded-[22px]"
      } overflow-hidden flex flex-col`}
      onMouseUp={(e) => {
        if (e.button === 3) {
          e.preventDefault();
          handleGoBack();
        } else if (e.button === 4) {
          e.preventDefault();
          handleGoForward();
        }
      }}
    >
      {!isDockedActive && (
        <>
          <div
            onPointerDown={(e) => startResize("left", e)}
            onDoubleClick={resetWidth}
            title="드래그하여 뷰어 너비 조절 · 더블클릭으로 기본 너비 복원"
            className="absolute left-0 top-12 bottom-4 w-2 z-20 cursor-col-resize group flex items-center justify-center"
          />
          <div
            onPointerDown={(e) => startResize("right", e)}
            onDoubleClick={resetWidth}
            title="드래그하여 뷰어 너비 조절 · 더블클릭으로 기본 너비 복원"
            className="absolute right-0 top-12 bottom-4 w-2 z-20 cursor-col-resize group flex items-center justify-center"
          />
        </>
      )}

      <CodeViewerHeader
        target={target}
        lang={lang}
        fileData={fileData}
        lineCount={lines.length}
        activeLine={activeLine}
        loading={loading}
        canBack={navHistory.canBack}
        canForward={navHistory.canForward}
        outlineOpen={outlineOpen}
        outlineSidebarOpen={outlineSidebarOpen}
        findOpen={findOpen}
        wordWrap={wordWrap}
        docked={isDockedActive}
        inlineMode={isDockedActive}
        lines={lines}
        outlineSymbols={outlineSymbols}
        symbolIndexEnabled={symbolIndexEnabled}
        symbolStatus={symbolStatus}
        onBack={handleGoBack}
        onForward={handleGoForward}
        onOpenOutline={handleOpenOutline}
        onToggleOutlineSidebar={handleToggleOutlineSidebar}
        onToggleFind={handleToggleFind}
        onToggleWordWrap={handleToggleWordWrap}
        onToggleDocked={handleToggleSplitWorkspace}
        onOpenQuickFile={handleOpenQuickFile}
        onOpenShortcutGuide={handleOpenShortcutGuide}
        onReload={handleReload}
        onCopyAll={handleCopyAll}
        onOpenDefaultApp={handleOpenDefaultApp}
        onOpenVsCode={handleOpenVsCode}
        onClose={handleCloseModal}
      />

      <CodeTabBar
        tabs={tabs}
        activeTabId={target.absolutePath}
        isCppFile={isCppFile}
        onSelectTab={handleSelectTab}
        onCloseTab={handleCloseTab}
        onToggleCompanion={handleToggleCompanionVoid}
      />

      <CodeBreadcrumbs
        relativePath={target.relativePath}
        outlineSymbols={outlineSymbols}
        activeLine={activeLine}
        onJumpLine={scrollToLineNumber}
      />

      {findOpen && (
        <CodeFindBar
          inputRef={findInputRef}
          query={findQuery}
          caseSensitive={findCase}
          wholeWord={findWord}
          useRegex={findRegexMode}
          regexError={findRegexError}
          matchCount={matchLineIndices.length}
          findCursor={findCursor}
          onChangeQuery={setFindQuery}
          onToggleCase={handleToggleFindCase}
          onToggleWord={handleToggleFindWord}
          onToggleRegex={handleToggleFindRegex}
          onJump={handleFindJump}
          onClose={handleCloseFind}
        />
      )}

      {gotoOpen && (
        <CodeGotoLineBar
          maxLine={lines.length}
          currentLine={activeLine}
          onJumpLine={scrollToLineNumber}
          onClose={handleCloseGoto}
        />
      )}

      <div className="flex-1 min-h-0 flex overflow-hidden">
        <CodeViewerBody
          ref={bodyRef}
          fileData={fileData}
          lines={lines}
          lang={lang}
          wordWrap={wordWrap}
          loading={loading}
          error={error}
          matchLineSet={matchLineSet}
          activeMatchLine={activeMatchLine}
          landedLine={landedLine}
          findRegex={findOpen ? findRegex : null}
          selectedWord={selectedWord}
          diffGutter={diffGutter}
          onCopyLineRef={handleCopyLineRef}
          onLineClick={handleLineClick}
          onLineMouseMove={handleLineMouseMove}
          onMouseLeave={cancelHover}
          onOpenDefaultApp={handleOpenDefaultApp}
        />

        {outlineSidebarOpen && (
          <CodeOutlineSidebar
            symbols={outlineSymbols}
            loading={outlineLoading}
            activeLine={activeLine}
            onJumpLine={scrollToLineNumber}
            onClose={handleCloseOutlineSidebar}
          />
        )}
      </div>

      {peekState && (
        <SymbolPeekDrawer
          symbolName={peekState.symbolName}
          rootPath={target.rootPath}
          activeTab={peekState.tab}
          loading={peekState.loading}
          refResult={peekState.refs}
          callResult={peekState.calls}
          implMatches={peekState.impls}
          onChangeTab={(nextTab) => void openPeekTab(peekState.symbolName, nextTab)}
          onJump={(rel, ln, col) => {
            const nav = buildTargetNav(rel, ln, col);
            if (nav) navigateToLocation(nav, true);
          }}
          onClose={clearPeek}
        />
      )}

      <div
        className="px-5 py-1.5 flex items-center justify-between gap-2 text-[10.5px] font-mono-code shrink-0"
        style={{
          background: "var(--modal-footer)",
          borderTop: "1px solid var(--divider)",
          color: "var(--text-faint)",
        }}
      >
        <span className="truncate">
          Ctrl+Click/F12 정의 · Shift+F12 참조 · Ctrl+F12 구현체 · Alt+D 터미널 도킹 · Ctrl+G 줄이동 · Alt+←/→ 히스토리
        </span>
        <span className="tabular-nums shrink-0">Ln {activeLine}</span>
      </div>

      <CodeViewerOverlays
        fileName={target.relativePath.split("/").pop() ?? target.relativePath}
        pickerState={pickerState}
        outlineOpen={outlineOpen}
        outlineSymbols={outlineSymbols}
        outlineLoading={outlineLoading}
        hoverState={hoverState}
        onSelectPickerMatch={(m) => {
          setPickerState(null);
          const nav = buildTargetNav(m.relative_path, m.line, m.col);
          if (nav) navigateToLocation(nav, true);
        }}
        onClosePicker={clearPicker}
        onJumpOutlineLine={(line) => {
          const cur = makeCurrentNavLocation();
          if (cur && cur.line !== line) navHistory.pushLocation(cur, { ...cur, line });
          scrollToLineNumber(line);
        }}
        onCloseOutline={() => setOutlineOpen(false)}
        onJumpHoverDefinition={() => {
          if (!hoverState) return;
          const info = hoverState.info;
          cancelHover();
          const nav = buildTargetNav(info.relative_path, info.line);
          if (nav) navigateToLocation(nav, true);
        }}
        onFindHoverReferences={() => {
          if (!hoverState) return;
          const tok = hoverState.token;
          cancelHover();
          void openPeekTab(tok, "references");
        }}
      />
    </div>
  );

  if (isDockedActive) {
    return innerContent;
  }

  return (
    <div
      data-viewer-find-open={findOpen ? "true" : undefined}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "var(--modal-overlay)" }}
    >
      {innerContent}
    </div>
  );
});
