import React, { useEffect, useMemo, useRef } from "react";
import { GitBranchPlus, X } from "lucide-react";
import type {
  CosmosFilterMode,
  CosmosProjectCluster,
  ZenDispatchListScope,
} from "../../utils/zenDispatchCosmos";
import type { FormalWidthTier } from "../../utils/zenDispatchFormal";

const FILTER_OPTIONS: ReadonlyArray<{
  id: CosmosFilterMode;
  label: string;
  compactLabel: string;
}> = [
  { id: "all", label: "전체", compactLabel: "전체" },
  { id: "pr", label: "PR만", compactLabel: "PR" },
  { id: "changes", label: "수정요청", compactLabel: "수정" },
  { id: "ai", label: "AI대기", compactLabel: "AI대기" },
];

interface ZenDispatchFormalTopBarProps {
  clusters: readonly CosmosProjectCluster[];
  listScope: ZenDispatchListScope;
  activeProjectId: string | null;
  widthTier: FormalWidthTier;
  rapidFire: boolean;
  onSelectScope: (scopeOrProjectId: "all" | string) => void;
  onToggleRapidFire: () => void;
  onHireNew: () => void;
}

/**
 * External top control bar for Formal Dispatch matching `ZenDispatchCosmosTopBar`
 * height, pill chrome, and horizontal alignment 1:1 so toggling `리스트 <-> 우주`
 * never shifts the stage frame.
 */
