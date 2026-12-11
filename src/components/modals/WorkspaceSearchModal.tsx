import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FileSearch,
  FolderGit2,
  HelpCircle,
  Loader2,
  PanelRight,
  Regex,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  openInVsCode,
  openWithDefaultApp,
} from "../../services/tauriBridge";
import { searchWorkspaceTextV2 } from "../../services/tauriSymbolSearchBridge";
import type { WorkspaceTextMatch } from "../../types/domain";
import { normalizePath } from "../../workers/dashboardLogic";
import {
  joinFsPath,
  type WorkspaceSearchHighlightOptions,
} from "../../utils/workspaceSearch";
import { setLastSearchSnapshot } from "../../utils/lastSearchResults";
import { recordRecentFile } from "../../utils/quickOpenMode";
import { WorkspaceSearchFilterBar } from "./workspaceSearch/WorkspaceSearchFilterBar";
import { WorkspaceSearchPreviewPane } from "./workspaceSearch/WorkspaceSearchPreviewPane";
import {
  WorkspaceSearchResultsList,
  type WorkspaceSearchResultsListHandle,
  type WorkspaceSearchVirtualItem,
} from "./workspaceSearch/WorkspaceSearchResultsList";

const SEARCH_HISTORY_KEY = "jjdr.ws_search_history_v1";
const MAX_SEARCH_HISTORY = 15;

function readSearchHistory(): string[] {
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string").slice(0, MAX_SEARCH_HISTORY) : [];
  } catch {
    return [];
  }
}

