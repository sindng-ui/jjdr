import React, {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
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
import { buildCodeFindRegex } from "../../utils/codeLineHighlights";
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
import { CodeViewerHeader } from "./codeViewer/CodeViewerHeader";
import { CodeViewerBody } from "./codeViewer/CodeViewerBody";
import { CodeTabBar } from "./codeViewer/CodeTabBar";
import { CodeBreadcrumbs } from "./codeViewer/CodeBreadcrumbs";
import { CodeOutlineSidebar } from "./codeViewer/CodeOutlineSidebar";
import { CodeFindBar } from "./codeViewer/CodeFindBar";
import { CodeGotoLineBar } from "./codeViewer/CodeGotoLineBar";
import { SymbolPickerPopover } from "./codeViewer/SymbolPickerPopover";
import { CodeOutlinePopover } from "./codeViewer/CodeOutlinePopover";
import { SymbolHoverCard } from "./codeViewer/SymbolHoverCard";
import { SymbolPeekDrawer } from "./codeViewer/SymbolPeekDrawer";
import "../../styles/codeViewer.css";

const CPP_EXT_RE = /\.(c|cc|cpp|cxx|h|hh|hpp|hxx|inl)$/i;

export const CodeViewerModal = React.memo(function CodeViewerModal() {
  const target = useUiStore((s) => s.codeViewerTarget);
  const setTarget = useUiStore((s) => s.setCodeViewerTarget);
  const docked = useUiStore((s) => s.codeViewerDocked);
  const toggleDocked = useUiStore((s) => s.toggleCodeViewerDocked);
  const setDocked = useUiStore((s) => s.setCodeViewerDocked);
  const companionMode = useUiStore((s) => s.companionMode);
  const leftNavRailOpen = useUiStore((s) => s.leftNavRailOpen);
  const terminalDrawerOpen = useUiStore((s) => s.terminalDrawerOpen);
  const terminalWidthPx = useUiStore((s) => s.terminalWidthPx);
  const openShortcutGuide = useUiStore((s) => s.openShortcutGuide);
  const showToast = useUiStore((s) => s.showToast);
  const symbolIndexEnabled = useAppStore(
    (s) => s.settings.symbol_index_enabled ?? false
  );

  const { widthPx, resizing, startResize, resetWidth } = useResizableModalWidth();
  const navHistory = useCodeNavigationHistory();
  const tabMgr = useCodeViewerTabs();

  const [fileData, setFileData] = useState<TextFileContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wordWrap, setWordWrap] = useState(false);
  const [activeLine, setActiveLine] = useState<number>(1);
  const [landedLine, setLandedLine] = useState<number | null>(null);
  const [selectedWord, setSelectedWord] = useState<string | null>(null);
  const [diffGutter, setDiffGutter] = useState<FileDiffGutterResult | null>(null);

  // In-file Find (Ctrl+F) & Goto Line (Ctrl+G)
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findCase, setFindCase] = useState(false);
  const [findWord, setFindWord] = useState(false);
  const [findRegexMode, setFindRegexMode] = useState(false);
  const [findCursor, setFindCursor] = useState(0);
  const [gotoOpen, setGotoOpen] = useState(false);
  const findInputRef = useRef<HTMLInputElement>(null);
  const scrollParentRef = useRef<HTMLDivElement>(null);
  const modalContainerRef = useRef<HTMLDivElement>(null);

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
    setHoverState,
    openPeekTab,
    handleLineMouseMove,
    resetAnalysis,
  } = useCodeViewerAnalysis(target, activeLine, symbolIndexEnabled);

  const lastLoadedPathRef = useRef<string | null>(null);

  const loadFile = useCallback(
    async (absPath: string, forceReload = false) => {
      if (!forceReload) {
        const cached = tabMgr.getCachedContent(absPath);
        if (cached) {
          setFileData(cached);
          setError(null);
          lastLoadedPathRef.current = absPath;
          return;
        }
      } else {
        tabMgr.invalidateCachedContent(absPath);
      }
      setLoading(true);
      setError(null);
      try {
        const data = await readTextFile(absPath);
        tabMgr.putCachedContent(absPath, data);
        setFileData(data);
        lastLoadedPathRef.current = absPath;
      } catch (err) {
        setError(String(err));
        setFileData(null);
      } finally {
        setLoading(false);
      }
    },
    [tabMgr]
  );

  // Sync target -> tabs, file content, outline, and git diff gutter
  useEffect(() => {
    if (!target) {
      setFileData(null);
      lastLoadedPathRef.current = null;
      setFindOpen(false);
      setGotoOpen(false);
      setFindQuery("");
      setFindCursor(0);
      setPickerState(null);
      setOutlineOpen(false);
      resetAnalysis();
      setSelectedWord(null);
      setLandedLine(null);
      setDiffGutter(null);
      setDocked(false);
      modalContainerRef.current?.classList.remove("ctrl-jump-ready");
      navHistory.reset();
      tabMgr.resetTabs();
      return;
    }
    tabMgr.openOrFocusTab(target);
    if (lastLoadedPathRef.current !== target.absolutePath) {
      setOutlineSymbols([]);
      setSelectedWord(null);
      setHoverState(null);
      void loadFile(target.absolutePath);
      setOutlineLoading(true);
      void getFileSymbolOutline(target.absolutePath, target.relativePath)
        .then((syms) => setOutlineSymbols(syms))
        .catch(() => setOutlineSymbols([]))
        .finally(() => setOutlineLoading(false));
      void getFileDiffGutter(target.rootPath, target.relativePath)
        .then((g) => setDiffGutter(g))
        .catch(() => setDiffGutter(null));
    }
  }, [target, loadFile, navHistory, tabMgr, setDocked]);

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

  const lang = useMemo(
    () => (target ? detectCodeLanguage(target.relativePath) : "plain"),
    [target]
  );
  const isCppFile = Boolean(target && CPP_EXT_RE.test(target.relativePath));

  const lines = useMemo(() => {
    if (!fileData || fileData.is_binary) return [];
    return fileData.content.replace(/\r\n/g, "\n").split("\n");
  }, [fileData]);

  const deferredFindQuery = useDeferredValue(findQuery);
  const { regex: findRegex, error: findRegexError } = useMemo(
    () =>
      buildCodeFindRegex(deferredFindQuery, {
        useRegex: findRegexMode,
        caseSensitive: findCase,
        wholeWord: findWord,
      }),
    [deferredFindQuery, findRegexMode, findCase, findWord]
  );

  const matchLineIndices = useMemo(() => {
    if (!findRegex || lines.length === 0) return [];
    const out: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      findRegex.lastIndex = 0;
      if (findRegex.test(lines[i])) out.push(i);
    }
    return out;
  }, [lines, findRegex]);

  const matchLineSet = useMemo(() => new Set(matchLineIndices), [matchLineIndices]);
  const activeMatchLine =
    matchLineIndices.length > 0
      ? matchLineIndices[findCursor % matchLineIndices.length]
      : -1;

  const rowVirtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 22,
    overscan: 20,
  });

  const scrollToLineNumber = useCallback(
    (lineNo: number) => {
      if (lineNo < 1 || lines.length === 0) return;
      const idx = Math.min(Math.max(0, lineNo - 1), lines.length - 1);
      setActiveLine(idx + 1);
      setLandedLine(idx);
      if (target) tabMgr.updateTabLine(target.absolutePath, idx + 1);
      rowVirtualizer.scrollToIndex(idx, { align: "center" });
    },
    [lines.length, rowVirtualizer, target, tabMgr]
  );

  useEffect(() => {
    if (!resizing) rowVirtualizer.measure();
  }, [wordWrap, resizing, rowVirtualizer]);

  useEffect(() => {
    if (!target?.initialLine || loading || lines.length === 0) return;
    if (lastLoadedPathRef.current !== target.absolutePath) return;
    const raf = requestAnimationFrame(() => scrollToLineNumber(target.initialLine!));
    return () => cancelAnimationFrame(raf);
  }, [target?.absolutePath, target?.initialLine, loading, lines.length, scrollToLineNumber]);

  useEffect(() => {
    setFindCursor(0);
    if (matchLineIndices.length > 0) {
      rowVirtualizer.scrollToIndex(matchLineIndices[0], { align: "center" });
    }
  }, [deferredFindQuery, matchLineIndices, rowVirtualizer]);

  const makeCurrentNavLocation = useCallback((): CodeNavLocation | null => {
    if (!target) return null;
    return {
      absolutePath: target.absolutePath,
      relativePath: target.relativePath,
      projectName: target.projectName,
      rootPath: target.rootPath,
      projectId: target.projectId,
      repoPath: target.repoPath,
      line: activeLine,
    };
  }, [target, activeLine]);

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

  const handleToggleCompanion = useCallback(async () => {
    if (!target) return;
    const partner = await resolveCompanionFile(target.rootPath, target.relativePath).catch(() => null);
    if (!partner) {
      showToast("짝꿍 헤더/소스 파일을 찾지 못했습니다.", "info", 1500);
      return;
    }
    navigateToLocation(
      {
        absolutePath: partner.absolute_path,
        relativePath: partner.relative_path,
        projectName: target.projectName,
        rootPath: target.rootPath,
        projectId: target.projectId,
        repoPath: target.repoPath,
        line: 1,
      },
      true
    );
  }, [target, navigateToLocation, showToast]);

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

  useCodeViewerShortcuts({
    target,
    modalContainerRef,
    findInputRef,
    tabs: tabMgr.tabs,
    setTabs: tabMgr.setTabs,
    setTarget,
    activeLine,
    hasHover: Boolean(hoverState),
    hasPicker: Boolean(pickerState),
    outlineOpen,
    gotoOpen,
    hasPeek: Boolean(peekState),
    findOpen,
    clearHover: () => setHoverState(null),
    clearPicker: () => setPickerState(null),
    setOutlineOpen,
    setGotoOpen,
    clearPeek: () => setPeekState(null),
    setFindOpen,
    toggleDocked,
    onToggleCompanion: () => void handleToggleCompanion(),
    onGoBack: handleGoBack,
    onGoForward: handleGoForward,
    getActiveSymbolToken,
    onOpenPeek: (tok, tab) => void openPeekTab(tok, tab),
    onJumpDefinition: (ln, raw, col) => void triggerSymbolOrIncludeJump(ln, raw, col),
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
      if (!target) return;
      const res = closeCodeTab(tabMgr.tabs, tabId, target.absolutePath);
      tabMgr.setTabs(res.tabs);
      setTarget(res.nextActive ? res.nextActive.target : null);
    },
    [target, tabMgr, setTarget]
  );

  if (!target) return null;

  const isDockedActive = docked && !companionMode;
  const dockStyle: React.CSSProperties = isDockedActive
    ? {
        position: "fixed",
        top: "64px",
        bottom: "12px",
        left: leftNavRailOpen ? "68px" : "12px",
        right: terminalDrawerOpen ? `${(terminalWidthPx ?? 520) + 20}px` : "12px",
        zIndex: 40,
      }
    : {
        width: `${widthPx}px`,
        maxWidth: "96vw",
      };

  const innerContent = (
    <div
      ref={modalContainerRef}
      style={dockStyle}
      className={`jjdr-modal jjdr-code-viewer relative ${
        isDockedActive ? "rounded-[20px]" : "h-[88vh] rounded-[22px]"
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
        lines={lines}
        outlineSymbols={outlineSymbols}
        symbolIndexEnabled={symbolIndexEnabled}
        symbolStatus={symbolStatus}
        onBack={handleGoBack}
        onForward={handleGoForward}
        onOpenOutline={() => {
          setPickerState(null);
          setOutlineOpen(true);
        }}
        onToggleOutlineSidebar={() => setOutlineSidebarOpen((v) => !v)}
        onToggleFind={() => {
          setFindOpen((v) => !v);
          requestAnimationFrame(() => findInputRef.current?.focus());
        }}
        onToggleWordWrap={() => setWordWrap((w) => !w)}
        onToggleDocked={toggleDocked}
        onOpenShortcutGuide={() => openShortcutGuide("code")}
        onReload={() => void loadFile(target.absolutePath, true)}
        onCopyAll={() => {
          if (!fileData) return;
          void navigator.clipboard
            .writeText(fileData.content)
            .then(() => showToast("코드 원문이 복사되었습니다.", "success", 1600));
        }}
        onOpenDefaultApp={() =>
          void openWithDefaultApp(target.absolutePath).catch((err) =>
            showToast(String(err), "error")
          )
        }
        onOpenVsCode={() =>
          void openInVsCode(target.absolutePath, activeLine).catch((err) =>
            showToast(String(err), "error")
          )
        }
        onClose={() => setTarget(null)}
      />

      <CodeTabBar
        tabs={tabMgr.tabs}
        activeTabId={target.absolutePath}
        isCppFile={isCppFile}
        onSelectTab={handleSelectTab}
        onCloseTab={handleCloseTab}
        onToggleCompanion={() => void handleToggleCompanion()}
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
          onToggleCase={() => setFindCase((v) => !v)}
          onToggleWord={() => setFindWord((v) => !v)}
          onToggleRegex={() => setFindRegexMode((v) => !v)}
          onJump={(delta) => {
            if (matchLineIndices.length === 0) return;
            setFindCursor((prev) => {
              const next = (prev + delta + matchLineIndices.length) % matchLineIndices.length;
              rowVirtualizer.scrollToIndex(matchLineIndices[next], { align: "center" });
              return next;
            });
          }}
          onClose={() => setFindOpen(false)}
        />
      )}

      {gotoOpen && (
        <CodeGotoLineBar
          maxLine={lines.length}
          currentLine={activeLine}
          onJumpLine={scrollToLineNumber}
          onClose={() => setGotoOpen(false)}
        />
      )}

      <div className="flex-1 min-h-0 flex overflow-hidden">
        <CodeViewerBody
          scrollParentRef={scrollParentRef}
          rowVirtualizer={rowVirtualizer}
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
          onCopyLineRef={(ln) => {
            setActiveLine(ln);
            const ref = `${target.relativePath}:${ln}`;
            void navigator.clipboard
              .writeText(ref)
              .then(() => showToast(`복사됨: ${ref}`, "success", 1400));
          }}
          onLineClick={handleLineClick}
          onLineMouseMove={handleLineMouseMove}
          onOpenDefaultApp={() =>
            void openWithDefaultApp(target.absolutePath).catch((err) =>
              showToast(String(err), "error")
            )
          }
        />

        {outlineSidebarOpen && (
          <CodeOutlineSidebar
            symbols={outlineSymbols}
            loading={outlineLoading}
            activeLine={activeLine}
            onJumpLine={scrollToLineNumber}
            onClose={() => setOutlineSidebarOpen(false)}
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
          onJump={(rel, ln, col) =>
            navigateToLocation(
              {
                absolutePath: joinFsPath(target.rootPath, rel),
                relativePath: rel,
                projectName: target.projectName,
                rootPath: target.rootPath,
                projectId: target.projectId,
                repoPath: target.repoPath,
                line: ln,
                col,
              },
              true
            )
          }
          onClose={() => setPeekState(null)}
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

      {pickerState && (
        <SymbolPickerPopover
          queryToken={pickerState.token}
          matches={pickerState.matches}
          onSelect={(m) => {
            setPickerState(null);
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
          }}
          onClose={() => setPickerState(null)}
        />
      )}

      {outlineOpen && (
        <CodeOutlinePopover
          fileName={target.relativePath.split("/").pop() ?? target.relativePath}
          symbols={outlineSymbols}
          loading={outlineLoading}
          onJumpLine={(line) => {
            const cur = makeCurrentNavLocation();
            if (cur && cur.line !== line) navHistory.pushLocation(cur, { ...cur, line });
            scrollToLineNumber(line);
          }}
          onClose={() => setOutlineOpen(false)}
        />
      )}

      {hoverState && (
        <SymbolHoverCard
          info={hoverState.info}
          x={hoverState.x}
          y={hoverState.y}
          onJumpDefinition={() => {
            const info = hoverState.info;
            setHoverState(null);
            navigateToLocation(
              {
                absolutePath: joinFsPath(target.rootPath, info.relative_path),
                relativePath: info.relative_path,
                projectName: target.projectName,
                rootPath: target.rootPath,
                projectId: target.projectId,
                repoPath: target.repoPath,
                line: info.line,
              },
              true
            );
          }}
          onFindReferences={() => {
            const tok = hoverState.token;
            setHoverState(null);
            void openPeekTab(tok, "references");
          }}
        />
      )}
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
