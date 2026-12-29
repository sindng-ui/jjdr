import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Code2,
  Columns2,
  Copy,
  ExternalLink,
  FileText,
  FolderOpen,
  ListTree,
  LogOut,
  RefreshCw,
  Search,
  Send,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  openInVsCode,
  openWithDefaultApp,
  readLocalImageDataUrl,
  readTextFile,
  sendTerminalText,
  type TextFileContent,
} from "../../services/tauriBridge";
import {
  closeDocTerminalSplitMode,
  toggleDocTerminalSplitMode,
} from "../../utils/docSplitWorkspace";
import { type MarkdownRenderResult } from "../../utils/markdownRenderer";
import { renderMarkdownDocumentAsync } from "../../utils/markdownWorkerClient";
import {
  applyFindHighlights,
  clearFindHighlights,
  setActiveFindMark,
} from "../../utils/markdownFind";
import { useMarkdownViewerNav } from "../../hooks/useMarkdownViewerNav";
import { useResizableModalWidth } from "../../hooks/useResizableModalWidth";
import { MermaidBlock } from "./markdownViewer/MermaidBlock";
import { MarkdownFindBar } from "./markdownViewer/MarkdownFindBar";
import { MarkdownTocPanel } from "./markdownViewer/MarkdownTocPanel";
import "../../styles/githubMarkdown.css";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const MERMAID_SLOT_RE = /<div class="md-mermaid-slot" data-mermaid-idx="(\d+)"><\/div>/g;

/**
 * Memoized segment renderer: prevents React from re-applying `dangerouslySetInnerHTML`
 * during Ctrl+F find-bar updates, preserving DOM `<mark>` highlights and Mermaid SVGs.
 */
const MarkdownSegments = React.memo(function MarkdownSegments({
  rendered,
}: {
  rendered: MarkdownRenderResult;
}) {
  const parts = useMemo(() => {
    const out: Array<{ kind: "html"; html: string } | { kind: "mermaid"; idx: number }> = [];
    let lastIdx = 0;
    MERMAID_SLOT_RE.lastIndex = 0;
    let m: RegExpExecArray | null = MERMAID_SLOT_RE.exec(rendered.html);
    while (m) {
      if (m.index > lastIdx) {
        out.push({ kind: "html", html: rendered.html.slice(lastIdx, m.index) });
      }
      out.push({ kind: "mermaid", idx: Number(m[1]) });
      lastIdx = m.index + m[0].length;
      m = MERMAID_SLOT_RE.exec(rendered.html);
    }
    if (lastIdx < rendered.html.length) {
      out.push({ kind: "html", html: rendered.html.slice(lastIdx) });
    }
    return out;
  }, [rendered]);

  return (
    <>
      {parts.map((part, i) =>
        part.kind === "mermaid" ? (
          <MermaidBlock
            key={`mmd-${part.idx}`}
            code={rendered.mermaidBlocks[part.idx] ?? ""}
          />
        ) : (
          <div
            key={`seg-${i}`}
            className="contents"
            dangerouslySetInnerHTML={{ __html: part.html }}
          />
        )
      )}
    </>
  );
});

export interface MarkdownViewerModalProps {
  inlineMode?: boolean;
  embeddedInFlow?: boolean;
  reloadNonce?: number;
}

