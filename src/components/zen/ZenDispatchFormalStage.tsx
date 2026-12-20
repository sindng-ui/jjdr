import React, { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type {
  CosmosFilterMode,
  CosmosProjectCluster,
  CosmosWorkerNode,
  ZenDispatchListScope,
} from "../../utils/zenDispatchCosmos";
import {
  resolveFormalWidthTier,
  type FormalDispatchBuildResult,
  type FormalSectionKey,
  type FormalWidthTier,
} from "../../utils/zenDispatchFormal";
import {
  ZenDispatchFormalFilterBar,
  ZenDispatchFormalTopBar,
} from "./ZenDispatchFormalHeader";
import { ZenDispatchFormalRow } from "./ZenDispatchFormalRow";

const SECTION_DOT_COLOR: Record<FormalSectionKey, string> = {
  urgent: "var(--action-fg)",
  ready: "var(--ready-fg)",
  reserve: "var(--text-muted)",
};

interface ZenDispatchFormalStageProps {
  clusters: readonly CosmosProjectCluster[];
  listScope: ZenDispatchListScope;
  activeProjectId: string | null;
  listData: FormalDispatchBuildResult;
  selectedCardKey: string | null;
  launchingCardKey: string | null;
  wakingCardKey: string | null;
  rapidFire: boolean;
  includeRunning: boolean;
  filter: CosmosFilterMode;
  searchQuery: string;
  onSelectScope: (scopeOrProjectId: "all" | string) => void;
  onSelectNode: (
    node: CosmosWorkerNode,
    opts?: { engageDrawer?: boolean }
  ) => void;
  onActivateProject: (
    projectId: string,
    focusCardKey?: string | null,
    opts?: { engageDrawer?: boolean }
  ) => void;
  onHireNew: () => void;
  onToggleRapidFire: () => void;
  onToggleIncludeRunning: () => void;
  onChangeFilter: (next: CosmosFilterMode) => void;
  onChangeSearchQuery: (next: string) => void;
  onReturnToTerminal: () => void;
  onReviewFix: (node: CosmosWorkerNode) => void;
  onWakeAi: (node: CosmosWorkerNode) => void;
  onEditNode: (node: CosmosWorkerNode) => void;
  onDiffNode: (node: CosmosWorkerNode) => void;
  onTeardownNode: (node: CosmosWorkerNode) => void;
}

export const ZenDispatchFormalStage = React.memo(
  function ZenDispatchFormalStage({
    clusters,
    listScope,
    activeProjectId,
    listData,
    selectedCardKey,
    launchingCardKey,
    wakingCardKey,
    rapidFire,
    includeRunning,
    filter,
    searchQuery,
    onSelectScope,
    onSelectNode,
    onActivateProject,
    onHireNew,
    onToggleRapidFire,
    onToggleIncludeRunning,
    onChangeFilter,
    onChangeSearchQuery,
    onReturnToTerminal,
    onReviewFix,
    onWakeAi,
    onEditNode,
    onDiffNode,
    onTeardownNode,
  }: ZenDispatchFormalStageProps) {
    const stageRef = useRef<HTMLDivElement>(null);
    const listScrollRef = useRef<HTMLDivElement>(null);
    const selectedCardKeyRef = useRef(selectedCardKey);
    selectedCardKeyRef.current = selectedCardKey;
    const listDataRef = useRef(listData);
    listDataRef.current = listData;
    const [widthTier, setWidthTier] = useState<FormalWidthTier>("medium");
    const [reserveCollapsed, setReserveCollapsed] = useState(false);

    // 0-reflow container-width tier tracking via ResizeObserver `contentRect.width`
    useEffect(() => {
      const el = stageRef.current;
      if (!el || typeof ResizeObserver === "undefined") return;
      const updateFromWidth = (w: number) => {
        if (w <= 0) return;
        const nextTier = resolveFormalWidthTier(w);
        setWidthTier((prev) => (prev === nextTier ? prev : nextTier));
      };
      updateFromWidth(el.clientWidth);
      const ro = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        updateFromWidth(entry.contentRect.width);
      });
      ro.observe(el);
      return () => ro.disconnect();
    }, []);

    // Auto-expand collapsed reserve section when keyboard navigation or PR dialer targets a reserve row
    useEffect(() => {
      if (!reserveCollapsed || !selectedCardKey) return;
      const reserveSection = listData.sections.find((s) => s.key === "reserve");
      if (reserveSection?.nodes.some((n) => n.cardKey === selectedCardKey)) {
        setReserveCollapsed(false);
      }
    }, [reserveCollapsed, selectedCardKey, listData.sections]);

    // Keep keyboard-selected row visible without smooth-scroll thrashing
    useEffect(() => {
      const container = listScrollRef.current;
      if (!selectedCardKey || !container) return;
      if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
        const target = container.querySelector<HTMLElement>(
          `[data-formal-card-key="${CSS.escape(selectedCardKey)}"]`
        );
        if (target) {
          target.scrollIntoView({ block: "nearest", behavior: "auto" });
        }
        return;
      }
      const rows = container.querySelectorAll<HTMLElement>(
        "[data-formal-card-key]"
      );
      for (const row of rows) {
        if (row.dataset.formalCardKey === selectedCardKey) {
          row.scrollIntoView({ block: "nearest", behavior: "auto" });
          break;
        }
      }
    }, [selectedCardKey, reserveCollapsed]);

    const handleSelectRow = useCallback(
      (node: CosmosWorkerNode) => {
        onSelectNode(node, { engageDrawer: true });
      },
      [onSelectNode]
    );

    const handleSearchSubmit = useCallback(() => {
      const data = listDataRef.current;
      if (data.flatNodes.length > 0) {
        const target =
          data.flatNodes.find((n) => n.cardKey === selectedCardKeyRef.current) ??
          data.flatNodes[0];
        if (target) {
          onSelectNode(target, { engageDrawer: true });
          return;
        }
      }
      if (data.crossProjectMatch?.isCrossProject) {
        onActivateProject(
          data.crossProjectMatch.projectId,
          data.crossProjectMatch.cardKey,
          { engageDrawer: true }
        );
      }
    }, [onSelectNode, onActivateProject]);

    const handleJumpCrossMatch = useCallback(() => {
      const m = listDataRef.current.crossProjectMatch;
      if (!m) return;
      onActivateProject(m.projectId, m.cardKey, { engageDrawer: true });
    }, [onActivateProject]);

    const handleResetFilters = useCallback(() => {
      onChangeSearchQuery("");
      onChangeFilter("all");
    }, [onChangeSearchQuery, onChangeFilter]);

    const handleToggleReserve = useCallback(() => {
      setReserveCollapsed((prev) => !prev);
    }, []);

    const showProjectBadge = listScope === "all" && clusters.length >= 2;
    const hasFilterOrQuery =
      filter !== "all" || searchQuery.trim().length > 0;

    const isWide = widthTier === "wide";
    const hPad = isWide ? "px-4" : "px-3.5";

    return (
      <div
        ref={stageRef}
        className="flex-1 min-h-0 flex flex-col gap-2.5 pt-2.5 pb-1 select-none"
      >
        <ZenDispatchFormalTopBar
          clusters={clusters}
          listScope={listScope}
          activeProjectId={activeProjectId}
          widthTier={widthTier}
          rapidFire={rapidFire}
          onSelectScope={onSelectScope}
          onToggleRapidFire={onToggleRapidFire}
          onHireNew={onHireNew}
        />

        <div
          className="flex-1 min-h-0 flex flex-col rounded-[28px] overflow-hidden border"
          style={{
            borderColor: "var(--card-border)",
            background:
              "color-mix(in srgb, var(--modal-bg) 68%, var(--shell-solid))",
          }}
        >
          <ZenDispatchFormalFilterBar
            widthTier={widthTier}
            searchQuery={searchQuery}
            filter={filter}
            includeRunning={includeRunning}
            runningCount={listData.totalRunningCount}
            onSearchChange={onChangeSearchQuery}
            onSearchSubmit={handleSearchSubmit}
            onChangeFilter={onChangeFilter}
            onToggleIncludeRunning={onToggleIncludeRunning}
            onReturnToTerminal={onReturnToTerminal}
          />

          <div
            ref={listScrollRef}
            className="flex-1 min-h-0 overflow-y-auto"
          >
            {isWide && listData.sections.length > 0 && (
              <div
                className="sticky top-0 z-30 grid grid-cols-[12px_74px_1.5fr_132px_104px_84px] items-center gap-2.5 px-4 py-1.5 border-b text-[11px] font-bold"
                style={{
                  background: "var(--modal-footer)",
                  borderColor: "var(--divider)",
                  color: "var(--text-muted)",
                }}
              >
                <span />
                <span>PR</span>
                <span>워크트리 / 작업 내용</span>
                <span>리뷰 · 상태</span>
                <span>AI 워커</span>
                <span className="text-right">액션</span>
              </div>
            )}

            {listData.sections.length === 0 ? (
              <div className="py-12 px-4 flex flex-col items-center justify-center text-center gap-2.5">
                <p
                  className="text-xs font-semibold"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {listData.crossProjectMatch
                    ? `다른 프로젝트에 ${listData.crossProjectMatch.crossMatchCount}건 일치 (${
                        listData.crossProjectMatch.node.worker.project.name
                      }${
                        listData.crossProjectMatch.node.prNumber
                          ? ` #${listData.crossProjectMatch.node.prNumber}`
                          : ""
                      })`
                    : listData.totalAvailableInScope === 0 && !includeRunning
                    ? "대기 중인 워크트리가 없습니다"
                    : "조건에 일치하는 워크트리가 없습니다"}
                </p>
                <div className="flex items-center gap-2 flex-wrap justify-center">
                  {listData.crossProjectMatch && (
                    <button
                      type="button"
                      onClick={handleJumpCrossMatch}
                      className="px-3 py-1 rounded-full text-xs font-bold cursor-pointer"
                      style={{
                        background: "var(--primary-btn-bg)",
                        color: "var(--primary-btn-fg)",
                      }}
                    >
                      {listData.crossProjectMatch.node.worker.project.name}로 이동
                    </button>
                  )}
                  {hasFilterOrQuery ? (
                    <button
                      type="button"
                      onClick={handleResetFilters}
                      className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer"
                      style={{
                        background: "var(--input-bg)",
                        color: "var(--text-primary)",
                        border: "1px solid var(--pill-border)",
                      }}
                    >
                      필터 · 검색 해제
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onHireNew}
                      className="px-3 py-1 rounded-full text-xs font-bold cursor-pointer"
                      style={{
                        background: "var(--primary-btn-bg)",
                        color: "var(--primary-btn-fg)",
                      }}
                    >
                      + 새 워크트리 생성
                    </button>
                  )}
                </div>
              </div>
            ) : (
              listData.sections.map((section, secIdx) => {
                const collapsed = section.collapsible && reserveCollapsed;
                return (
                  <div key={section.key}>
                    <div
                      role={section.collapsible ? "button" : undefined}
                      tabIndex={section.collapsible ? 0 : undefined}
                      onClick={
                        section.collapsible ? handleToggleReserve : undefined
                      }
                      onKeyDown={
                        section.collapsible
                          ? (e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                handleToggleReserve();
                              }
                            }
                          : undefined
                      }
                      className={`${hPad} py-1.5 flex items-center justify-between gap-2 text-[11px] font-extrabold ${
                        section.collapsible ? "cursor-pointer" : ""
                      }`}
                      style={{
                        background: "var(--modal-footer)",
                        borderTop:
                          secIdx > 0 ? "1px solid var(--divider)" : undefined,
                        borderBottom: "1px solid var(--divider)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ background: SECTION_DOT_COLOR[section.key] }}
                        />
                        <span className="truncate">{section.title}</span>
                        <span
                          className="font-mono-code tabular-nums"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {section.nodes.length}
                        </span>
                      </div>
                      {section.collapsible && (
                        <span
                          className="inline-flex items-center gap-0.5 font-mono-code text-[10px] shrink-0"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {collapsed ? (
                            <>
                              <span>펼치기</span>
                              <ChevronRight className="w-3 h-3" />
                            </>
                          ) : (
                            <>
                              <span>접기</span>
                              <ChevronDown className="w-3 h-3" />
                            </>
                          )}
                        </span>
                      )}
                    </div>

                    {!collapsed && (
                      <div
                        className="divide-y"
                        style={{ borderColor: "var(--divider)" }}
                      >
                        {section.nodes.map((node) => (
                          <ZenDispatchFormalRow
                            key={node.cardKey}
                            node={node}
                            widthTier={widthTier}
                            showProjectBadge={showProjectBadge}
                            isSelected={selectedCardKey === node.cardKey}
                            isLaunching={launchingCardKey === node.cardKey}
                            isWaking={wakingCardKey === node.cardKey}
                            onSelect={handleSelectRow}
                            onReviewFix={onReviewFix}
                            onWakeAi={onWakeAi}
                            onEdit={onEditNode}
                            onDiff={onDiffNode}
                            onTeardown={onTeardownNode}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Slim footer hint (hidden on ultra-narrow widths to save vertical room) */}
          {widthTier !== "compact" && (
            <div
              className={`${hPad} py-1.5 border-t flex items-center justify-between gap-2 text-[11px] shrink-0`}
              style={{
                background: "var(--modal-bg)",
                borderColor: "var(--divider)",
                color: "var(--text-muted)",
              }}
            >
              <span className="truncate">
                <span className="font-mono-code">↑/↓</span> 이동 ·{" "}
                <span className="font-mono-code">Enter</span> 터미널 · 숫자 입력
                시 PR 즉시 검색 · <span className="font-mono-code">Esc</span>{" "}
                Inbox 복귀
              </span>
              <span className="font-mono-code shrink-0">
                {rapidFire ? "연속배정 ON" : "출동 후 Inbox 복귀"}
              </span>
            </div>
          )}
        </div>
      </div>
    );
  }
);
