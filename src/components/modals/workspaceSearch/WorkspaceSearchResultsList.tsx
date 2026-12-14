import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { WorkspaceTextMatch } from "../../../types/domain";
import {
  compileWorkspaceHighlightRegex,
  type WorkspaceSearchHighlightOptions,
} from "../../../utils/workspaceSearch";
import { WorkspaceSearchRow } from "./WorkspaceSearchRow";

export type WorkspaceSearchVirtualItem =
  | { kind: "header"; relativePath: string; count: number; collapsed: boolean }
  | { kind: "match"; match: WorkspaceTextMatch; matchIdx: number };

export interface WorkspaceSearchResultsListHandle {
  scrollToTop: () => void;
  scrollToMatchIdx: (matchIdx: number) => void;
}

interface WorkspaceSearchResultsListProps {
  hasActiveScope: boolean;
  hasQuery: boolean;
  loading: boolean;
  regexError: string | null;
  matchesLength: number;
  flatItems: WorkspaceSearchVirtualItem[];
  activeIdx: number;
  appliedQuery: string;
  appliedSearchOpts: WorkspaceSearchHighlightOptions;
  onToggleCollapse: (relativePath: string) => void;
  onHoverIdx: (idx: number) => void;
  onOpen: (match: WorkspaceTextMatch, isShift: boolean) => void;
  onOpenVsCode: (match: WorkspaceTextMatch) => void;
}

export const WorkspaceSearchResultsList = React.memo(
  forwardRef<WorkspaceSearchResultsListHandle, WorkspaceSearchResultsListProps>(
    function WorkspaceSearchResultsList(
      {
        hasActiveScope,
        hasQuery,
        loading,
        regexError,
        matchesLength,
        flatItems,
        activeIdx,
        appliedQuery,
        appliedSearchOpts,
        onToggleCollapse,
        onHoverIdx,
        onOpen,
        onOpenVsCode,
      },
      ref
    ) {
      const listRef = useRef<HTMLDivElement>(null);
      const highlightRegex = useMemo(
        () => compileWorkspaceHighlightRegex(appliedQuery, appliedSearchOpts),
        [appliedQuery, appliedSearchOpts]
      );
      const rowVirtualizer = useVirtualizer({
        count: flatItems.length,
        getScrollElement: () => listRef.current,
        estimateSize: (index) => (flatItems[index]?.kind === "header" ? 30 : 52),
        overscan: 8,
      });

      useEffect(() => {
        rowVirtualizer.measure();
      }, [flatItems, rowVirtualizer]);

      useImperativeHandle(
        ref,
        () => ({
          scrollToTop: () => {
            listRef.current?.scrollTo({ top: 0 });
          },
          scrollToMatchIdx: (matchIdx: number) => {
            const flatIdx = flatItems.findIndex(
              (it) => it.kind === "match" && it.matchIdx === matchIdx
            );
            if (flatIdx >= 0) {
              rowVirtualizer.scrollToIndex(flatIdx, { align: "auto" });
            }
          },
        }),
        [flatItems, rowVirtualizer]
      );

      return (
        <div
          ref={listRef}
          className="flex-1 min-w-0 min-h-0 overflow-y-auto divide-y divide-white/5"
        >
          {!hasActiveScope ? (
            <div
              className="py-12 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              등록된 프로젝트가 없습니다.
            </div>
          ) : !hasQuery ? (
            <div
              className="py-12 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              선택된 프로젝트/워크트리 전체에서 텍스트 또는 정규식을 검색합니다.
            </div>
          ) : loading && matchesLength === 0 ? (
            <div
              className="py-12 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              워크스페이스에서 검색 중...
            </div>
          ) : matchesLength === 0 && !loading && !regexError ? (
            <div
              className="py-12 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              일치하는 결과가 없습니다.
            </div>
          ) : (
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const item = flatItems[vRow.index];
                if (!item) return null;
                if (item.kind === "header") {
                  return (
                    <button
                      key={`hdr:${item.relativePath}`}
                      type="button"
                      onClick={() => onToggleCollapse(item.relativePath)}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: `${vRow.size}px`,
                        transform: `translateY(${vRow.start}px)`,
                        background: "var(--modal-footer)",
                        color: "var(--text-primary)",
                      }}
                      className="px-3 flex items-center justify-between gap-2 text-[11px] font-mono-code font-semibold cursor-pointer hover:opacity-90"
                    >
                      <span className="flex items-center gap-1.5 min-w-0 truncate">
                        {item.collapsed ? (
                          <ChevronRight
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: "var(--text-muted)" }}
                          />
                        ) : (
                          <ChevronDown
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: "var(--text-muted)" }}
                          />
                        )}
                        <span className="truncate">{item.relativePath}</span>
                      </span>
                      <span
                        className="text-[10px] px-1.5 py-0.5 rounded-full shrink-0 tabular-nums"
                        style={{ background: "var(--pill-bg)", color: "var(--accent)" }}
                      >
                        {item.count}
                      </span>
                    </button>
                  );
                }
                const m = item.match;
                return (
                  <WorkspaceSearchRow
                    key={`${m.relative_path}:${m.line}:${m.col}:${item.matchIdx}`}
                    match={m}
                    index={item.matchIdx}
                    isActive={item.matchIdx === activeIdx}
                    size={vRow.size}
                    start={vRow.start}
                    highlightRegex={highlightRegex}
                    onHover={onHoverIdx}
                    onOpen={onOpen}
                    onOpenVsCode={onOpenVsCode}
                  />
                );
              })}
            </div>
          )}
        </div>
      );
    }
  )
);
