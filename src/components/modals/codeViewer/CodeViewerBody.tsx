import React, { forwardRef, useImperativeHandle, useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ExternalLink } from "lucide-react";
import type { TextFileContent } from "../../../services/tauriBridge";
import type { FileDiffGutterResult } from "../../../types/codeIntelligence";
import { highlightCodeLine, type CodeLanguage } from "../../../utils/codeHighlighter";
import {
  applyViewportHtmlHighlight,
  compileWordHighlightRegex,
} from "../../../utils/codeLineHighlights";

export interface CodeViewerBodyHandle {
  scrollToIndex: (index: number, opts?: { align?: "auto" | "start" | "center" | "end" }) => void;
  measure: () => void;
}

function rangeContainsLine(ranges: Array<[number, number]>, lineNo: number): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const [s, e] = ranges[mid];
    if (lineNo < s) hi = mid - 1;
    else if (lineNo > e) lo = mid + 1;
    else return true;
  }
  return false;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface CodeViewerBodyProps {
  fileData: TextFileContent | null;
  lines: string[];
  lang: CodeLanguage;
  wordWrap: boolean;
  loading: boolean;
  error: string | null;
  matchLineSet: Set<number>;
  activeMatchLine: number;
  landedLine: number | null;
  findRegex: RegExp | null;
  selectedWord: string | null;
  diffGutter: FileDiffGutterResult | null;
  onCopyLineRef: (lineNo: number) => void;
  onLineClick: (
    e: React.MouseEvent<HTMLSpanElement>,
    idx: number,
    rawLine: string
  ) => void;
  onLineMouseMove?: (
    e: React.MouseEvent<HTMLSpanElement>,
    idx: number,
    rawLine: string
  ) => void;
  onMouseLeave?: () => void;
  onOpenDefaultApp: () => void;
}

