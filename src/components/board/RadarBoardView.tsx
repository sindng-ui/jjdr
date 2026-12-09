import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FolderPlus, X } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { RadarProjectNest } from "./RadarProjectNest";
import { RadarAutoReviewNest } from "./RadarAutoReviewNest";
import { ExternalShellTray } from "./ExternalShellTray";
import { RadarGlanceStage } from "./RadarGlanceStage";
import { partitionRadarLanesForAutoReview } from "../../utils/radarAutoReview";
import { normalizePath } from "../../workers/dashboardLogic";
import {
  computeEffectiveMaxRadarNavWidthPx,
  DEFAULT_RADAR_NAV_WIDTH_PX,
  MIN_RADAR_NAV_WIDTH_PX,
} from "../../utils/terminalSplit";
import { usePointerReorder } from "../../hooks/usePointerReorder";
import { reorderProjects } from "../../services/tauriBridge";

/**
 * Radar v2 ("Calm Command Nest") 2-Pane Body:
 * - Left pane (fixed resizable width `radarNavWidthPx`): unified Project + Worktree nests
 * - Right pane (`flex-1`): 0ms Quick Glance Stage when terminal is closed;
 *   when terminal drawer opens, App.tsx mounts AttachedTerminalDrawer in the exact same right space
 *   with zero horizontal layout shift.
 */
