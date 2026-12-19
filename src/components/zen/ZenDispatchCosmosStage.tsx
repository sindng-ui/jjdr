import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import {
  computeCosmosLayout,
  COSMOS_ACTIVE_CENTER,
  findCrossProjectWarpMatch,
  getCollapsedProjectClusters,
  paginateCollapsedProjects,
  passesCosmosFilter,
  scoreCosmosQueryMatch,
  type CosmosFilterMode,
  type CosmosProjectCluster,
  type CosmosWorkerNode,
} from "../../utils/zenDispatchCosmos";
import { useCosmosStageMotion } from "../../hooks/useCosmosStageMotion";
import {
  ZenDispatchCosmosCanvas,
  type CosmosWarpEvent,
} from "./ZenDispatchCosmosCanvas";
import { ZenDispatchCosmosSvgLayer } from "./ZenDispatchCosmosSvgLayer";
import {
  getCosmosPrTone,
  ZenDispatchPlanetNode,
} from "./ZenDispatchPlanetNode";
import {
  RepoFolderIcon,
  ZenDispatchHorizonDock,
} from "./ZenDispatchHorizonDock";
import {
  ZenDispatchCosmosSearchDock,
  ZenDispatchCosmosTopBar,
} from "./ZenDispatchCosmosBars";

export interface CosmosDispatchTrailEvent {
  id: number;
  cardKey: string;
}

