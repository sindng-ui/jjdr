import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Home,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import type { MatrixProjectLane } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { RadarWorktreeRow } from "./RadarWorktreeRow";
import { normalizePath } from "../../workers/dashboardLogic";
import { usePointerReorder } from "../../hooks/usePointerReorder";
import { pickPreferredWorktreeSession } from "../../utils/worktreeSessions";
import { deleteProject, launchSession } from "../../services/tauriBridge";

interface RadarProjectNestProps {
  lane: MatrixProjectLane;
  onSoloToggle: (projectId: string) => void;
  isProjectDragging?: boolean;
  isProjectDropTarget?: boolean;
  onStartProjectDrag?: (id: string, e: React.PointerEvent<HTMLElement>) => void;
  shouldSuppressProjectClick?: () => boolean;
}

/**
 * Unified Project + Worktrees "Nest" container:
 * - Strong visual ownership via project color header badge + vertical 3px color spine
 * - Big readable project name (15px Bold) + live pulse dots
 * - Quiet Standby folding: hides idle worktrees behind a single calm toggle row when active worktrees exist
 */
export const RadarProjectNest = React.memo(function RadarProjectNest({
  lane,
  onSoloToggle,
  isProjectDragging = false,
  isProjectDropTarget = false,
  onStartProjectDrag,
  shouldSuppressProjectClick,
}: RadarProjectNestProps) {
  const { project, cells } = lane;

  const collapsed = useUiStore((s) => Boolean(s.collapsedProjects[project.id]));
  const radarQuietStandby = useUiStore((s) => s.radarQuietStandby);
  const toggleProjectCollapsed = useUiStore((s) => s.toggleProjectCollapsed);
  const selectedProjectId = useUiStore((s) => s.selectedProjectId);
  const setSelectedProjectId = useUiStore((s) => s.setSelectedProjectId);
  const setProjectModalProject = useUiStore((s) => s.setProjectModalProject);
  const setCreateWorktreeProjectId = useUiStore(
    (s) => s.setCreateWorktreeProjectId
  );
  const setSelectedCardKey = useUiStore((s) => s.setSelectedCardKey);
  const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
  const setAttachedAddress = useUiStore((s) => s.setAttachedAddress);
  const detachToEmptyDrawer = useUiStore((s) => s.detachToEmptyDrawer);
  const rememberCardSession = useUiStore((s) => s.rememberCardSession);
  const setContextMenu = useUiStore((s) => s.setContextMenu);
  const requestTerminalFocus = useUiStore((s) => s.requestTerminalFocus);
  const showToast = useUiStore((s) => s.showToast);

  const rootCardMode = useAppStore(
    (s) => s.settings.root_card_mode ?? "header_chip"
  );
  const setProjectWorktreeOrder = useAppStore((s) => s.setProjectWorktreeOrder);

  const [standbyExpanded, setStandbyExpanded] = useState(false);

  const rootCell = useMemo(
    () => cells.find((c) => c.worktree.is_main) ?? null,
    [cells]
  );
  const nonRootCells = useMemo(
    () => cells.filter((c) => !c.worktree.is_main),
    [cells]
  );

  const collapseRootToHeader =
    rootCell !== null && nonRootCells.length > 0 && rootCardMode === "header_chip";
  const hideRootCompletely =
    rootCell !== null && nonRootCells.length > 0 && rootCardMode === "hidden";

  const listCells = useMemo(
    () =>
      collapseRootToHeader || hideRootCompletely ? nonRootCells : cells,
    [collapseRootToHeader, hideRootCompletely, nonRootCells, cells]
  );

  const activeCells = useMemo(
    () =>
      listCells.filter(
        (c) =>
          c.topBucket === "needs_you" ||
          c.topBucket === "ready" ||
          c.topBucket === "running"
      ),
    [listCells]
  );

  const standbyCells = useMemo(
    () => listCells.filter((c) => c.topBucket === "idle"),
    [listCells]
  );

  // Fold standby only when Quiet Standby is enabled AND at least 1 active worktree exists
  const shouldFoldStandby =
    radarQuietStandby && activeCells.length > 0 && standbyCells.length > 0;

  const visibleCells = useMemo(() => {
    if (!shouldFoldStandby) return listCells;
    return standbyExpanded ? [...activeCells, ...standbyCells] : activeCells;
  }, [shouldFoldStandby, standbyExpanded, listCells, activeCells, standbyCells]);

  const rootCardKey = rootCell
    ? `wt::${project.id}::${normalizePath(rootCell.worktree.path)}`
    : null;
  const isRootSelected = useUiStore((s) =>
    Boolean(rootCardKey && s.selectedCardKey === rootCardKey)
  );
  const rootRememberedAddr = useUiStore((s) =>
    rootCardKey ? s.lastSessionByCardKey[rootCardKey] ?? null : null
  );
  const rootAttachTarget = useMemo(
    () =>
      rootCell
        ? pickPreferredWorktreeSession(rootCell.sessions, rootRememberedAddr)
        : null,
    [rootCell, rootRememberedAddr]
  );

  const listRef = useRef<HTMLDivElement>(null);
  const visibleIds = useMemo(
    () => visibleCells.map((c) => normalizePath(c.worktree.path)),
    [visibleCells]
  );

  const handleReorder = useCallback(
    (nextVisibleNorms: string[]) => {
      const fullNorms = listCells.map((c) => normalizePath(c.worktree.path));
      const hiddenNorms = fullNorms.filter((p) => !nextVisibleNorms.includes(p));
      const merged = [...nextVisibleNorms, ...hiddenNorms];
      if ((collapseRootToHeader || hideRootCompletely) && rootCell) {
        const rootNorm = normalizePath(rootCell.worktree.path);
        setProjectWorktreeOrder(project.id, [
          rootNorm,
          ...merged.filter((p) => p !== rootNorm),
        ]);
      } else {
        setProjectWorktreeOrder(project.id, merged);
      }
    },
    [
      listCells,
      collapseRootToHeader,
      hideRootCompletely,
      rootCell,
      project.id,
      setProjectWorktreeOrder,
    ]
  );

  const { draggingId, overId, startDrag, shouldSuppressClick } =
    usePointerReorder({
      ids: visibleIds,
      containerRef: listRef,
      onReorder: handleReorder,
      disabled: collapsed || visibleCells.length <= 1,
      mode: "swap",
    });

  const handleClickRootChip = useCallback(() => {
    if (!rootCell || !rootCardKey) return;
    const target = pickPreferredWorktreeSession(
      rootCell.sessions,
      rootRememberedAddr
    );
    setSelectedCardKey(rootCardKey);
    setSelectedAddress(target?.address ?? null);
    const { terminalDrawerOpen, attachedAddress } = useUiStore.getState();
    if (terminalDrawerOpen || attachedAddress) {
      if (target && target.terminal.state === "live") {
        setAttachedAddress(target.address);
        rememberCardSession(rootCardKey, target.address);
        requestTerminalFocus();
      } else {
        detachToEmptyDrawer();
      }
    }
  }, [
    rootCell,
    rootCardKey,
    rootRememberedAddr,
    setSelectedCardKey,
    setSelectedAddress,
    setAttachedAddress,
    rememberCardSession,
    requestTerminalFocus,
    detachToEmptyDrawer,
  ]);

  const handleDoubleClickRootChip = useCallback(async () => {
    if (!rootCell || !rootCardKey) return;
    const target = pickPreferredWorktreeSession(
      rootCell.sessions,
      rootRememberedAddr
    );
    setSelectedCardKey(rootCardKey);
    if (target && target.terminal.state === "live") {
      setSelectedAddress(target.address);
      setAttachedAddress(target.address);
      rememberCardSession(rootCardKey, target.address);
      requestTerminalFocus();
      return;
    }
    try {
      const defaultCmd = project.default_agent || "agy";
      const argv = defaultCmd.split(/\s+/).filter(Boolean);
      const addr = await launchSession({
        project_id: project.id,
        cwd: rootCell.worktree.path,
        branch: rootCell.worktree.branch,
        argv,
        name: `${project.name}-${rootCell.worktree.branch || "main"}`,
        autonomous: true,
      });
      useAppStore
        .getState()
        .recordLastAgent(normalizePath(rootCell.worktree.path), argv);
      if (addr) {
        setSelectedAddress(addr);
        setAttachedAddress(addr);
        rememberCardSession(rootCardKey, addr);
        requestTerminalFocus();
      }
    } catch (err) {
      showToast(`AI 시작 실패: ${String(err)}`, "error");
    }
  }, [
    rootCell,
    rootCardKey,
    rootRememberedAddr,
    project,
    setSelectedCardKey,
    setSelectedAddress,
    setAttachedAddress,
    rememberCardSession,
    requestTerminalFocus,
    showToast,
  ]);

  const handleDeleteProject = useCallback(async () => {
    if (
      !window.confirm(
        `Remove project "${project.name}" from jjdr? (Git files and running terminals are untouched)`
      )
    ) {
      return;
    }
    try {
      const next = await deleteProject(project.id);
      useAppStore.getState().setProjects(next);
      if (selectedProjectId === project.id) setSelectedProjectId(null);
      showToast(`프로젝트 ${project.name} 제거됨`, "info");
    } catch (e) {
      showToast(`프로젝트 제거 실패: ${String(e)}`, "error");
    }
  }, [project.id, project.name, selectedProjectId, setSelectedProjectId, showToast]);

  const needsCount = cells.filter((c) => c.topBucket === "needs_you").length;
  const readyCount = cells.filter((c) => c.topBucket === "ready").length;
  const runCount = cells.filter((c) => c.topBucket === "running").length;

  return (
    <section
      data-project-reorder-id={project.id}
      className="jjdr-tray rounded-[20px] p-3 transition-all select-none min-w-0"
      style={{
        opacity: isProjectDragging ? 0.5 : 1,
        border: isProjectDropTarget
          ? "1.5px solid var(--accent)"
          : needsCount > 0
          ? "1px solid var(--action-border)"
          : readyCount > 0
          ? "1px solid var(--ready-border)"
          : "1px solid var(--tray-border)",
        boxShadow: isProjectDropTarget
          ? "0 0 0 2px var(--accent-soft)"
          : "inset 0 1px 0 rgba(255, 255, 255, 0.03)",
      }}
    >
      {/* Project Nest Header */}
      <div className="group/hdr flex items-center justify-between gap-2 px-1">
        <button
          type="button"
          onPointerDown={
            onStartProjectDrag
              ? (e) => onStartProjectDrag(project.id, e)
              : undefined
          }
          onClick={() => {
            if (shouldSuppressProjectClick?.()) return;
            toggleProjectCollapsed(project.id);
          }}
          onDoubleClick={(e) => {
            if (shouldSuppressProjectClick?.()) return;
            e.stopPropagation();
            onSoloToggle(project.id);
          }}
          title="클릭: 접기/펼치기 · 더블클릭: Solo 집중 · 드래그: 프로젝트 순서 변경"
          className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-grab active:cursor-grabbing py-0.5"
        >
          {collapsed ? (
            <ChevronRight
              className="w-4 h-4 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
          ) : (
            <ChevronDown
              className="w-4 h-4 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
          )}

          <span
            className="w-2.5 h-2.5 rounded-full shrink-0"
            style={{
              backgroundColor: project.color,
              boxShadow: `0 0 0 3px ${project.color}24`,
            }}
          />

          <span
            className="text-[15px] font-extrabold tracking-tight truncate"
            style={{ color: "var(--text-primary)" }}
          >
            {project.name}
          </span>

          {/* Calm Pulse Summary */}
          {(needsCount > 0 || readyCount > 0 || runCount > 0) && (
            <span className="inline-flex items-center gap-1.5 ml-1 font-mono-code text-[11px] font-bold tabular-nums shrink-0">
              {needsCount > 0 && (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full"
                  style={{
                    background: "var(--action-soft)",
                    color: "var(--action-fg)",
                  }}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse"
                    style={{ background: "var(--action-fg)" }}
                  />
                  {needsCount}
                </span>
              )}
              {readyCount > 0 && (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full"
                  style={{
                    background: "var(--ready-soft)",
                    color: "var(--ready-fg)",
                  }}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse"
                    style={{ background: "var(--ready-fg)" }}
                  />
                  {readyCount}
                </span>
              )}
              {runCount > 0 && (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full"
                  style={{
                    background: "var(--run-soft)",
                    color: "var(--run-fg)",
                  }}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse"
                    style={{ background: "var(--run-fg)" }}
                  />
                  {runCount}
                </span>
              )}
            </span>
          )}
        </button>

        {/* Right Header Controls: Hover Edit/Delete + ROOT Chip + Add Worktree */}
        <div className="flex items-center gap-1 shrink-0">
          <div className="hidden group-hover/hdr:inline-flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => setProjectModalProject(project)}
              title="프로젝트 설정 수정"
              className="p-1.5 rounded-full hover:bg-black/15 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteProject()}
              title="프로젝트 제거"
              className="p-1.5 rounded-full hover:bg-black/15 cursor-pointer"
              style={{ color: "var(--action-fg)" }}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {collapseRootToHeader && rootCell && rootCardKey && (
            <button
              type="button"
              data-jjdr-card={rootCardKey}
              data-jjdr-session-addr={rootAttachTarget?.address ?? ""}
              data-jjdr-project-id={project.id}
              data-jjdr-worktree-path={rootCell.worktree.path}
              data-jjdr-branch={rootCell.worktree.branch || ""}
              data-jjdr-unreorderable="true"
              onClick={handleClickRootChip}
              onDoubleClick={() => void handleDoubleClickRootChip()}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const target = pickPreferredWorktreeSession(
                  rootCell.sessions,
                  rootRememberedAddr
                );
                setSelectedCardKey(rootCardKey);
                setSelectedAddress(target?.address ?? null);
                setContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  cardKey: rootCardKey,
                  project,
                  worktree: rootCell.worktree,
                  sessions: rootCell.sessions,
                });
              }}
              title={`Project ROOT (${rootCell.worktree.branch || "main"})`}
              className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-mono-code font-semibold transition-colors cursor-pointer"
              style={{
                color:
                  rootCell.topBucket === "needs_you"
                    ? "var(--action-fg)"
                    : rootCell.topBucket === "ready"
                    ? "var(--ready-fg)"
                    : isRootSelected
                    ? "var(--accent)"
                    : "var(--text-muted)",
                borderColor:
                  rootCell.topBucket === "needs_you"
                    ? "var(--action-border)"
                    : rootCell.topBucket === "ready"
                    ? "var(--ready-border)"
                    : isRootSelected
                    ? "var(--accent-border)"
                    : undefined,
                background:
                  rootCell.topBucket === "needs_you"
                    ? "var(--action-soft)"
                    : rootCell.topBucket === "ready"
                    ? "var(--ready-soft)"
                    : isRootSelected
                    ? "var(--accent-soft)"
                    : undefined,
              }}
            >
              {(rootCell.topBucket === "needs_you" ||
                rootCell.topBucket === "ready") && (
                <span
                  className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse shrink-0"
                  style={{
                    background:
                      rootCell.topBucket === "needs_you"
                        ? "var(--action-fg)"
                        : "var(--ready-fg)",
                  }}
                />
              )}
              <Home className="w-3 h-3" />
              <span>ROOT</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setCreateWorktreeProjectId(project.id)}
            title="새 Worktree 추가"
            className="jjdr-pill w-7 h-7 rounded-full inline-flex items-center justify-center transition-colors cursor-pointer"
            style={{ color: "var(--text-primary)" }}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Nested Worktrees with Clean Outliner Indent (terminates at └─ on last row) */}
      {!collapsed && (
        <div className="mt-2 ml-[21px] flex flex-col gap-1.5">
          <div ref={listRef} className="flex flex-col gap-1.5">
            {visibleCells.map(({ worktree, sessions }, idx) => {
              const normId = normalizePath(worktree.path);
              const isLast = idx === visibleCells.length - 1;
              return (
                <div key={worktree.path} className="relative pl-3.5">
                  {isLast ? (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute left-0 top-0 h-1/2 w-2.5 border-l border-b rounded-bl-[5px]"
                      style={{ borderColor: "var(--divider)" }}
                    />
                  ) : (
                    <>
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute left-0 top-0 -bottom-1.5 w-0 border-l"
                        style={{ borderColor: "var(--divider)" }}
                      />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute left-0 top-1/2 w-2.5 h-px"
                        style={{ background: "var(--divider)" }}
                      />
                    </>
                  )}
                  <RadarWorktreeRow
                    project={project}
                    worktree={worktree}
                    sessions={sessions}
                    isDragging={draggingId === normId}
                    isDropTarget={overId === normId && draggingId !== null}
                    onStartDrag={startDrag}
                    shouldSuppressClick={shouldSuppressClick}
                  />
                </div>
              );
            })}
          </div>

          {/* Quiet Standby Fold Row */}
          {shouldFoldStandby && (
            <button
              type="button"
              onClick={() => setStandbyExpanded((v) => !v)}
              className="self-start ml-3.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold transition-colors hover:bg-white/5 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              {standbyExpanded ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
              <span>
                {standbyExpanded
                  ? `Standby 접기 (${standbyCells.length})`
                  : `Standby ${standbyCells.length}개 더 보기`}
              </span>
            </button>
          )}
        </div>
      )}
    </section>
  );
});
