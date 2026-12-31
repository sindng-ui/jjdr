import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FolderPlus } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  useActiveAppStore,
  useActiveUiStore,
} from "../../hooks/useActiveStoreValue";
import { RadarProjectNest } from "./RadarProjectNest";
import { RadarAutoReviewNest } from "./RadarAutoReviewNest";
import { ExternalShellTray } from "./ExternalShellTray";
import { RadarGlanceStage } from "./RadarGlanceStage";
import { RadarFilterBanner } from "./RadarFilterBanner";
import { RadarBulkActionBar } from "./RadarBulkActionBar";
import { partitionRadarLanesForAutoReview } from "../../utils/radarAutoReview";
import {
  pickInitialRadarCard,
  resolveRadarEntrySyncPatch,
} from "../../utils/radarTerminalPolicy";
import {
  computeEffectiveMaxRadarNavWidthPx,
  DEFAULT_RADAR_NAV_WIDTH_PX,
  MIN_RADAR_NAV_WIDTH_PX,
} from "../../utils/terminalSplit";
import { usePointerReorder } from "../../hooks/usePointerReorder";
import { reorderProjects } from "../../services/tauriBridge";

interface RadarBoardViewProps {
  isActive?: boolean;
}

/**
 * Radar v2 ("Calm Command Nest") 2-Pane Body:
 * - Left pane (fixed resizable width `radarNavWidthPx`): unified Project + Worktree nests
 * - Right pane (`flex-1`): 0ms Quick Glance Stage when terminal is closed;
 *   when terminal drawer opens, App.tsx mounts AttachedTerminalDrawer in the exact same right space
 *   with zero horizontal layout shift.
 */
export const RadarBoardView = React.memo(function RadarBoardView({
  isActive = true,
}: RadarBoardViewProps) {
  const matrixLanes = useActiveAppStore(isActive, (s) => s.computed.matrixLanes);
  const unassigned = useActiveAppStore(
    isActive,
    (s) => s.computed.unassignedSessions
  );
  const hasAnyProjects = useActiveAppStore(isActive, (s) => s.projects.length > 0);
  const rootCardMode = useActiveAppStore(
    isActive,
    (s) => s.settings.root_card_mode ?? "header_chip"
  );
  const autoReviewJobsByWorktree = useActiveAppStore(
    isActive,
    (s) => s.autoReviewJobsByWorktree
  );
  const removingWorktreePaths = useActiveAppStore(
    isActive,
    (s) => s.removingWorktreePaths
  );

  const radarNavWidthPx = useActiveUiStore(isActive, (s) => s.radarNavWidthPx);
  const selectedProjectId = useActiveUiStore(isActive, (s) => s.selectedProjectId);
  const hasSelectedCard = useActiveUiStore(isActive, (s) =>
    Boolean(s.selectedCardKey)
  );
  const isDrawerOpen = useActiveUiStore(
    isActive,
    (s) => s.terminalDrawerOpen || Boolean(s.attachedAddress)
  );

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
        useUiStore.getState().showToast(`프로젝트 순서 저장 실패: ${String(e)}`, "error");
      }
    },
    []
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

  const { autoReviewItems, userLanes } = useMemo(
    () =>
      partitionRadarLanesForAutoReview(
        matrixLanes,
        autoReviewJobsByWorktree,
        removingWorktreePaths
      ),
    [matrixLanes, autoReviewJobsByWorktree, removingWorktreePaths]
  );

  const hasVisibleCards = useMemo(
    () =>
      autoReviewItems.length > 0 ||
      userLanes.some((l) => l.cells.length > 0) ||
      unassigned.length > 0,
    [autoReviewItems, userLanes, unassigned]
  );

  const prevIsActiveRef = useRef(false);
  const prevSelectedProjectIdRef = useRef<string | null>(selectedProjectId);

  useEffect(() => {
    const enteredRadar = isActive && !prevIsActiveRef.current;
    const projectChanged = selectedProjectId !== prevSelectedProjectIdRef.current;
    prevIsActiveRef.current = isActive;
    prevSelectedProjectIdRef.current = selectedProjectId;

    if (!isActive || !hasVisibleCards) return;
    // Steady-state fast path: skip O(W+T) entry/fallback scans while already inside Radar with a valid card
    if (!enteredRadar && !projectChanged && hasSelectedCard) return;

    const ui = useUiStore.getState();
    const app = useAppStore.getState();
    const curKey = ui.selectedCardKey;
    const needsInitial =
      !curKey ||
      Boolean(
        selectedProjectId &&
          curKey.startsWith("wt::") &&
          !curKey.startsWith(`wt::${selectedProjectId}::`)
      );
    const initialCard = needsInitial
      ? pickInitialRadarCard({
          autoReviewItems,
          userLanes,
          unassigned,
          rootCardMode,
          terminals: app.terminals,
          lastSessionByCardKey: ui.lastSessionByCardKey,
        })
      : null;

    const patch = resolveRadarEntrySyncPatch({
      selectedCardKey: curKey,
      selectedProjectId,
      isDrawerOpen: ui.terminalDrawerOpen || Boolean(ui.attachedAddress),
      attachedAddress: ui.attachedAddress,
      isHealthConnected: app.health.connected,
      radarGlancePinned: ui.radarGlancePinned,
      allowAutoAttachSelected: enteredRadar || projectChanged,
      initialCard,
      autoReviewItems,
      userLanes,
      unassigned,
      terminals: app.terminals,
      lastSessionByCardKey: ui.lastSessionByCardKey,
    });
    if (patch) {
      ui.selectCardAndAttach(patch);
    }
  }, [
    isActive,
    hasSelectedCard,
    selectedProjectId,
    hasVisibleCards,
    rootCardMode,
    autoReviewItems,
    userLanes,
    unassigned,
  ]);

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
        useUiStore.getState().setRadarNavWidthPx(latest);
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
    [radarNavWidthPx]
  );

  if (!hasAnyProjects && unassigned.length === 0) {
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
          onClick={() => useUiStore.getState().setProjectModalProject("new")}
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
        style={{
          width: `${radarNavWidthPx}px`,
          maxWidth: isDrawerOpen ? undefined : "calc(100% - 380px)",
        }}
        className="@container/radar-nav shrink-0 h-full min-h-0 flex flex-col overflow-hidden"
      >
        <RadarFilterBanner />

        <div
          ref={lanesListRef}
          className="flex-1 min-h-0 overflow-y-auto px-3.5 @max-[340px]/radar-nav:px-2 py-3 space-y-3"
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

        <RadarBulkActionBar matrixLanes={matrixLanes} />
      </div>

      {/* Right Stage in Glance Mode (when Terminal Drawer is closed) */}
      {!isDrawerOpen && (
        <>
          <div
            onPointerDown={handleStartResizeNav}
            onDoubleClick={() =>
              useUiStore.getState().setRadarNavWidthPx(DEFAULT_RADAR_NAV_WIDTH_PX)
            }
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

          <RadarGlanceStage isActive={isActive} />
        </>
      )}
    </div>
  );
});