export const CodeViewerBody = React.memo(
  forwardRef<CodeViewerBodyHandle, CodeViewerBodyProps>(function CodeViewerBody(
    {
      fileData,
      lines,
      lang,
      wordWrap,
      loading,
      error,
      matchLineSet,
      activeMatchLine,
      landedLine,
      findRegex,
      selectedWord,
      diffGutter,
      onCopyLineRef,
      onLineClick,
      onLineMouseMove,
      onMouseLeave,
      onOpenDefaultApp,
    },
    ref
  ) {
    const scrollParentRef = useRef<HTMLDivElement>(null);
    const rowVirtualizer = useVirtualizer({
      count: lines.length,
      getScrollElement: () => scrollParentRef.current,
      estimateSize: () => 22,
      overscan: 20,
    });

    useImperativeHandle(
      ref,
      () => ({
        scrollToIndex: (index, opts) => {
          rowVirtualizer.scrollToIndex(index, opts);
        },
        measure: () => {
          rowVirtualizer.measure();
        },
      }),
      [rowVirtualizer]
    );

    const lineDigits = Math.max(3, String(lines.length).length);
    const wordRegex = useMemo(
      () => compileWordHighlightRegex(selectedWord),
      [selectedWord]
    );

    const diffGutterLookup = useMemo(() => {
      if (!diffGutter) return null;
      if (diffGutter.is_untracked) return { isUntracked: true as const };
      let totalSpan = 0;
      for (const [s, e] of diffGutter.added) totalSpan += Math.max(0, e - s + 1);
      for (const [s, e] of diffGutter.modified) totalSpan += Math.max(0, e - s + 1);
      if (totalSpan <= 20_000) {
        const lineMap = new Map<number, "jjdr-code-gutter-added" | "jjdr-code-gutter-modified">();
        for (const [s, e] of diffGutter.modified) {
          for (let ln = s; ln <= e; ln++) lineMap.set(ln, "jjdr-code-gutter-modified");
        }
        for (const [s, e] of diffGutter.added) {
          for (let ln = s; ln <= e; ln++) lineMap.set(ln, "jjdr-code-gutter-added");
        }
        return { isUntracked: false as const, lineMap };
      }
      const sortedAdded = [...diffGutter.added].sort((a, b) => a[0] - b[0]);
      const sortedModified = [...diffGutter.modified].sort((a, b) => a[0] - b[0]);
      return { isUntracked: false as const, sortedAdded, sortedModified };
    }, [diffGutter]);

    const MAX_HIGHLIGHT_CACHE = 2_000;
    const highlightCacheRef = useRef<{
      linesRef: string[];
      lang: CodeLanguage;
      map: Map<number, string>;
    }>({
      linesRef: lines,
      lang,
      map: new Map(),
    });
    if (
      highlightCacheRef.current.linesRef !== lines ||
      highlightCacheRef.current.lang !== lang
    ) {
      highlightCacheRef.current = { linesRef: lines, lang, map: new Map() };
    }
    const getHighlightedLine = (idx: number, rawLine: string): string => {
      const cache = highlightCacheRef.current.map;
      let html = cache.get(idx);
      if (html !== undefined) {
        // Refresh true LRU order
        cache.delete(idx);
        cache.set(idx, html);
        return html;
      }
      if (cache.size >= MAX_HIGHLIGHT_CACHE) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      html = highlightCodeLine(rawLine, lang);
      cache.set(idx, html);
      return html;
    };

    return (
      <div
        ref={scrollParentRef}
        onMouseLeave={onMouseLeave}
        className="flex-1 min-h-0 overflow-auto font-mono-code text-[12.5px] leading-[22px]"
        style={{ background: "var(--input-bg)" }}
      >
      {error ? (
        <div className="p-6">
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
        </div>
      ) : loading && !fileData ? (
        <div
          className="py-12 text-center text-xs"
          style={{ color: "var(--text-muted)" }}
        >
          불러오는 중...
        </div>
      ) : fileData?.is_binary ? (
        <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-3">
          <p className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
            바이너리 파일은 코드뷰어로 표시할 수 없습니다.
          </p>
          <p className="text-xs" style={{ color: "var(--text-muted)" }}>
            파일 크기: {formatBytes(fileData.size_bytes)}
          </p>
          <button
            type="button"
            onClick={onOpenDefaultApp}
            className="jjdr-primary-btn inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            기본 앱으로 열기
          </button>
        </div>
      ) : (
        <>
          {fileData?.truncated && (
            <div
              className="mx-4 mt-3 px-3.5 py-2 rounded-xl text-xs font-sans"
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
            style={{
              height: `${rowVirtualizer.getTotalSize() + 24}px`,
              position: "relative",
              minWidth: "100%",
              width: wordWrap ? "100%" : "max-content",
            }}
            className="py-3"
          >
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              const idx = vRow.index;
              const rawLine = lines[idx] ?? "";
              const isMatch = matchLineSet.has(idx);
              const isActiveMatch = idx === activeMatchLine;
              const isLanded = idx === landedLine;
              const lineNo = idx + 1;
              const gutterClass = !diffGutterLookup
                ? ""
                : diffGutterLookup.isUntracked
                ? "jjdr-code-gutter-added"
                : "lineMap" in diffGutterLookup && diffGutterLookup.lineMap
                ? diffGutterLookup.lineMap.get(lineNo) ?? ""
                : rangeContainsLine(diffGutterLookup.sortedAdded, lineNo)
                ? "jjdr-code-gutter-added"
                : rangeContainsLine(diffGutterLookup.sortedModified, lineNo)
                ? "jjdr-code-gutter-modified"
                : "";
              const baseHtml = getHighlightedLine(idx, rawLine);
              const needsPostHighlight = Boolean(
                findRegex || (wordRegex && selectedWord && rawLine.includes(selectedWord))
              );
              const finalHtml = needsPostHighlight
                ? applyViewportHtmlHighlight(baseHtml, findRegex, selectedWord, wordRegex)
                : baseHtml;
              return (
                <div
                  key={vRow.key}
                  data-index={idx}
                  ref={wordWrap ? rowVirtualizer.measureElement : undefined}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    minWidth: "100%",
                    width: wordWrap ? "100%" : undefined,
                    height: wordWrap ? undefined : `${vRow.size}px`,
                    minHeight: wordWrap ? "22px" : undefined,
                    transform: `translateY(${vRow.start + 12}px)`,
                  }}
                  className={`jjdr-code-row flex ${
                    wordWrap ? "items-start" : "items-center"
                  } px-3 ${gutterClass} ${
                    isActiveMatch
                      ? "jjdr-code-row-match-active"
                      : isMatch
                      ? "jjdr-code-row-match"
                      : isLanded
                      ? "jjdr-code-row-landed"
                      : ""
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onCopyLineRef(lineNo)}
                    title="클릭하여 파일경로:줄번호 복사"
                    style={{
                      width: `${lineDigits + 2}ch`,
                      color: "var(--text-faint)",
                    }}
                    className="shrink-0 pr-3 text-right select-none cursor-pointer hover:underline"
                  >
                    {lineNo}
                  </button>
                  <span
                    onClick={(e) => onLineClick(e, idx, rawLine)}
                    onMouseMove={
                      onLineMouseMove ? (e) => onLineMouseMove(e, idx, rawLine) : undefined
                    }
                    className={
                      wordWrap
                        ? "jjdr-code-line-text flex-1 whitespace-pre-wrap break-all"
                        : "jjdr-code-line-text whitespace-pre pr-6"
                    }
                    style={{ color: "var(--text-primary)" }}
                    dangerouslySetInnerHTML={{
                      __html: finalHtml,
                    }}
                  />
                </div>
              );
            })}
          </div>
        </>
      )}
      </div>
    );
  })
);