interface ZenDispatchCosmosStageProps {
  clusters: readonly CosmosProjectCluster[];
  activeCluster: CosmosProjectCluster;
  selectedCardKey: string | null;
  launchingCardKey: string | null;
  wakingCardKey: string | null;
  seed: number;
  motionEnabled: boolean;
  rapidFire: boolean;
  includeRunning: boolean;
  filter: CosmosFilterMode;
  searchQuery: string;
  dispatchTrailEvent: CosmosDispatchTrailEvent | null;
  onSelectNode: (node: CosmosWorkerNode) => void;
  onActivateProject: (projectId: string, focusCardKey?: string | null) => void;
  onHireNew: (projectId: string) => void;
  onAddProject: () => void;
  onReshuffle: () => void;
  onToggleMotion: () => void;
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

export const ZenDispatchCosmosStage = React.memo(
  function ZenDispatchCosmosStage({
    clusters,
    activeCluster,
    selectedCardKey,
    launchingCardKey,
    wakingCardKey,
    seed,
    motionEnabled,
    rapidFire,
    includeRunning,
    filter,
    searchQuery,
    dispatchTrailEvent,
    onSelectNode,
    onActivateProject,
    onHireNew,
    onAddProject,
    onReshuffle,
    onToggleMotion,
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
  }: ZenDispatchCosmosStageProps) {
    const [hoveredCardKey, setHoveredCardKey] = useState<string | null>(null);
    const [hoveredCollapsedId, setHoveredCollapsedId] = useState<string | null>(
      null
    );
    const [collapsedPage, setCollapsedPage] = useState(0);
    const [warpEvent, setWarpEvent] = useState<CosmosWarpEvent | null>(null);
    const [coreArriveNonce, setCoreArriveNonce] = useState(0);

    const stageRef = useRef<HTMLDivElement>(null);
    const trailSvgRef = useRef<SVGSVGElement>(null);
    const rippleLayerRef = useRef<HTMLDivElement>(null);
    const bodyElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
    const signalPathRefs = useRef<Map<string, SVGPathElement>>(new Map());
    const signalDotRefs = useRef<Map<string, SVGCircleElement>>(new Map());
    const prevProjectRef = useRef<{ id: string; color: string }>({
      id: activeCluster.project.id,
      color: activeCluster.project.color,
    });
    const lastPendingFromPosRef = useRef<{ x: number; y: number } | null>(null);
    const lastHandledTrailIdRef = useRef<number>(0);

    const filteredActiveNodes = useMemo(
      () =>
        activeCluster.nodes.filter((n) =>
          passesCosmosFilter(n, filter, includeRunning)
        ),
      [activeCluster.nodes, filter, includeRunning]
    );

    const layout = useMemo(
      () =>
        computeCosmosLayout(
          filteredActiveNodes,
          activeCluster.project.id,
          seed,
          selectedCardKey
        ),
      [filteredActiveNodes, activeCluster.project.id, seed, selectedCardKey]
    );
    const layoutPositionsRef = useRef(layout.positions);
    layoutPositionsRef.current = layout.positions;

    const collapsedClusters = useMemo(
      () => getCollapsedProjectClusters(clusters, activeCluster.project.id),
      [clusters, activeCluster.project.id]
    );

    const collapsedPageData = useMemo(
      () => paginateCollapsedProjects(collapsedClusters, collapsedPage),
      [collapsedClusters, collapsedPage]
    );

    useEffect(() => {
      if (collapsedPage !== collapsedPageData.page) {
        setCollapsedPage(collapsedPageData.page);
      }
    }, [collapsedPage, collapsedPageData.page]);

    const signalSpecs = useMemo(
      () =>
        collapsedPageData.items
          .map((c, idx) => ({
            id: c.project.id,
            active: c.hasUrgentReview || c.hasCommentReview,
            phase: idx * 0.31,
            speed: c.hasUrgentReview ? 0.2 : 0.14,
          }))
          .filter((s) => s.active)
          .map(({ id, phase, speed }) => ({ id, phase, speed })),
      [collapsedPageData.items]
    );

    const { motionActive, startBloom, spawnRipple, animateSvgArc } =
      useCosmosStageMotion({
        motionEnabled,
        activeProjectId: activeCluster.project.id,
        positions: layout.positions,
        hoveredCardKey,
        signalSpecs,
        stageRef,
        trailSvgRef,
        rippleLayerRef,
        bodyElsRef,
        signalPathRefs,
        signalDotRefs,
      });

    const trimmedQuery = searchQuery.trim();
    const hasQuery = trimmedQuery.length > 0;
    const matchInfo = useMemo(() => {
      const matchedSet = new Set<string>();
      let bestKey: string | null = null;
      let bestScore = -1;
      if (!hasQuery) return { matchedSet, spotlightKey: null as string | null };
      for (const node of layout.visibleNodes) {
        const res = scoreCosmosQueryMatch(node, trimmedQuery);
        if (res.matched) {
          matchedSet.add(node.cardKey);
          if (res.score > bestScore) {
            bestScore = res.score;
            bestKey = node.cardKey;
          }
        }
      }
      return { matchedSet, spotlightKey: bestKey };
    }, [layout.visibleNodes, hasQuery, trimmedQuery]);

    const registerBodyEl = useCallback(
      (cardKey: string, el: HTMLDivElement | null) => {
        if (el) bodyElsRef.current.set(cardKey, el);
        else bodyElsRef.current.delete(cardKey);
      },
      []
    );

    const registerSignalPath = useCallback(
      (projectId: string, el: SVGPathElement | null) => {
        if (el) signalPathRefs.current.set(projectId, el);
        else signalPathRefs.current.delete(projectId);
      },
      []
    );

    const registerSignalDot = useCallback(
      (projectId: string, el: SVGCircleElement | null) => {
        if (el) signalDotRefs.current.set(projectId, el);
        else signalDotRefs.current.delete(projectId);
      },
      []
    );

    // Trigger short 300ms interstellar transition whenever active project switches
    useEffect(() => {
      const prev = prevProjectRef.current;
      const curId = activeCluster.project.id;
      const curColor = activeCluster.project.color;
      if (prev.id === curId) return;

      const fromPos = lastPendingFromPosRef.current ?? { x: 50, y: 88 };
      lastPendingFromPosRef.current = null;
      const prevDestPos = collapsedPageData.positions[prev.id] ?? { x: 50, y: 88 };
      prevProjectRef.current = { id: curId, color: curColor };

      startBloom(
        curId,
        layout.visibleNodes.map((n) => n.cardKey)
      );
      setCoreArriveNonce((n) => n + 1);

      if (motionActive) {
        setWarpEvent({ id: Date.now(), color: curColor });
        spawnRipple(COSMOS_ACTIVE_CENTER.x, COSMOS_ACTIVE_CENTER.y, curColor);
        animateSvgArc({
          x1Pct: fromPos.x,
          y1Pct: fromPos.y,
          x2Pct: COSMOS_ACTIVE_CENTER.x,
          y2Pct: COSMOS_ACTIVE_CENTER.y,
          color: curColor,
          strokeWidth: 2.4,
          maxAlpha: 0.85,
          bendX: -46,
          bendY: 0,
          durationMs: 230,
        });
        animateSvgArc({
          x1Pct: COSMOS_ACTIVE_CENTER.x,
          y1Pct: COSMOS_ACTIVE_CENTER.y,
          x2Pct: prevDestPos.x,
          y2Pct: prevDestPos.y,
          color: prev.color,
          strokeWidth: 1.6,
          maxAlpha: 0.45,
          bendX: 46,
          bendY: 0,
          durationMs: 230,
        });
      }
    }, [
      activeCluster.project.id,
      activeCluster.project.color,
      collapsedPageData.positions,
      layout.visibleNodes,
      motionActive,
      startBloom,
      spawnRipple,
      animateSvgArc,
    ]);

    // Dispatch light trail to right terminal edge (deduped by event id so reshuffle never replays)
    useEffect(() => {
      if (!dispatchTrailEvent || !motionActive) return;
      if (lastHandledTrailIdRef.current === dispatchTrailEvent.id) return;
      lastHandledTrailIdRef.current = dispatchTrailEvent.id;
      const pos = layoutPositionsRef.current[dispatchTrailEvent.cardKey];
      if (!pos) return;
      animateSvgArc({
        x1Pct: pos.x,
        y1Pct: pos.y,
        x2Pct: 100,
        y2Pct: Math.max(12, Math.min(62, pos.y - 4)),
        color: "var(--ready-fg)",
        strokeWidth: 2.6,
        maxAlpha: 0.9,
        bendX: 0,
        bendY: -36,
        durationMs: 340,
      });
    }, [dispatchTrailEvent, motionActive, animateSvgArc]);

    const handleSearchChange = useCallback(
      (nextQuery: string) => {
        onChangeSearchQuery(nextQuery);
        if (!nextQuery.trim()) return;
        const warpMatch = findCrossProjectWarpMatch(
          clusters,
          activeCluster.project.id,
          nextQuery,
          filter,
          includeRunning
        );
        if (!warpMatch) return;
        if (warpMatch.isCrossProject) {
          lastPendingFromPosRef.current =
            collapsedPageData.positions[warpMatch.projectId] ?? null;
          onActivateProject(warpMatch.projectId, warpMatch.cardKey);
        } else if (warpMatch.exactPr && warpMatch.cardKey !== selectedCardKey) {
          onSelectNode(warpMatch.node);
        }
      },
      [
        onChangeSearchQuery,
        clusters,
        activeCluster.project.id,
        filter,
        includeRunning,
        collapsedPageData.positions,
        onActivateProject,
        selectedCardKey,
        onSelectNode,
      ]
    );

    const handleSearchSubmit = useCallback(() => {
      if (!matchInfo.spotlightKey) return;
      const target = layout.visibleNodes.find(
        (n) => n.cardKey === matchInfo.spotlightKey
      );
      if (target) onSelectNode(target);
    }, [matchInfo.spotlightKey, layout.visibleNodes, onSelectNode]);

    const handleSelectNodeWithRipple = useCallback(
      (node: CosmosWorkerNode) => {
        const pos = layout.positions[node.cardKey];
        if (pos) {
          const tone = getCosmosPrTone(
            node.reviewStatus,
            node.prNumber,
            node.primaryReviewer,
            node.actionableCount
          );
          spawnRipple(pos.x, pos.y, tone?.fg ?? activeCluster.project.color);
        }
        onSelectNode(node);
      },
      [layout.positions, spawnRipple, activeCluster.project.color, onSelectNode]
    );

    const handleActivateCollapsed = useCallback(
      (projectId: string, fromPos?: { x: number; y: number }) => {
        lastPendingFromPosRef.current = fromPos ?? null;
        if (searchQuery) onChangeSearchQuery("");
        onActivateProject(projectId, null);
      },
      [searchQuery, onChangeSearchQuery, onActivateProject]
    );

    const handleJumpCollapsedPr = useCallback(
      (
        projectId: string,
        cardKey: string,
        fromPos?: { x: number; y: number }
      ) => {
        lastPendingFromPosRef.current = fromPos ?? null;
        if (searchQuery) onChangeSearchQuery("");
        onActivateProject(projectId, cardKey);
      },
      [searchQuery, onChangeSearchQuery, onActivateProject]
    );

    const activeProj = activeCluster.project;
    const emptyReason =
      activeCluster.nodes.length === 0
        ? "이 프로젝트에 대기 중인 워크트리가 없습니다"
        : layout.visibleNodes.length === 0 ||
          (hasQuery && matchInfo.matchedSet.size === 0)
        ? "조건에 일치하는 워크트리가 없습니다"
        : null;

    return (
      <div
        data-cosmos-motion={motionActive ? "on" : "off"}
        className="flex-1 min-h-0 flex flex-col gap-2.5 pt-2.5 pb-1 select-none"
      >
        <ZenDispatchCosmosTopBar
          activeProject={activeProj}
          visibleCount={layout.visibleNodes.length}
          overflowCount={layout.overflowCount}
          motionEnabled={motionEnabled}
          rapidFire={rapidFire}
          onReshuffle={onReshuffle}
          onToggleMotion={onToggleMotion}
          onToggleRapidFire={onToggleRapidFire}
          onHireNew={onHireNew}
        />

        <div
          ref={stageRef}
          className="relative flex-1 min-h-[380px] rounded-[28px] overflow-hidden border"
          style={{
            borderColor: "var(--card-border)",
            background:
              "color-mix(in srgb, var(--modal-bg) 68%, var(--shell-solid))",
          }}
        >
          <ZenDispatchCosmosCanvas
            activeColor={activeProj.color}
            warpEvent={warpEvent}
            motionActive={motionActive}
          />

          <ZenDispatchCosmosSvgLayer
            activeColor={activeProj.color}
            visibleNodes={layout.visibleNodes}
            positions={layout.positions}
            selectedCardKey={selectedCardKey}
            hasQuery={hasQuery}
            matchedSet={matchInfo.matchedSet}
            visibleCollapsed={collapsedPageData.items}
            collapsedPositions={collapsedPageData.positions}
            hoveredCollapsedId={hoveredCollapsedId}
            motionActive={motionActive}
            registerSignalPath={registerSignalPath}
            registerSignalDot={registerSignalDot}
          />

          <svg
            ref={trailSvgRef}
            viewBox="0 0 1000 610"
            preserveAspectRatio="none"
            className="absolute inset-0 w-full h-full pointer-events-none z-30"
            aria-hidden="true"
          />

          <div
            ref={rippleLayerRef}
            className="absolute inset-0 pointer-events-none overflow-hidden z-10"
          />

          {/* Subtle top orbit & status legend */}
          <div
            className="pointer-events-none absolute top-3 inset-x-4 z-10 flex items-center justify-between gap-2 flex-wrap text-[11px]"
            style={{ color: "var(--text-muted)" }}
          >
            <span className="font-mono-code opacity-80">
              안쪽: 리뷰 수정 PR · 중간: 오픈 PR / AI 대기 · 바깥: 빈 슬롯 / MERGED
            </span>
            <div className="hidden sm:flex items-center gap-2.5 opacity-85">
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full" style={{ background: "var(--action-fg)" }} />
                수정요청
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full" style={{ background: "var(--warn-fg)" }} />
                코멘트
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full" style={{ background: "var(--accent)" }} />
                오픈 PR
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full" style={{ background: "var(--ready-fg)" }} />
                AI 대기
              </span>
            </div>
          </div>

          {/* Active central project core + bottom collapsed projects dock */}
          <div className="absolute inset-0 z-15 pointer-events-none">
            <div
              className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center"
              style={{
                left: `${COSMOS_ACTIVE_CENTER.x}%`,
                top: `${COSMOS_ACTIVE_CENTER.y}%`,
              }}
            >
              <div
                key={coreArriveNonce}
                className={`relative flex items-center justify-center ${
                  coreArriveNonce > 0 ? "zen-dispatch-core-arrive" : ""
                }`}
              >
                <span
                  className="pointer-events-none absolute -inset-2.5 rounded-full"
                  style={{
                    border: `1.5px dashed color-mix(in srgb, ${activeProj.color} 45%, transparent)`,
                  }}
                />
                <div
                  className="inline-flex items-center gap-2 pl-2.5 pr-2 py-1.5 rounded-full border-2"
                  style={{
                    borderColor: activeProj.color,
                    background: `radial-gradient(circle at 22% 50%, color-mix(in srgb, ${activeProj.color} 18%, transparent) 0%, var(--modal-bg) 76%)`,
                    boxShadow: "0 10px 24px rgba(0, 0, 0, 0.22)",
                  }}
                >
                  <span
                    className="w-6 h-6 rounded-full inline-flex items-center justify-center shrink-0"
                    style={{
                      background: `color-mix(in srgb, ${activeProj.color} 16%, var(--input-bg))`,
                      border: `1.5px solid ${activeProj.color}`,
                    }}
                  >
                    <RepoFolderIcon color={activeProj.color} size={13} />
                  </span>
                  <div className="flex items-center gap-1.5 pr-0.5">
                    <span
                      className="text-xs font-black tracking-tight whitespace-nowrap"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {activeProj.name}
                    </span>
                    <span
                      className="px-1.5 py-0.5 rounded-full text-[11px] font-mono-code font-bold"
                      style={{
                        background: `color-mix(in srgb, ${activeProj.color} 15%, var(--input-bg))`,
                        color: activeProj.color,
                      }}
                    >
                      {layout.visibleNodes.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onHireNew(activeProj.id)}
                    title={`${activeProj.name} 새 워크트리 추가`}
                    className="w-6 h-6 rounded-full inline-flex items-center justify-center cursor-pointer hover:scale-110 transition-transform"
                    style={{
                      background: "var(--primary-btn-bg)",
                      color: "var(--primary-btn-fg)",
                    }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            <ZenDispatchHorizonDock
              visibleCollapsed={collapsedPageData.items}
              totalCollapsedCount={collapsedClusters.length}
              positions={collapsedPageData.positions}
              page={collapsedPageData.page}
              totalPages={collapsedPageData.totalPages}
              onChangePage={setCollapsedPage}
              onActivateProject={handleActivateCollapsed}
              onJumpToPr={handleJumpCollapsedPr}
              onHoverCollapsed={setHoveredCollapsedId}
              onAddProject={onAddProject}
            />
          </div>

          {/* Active worktree planet nodes */}
          <div className="absolute inset-0 z-20 pointer-events-none">
            {layout.visibleNodes.map((node) => {
              const nodeLayout = layout.positions[node.cardKey];
              if (!nodeLayout) return null;
              return (
                <ZenDispatchPlanetNode
                  key={node.cardKey}
                  node={node}
                  layout={nodeLayout}
                  isSelected={selectedCardKey === node.cardKey}
                  isSpotlight={
                    hasQuery && matchInfo.spotlightKey === node.cardKey
                  }
                  isDimmed={hasQuery && !matchInfo.matchedSet.has(node.cardKey)}
                  isLaunching={launchingCardKey === node.cardKey}
                  isWaking={wakingCardKey === node.cardKey}
                  registerBodyEl={registerBodyEl}
                  onSelect={handleSelectNodeWithRipple}
                  onHoverChange={setHoveredCardKey}
                  onReviewFix={onReviewFix}
                  onWakeAi={onWakeAi}
                  onEdit={onEditNode}
                  onDiff={onDiffNode}
                  onTeardown={onTeardownNode}
                />
              );
            })}
          </div>

          {emptyReason && (
            <div
              className="pointer-events-none absolute inset-x-0 flex items-center justify-center z-25"
              style={{ top: "55%" }}
            >
              <div
                className="pointer-events-auto inline-flex items-center gap-2.5 px-4 py-2 rounded-full border text-xs"
                style={{
                  background: "var(--modal-bg)",
                  borderColor: "var(--card-border)",
                  color: "var(--text-secondary)",
                }}
              >
                <span>{emptyReason}</span>
                {activeCluster.nodes.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => onHireNew(activeProj.id)}
                    className="px-2.5 py-0.5 rounded-full text-[11px] font-bold cursor-pointer"
                    style={{
                      background: "var(--primary-btn-bg)",
                      color: "var(--primary-btn-fg)",
                    }}
                  >
                    + 워크트리 생성
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      onChangeSearchQuery("");
                      onChangeFilter("all");
                    }}
                    className="px-2 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer"
                    style={{
                      background: "var(--input-bg)",
                      color: "var(--text-primary)",
                      border: "1px solid var(--pill-border)",
                    }}
                  >
                    필터 해제
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        <ZenDispatchCosmosSearchDock
          searchQuery={searchQuery}
          filter={filter}
          includeRunning={includeRunning}
          runningCount={activeCluster.runningCount}
          rapidFire={rapidFire}
          onSearchChange={handleSearchChange}
          onSearchSubmit={handleSearchSubmit}
          onChangeFilter={onChangeFilter}
          onToggleIncludeRunning={onToggleIncludeRunning}
          onReturnToTerminal={onReturnToTerminal}
        />
      </div>
    );
  }
);
