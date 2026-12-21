import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Archive,
  ChevronDown,
  ChevronRight,
  Zap,
} from "lucide-react";
import type {
  CosmosFilterMode,
  CosmosProjectCluster,
  CosmosWorkerNode,
  ZenDispatchListScope,
} from "../../utils/zenDispatchCosmos";
import {
  computeFormalProjectColWidthPx,
  formatFormalSectionHint,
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

interface FormalSectionVisualSpec {
  fg: string;
  titleColor: string;
  soft: string;
  border: string;
  cardBg: string;
  cardShadow?: string;
  cardOpacity: number;
}

const SECTION_STYLE: Record<FormalSectionKey, FormalSectionVisualSpec> = {
  urgent: {
    fg: "var(--action-fg)",
    titleColor: "var(--action-fg)",
    soft: "var(--action-soft)",
    border: "var(--action-border)",
    cardBg: "var(--modal-bg)",
    cardShadow: "var(--card-shadow)",
    cardOpacity: 1,
  },
  ready: {
    fg: "var(--ready-fg)",
    titleColor: "var(--ready-fg)",
    soft: "var(--ready-soft)",
    border: "var(--ready-border)",
    cardBg: "var(--modal-bg)",
    cardShadow: "var(--card-shadow)",
    cardOpacity: 1,
  },
  reserve: {
    fg: "var(--text-muted)",
    titleColor: "var(--text-secondary)",
    soft: "var(--modal-bg)",
    border: "var(--card-border)",
    cardBg: "var(--modal-footer)",
    cardOpacity: 0.9,
  },
};

const INITIAL_COLLAPSED_SECTIONS: Record<FormalSectionKey, boolean> = {
  urgent: false,
  ready: false,
  reserve: false,
};

function renderSectionIcon(key: FormalSectionKey, color: string) {
  if (key === "urgent") {
    return <AlertCircle className="w-3 h-3 shrink-0" style={{ color }} />;
  }
  if (key === "ready") {
    return <Zap className="w-3 h-3 shrink-0" style={{ color }} />;
  }
  return <Archive className="w-3 h-3 shrink-0" style={{ color }} />;
}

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
    const prevSelectedCardKeyRef = useRef<string | null>(selectedCardKey);
    const listDataRef = useRef(listData);
    listDataRef.current = listData;
    const [widthTier, setWidthTier] = useState<FormalWidthTier>("medium");
    const [collapsedBySection, setCollapsedBySection] = useState<
      Record<FormalSectionKey, boolean>
    >(INITIAL_COLLAPSED_SECTIONS);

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

    // Auto-expand a collapsed section ONLY when `selectedCardKey` actually changes
    // (never override a user's manual collapse click on the current section).
    useEffect(() => {
      const prevKey = prevSelectedCardKeyRef.current;
      prevSelectedCardKeyRef.current = selectedCardKey;
      if (!selectedCardKey || selectedCardKey === prevKey) return;
      const targetSection = listData.sections.find((sec) =>
        sec.nodes.some((n) => n.cardKey === selectedCardKey)
      );
      if (!targetSection) return;
      setCollapsedBySection((prev) =>
        prev[targetSection.key]
          ? { ...prev, [targetSection.key]: false }
          : prev
      );
    }, [selectedCardKey, listData.sections]);

    const selectedSectionKey = useMemo<FormalSectionKey | null>(() => {
      if (!selectedCardKey) return null;
      const found = listData.sections.find((sec) =>
        sec.nodes.some((n) => n.cardKey === selectedCardKey)
      );
      return found?.key ?? null;
    }, [selectedCardKey, listData.sections]);

    const isSelectedSectionExpanded =
      selectedSectionKey !== null && !collapsedBySection[selectedSectionKey];

    // Keep keyboard-selected row visible without smooth-scroll thrashing or unrelated collapse queries
    useEffect(() => {
      const container = listScrollRef.current;
      if (!selectedCardKey || !isSelectedSectionExpanded || !container) return;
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
    }, [selectedCardKey, isSelectedSectionExpanded]);

    const sectionHints = useMemo(() => {
      const hints: Partial<Record<FormalSectionKey, string>> = {};
      for (const section of listData.sections) {
        hints[section.key] = formatFormalSectionHint(section);
      }
      return hints;
    }, [listData.sections]);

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

    const handleToggleSection = useCallback((key: FormalSectionKey) => {
      setCollapsedBySection((prev) => ({
        ...prev,
        [key]: !prev[key],
      }));
    }, []);

    const showProjectBadge = listScope === "all" && clusters.length >= 2;
    const projectColWidthPx = useMemo(
      () => computeFormalProjectColWidthPx(clusters, widthTier),
      [clusters, widthTier]
    );
    const hasFilterOrQuery =
      filter !== "all" || searchQuery.trim().length > 0;

    const isWide = widthTier === "wide";
    const isCompact = widthTier === "compact";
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
            background: "var(--modal-bg)",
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
            style={{
              background:
                "color-mix(in srgb, var(--modal-footer) 78%, var(--shell-solid))",
            }}
          >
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
              <div className={isCompact ? "p-2.5 space-y-3" : "p-3.5 space-y-4"}>
                {listData.sections.map((section) => {
                  const collapsed =
                    section.collapsible && collapsedBySection[section.key];
                  const spec = SECTION_STYLE[section.key];
                  const hint = sectionHints[section.key] ?? "";

                  return (
                    <section key={section.key} className="space-y-1.5">
                      {/* High-contrast external section header (distinct from child rows) */}
                      <div
                        role={section.collapsible ? "button" : undefined}
                        tabIndex={section.collapsible ? 0 : undefined}
                        aria-expanded={
                          section.collapsible ? !collapsed : undefined
                        }
                        onClick={
                          section.collapsible
                            ? () => handleToggleSection(section.key)
                            : undefined
                        }
                        onKeyDown={
                          section.collapsible
                            ? (e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  handleToggleSection(section.key);
                                }
                              }
                            : undefined
                        }
                        className={`px-1 flex items-center justify-between gap-2 ${
                          section.collapsible ? "cursor-pointer" : ""
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-5 h-5 rounded-md inline-flex items-center justify-center shrink-0 border"
                            style={{
                              background: spec.soft,
                              borderColor: spec.border,
                            }}
                          >
                            {renderSectionIcon(section.key, spec.fg)}
                          </span>
                          <span
                            className="text-[13px] font-extrabold tracking-tight truncate"
                            style={{ color: spec.titleColor }}
                          >
                            {section.title}
                          </span>
                          <span
                            className="font-mono-code tabular-nums px-1.5 py-0.5 rounded-full text-[11px] font-extrabold leading-none shrink-0 border"
                            style={{
                              background: spec.soft,
                              color: spec.titleColor,
                              borderColor: spec.border,
                            }}
                          >
                            {section.nodes.length}
                          </span>
                          {!isCompact && hint && (
                            <span
                              className="text-xs truncate"
                              style={{ color: "var(--text-muted)" }}
                            >
                              · {hint}
                            </span>
                          )}
                        </div>
                        {section.collapsible && (
                          <span
                            className="inline-flex items-center gap-0.5 font-mono-code text-[11px] shrink-0"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {collapsed ? (
                              <>
                                <span>펼치기</span>
                                <ChevronRight className="w-3.5 h-3.5" />
                              </>
                            ) : (
                              <>
                                <span>접기</span>
                                <ChevronDown className="w-3.5 h-3.5" />
                              </>
                            )}
                          </span>
                        )}
                      </div>

                      {!collapsed && (
                        <div
                          className="rounded-2xl overflow-hidden border"
                          style={{
                            background: spec.cardBg,
                            borderColor: spec.border,
                            boxShadow: spec.cardShadow,
                            opacity: spec.cardOpacity,
                          }}
                        >
                          {section.nodes.map((node, idx) => (
                            <ZenDispatchFormalRow
                              key={node.cardKey}
                              node={node}
                              sectionKey={section.key}
                              isFirst={idx === 0}
                              widthTier={widthTier}
                              showProjectBadge={showProjectBadge}
                              projectColWidthPx={projectColWidthPx}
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
                    </section>
                  );
                })}
              </div>
            )}
          </div>

          {/* Slim footer hint (hidden on ultra-narrow widths to save vertical room) */}
          {!isCompact && (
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