export const RadarBoardView = React.memo(function RadarBoardView() {
  const matrixLanes = useAppStore((s) => s.computed.matrixLanes);
  const unassigned = useAppStore((s) => s.computed.unassignedSessions);
  const projects = useAppStore((s) => s.projects);
  const rootCardMode = useAppStore(
    (s) => s.settings.root_card_mode ?? "header_chip"
  );

  const radarNavWidthPx = useUiStore((s) => s.radarNavWidthPx);
  const setRadarNavWidthPx = useUiStore((s) => s.setRadarNavWidthPx);
  const selectedProjectId = useUiStore((s) => s.selectedProjectId);
  const selectedCardKey = useUiStore((s) => s.selectedCardKey);
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const terminalDrawerOpen = useUiStore((s) => s.terminalDrawerOpen);
  const searchQuery = useUiStore((s) => s.searchQuery);
  const activeGroup = useUiStore((s) => s.activeGroup);
  const clearFilters = useUiStore((s) => s.clearFilters);
  const setProjectModalProject = useUiStore((s) => s.setProjectModalProject);
  const setSelectedCardKey = useUiStore((s) => s.setSelectedCardKey);
  const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
  const showToast = useUiStore((s) => s.showToast);

  const [resizingNav, setResizingNav] = useState(false);
  const navPaneRef = useRef<HTMLDivElement>(null);
  const activeNavDragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      activeNavDragCleanupRef.current?.();
    };
  }, []);
  const lanesListRef = useRef<HTMLDivElement>(null);

  const visibleProjectIds = useMemo(
    () => matrixLanes.map((l) => l.project.id),
    [matrixLanes]
  );

  const handleReorderProjects = useCallback(
    async (nextVisibleIds: string[]) => {
      const prev = useAppStore.getState().projects;
      const visibleSet = new Set(nextVisibleIds);
      let cursor = 0;
      const fullNextIds = prev.map((p) =>
        visibleSet.has(p.id) ? nextVisibleIds[cursor++] : p.id
      );
      const byId = new Map(prev.map((p) => [p.id, p]));
      const optimistic = fullNextIds
        .map((id) => byId.get(id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p));
      useAppStore.getState().setProjects(optimistic);
      try {
        const persisted = await reorderProjects(fullNextIds);
        useAppStore.getState().setProjects(persisted);
      } catch (e) {
        useAppStore.getState().setProjects(prev);
        showToast(`프로젝트 순서 저장 실패: ${String(e)}`, "error");
      }
    },
    [showToast]
  );

  const handleReorderProjectsSync = useCallback(
    (nextIds: string[]) => {
      void handleReorderProjects(nextIds);
    },
    [handleReorderProjects]
  );

  const {
    draggingId: draggingProjectId,
    overId: overProjectId,
    startDrag: startProjectDrag,
    shouldSuppressClick: shouldSuppressProjectClick,
  } = usePointerReorder({
    ids: visibleProjectIds,
    containerRef: lanesListRef,
    onReorder: handleReorderProjectsSync,
    disabled: visibleProjectIds.length <= 1,
    itemAttribute: "data-project-reorder-id",
    allowSelfButton: true,
  });

  const isDrawerOpen = terminalDrawerOpen || Boolean(attachedAddress);
  const bulkSelectMode = useUiStore((s) => s.radarBulkSelectMode);
  const bulkSelectedKeys = useUiStore((s) => s.radarSelectedWorktreeKeys);
  const setRadarBulkWorktrees = useUiStore((s) => s.setRadarBulkWorktrees);
  const clearRadarBulkSelection = useUiStore((s) => s.clearRadarBulkSelection);
  const openBatchTeardownModal = useUiStore((s) => s.openBatchTeardownModal);
  const autoReviewJobsByWorktree = useAppStore(
    (s) => s.autoReviewJobsByWorktree
  );
  const removingWorktreePaths = useAppStore((s) => s.removingWorktreePaths);

  const { autoReviewItems, userLanes } = useMemo(
    () =>
      partitionRadarLanesForAutoReview(
        matrixLanes,
        autoReviewJobsByWorktree,
        removingWorktreePaths
      ),
    [matrixLanes, autoReviewJobsByWorktree, removingWorktreePaths]
  );

  const firstCardInfo = useMemo(() => {
    if (autoReviewItems.length > 0) {
      const first = autoReviewItems[0];
      return {
        key: `wt::${first.project.id}::${normalizePath(first.cell.worktree.path)}`,
        addr: first.cell.sessions[0]?.address ?? null,
      };
    }
    for (const lane of userLanes) {
      if (lane.cells.length > 0) {
        const nonRoot = lane.cells.find((item) => !item.worktree.is_main);
        const c =
          rootCardMode !== "card" && nonRoot ? nonRoot : lane.cells[0];
        return {
          key: `wt::${lane.project.id}::${normalizePath(c.worktree.path)}`,
          addr: c.sessions[0]?.address ?? null,
        };
      }
    }
    if (unassigned.length > 0) {
      return {
        key: `ext::${unassigned[0].address}`,
        addr: unassigned[0].address,
      };
    }
    return null;
  }, [autoReviewItems, userLanes, unassigned, rootCardMode]);

  useEffect(() => {
    if (!selectedCardKey && firstCardInfo) {
      setSelectedCardKey(firstCardInfo.key);
      setSelectedAddress(firstCardInfo.addr);
    }
  }, [selectedCardKey, firstCardInfo, setSelectedCardKey, setSelectedAddress]);

  // Double-click a project header: Solo-expand that project and collapse all others (or restore all).
  // Reads `matrixLanes` imperatively so callback identity stays stable and preserves `React.memo` on every `RadarProjectNest`.
  const handleSoloToggle = useCallback((projectId: string) => {
    const ui = useUiStore.getState();
    const laneIds = useAppStore
      .getState()
      .computed.matrixLanes.map((l) => l.project.id);
    if (laneIds.length <= 1) return;

    const othersAllCollapsed = laneIds
      .filter((id) => id !== projectId)
      .every((id) => Boolean(ui.collapsedProjects[id]));
    const targetExpanded = !ui.collapsedProjects[projectId];

    const nextCollapsed: Record<string, boolean> = {
      ...ui.collapsedProjects,
    };
    if (othersAllCollapsed && targetExpanded) {
      for (const id of laneIds) nextCollapsed[id] = false;
    } else {
      for (const id of laneIds) nextCollapsed[id] = id !== projectId;
    }
    useUiStore.setState({ collapsedProjects: nextCollapsed });
  }, []);

  // Drag handle to resize left nav pane in Glance mode (shared width with Terminal mode!)
  const handleStartResizeNav = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      activeNavDragCleanupRef.current?.();
      const startX = e.clientX;
      const startWidth = radarNavWidthPx;
      setResizingNav(true);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      let rafId: number | null = null;
      let latest = startWidth;

      const maxNavWidth = computeEffectiveMaxRadarNavWidthPx(
        navPaneRef.current?.parentElement?.clientWidth
      );
      const onPointerMove = (moveEv: PointerEvent) => {
        latest = Math.max(
          MIN_RADAR_NAV_WIDTH_PX,
          Math.min(maxNavWidth, Math.round(startWidth + (moveEv.clientX - startX)))
        );
        if (rafId === null) {
          rafId = requestAnimationFrame(() => {
            rafId = null;
            if (navPaneRef.current) {
              navPaneRef.current.style.width = `${latest}px`;
            }
          });
        }
      };

      const onPointerUp = () => {
        activeNavDragCleanupRef.current = null;
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        setRadarNavWidthPx(latest);
        setResizingNav(false);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
        window.removeEventListener("blur", onPointerUp);
      };

      activeNavDragCleanupRef.current = onPointerUp;
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
      window.addEventListener("blur", onPointerUp);
    },
    [radarNavWidthPx, setRadarNavWidthPx]
  );

  const hasFilter =
    Boolean(selectedProjectId) ||
    searchQuery.trim().length > 0 ||
    (activeGroup !== "" && activeGroup !== "All");

  if (projects.length === 0 && unassigned.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
        <div
          className="w-14 h-14 rounded-2xl flex items-center justify-center mb-4"
          style={{
            background: "var(--pill-bg)",
            border: "1px solid var(--pill-border)",
            color: "var(--text-secondary)",
          }}
        >
          <FolderPlus className="w-6 h-6" />
        </div>
        <h2
          className="text-lg font-extrabold"
          style={{ color: "var(--text-primary)" }}
        >
          등록된 프로젝트가 없습니다
        </h2>
        <p
          className="mt-2 text-sm max-w-sm leading-relaxed"
          style={{ color: "var(--text-muted)" }}
        >
          Git 저장소를 등록하면 모든 Worktree와 AI 세션을 한눈에 관리할 수 있습니다.
        </p>
        <button
          type="button"
          onClick={() => setProjectModalProject("new")}
          className="jjdr-primary-btn mt-5 px-5 py-2.5 rounded-full text-sm font-bold shadow-sm transition-opacity cursor-pointer"
        >
          + Git 프로젝트 추가
        </button>
      </div>
    );
  }

  return (
    <div
      className={`${
        isDrawerOpen ? "shrink-0" : "flex-1"
      } h-full min-h-0 flex min-w-0 overflow-hidden`}
    >
      {/* Left Integrated Navigator: Project + Worktree Nests (single vertical scroll) */}
      <div
        ref={navPaneRef}
        data-jjdr-radar-nav="true"
        style={{ width: `${radarNavWidthPx}px` }}
        className="shrink-0 h-full min-h-0 flex flex-col overflow-hidden"
      >
        {hasFilter && (
          <div className="px-3.5 pt-3 pb-1 shrink-0">
            <div
              className="flex items-center justify-between gap-2 px-3.5 py-1.5 rounded-full text-xs"
              style={{
                background: "var(--pill-bg)",
                border: "1px solid var(--pill-border)",
              }}
            >
              <span
                className="truncate"
                style={{ color: "var(--text-secondary)" }}
              >
                필터
                {selectedProjectId
                  ? ` · ${
                      projects.find((p) => p.id === selectedProjectId)?.name ??
                      ""
                    }`
                  : ""}
                {searchQuery.trim() ? ` · "${searchQuery.trim()}"` : ""}
                {activeGroup !== "All" ? ` · ${activeGroup}` : ""}
              </span>
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex items-center gap-1 hover:underline text-xs font-bold cursor-pointer shrink-0"
                style={{ color: "var(--accent)" }}
              >
                <X className="w-3 h-3" />
                초기화
              </button>
            </div>
          </div>
        )}

        <div
          ref={lanesListRef}
          className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-3"
        >
          <RadarAutoReviewNest items={autoReviewItems} />

          {userLanes.map((lane) => (
            <RadarProjectNest
              key={lane.project.id}
              lane={lane}
              onSoloToggle={handleSoloToggle}
              isProjectDragging={draggingProjectId === lane.project.id}
              isProjectDropTarget={
                overProjectId === lane.project.id &&
                draggingProjectId !== null &&
                draggingProjectId !== lane.project.id
              }
              onStartProjectDrag={startProjectDrag}
              shouldSuppressProjectClick={shouldSuppressProjectClick}
            />
          ))}

          <ExternalShellTray unassigned={unassigned} />

          {matrixLanes.length === 0 && unassigned.length === 0 && (
            <div
              className="rounded-[18px] p-6 text-center text-sm"
              style={{
                border: "1px dashed var(--divider)",
                color: "var(--text-muted)",
              }}
            >
              일치하는 Worktree가 없습니다
            </div>
          )}
        </div>

        {bulkSelectMode && (() => {
          const deletableCells = matrixLanes.flatMap((lane) =>
            lane.cells
              .filter((c) => !c.worktree.is_main)
              .map((c) => ({
                cardKey: `wt::${lane.project.id}::${normalizePath(c.worktree.path)}`,
                projectId: lane.project.id,
                worktree: c.worktree,
                sessions: c.sessions,
              }))
          );
          const mergedKeys = deletableCells
            .filter((item) => item.worktree.is_merged)
            .map((item) => item.cardKey);
          const selectedItems = deletableCells.filter(
            (item) => Boolean(bulkSelectedKeys[item.cardKey])
          );
          return (
            <div
              className="px-3.5 py-2.5 shrink-0 flex items-center justify-between gap-2 flex-wrap"
              style={{
                borderTop: "1px solid var(--action-border)",
                background: "var(--surface-1)",
              }}
            >
              <div className="flex items-center gap-1.5 flex-wrap">
                <span
                  className="text-xs font-bold font-mono-code"
                  style={{ color: "var(--action-fg)" }}
                >
                  {selectedItems.length}개 선택
                </span>
                {mergedKeys.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setRadarBulkWorktrees(mergedKeys)}
                    className="jjdr-pill px-2 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer"
                    style={{ color: "var(--ready-fg)" }}
                  >
                    머지됨 선택 ({mergedKeys.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={clearRadarBulkSelection}
                  className="jjdr-pill px-2 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer"
                  style={{ color: "var(--text-muted)" }}
                >
                  취소
                </button>
              </div>
              <button
                type="button"
                disabled={selectedItems.length === 0}
                onClick={() =>
                  openBatchTeardownModal(
                    selectedItems.map((item) => ({
                      projectId: item.projectId,
                      worktreePath: item.worktree.path,
                      branch: item.worktree.branch,
                      isMerged: item.worktree.is_merged,
                      dirtyCount: item.worktree.dirty_count,
                      terminalAddresses: item.sessions.map((s) => s.address),
                    }))
                  )
                }
                className="px-3 py-1 rounded-full text-xs font-bold cursor-pointer disabled:opacity-40"
                style={{
                  background: "var(--action-fg)",
                  color: "#fff",
                }}
              >
                {selectedItems.length}개 삭제…
              </button>
            </div>
          );
        })()}
      </div>

      {/* Right Stage in Glance Mode (when Terminal Drawer is closed) */}
      {!isDrawerOpen && (
        <>
          <div
            onPointerDown={handleStartResizeNav}
            onDoubleClick={() => setRadarNavWidthPx(DEFAULT_RADAR_NAV_WIDTH_PX)}
            title="드래그하여 좌우 영역 너비 조절 · 더블클릭 기본 폭 복원"
            className="group w-2.5 flex items-center justify-center cursor-col-resize shrink-0 select-none"
            style={{ borderLeft: "1px solid var(--divider)" }}
          >
            <div
              className="w-1 h-14 rounded-full transition-transform group-hover:scale-y-150"
              style={{
                background: resizingNav
                  ? "var(--accent)"
                  : "var(--pill-border)",
                opacity: resizingNav ? 1 : 0.55,
              }}
            />
          </div>

          <RadarGlanceStage />
        </>
      )}
    </div>
  );
});