export const ZenDispatchFormalTopBar = React.memo(
  function ZenDispatchFormalTopBar({
    clusters,
    listScope,
    activeProjectId,
    widthTier,
    rapidFire,
    onSelectScope,
    onToggleRapidFire,
    onHireNew,
  }: ZenDispatchFormalTopBarProps) {
    const isCompact = widthTier === "compact";

    const { allAvailable, allUrgent } = useMemo(() => {
      let avail = 0;
      let urgent = 0;
      for (const c of clusters) {
        avail += c.availableCount;
        for (const n of c.nodes) {
          if (
            !n.worker.worktree.is_merged &&
            n.state !== "running" &&
            (n.reviewStatus === "changes_requested" ||
              n.reviewStatus === "commented")
          ) {
            urgent += 1;
          }
        }
      }
      return { allAvailable: avail, allUrgent: urgent };
    }, [clusters]);

    const selectedScopeValue =
      listScope === "all"
        ? "all"
        : activeProjectId ?? clusters[0]?.project.id ?? "all";

    return (
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        {isCompact && clusters.length >= 2 ? (
          <div
            className="inline-flex items-center px-1.5 py-1 rounded-full border min-w-0 flex-1 max-w-[215px]"
            style={{
              background: "var(--modal-bg)",
              borderColor: "var(--card-border)",
            }}
          >
            <select
              aria-label="프로젝트 필터"
              value={selectedScopeValue}
              onChange={(e) => onSelectScope(e.target.value)}
              className="w-full px-2 py-0.5 rounded-full text-xs font-mono-code font-bold cursor-pointer focus:outline-none"
              style={{
                background: "var(--input-bg)",
                color: "var(--text-primary)",
              }}
            >
              <option value="all">
                전체 ({allAvailable})
                {allUrgent > 0 ? ` · 수정 ${allUrgent}` : ""}
              </option>
              {clusters.map((c) => (
                <option key={c.project.id} value={c.project.id}>
                  {c.project.name} ({c.availableCount})
                  {c.hasUrgentReview || c.hasCommentReview ? " ●" : ""}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div
            className="inline-flex items-center gap-1 px-1.5 py-1 rounded-full border flex-wrap min-w-0"
            style={{
              background: "var(--modal-bg)",
              borderColor: "var(--card-border)",
            }}
          >
            {clusters.length >= 2 && (
              <button
                type="button"
                onClick={() => onSelectScope("all")}
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-mono-code font-bold cursor-pointer transition-colors"
                style={
                  listScope === "all"
                    ? {
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                        border: "1px solid var(--accent-border)",
                      }
                    : {
                        background: "transparent",
                        color: "var(--text-secondary)",
                        border: "1px solid transparent",
                      }
                }
              >
                <span>전체</span>
                <span className="tabular-nums opacity-80">{allAvailable}</span>
                {allUrgent > 0 && (
                  <span
                    className="px-1.5 py-0.2 rounded-full text-[10px]"
                    style={{
                      background: "var(--action-soft)",
                      color: "var(--action-fg)",
                    }}
                  >
                    {allUrgent}
                  </span>
                )}
              </button>
            )}

            {clusters.map((c) => {
              const active =
                (listScope === "project" || clusters.length === 1) &&
                c.project.id === activeProjectId;
              return (
                <button
                  key={c.project.id}
                  type="button"
                  onClick={() => onSelectScope(c.project.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-mono-code font-bold cursor-pointer transition-colors"
                  style={
                    active
                      ? {
                          background: "var(--input-bg)",
                          color: "var(--text-primary)",
                          border: "1px solid var(--pill-border)",
                        }
                      : {
                          background: "transparent",
                          color: "var(--text-secondary)",
                          border: "1px solid transparent",
                        }
                  }
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: c.project.color }}
                  />
                  <span className="truncate max-w-[130px]">
                    {c.project.name}
                  </span>
                  <span
                    className="tabular-nums"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {c.availableCount}
                  </span>
                  {(c.hasUrgentReview || c.hasCommentReview) && (
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{
                        background: c.hasUrgentReview
                          ? "var(--action-fg)"
                          : "var(--ready-fg)",
                      }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}

        <div
          className="inline-flex items-center gap-1 px-1.5 py-1 rounded-full border flex-wrap shrink-0"
          style={{
            background: "var(--modal-bg)",
            borderColor: "var(--card-border)",
          }}
        >
          <button
            type="button"
            onClick={onToggleRapidFire}
            title="켜면 출동 후 Inbox로 돌아가지 않고 바로 다음 PR에 연속 지시 가능"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors"
            style={{
              background: rapidFire ? "var(--ready-soft)" : "transparent",
              color: rapidFire ? "var(--ready-fg)" : "var(--text-muted)",
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                background: rapidFire
                  ? "var(--ready-fg)"
                  : "var(--text-faint)",
              }}
            />
            <span>{isCompact ? "연속" : "연속배정"}</span>
            <span className="font-mono-code">{rapidFire ? "ON" : "OFF"}</span>
          </button>

          <button
            type="button"
            onClick={onHireNew}
            title="새 워크트리 고용"
            className={`inline-flex items-center justify-center gap-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors ${
              isCompact ? "px-2 py-1" : "px-2.5 py-1"
            }`}
            style={{ color: "var(--accent)" }}
          >
            <GitBranchPlus className="w-3 h-3 shrink-0" />
            {!isCompact && <span>새 워크트리</span>}
          </button>
        </div>
      </div>
    );
  }
);

interface ZenDispatchFormalFilterBarProps {
  widthTier: FormalWidthTier;
  searchQuery: string;
  filter: CosmosFilterMode;
  includeRunning: boolean;
  runningCount: number;
  onSearchChange: (next: string) => void;
  onSearchSubmit: () => void;
  onChangeFilter: (next: CosmosFilterMode) => void;
  onToggleIncludeRunning: () => void;
  onReturnToTerminal: () => void;
}

export const ZenDispatchFormalFilterBar = React.memo(
  function ZenDispatchFormalFilterBar({
    widthTier,
    searchQuery,
    filter,
    includeRunning,
    runningCount,
    onSearchChange,
    onSearchSubmit,
    onChangeFilter,
    onToggleIncludeRunning,
    onReturnToTerminal,
  }: ZenDispatchFormalFilterBarProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const hasQuery = searchQuery.trim().length > 0;
    const isCompact = widthTier === "compact";
    const isWide = widthTier === "wide";

    // Compatible with `useGlobalShortcuts` (Ctrl+F / Ctrl+Up / Ctrl+Down) and `escapeCascade` (Esc)
    useEffect(() => {
      const el = inputRef.current;
      if (!el) return;
      const handleClose = (evt: Event) => {
        const detail = (evt as CustomEvent<{ clear?: boolean }>).detail;
        if (detail?.clear) onSearchChange("");
      };
      el.addEventListener("jjdr:dispatch-search-close", handleClose);
      return () =>
        el.removeEventListener("jjdr:dispatch-search-close", handleClose);
    }, [onSearchChange]);

    return (
      <div
        className={`py-2.5 border-b shrink-0 flex gap-2 ${
          isWide
            ? "px-4 items-center justify-between"
            : "px-3.5 flex-col"
        }`}
        style={{
          background: "var(--modal-bg)",
          borderColor: "var(--divider)",
        }}
      >
        <div
          className={`relative flex items-center ${
            isWide ? "flex-1 min-w-[220px] max-w-[340px]" : "w-full"
          }`}
        >
          <span
            className="pointer-events-none absolute left-3 text-xs font-mono-code font-bold"
            style={{ color: "var(--accent)" }}
          >
            #
          </span>
          <input
            ref={inputRef}
            data-jjdr-dispatch-search="true"
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") {
                e.preventDefault();
                onSearchSubmit();
                inputRef.current?.blur();
                onReturnToTerminal();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onSearchChange("");
                inputRef.current?.blur();
                onReturnToTerminal();
              }
            }}
            placeholder={
              isCompact
                ? "PR#, 워크트리 검색..."
                : "PR 번호(482), 워크트리, 리뷰어..."
            }
            className="w-full pl-7 pr-7 py-1 rounded-full text-xs font-mono-code focus:outline-none"
            style={{
              background: "var(--input-bg)",
              border: "1px solid var(--input-border)",
              color: "var(--text-primary)",
            }}
          />
          {hasQuery && (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              title="검색어 지우기"
              className="absolute right-2 p-0.5 rounded-full cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 flex-wrap shrink-0">
          {FILTER_OPTIONS.map((opt) => {
            const active = filter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeFilter(opt.id)}
                className="px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors"
                style={{
                  background: active ? "var(--accent-soft)" : "transparent",
                  color: active ? "var(--accent)" : "var(--text-muted)",
                  border: active
                    ? "1px solid var(--accent-border)"
                    : "1px solid transparent",
                }}
              >
                {isCompact ? opt.compactLabel : opt.label}
              </button>
            );
          })}

          <button
            type="button"
            onClick={onToggleIncludeRunning}
            title="작업 중인 워크트리도 함께 표시"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors"
            style={{
              background: includeRunning ? "var(--run-soft)" : "transparent",
              color: includeRunning ? "var(--run-fg)" : "var(--text-muted)",
              border: includeRunning
                ? "1px solid var(--run-border)"
                : "1px solid transparent",
            }}
          >
            <span>작업중</span>
            {runningCount > 0 && (
              <span className="font-mono-code text-[10px] tabular-nums">
                {runningCount}
              </span>
            )}
          </button>
        </div>
      </div>
    );
  }
);