function recordSearchHistory(q: string): string[] {
  const trimmed = q.trim();
  if (trimmed.length < 2) return readSearchHistory();
  const next = [trimmed, ...readSearchHistory().filter((x) => x !== trimmed)].slice(0, MAX_SEARCH_HISTORY);
  try {
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

interface SearchScope {
  projectId: string;
  projectName: string;
  repoPath: string;
  worktreePath: string;
  branch: string;
}

export const WorkspaceSearchModal = React.memo(function WorkspaceSearchModal() {
  const open = useUiStore((s) => s.workspaceSearchOpen);
  const setOpen = useUiStore((s) => s.setWorkspaceSearchOpen);
  const openShortcutGuide = useUiStore((s) => s.openShortcutGuide);
  const selectedCardKey = useUiStore((s) => s.selectedCardKey);
  const selectedProjectId = useUiStore((s) => s.selectedProjectId);
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const codeViewerTarget = useUiStore((s) => s.codeViewerTarget);
  const setCodeViewerTarget = useUiStore((s) => s.setCodeViewerTarget);
  const showToast = useUiStore((s) => s.showToast);

  const projects = useAppStore((s) => s.projects);
  const worktreesByProject = useAppStore((s) => s.worktreesByProject);

  const scopes = useMemo<SearchScope[]>(() => {
    const out: SearchScope[] = [];
    for (const p of projects) {
      const wts = worktreesByProject[p.id] ?? [];
      if (wts.length > 0) {
        for (const wt of wts) {
          out.push({
            projectId: p.id,
            projectName: p.name,
            repoPath: p.repo_path,
            worktreePath: wt.path,
            branch: wt.branch || (wt.is_main ? p.default_branch || "main" : "wt"),
          });
        }
      } else {
        out.push({
          projectId: p.id,
          projectName: p.name,
          repoPath: p.repo_path,
          worktreePath: p.repo_path,
          branch: p.default_branch || "main",
        });
      }
    }
    return out;
  }, [projects, worktreesByProject]);

  const defaultScope = useMemo<SearchScope | null>(() => {
    if (scopes.length === 0) return null;
    if (codeViewerTarget?.rootPath) {
      const normOpen = normalizePath(codeViewerTarget.rootPath);
      const fromOpen = scopes.find(
        (sc) => normalizePath(sc.worktreePath) === normOpen
      );
      if (fromOpen) return fromOpen;
    }
    if (attachedAddress) {
      const liveSess = useAppStore
        .getState()
        .computed.allSessions.find((s) => s.address === attachedAddress);
      if (liveSess?.projectId) {
        const normWt = normalizePath(liveSess.worktreePath);
        const byAttached =
          scopes.find(
            (sc) =>
              sc.projectId === liveSess.projectId &&
              normalizePath(sc.worktreePath) === normWt
          ) ?? scopes.find((sc) => sc.projectId === liveSess.projectId);
        if (byAttached) return byAttached;
      }
    }
    if (selectedCardKey && selectedCardKey.startsWith("wt::")) {
      const rest = selectedCardKey.slice(4);
      const sepIdx = rest.indexOf("::");
      if (sepIdx > 0) {
        const pid = rest.slice(0, sepIdx);
        const normWt = rest.slice(sepIdx + 2);
        const exact = scopes.find(
          (sc) =>
            sc.projectId === pid && normalizePath(sc.worktreePath) === normWt
        );
        if (exact) return exact;
      }
    }
    if (selectedProjectId) {
      const byProj = scopes.find((sc) => sc.projectId === selectedProjectId);
      if (byProj) return byProj;
    }
    return scopes[0];
  }, [scopes, codeViewerTarget, attachedAddress, selectedCardKey, selectedProjectId]);

  const [scopeKey, setScopeKey] = useState("");
  const [query, setQuery] = useState("");
  const [useRegex, setUseRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [includeGlobs, setIncludeGlobs] = useState("");
  const [excludeGlobs, setExcludeGlobs] = useState("");
  const [scopeMode, setScopeMode] = useState<"all" | "git_diff">("all");
  const [codeOnly, setCodeOnly] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [showPreview, setShowPreview] = useState(true);
  const [history, setHistory] = useState<string[]>(() => readSearchHistory());
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>({});

  const [matches, setMatches] = useState<WorkspaceTextMatch[]>([]);
  const [appliedQuery, setAppliedQuery] = useState("");
  const [appliedSearchOpts, setAppliedSearchOpts] = useState<WorkspaceSearchHighlightOptions>({
    useRegex: false,
    caseSensitive: false,
    wholeWord: false,
  });
  const [truncated, setTruncated] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [regexError, setRegexError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const resultsListRef = useRef<WorkspaceSearchResultsListHandle>(null);
  const reqGenRef = useRef(0);
  const didInitOpenRef = useRef(false);

  const activeScope = useMemo<SearchScope | null>(() => {
    if (!scopeKey) return defaultScope;
    return (
      scopes.find(
        (sc) =>
          `${sc.projectId}::${normalizePath(sc.worktreePath)}` === scopeKey
      ) ?? defaultScope
    );
  }, [scopeKey, scopes, defaultScope]);
  const activeScopeRef = useRef(activeScope);
  activeScopeRef.current = activeScope;

  // Reset scope & focus input only on open transition (clear matches on close to hold 0 KB when closed)
  useEffect(() => {
    if (!open) {
      didInitOpenRef.current = false;
      setMatches([]);
      setTruncated(false);
      setRegexError(null);
      setLoading(false);
      return;
    }
    if (didInitOpenRef.current) return;
    didInitOpenRef.current = true;
    if (defaultScope) {
      setScopeKey(
        `${defaultScope.projectId}::${normalizePath(defaultScope.worktreePath)}`
      );
    } else {
      setScopeKey("");
    }
    const sel = window.getSelection()?.toString().trim() ?? "";
    if (sel && !sel.includes("\n") && sel.length <= 80) {
      setQuery(sel);
    }
    setRegexError(null);
    setActiveIdx(0);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [open, defaultScope]);

  const activeRootPath = activeScope?.worktreePath ?? "";

  // Debounced native git grep search (depends only on primitive `activeRootPath` so store ticks never cancel typing)
  useEffect(() => {
    if (!open || !activeRootPath) return;
    const trimmed = query.trim();
    const gen = ++reqGenRef.current;
    if (!trimmed) {
      setMatches([]);
      setTruncated(false);
      setRegexError(null);
      setLoading(false);
      return;
    }

    const delay = trimmed.length < 2 ? 320 : 160;
    const timer = setTimeout(() => {
      setLoading(true);
      void searchWorkspaceTextV2({
        rootPath: activeRootPath,
        query: trimmed,
        useRegex,
        caseSensitive,
        wholeWord,
        maxResults: 400,
        includeGlobs,
        excludeGlobs,
        scopeMode,
        codeOnly,
      })
        .then((res) => {
          if (gen !== reqGenRef.current) return;
          setMatches(res.matches);
          setAppliedQuery(trimmed);
          setAppliedSearchOpts({ useRegex, caseSensitive, wholeWord });
          setCollapsedFiles({});
          setTruncated(res.truncated);
          setElapsedMs(res.elapsed_ms);
          setRegexError(res.regex_error ?? null);
          setActiveIdx(0);
          resultsListRef.current?.scrollToTop();
          const curScope = activeScopeRef.current;
          if (res.matches.length > 0 && curScope) {
            setHistory(recordSearchHistory(trimmed));
            setLastSearchSnapshot({
              query: trimmed,
              projectId: curScope.projectId,
              projectName: curScope.projectName,
              repoPath: curScope.repoPath,
              rootPath: curScope.worktreePath,
              branch: curScope.branch,
              matches: res.matches,
            });
          }
        })
        .catch((err) => {
          if (gen !== reqGenRef.current) return;
          setMatches([]);
          setRegexError(String(err));
        })
        .finally(() => {
          if (gen === reqGenRef.current) setLoading(false);
        });
    }, delay);

    return () => clearTimeout(timer);
  }, [
    open,
    activeRootPath,
    query,
    useRegex,
    caseSensitive,
    wholeWord,
    includeGlobs,
    excludeGlobs,
    scopeMode,
    codeOnly,
  ]);

  // Build collapsible file-grouped flat list for @tanstack/react-virtual
  const flatItems = useMemo<WorkspaceSearchVirtualItem[]>(() => {
    if (matches.length === 0) return [];
    const grouped = new Map<string, Array<{ match: WorkspaceTextMatch; matchIdx: number }>>();
    matches.forEach((m, idx) => {
      const list = grouped.get(m.relative_path);
      if (list) list.push({ match: m, matchIdx: idx });
      else grouped.set(m.relative_path, [{ match: m, matchIdx: idx }]);
    });
    const out: WorkspaceSearchVirtualItem[] = [];
    for (const [relPath, list] of grouped.entries()) {
      const collapsed = Boolean(collapsedFiles[relPath]);
      out.push({ kind: "header", relativePath: relPath, count: list.length, collapsed });
      if (!collapsed) {
        for (const entry of list) {
          out.push({ kind: "match", match: entry.match, matchIdx: entry.matchIdx });
        }
      }
    }
    return out;
  }, [matches, collapsedFiles]);

  const handleToggleCollapse = useCallback((relativePath: string) => {
    setCollapsedFiles((prev) => ({
      ...prev,
      [relativePath]: !prev[relativePath],
    }));
  }, []);

  const handleToggleCodeOnly = useCallback(() => setCodeOnly((v) => !v), []);
  const handlePickHistory = useCallback((q: string) => setQuery(q), []);

  const openMatch = useCallback(
    async (match: WorkspaceTextMatch, isShift: boolean) => {
      if (!activeScope) return;
      const absPath = joinFsPath(activeScope.worktreePath, match.relative_path);
      recordRecentFile({
        projectId: activeScope.projectId,
        rootPath: activeScope.worktreePath,
        relativePath: match.relative_path,
      });
      setOpen(false);
      if (isShift) {
        try {
          await openWithDefaultApp(absPath);
        } catch (err) {
          showToast(`기본 앱 열기 실패: ${String(err)}`, "error");
        }
        return;
      }
      setCodeViewerTarget({
        absolutePath: absPath,
        relativePath: match.relative_path,
        projectName: `${activeScope.projectName} / ${activeScope.branch}`,
        rootPath: activeScope.worktreePath,
        projectId: activeScope.projectId,
        repoPath: activeScope.repoPath,
        initialLine: match.line,
        initialCol: match.col,
      });
    },
    [activeScope, setOpen, setCodeViewerTarget, showToast]
  );

  const openMatchInVsCode = useCallback(
    async (match: WorkspaceTextMatch) => {
      if (!activeScope) return;
      const absPath = joinFsPath(activeScope.worktreePath, match.relative_path);
      setOpen(false);
      try {
        await openInVsCode(absPath, match.line);
      } catch (err) {
        showToast(`VS Code 열기 실패: ${String(err)}`, "error");
      }
    },
    [activeScope, setOpen, showToast]
  );

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => {
        const next = Math.min(i + 1, Math.max(0, matches.length - 1));
        resultsListRef.current?.scrollToMatchIdx(next);
        return next;
      });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => {
        const next = Math.max(0, i - 1);
        resultsListRef.current?.scrollToMatchIdx(next);
        return next;
      });
    } else if (e.key === "Enter") {
      e.preventDefault();
      const picked = matches[activeIdx];
      if (picked) {
        void openMatch(picked, e.shiftKey);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    } else if (e.altKey && (e.key.toLowerCase() === "r" || e.code === "KeyR")) {
      e.preventDefault();
      setUseRegex((v) => !v);
    } else if (e.altKey && (e.key.toLowerCase() === "c" || e.code === "KeyC")) {
      e.preventDefault();
      setCaseSensitive((v) => !v);
    } else if (e.altKey && (e.key.toLowerCase() === "w" || e.code === "KeyW")) {
      e.preventDefault();
      setWholeWord((v) => !v);
    }
  };

  return (
    <div
      onClick={() => setOpen(false)}
      className="fixed inset-0 z-[60] flex items-start justify-center pt-16 px-4"
      style={{ background: "var(--modal-overlay)" }}
    >
      {/* Explicit height (`h-[min(76vh,680px)]`) guarantees non-zero viewport height for @tanstack/react-virtual */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`jjdr-modal w-full ${
          showPreview ? "max-w-5xl" : "max-w-3xl"
        } h-[min(80vh,720px)] rounded-[22px] overflow-hidden flex flex-col`}
      >
        {/* Top Scope Strip */}
        <div
          className="px-4 py-2 flex items-center justify-between gap-2 text-[11px] shrink-0"
          style={{
            background: "var(--modal-footer)",
            borderBottom: "1px solid var(--divider)",
          }}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <FolderGit2
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            {scopes.length > 0 ? (
              <select
                value={
                  activeScope
                    ? `${activeScope.projectId}::${normalizePath(activeScope.worktreePath)}`
                    : ""
                }
                onChange={(e) => setScopeKey(e.target.value)}
                className="bg-transparent font-mono-code font-semibold text-xs outline-none truncate cursor-pointer"
                style={{ color: "var(--text-primary)" }}
              >
                {scopes.map((sc) => {
                  const key = `${sc.projectId}::${normalizePath(sc.worktreePath)}`;
                  return (
                    <option
                      key={key}
                      value={key}
                      style={{
                        background: "var(--modal-bg)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {sc.projectName} / {sc.branch}
                    </option>
                  );
                })}
              </select>
            ) : (
              <span style={{ color: "var(--text-muted)" }}>
                등록된 프로젝트 없음
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span
              className="font-mono-code tabular-nums shrink-0"
              style={{ color: "var(--text-faint)" }}
            >
              {loading
                ? "검색 중..."
                : matches.length > 0
                ? `${matches.length.toLocaleString()}건${truncated ? "+" : ""} · ${elapsedMs}ms`
                : "Ctrl+Shift+F 전체 단어/정규식 찾기"}
            </span>
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              title="포함/제외 Glob · Git Diff · 코드만 필터 토글"
              className={`jjdr-pill p-1 rounded-full cursor-pointer ${
                showFilters || includeGlobs || excludeGlobs || scopeMode === "git_diff" || codeOnly
                  ? "jjdr-pill-active"
                  : ""
              }`}
              style={{ color: "var(--text-secondary)" }}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setShowPreview((v) => !v)}
              title="우측 코드 컨텍스트 프리뷰 토글"
              className={`jjdr-pill p-1 rounded-full cursor-pointer ${
                showPreview ? "jjdr-pill-active" : ""
              }`}
              style={{ color: "var(--text-secondary)" }}
            >
              <PanelRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => openShortcutGuide("code")}
              title="코드·심볼 탐색 단축키 가이드 (Ctrl+/)"
              className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <HelpCircle className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              title="닫기 (Esc)"
              className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Search Input + Option Toggles */}
        <div
          className="flex items-center gap-2 px-4 py-3 shrink-0"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <FileSearch
            className="w-4 h-4 shrink-0"
            style={{ color: "var(--accent)" }}
          />
          <input
            ref={inputRef}
            data-jjdr-ws-search-input="true"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              activeScope
                ? `${activeScope.projectName} / ${activeScope.branch} 전체 텍스트·정규식 검색...`
                : "프로젝트 전체에서 단어 또는 정규식 검색..."
            }
            className="flex-1 bg-transparent outline-none font-mono-code text-sm"
            style={{ color: "var(--text-primary)" }}
          />
          {loading && (
            <Loader2
              className="w-4 h-4 animate-spin shrink-0"
              style={{ color: "var(--accent)" }}
            />
          )}
          <button
            type="button"
            onClick={() => setCaseSensitive((v) => !v)}
            title="대소문자 구분 (Alt+C)"
            className={`jjdr-pill px-2 py-0.5 rounded-md font-mono-code text-[11px] font-bold cursor-pointer ${
              caseSensitive ? "jjdr-pill-active" : ""
            }`}
            style={caseSensitive ? undefined : { color: "var(--text-muted)" }}
          >
            Aa
          </button>
          <button
            type="button"
            onClick={() => setWholeWord((v) => !v)}
            title="단어 단위 일치 (Alt+W)"
            className={`jjdr-pill px-2 py-0.5 rounded-md font-mono-code text-[11px] font-bold cursor-pointer ${
              wholeWord ? "jjdr-pill-active" : ""
            }`}
            style={wholeWord ? undefined : { color: "var(--text-muted)" }}
          >
            ab
          </button>
          <button
            type="button"
            onClick={() => setUseRegex((v) => !v)}
            title="정규식 사용 (Alt+R)"
            className={`jjdr-pill inline-flex items-center px-2 py-0.5 rounded-md font-mono-code text-[11px] font-bold cursor-pointer ${
              useRegex ? "jjdr-pill-active" : ""
            }`}
            style={useRegex ? undefined : { color: "var(--text-muted)" }}
          >
            <Regex className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Collapsible Glob / Git Diff / Code-Only Filter Bar */}
        {showFilters && (
          <WorkspaceSearchFilterBar
            includeGlobs={includeGlobs}
            excludeGlobs={excludeGlobs}
            scopeMode={scopeMode}
            codeOnly={codeOnly}
            history={history}
            onChangeIncludeGlobs={setIncludeGlobs}
            onChangeExcludeGlobs={setExcludeGlobs}
            onChangeScopeMode={setScopeMode}
            onToggleCodeOnly={handleToggleCodeOnly}
            onPickHistory={handlePickHistory}
          />
        )}

        {/* Regex Error */}
        {regexError && (
          <div
            className="px-4 py-1.5 text-[11px] font-mono-code shrink-0"
            style={{
              background: "var(--action-soft)",
              color: "var(--action-fg)",
              borderBottom: "1px solid var(--action-border)",
            }}
          >
            검색 오류: {regexError}
          </div>
        )}

        {/* Results + Optional Right Context Preview Pane */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <WorkspaceSearchResultsList
            ref={resultsListRef}
            hasActiveScope={Boolean(activeScope)}
            hasQuery={Boolean(query.trim())}
            loading={loading}
            regexError={regexError}
            matchesLength={matches.length}
            flatItems={flatItems}
            activeIdx={activeIdx}
            appliedQuery={appliedQuery}
            appliedSearchOpts={appliedSearchOpts}
            onToggleCollapse={handleToggleCollapse}
            onHoverIdx={setActiveIdx}
            onOpen={openMatch}
            onOpenVsCode={openMatchInVsCode}
          />
        {showPreview && (
          <WorkspaceSearchPreviewPane
            absPath={
              activeScope && matches[activeIdx]
                ? joinFsPath(activeScope.worktreePath, matches[activeIdx].relative_path)
                : null
            }
            relativePath={matches[activeIdx]?.relative_path ?? null}
            targetLine={matches[activeIdx]?.line ?? null}
          />
        )}
        </div>

        {/* Footer */}
        <div
          className="px-4 py-2 flex items-center justify-between text-[10.5px] font-mono-code shrink-0"
          style={{
            background: "var(--modal-footer)",
            borderTop: "1px solid var(--divider)",
            color: "var(--text-muted)",
          }}
        >
          <span>
            {truncated
              ? "최대 400건까지 표시됨 · 검색어를 더 구체적으로 입력하세요"
              : "git grep 고속 검색 (.gitignore 자동 제외)"}
          </span>
          <span>Enter 코드뷰어 점프 · Shift+Enter 기본 앱 · Alt+R 정규식 · Esc 닫기</span>
        </div>
      </div>
    </div>
  );
});