export const MarkdownViewerModal = React.memo(function MarkdownViewerModal({
  inlineMode = false,
  embeddedInFlow = false,
  reloadNonce = 0,
}: MarkdownViewerModalProps) {
  const target = useUiStore((s) => s.markdownViewerTarget);
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const isReviewOnly = useAppStore(
    (s) => s.settings.app_mode === "review_only"
  );

  const modalCardRef = useRef<HTMLDivElement>(null);
  const { widthPx, resizing, startResize, resetWidth } =
    useResizableModalWidth(modalCardRef);

  const [fileData, setFileData] = useState<TextFileContent | null>(null);
  const [rendered, setRendered] = useState<MarkdownRenderResult>({
    html: "",
    mermaidBlocks: [],
    headings: [],
  });
  const [rendering, setRendering] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // In-document Ctrl+F search state
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matchCount, setMatchCount] = useState(0);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const findInputRef = useRef<HTMLInputElement>(null);
  const marksRef = useRef<HTMLElement[]>([]);

  // TOC sidebar toggle & active heading highlight
  const [tocOpen, setTocOpen] = useState(false);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);

  const scrollBodyRef = useRef<HTMLDivElement>(null);
  const mdBodyRef = useRef<HTMLDivElement>(null);
  const localImgCacheRef = useRef<Map<string, string>>(new Map());
  const loadGenRef = useRef(0);

  const loadFile = useCallback(async (absPath: string) => {
    const gen = ++loadGenRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await readTextFile(absPath);
      if (gen !== loadGenRef.current) return;
      setFileData(data);
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      setError(String(err));
      setFileData(null);
    } finally {
      if (gen === loadGenRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    localImgCacheRef.current.clear();
    if (!target) {
      loadGenRef.current += 1;
      setFileData(null);
      setRendered({ html: "", mermaidBlocks: [], headings: [] });
      setRendering(false);
      setFindOpen(false);
      setFindQuery("");
      setMatchCount(0);
      setActiveMatchIdx(0);
      setTocOpen(false);
      setActiveHeadingId(null);
      marksRef.current = [];
      return;
    }
    void loadFile(target.absolutePath);
  }, [target, loadFile, reloadNonce]);

  // Compile & sanitize Markdown (sync for <32KB, offloaded to Web Worker for >=32KB)
  useEffect(() => {
    if (!fileData) {
      setRendered({ html: "", mermaidBlocks: [], headings: [] });
      setRendering(false);
      return;
    }
    const ctrl = new AbortController();
    setRendering(true);
    void renderMarkdownDocumentAsync(fileData.content, ctrl.signal)
      .then((res) => {
        if (ctrl.signal.aborted) return;
        setRendered(res);
        setRendering(false);
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setError(String(err));
        setRendering(false);
      });
    return () => {
      ctrl.abort();
    };
  }, [fileData]);

  // Resolve local relative images lazily via IntersectionObserver + bounded concurrency (4)
  useEffect(() => {
    if (!target || !mdBodyRef.current || !rendered.html) return;
    let cancelled = false;
    const imgs = Array.from(
      mdBodyRef.current.querySelectorAll<HTMLImageElement>(
        "img[data-local-img-src]"
      )
    );
    if (imgs.length === 0) return;

    const MAX_CONCURRENT = 4;
    let activeCount = 0;
    const queue: HTMLImageElement[] = [];
    const queuedSet = new WeakSet<HTMLImageElement>();

    const pump = () => {
      while (!cancelled && activeCount < MAX_CONCURRENT && queue.length > 0) {
        const img = queue.shift()!;
        const relSrc = img.dataset.localImgSrc;
        if (!relSrc) continue;
        const cacheKey = `${target.absolutePath}::${relSrc}`;
        const cached = localImgCacheRef.current.get(cacheKey);
        if (cached) {
          img.src = cached;
          continue;
        }
        activeCount += 1;
        void readLocalImageDataUrl(target.absolutePath, relSrc, target.rootPath)
          .then((dataUrl) => {
            if (cancelled || !dataUrl) return;
            if (localImgCacheRef.current.size >= 40) {
              const oldest = localImgCacheRef.current.keys().next().value;
              if (oldest !== undefined) localImgCacheRef.current.delete(oldest);
            }
            localImgCacheRef.current.set(cacheKey, dataUrl);
            img.src = dataUrl;
          })
          .catch(() => {
            // Keep alt text cleanly if local image does not exist
          })
          .finally(() => {
            activeCount = Math.max(0, activeCount - 1);
            pump();
          });
      }
    };

    const enqueueImg = (img: HTMLImageElement) => {
      if (queuedSet.has(img)) return;
      queuedSet.add(img);
      queue.push(img);
      pump();
    };

    if (typeof IntersectionObserver === "undefined") {
      imgs.forEach(enqueueImg);
      return () => {
        cancelled = true;
      };
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const img = entry.target as HTMLImageElement;
            observer.unobserve(img);
            enqueueImg(img);
          }
        }
      },
      {
        root: scrollBodyRef.current,
        rootMargin: "240px 0px",
      }
    );
    imgs.forEach((img) => observer.observe(img));
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [rendered, target]);

  // Apply / clear DOM find highlights whenever find state changes
  useEffect(() => {
    const container = mdBodyRef.current;
    if (!container) return;
    if (!findOpen || !findQuery) {
      clearFindHighlights(container);
      marksRef.current = [];
      setMatchCount(0);
      setActiveMatchIdx(0);
      return;
    }
    const timer = window.setTimeout(() => {
      const marks = applyFindHighlights(container, findQuery, caseSensitive);
      marksRef.current = marks;
      setMatchCount(marks.length);
      setActiveMatchIdx(0);
      if (marks.length > 0) {
        setActiveFindMark(marks, 0, true);
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [findOpen, findQuery, caseSensitive, rendered]);

  useEffect(() => {
    if (!findOpen || marksRef.current.length === 0) return;
    const idx = activeMatchIdx % marksRef.current.length;
    setActiveFindMark(marksRef.current, idx, true);
  }, [activeMatchIdx, findOpen]);

  const jumpFind = useCallback((delta: 1 | -1) => {
    const total = marksRef.current.length;
    if (total === 0) return;
    setActiveMatchIdx((prev) => (prev + delta + total) % total);
  }, []);

  const handleToggleCase = useCallback(() => setCaseSensitive((v) => !v), []);
  const handlePrevFind = useCallback(() => jumpFind(-1), [jumpFind]);
  const handleNextFind = useCallback(() => jumpFind(1), [jumpFind]);
  const handleCloseFind = useCallback(() => setFindOpen(false), []);
  const handleCloseToc = useCallback(() => setTocOpen(false), []);

  const jumpToHeadingId = useCallback((rawId: string) => {
    const body = mdBodyRef.current;
    if (!body) return;
    let decoded = rawId;
    try {
      decoded = decodeURIComponent(rawId);
    } catch {
      // keep raw
    }
    const headingEl =
      body.querySelector<HTMLElement>(`[id="${CSS.escape(decoded)}"]`) ??
      body.querySelector<HTMLElement>(`[id="${CSS.escape(decoded.toLowerCase())}"]`);
    if (headingEl) {
      setActiveHeadingId(headingEl.id);
      headingEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);

  const { canBack, canForward, goHistory, handleAnchorLink } = useMarkdownViewerNav({
    target,
    renderedHtml: rendered.html,
    rendering,
    scrollBodyRef,
    jumpToHeadingId,
  });

  // Keyboard shortcuts inside MarkdownViewerModal (Ctrl+F, Alt+Left/Right, layered Esc)
  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const uiState = useUiStore.getState();
      if (uiState.workspaceSearchOpen || uiState.quickFileOpen) return;
      if (inlineMode && (e.target as HTMLElement | null)?.closest(".xterm") !== null) {
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.key === "ArrowLeft" && canBack) {
          e.preventDefault();
          e.stopPropagation();
          goHistory(-1);
          return;
        }
        if (e.key === "ArrowRight" && canForward) {
          e.preventDefault();
          e.stopPropagation();
          goHistory(1);
          return;
        }
      }

      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        (e.key.toLowerCase() === "f" || e.code === "KeyF")
      ) {
        e.preventDefault();
        e.stopPropagation();
        setFindOpen(true);
        requestAnimationFrame(() => {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        });
        return;
      }

      if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (document.querySelector("[data-md-mermaid-zoom='true']")) {
          return;
        }
        if (findOpen) {
          e.preventDefault();
          e.stopPropagation();
          setFindOpen(false);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [target, findOpen, inlineMode, canBack, canForward, goHistory]);

  const handleSendToAi = useCallback(async () => {
    if (!target) return;
    const sel = window.getSelection()?.toString().trim() ?? "";
    const payload = sel
      ? `\`${target.relativePath}\`\n> ${sel.slice(0, 1600).replace(/\r?\n/g, "\n> ")}\n`
      : `@${target.relativePath} `;
    if (attachedAddress) {
      const term = useAppStore.getState().terminals[attachedAddress];
      if (term?.state === "live") {
        try {
          await sendTerminalText(attachedAddress, payload, false);
          useUiStore.getState().setTerminalDrawerOpen(true);
          useUiStore.getState().requestTerminalFocus();
          useUiStore
            .getState()
            .showToast(`AI 터미널에 전달됨 (@${target.relativePath})`, "success", 1600);
          return;
        } catch {
          // fallback to clipboard
        }
      }
    }
    await navigator.clipboard.writeText(payload).catch(() => {});
    useUiStore
      .getState()
      .showToast(`클립보드에 복사됨 (@${target.relativePath})`, "info", 1600);
  }, [target, attachedAddress]);

  if (!target) return null;

  const handleBodyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement | null;
    if (!el) return;

    const btn = el.closest<HTMLButtonElement>("[data-copy-code]");
    if (btn) {
      const codeText =
        btn.closest(".md-code-block")?.querySelector("pre code")?.textContent ??
        "";
      if (!codeText) return;
      void navigator.clipboard.writeText(codeText).then(() => {
        const prev = btn.textContent;
        btn.textContent = "Copied!";
        setTimeout(() => {
          btn.textContent = prev || "Copy";
        }, 1200);
      });
      return;
    }

    const anchor = el.closest<HTMLAnchorElement>("a[href]");
    if (anchor) {
      e.preventDefault();
      e.stopPropagation();
      handleAnchorLink(anchor.getAttribute("href") ?? "");
    }
  };

  const handleBodyAuxClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement | null;
    const anchor = el?.closest<HTMLAnchorElement>("a[href]");
    if (anchor) {
      e.preventDefault();
      e.stopPropagation();
      if (e.button === 1) {
        handleAnchorLink(anchor.getAttribute("href") ?? "");
      }
    }
  };

  const innerCard = (
    <div
      ref={modalCardRef}
      data-md-find-open={findOpen ? "true" : undefined}
      tabIndex={-1}
      style={
        embeddedInFlow
          ? { background: "var(--stage-solid)" }
          : inlineMode
          ? undefined
          : { width: `${widthPx}px`, maxWidth: "96vw" }
      }
      className={`${embeddedInFlow ? "" : "jjdr-modal"} relative overflow-hidden flex flex-col outline-none ${
        embeddedInFlow
          ? "w-full h-full"
          : inlineMode
          ? "w-full h-full rounded-[18px]"
          : "h-[88vh] rounded-[22px]"
      }`}
    >
      {/* Left & Right Drag-to-Resize Handles (modal mode only, stored in localStorage) */}
      {!inlineMode && (
        <>
          <div
            onPointerDown={(e) => startResize("left", e)}
            onDoubleClick={resetWidth}
            title="드래그하여 뷰어 너비 조절 · 더블클릭으로 기본 너비 복원"
            className="absolute left-0 top-12 bottom-4 w-2 z-20 cursor-col-resize group flex items-center justify-center"
          >
            <div
              className="w-0.5 h-16 rounded-full transition-transform group-hover:scale-x-200 group-hover:scale-y-150"
              style={{
                background: resizing ? "var(--accent)" : "var(--pill-border)",
                opacity: resizing ? 1 : 0.45,
              }}
            />
          </div>
          <div
            onPointerDown={(e) => startResize("right", e)}
            onDoubleClick={resetWidth}
            title="드래그하여 뷰어 너비 조절 · 더블클릭으로 기본 너비 복원"
            className="absolute right-0 top-12 bottom-4 w-2 z-20 cursor-col-resize group flex items-center justify-center"
          >
            <div
              className="w-0.5 h-16 rounded-full transition-transform group-hover:scale-x-200 group-hover:scale-y-150"
              style={{
                background: resizing ? "var(--accent)" : "var(--pill-border)",
                opacity: resizing ? 1 : 0.45,
              }}
            />
          </div>
        </>
      )}

        {/* Header */}
        <div
          className="px-5 py-3.5 flex items-center justify-between gap-3 shrink-0"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {(canBack || canForward) && (
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  disabled={!canBack}
                  onClick={() => goHistory(-1)}
                  title="이전 문서 (Alt+←)"
                  aria-label="이전 문서"
                  className="jjdr-pill p-1 rounded-full cursor-pointer disabled:opacity-35 disabled:cursor-default"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={!canForward}
                  onClick={() => goHistory(1)}
                  title="다음 문서 (Alt+→)"
                  aria-label="다음 문서"
                  className="jjdr-pill p-1 rounded-full cursor-pointer disabled:opacity-35 disabled:cursor-default"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            <FileText
              className="w-4 h-4 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="text-sm font-bold font-mono-code truncate"
                  style={{ color: "var(--text-primary)" }}
                >
                  {target.relativePath}
                </span>
                {fileData && (
                  <span
                    className="text-[11px] font-mono-code px-2 py-0.5 rounded-full shrink-0"
                    style={{
                      background: "var(--pill-bg)",
                      color: "var(--text-muted)",
                    }}
                  >
                    {formatBytes(fileData.size_bytes)}
                  </span>
                )}
              </div>
              <div
                className="text-[11px] font-mono-code truncate"
                style={{ color: "var(--text-faint)" }}
              >
                {target.projectName} · {target.absolutePath}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {inlineMode && !embeddedInFlow && (
              <button
                type="button"
                onClick={() => useUiStore.getState().openQuickOpen("files")}
                title="다른 파일로 변경 (Ctrl+P)"
                className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                <FolderOpen className="w-3 h-3" />
                <span>Ctrl+P</span>
              </button>
            )}
            {!inlineMode && !embeddedInFlow && !isReviewOnly && (
              <button
                type="button"
                onClick={() => toggleDocTerminalSplitMode()}
                title="현재 문서를 왼쪽에 두고 오른쪽에 터미널 붙이기 (Alt+W)"
                className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
                style={{
                  background: "var(--accent-soft)",
                  border: "1px solid var(--accent-border)",
                  color: "var(--accent)",
                }}
              >
                <Columns2 className="w-3 h-3" />
                <span>우측 터미널</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleSendToAi()}
              title={
                attachedAddress
                  ? "문서 경로(@path) 또는 선택 텍스트를 연결된 AI 터미널에 전송"
                  : "문서 경로(@path) 또는 선택 텍스트를 클립보드에 복사"
              }
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer"
              style={{ color: "var(--accent)" }}
            >
              <Send className="w-3 h-3" />
              <span>AI 전송</span>
            </button>
            <button
              type="button"
              disabled={rendered.headings.length === 0}
              onClick={() => setTocOpen((v) => !v)}
              title="목차 (Table of Contents)"
              className={`jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] cursor-pointer disabled:opacity-40 ${
                tocOpen ? "jjdr-pill-active font-semibold" : ""
              }`}
              style={tocOpen ? undefined : { color: "var(--text-secondary)" }}
            >
              <ListTree className="w-3 h-3" />
              <span>목차</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setFindOpen((v) => !v);
                requestAnimationFrame(() => {
                  findInputRef.current?.focus();
                  findInputRef.current?.select();
                });
              }}
              title="문서 내 검색 (Ctrl+F)"
              className={`jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] cursor-pointer ${
                findOpen ? "jjdr-pill-active font-semibold" : ""
              }`}
              style={findOpen ? undefined : { color: "var(--text-secondary)" }}
            >
              <Search className="w-3 h-3" />
              <span>찾기</span>
            </button>
            <button
              type="button"
              onClick={() => void loadFile(target.absolutePath)}
              title="새로고침"
              className="jjdr-pill p-1.5 rounded-full cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>
            <button
              type="button"
              onClick={() => {
                if (!fileData) return;
                void navigator.clipboard
                  .writeText(fileData.content)
                  .then(() =>
                    useUiStore
                      .getState()
                      .showToast("Markdown 원문이 복사되었습니다.", "success")
                  );
              }}
              title="원문 복사"
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <Copy className="w-3 h-3" />
              <span>복사</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void openWithDefaultApp(target.absolutePath).catch((err) =>
                  useUiStore.getState().showToast(String(err), "error")
                )
              }
              title="기본 앱으로 열기"
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <ExternalLink className="w-3 h-3" />
              <span>기본 앱</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void openInVsCode(target.absolutePath).catch((err) =>
                  useUiStore.getState().showToast(String(err), "error")
                )
              }
              title="VS Code에서 열기"
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <Code2 className="w-3 h-3" />
              <span>VS Code</span>
            </button>
            {inlineMode && !embeddedInFlow && (
              <button
                type="button"
                onClick={() => closeDocTerminalSplitMode()}
                title="좌문서|우터미널 모드 나가기 (Alt+W)"
                className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                <LogOut className="w-3 h-3" />
                <span>Alt+W</span>
              </button>
            )}
            {!embeddedInFlow && (
              <button
                type="button"
                onClick={() => useUiStore.getState().setMarkdownViewerTarget(null)}
                title={inlineMode ? "파일 목록으로 돌아가기 (Esc)" : "닫기 (Esc)"}
                className="p-1.5 rounded-full hover:bg-black/15 cursor-pointer"
                style={{ color: "var(--text-muted)" }}
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Ctrl+F Find Bar */}
        {findOpen && (
          <MarkdownFindBar
            inputRef={findInputRef}
            query={findQuery}
            caseSensitive={caseSensitive}
            matchCount={matchCount}
            activeIndex={activeMatchIdx}
            onChangeQuery={setFindQuery}
            onToggleCase={handleToggleCase}
            onPrev={handlePrevFind}
            onNext={handleNextFind}
            onClose={handleCloseFind}
          />
        )}

        {/* Main Split: Optional TOC Sidebar + GitHub-Style Markdown Body */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {tocOpen && rendered.headings.length > 0 && (
            <MarkdownTocPanel
              headings={rendered.headings}
              activeId={activeHeadingId}
              onJumpHeading={jumpToHeadingId}
              onClose={handleCloseToc}
            />
          )}

          <div
            ref={scrollBodyRef}
            className="flex-1 min-w-0 min-h-0 overflow-y-auto px-8 py-6"
          >
            {error ? (
              <div
                className="p-4 rounded-2xl text-xs"
                style={{
                  background: "var(--action-soft)",
                  border: "1px solid var(--action-border)",
                  color: "var(--action-fg)",
                }}
              >
                {error}
              </div>
            ) : (loading && !fileData) || (rendering && !rendered.html) ? (
              <div
                className="py-12 text-center text-xs"
                style={{ color: "var(--text-muted)" }}
              >
                {rendering ? "대용량 문서 렌더링 중..." : "불러오는 중..."}
              </div>
            ) : (
              <article className="w-full max-w-none">
                {fileData?.truncated && (
                  <div
                    className="mb-4 px-3.5 py-2 rounded-xl text-xs"
                    style={{
                      background: "var(--warn-soft)",
                      border: "1px solid var(--warn-border)",
                      color: "var(--warn-fg)",
                    }}
                  >
                    파일이 2MB를 초과하여 앞부분만 미리보기로 표시됩니다.
                  </div>
                )}
                <div
                  ref={mdBodyRef}
                  onClick={handleBodyClick}
                  onAuxClick={handleBodyAuxClick}
                  className="jjdr-md-body"
                >
                  <MarkdownSegments rendered={rendered} />
                </div>
              </article>
            )}
          </div>
        </div>
      </div>
  );

  if (inlineMode) {
    return innerCard;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "var(--modal-overlay)" }}
    >
      {innerCard}
    </div>
  );
});
