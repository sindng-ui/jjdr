import React, { useEffect, useMemo, useRef, useState } from "react";
import { readFileContextLines } from "../../../services/tauriSymbolSearchBridge";
import type { ContextLinesResult } from "../../../types/codeIntelligence";
import { detectCodeLanguage, highlightCodeLine } from "../../../utils/codeHighlighter";

interface WorkspaceSearchPreviewPaneProps {
  absPath: string | null;
  relativePath: string | null;
  targetLine: number | null;
}

const MAX_PREVIEW_CACHE = 16;

export const WorkspaceSearchPreviewPane = React.memo(function WorkspaceSearchPreviewPane({
  absPath,
  relativePath,
  targetLine,
}: WorkspaceSearchPreviewPaneProps) {
  const [data, setData] = useState<ContextLinesResult | null>(null);
  const [loading, setLoading] = useState(false);
  const cacheRef = useRef<Map<string, ContextLinesResult>>(new Map());

  useEffect(() => {
    if (!absPath || !targetLine) {
      setData(null);
      setLoading(false);
      return;
    }
    const key = `${absPath}:${targetLine}`;
    const cached = cacheRef.current.get(key);
    if (cached) {
      // Refresh true LRU order
      cacheRef.current.delete(key);
      cacheRef.current.set(key, cached);
      setData(cached);
      setLoading(false);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      setLoading(true);
      void readFileContextLines(absPath, targetLine, 8)
        .then((res) => {
          if (cancelled) return;
          if (cacheRef.current.size >= MAX_PREVIEW_CACHE) {
            const oldest = cacheRef.current.keys().next().value;
            if (oldest !== undefined) cacheRef.current.delete(oldest);
          }
          cacheRef.current.set(key, res);
          setData(res);
        })
        .catch(() => {
          if (!cancelled) setData(null);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 80);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [absPath, targetLine]);

  const lang = useMemo(
    () => (relativePath ? detectCodeLanguage(relativePath) : "plain"),
    [relativePath]
  );

  const highlightedLines = useMemo(
    () =>
      data
        ? data.lines.map((item) => ({
            line: item.line,
            html: highlightCodeLine(item.text, lang),
          }))
        : [],
    [data, lang]
  );

  if (!absPath || !relativePath || !targetLine) {
    return (
      <div
        className="w-[42%] shrink-0 flex items-center justify-center p-4 text-xs"
        style={{
          background: "var(--input-bg)",
          borderLeft: "1px solid var(--divider)",
          color: "var(--text-faint)",
        }}
      >
        결과 항목을 선택하면 전후 코드 컨텍스트를 미리 봅니다.
      </div>
    );
  }

  return (
    <div
      className="w-[42%] shrink-0 flex flex-col min-h-0 overflow-hidden"
      style={{
        background: "var(--input-bg)",
        borderLeft: "1px solid var(--divider)",
      }}
    >
      <div
        className="px-3 py-1.5 text-[10.5px] font-mono-code truncate shrink-0 flex items-center justify-between gap-2"
        style={{
          background: "var(--modal-footer)",
          borderBottom: "1px solid var(--divider)",
          color: "var(--text-secondary)",
        }}
      >
        <span className="truncate">{relativePath}</span>
        <span className="shrink-0 tabular-nums" style={{ color: "var(--accent)" }}>
          :{targetLine}
        </span>
      </div>

      <div className="flex-1 min-h-0 overflow-auto py-2 font-mono-code text-[11.5px] leading-[20px]">
        {loading && !data ? (
          <div className="py-8 text-center text-xs" style={{ color: "var(--text-muted)" }}>
            미리보기 불러오는 중...
          </div>
        ) : highlightedLines.length === 0 ? (
          <div className="py-8 text-center text-xs" style={{ color: "var(--text-muted)" }}>
            미리보기 없음
          </div>
        ) : (
          highlightedLines.map((item) => {
            const isTarget = item.line === targetLine;
            return (
              <div
                key={item.line}
                className="flex items-start px-2.5"
                style={
                  isTarget
                    ? {
                        background: "var(--accent-soft)",
                        borderLeft: "2px solid var(--accent)",
                      }
                    : undefined
                }
              >
                <span
                  className="w-10 shrink-0 pr-2.5 text-right select-none tabular-nums"
                  style={{ color: isTarget ? "var(--accent)" : "var(--text-faint)" }}
                >
                  {item.line}
                </span>
                <span
                  className="whitespace-pre flex-1"
                  style={{ color: "var(--text-primary)" }}
                  dangerouslySetInnerHTML={{
                    __html: item.html,
                  }}
                />
              </div>
            );
          })
        )}
      </div>
    </div>
  );
});
