import React, { useCallback, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ChevronDown,
  ChevronRight,
  Home,
  Pencil,
  Plus,
  Settings2,
  Trash2,
} from "lucide-react";
import type { MatrixProjectLane } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import {
  EMPTY_PENDING_CREATIONS,
  usePendingWorktreeCreateStore,
} from "../../store/pendingWorktreeCreateStore";
import { RadarCreatingWorktreeRow } from "./RadarCreatingWorktreeRow";
import { RadarWorktreeRow } from "./RadarWorktreeRow";
import { normalizePath } from "../../workers/dashboardLogic";
import { usePointerReorder } from "../../hooks/usePointerReorder";
import { pickPreferredWorktreeSession } from "../../utils/worktreeSessions";
import {
  findLiveTerminalForWorktree,
  resolveWorktreeLaunchArgv,
} from "../../utils/worktreeLaunchGuard";
import {
  buildRadarSelectionPatch,
  resolveRadarCardLiveAddress,
} from "../../utils/radarTerminalPolicy";
import {
  releaseWorktreeLaunch,
  tryAcquireWorktreeLaunch,
} from "../../utils/shortcutActions";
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

  const { collapsed, radarQuietStandby } = useUiStore(
    useShallow((s) => ({
      collapsed: Boolean(s.collapsedProjects[project.id]),
      radarQuietStandby: s.radarQuietStandby,
    }))
  );

  const rootCardMode = useAppStore(
    (s) => s.settings.root_card_mode ?? "header_chip"
  );
  const pendingCreations = usePendingWorktreeCreateStore(
    (s) => s.byProjectId[project.id] ?? EMPTY_PENDING_CREATIONS
  );
  const handleDismissPending = useCallback((id: string) => {
    usePendingWorktreeCreateStore.getState().removeCreation(id);
  }, []);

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
  const { isRootSelected, rootRememberedAddr } = useUiStore(
    useShallow((s) => ({
      isRootSelected: Boolean(rootCardKey && s.selectedCardKey === rootCardKey),
      rootRememberedAddr: rootCardKey
        ? s.lastSessionByCardKey[rootCardKey] ?? null
        : null,
    }))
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
      const nextSet = new Set(nextVisibleNorms);
      const fullNorms = listCells.map((c) => normalizePath(c.worktree.path));
      const hiddenNorms = fullNorms.filter((p) => !nextSet.has(p));
      const merged = [...nextVisibleNorms, ...hiddenNorms];
      const setOrder = useAppStore.getState().setProjectWorktreeOrder;
      if ((collapseRootToHeader || hideRootCompletely) && rootCell) {
        const rootNorm = normalizePath(rootCell.worktree.path);
        setOrder(project.id, [
          rootNorm,
          ...merged.filter((p) => p !== rootNorm),
        ]);
      } else {
        setOrder(project.id, merged);
      }
    },
    [
      listCells,
      collapseRootToHeader,
      hideRootCompletely,
      rootCell,
      project.id,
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
    const ui = useUiStore.getState();
    const liveAddr = resolveRadarCardLiveAddress({
      preferredSession: target,
      fallbackSession: rootCell.sessions[0] ?? null,
      terminals: useAppStore.getState().terminals,
      worktreePath: rootCell.worktree.path,
      projectId: project.id,
      preferredAddress: rootRememberedAddr,
    });
    ui.selectCardAndAttach(
      buildRadarSelectionPatch({
        cardKey: rootCardKey,
        liveAddress: liveAddr,
        preferTerminal: true,
        focusTerminal: Boolean(liveAddr),
      })
    );
  }, [rootCell, rootCardKey, rootRememberedAddr, project.id]);

  const handleDoubleClickRootChip = useCallback(async () => {
    if (!rootCell || !rootCardKey) return;
    const target = pickPreferredWorktreeSession(
      rootCell.sessions,
      rootRememberedAddr
    );
    const ui = useUiStore.getState();
    const app = useAppStore.getState();
    const liveAddr =
      (target && target.terminal.state === "live" ? target.address : null) ??
      findLiveTerminalForWorktree(app.terminals, rootCell.worktree.path, {
        projectId: project.id,
        preferredAddress: target?.address ?? rootRememberedAddr,
      })?.address ??
      null;
    if (liveAddr) {
      ui.selectCardAndAttach({
        cardKey: rootCardKey,
        address: liveAddr,
        attach: true,
        remember: true,
        focusTerminal: true,
      });
      return;
    }
    ui.setSelectedCardKey(rootCardKey);
    const normRootWt = normalizePath(rootCell.worktree.path);
    const lockKey = `${project.id}::${normRootWt}`;
    if (!tryAcquireWorktreeLaunch(lockKey)) return;
    try {
      const argv = resolveWorktreeLaunchArgv({
        worktreePath: rootCell.worktree.path,
        projectDefaultAgent: project.default_agent,
        lastAgentByWorktree: app.lastAgentByWorktree,
      });
      const addr = await launchSession({
        project_id: project.id,
        cwd: rootCell.worktree.path,
        branch: rootCell.worktree.branch,
        argv,
        name: `${project.name}-${rootCell.worktree.branch || "main"}`,
        autonomous: true,
      });
      useAppStore.getState().recordLastAgent(normRootWt, argv);
      if (addr) {
        useUiStore.getState().selectCardAndAttach({
          cardKey: rootCardKey,
          address: addr,
          attach: true,
          remember: true,
          focusTerminal: true,
        });
      }
    } catch (err) {
      useUiStore.getState().showToast(`AI 시작 실패: ${String(err)}`, "error");
    } finally {
      releaseWorktreeLaunch(lockKey);
    }
  }, [rootCell, rootCardKey, rootRememberedAddr, project]);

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
      const ui = useUiStore.getState();
      if (ui.selectedProjectId === project.id) ui.setSelectedProjectId(null);
      ui.showToast(`프로젝트 ${project.name} 제거됨`, "info");
    } catch (e) {
      useUiStore.getState().showToast(`프로젝트 제거 실패: ${String(e)}`, "error");
    }
  }, [project.id, project.name]);

  const { needsCount, readyCount, runCount } = useMemo(() => {
    let needs = 0;
    let ready = 0;
    let run = 0;
    for (const c of cells) {
      if (c.topBucket === "needs_you") needs += 1;
      else if (c.topBucket === "ready") ready += 1;
      else if (c.topBucket === "running") run += 1;
    }
    return { needsCount: needs, readyCount: ready, runCount: run };
  }, [cells]);

  const creatingCount = useMemo(
    () => pendingCreations.filter((c) => c.status === "creating").length,
    [pendingCreations]
  );

  return (
    <section
      data-project-reorder-id={project.id}
      className="jjdr-tray rounded-[20px] p-3 @max-[340px]/radar-nav:p-2 transition-colors select-none min-w-0"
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
            useUiStore.getState().toggleProjectCollapsed(project.id);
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
          {(needsCount > 0 || readyCount > 0 || runCount > 0 || creatingCount > 0) && (
            <span className="inline-flex items-center gap-1.5 ml-1 font-mono-code text-[11px] font-bold tabular-nums shrink-0">
              {creatingCount > 0 && (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full font-sans text-[10.5px]"
                  style={{
                    background: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                  title={`Worktree ${creatingCount}건 생성 중`}
                >
                  <span
                    className="jjdr-run-spinner jjdr-run-spinner-xs shrink-0"
                    aria-hidden="true"
                  />
                  <span>생성 {creatingCount}</span>
                </span>
              )}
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
          <div className="inline-flex items-center gap-0.5 opacity-0 pointer-events-none group-hover/hdr:opacity-100 group-hover/hdr:pointer-events-auto transition-opacity">
            <button
              type="button"
              onClick={() =>
                useFlowStore
                  .getState()
                  .setPipelineConfigTarget({ projectId: project.id })
              }
              title="Flow 단계·스킬 체인 설정"
              className="p-1.5 rounded-full hover:bg-black/15 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <Settings2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => useUiStore.getState().setProjectModalProject(project)}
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
                const ui = useUiStore.getState();
                ui.selectCardAndAttach({
                  cardKey: rootCardKey,
                  address: target?.address ?? null,
                });
                ui.setContextMenu({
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
            onClick={() =>
              useUiStore.getState().setCreateWorktreeProjectId(project.id)
            }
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
        <div className="mt-2 ml-[21px] @max-[340px]/radar-nav:ml-[10px] flex flex-col gap-1.5">
          {pendingCreations.length > 0 && (
            <div className="flex flex-col gap-1.5">
              {pendingCreations.map((item, idx) => {
                const isLast =
                  idx === pendingCreations.length - 1 &&
                  visibleCells.length === 0;
                return (
                  <div key={item.id} className="relative pl-3.5 @max-[340px]/radar-nav:pl-2.5">
                    {isLast ? (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute left-0 top-0 h-1/2 w-2.5 @max-[340px]/radar-nav:w-2 border-l border-b rounded-bl-[5px]"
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
                          className="pointer-events-none absolute left-0 top-1/2 w-2.5 @max-[340px]/radar-nav:w-2 h-px"
                          style={{ background: "var(--divider)" }}
                        />
                      </>
                    )}
                    <RadarCreatingWorktreeRow
                      item={item}
                      onDismiss={handleDismissPending}
                    />
                  </div>
                );
              })}
            </div>
          )}

          <div ref={listRef} className="flex flex-col gap-1.5">
            {visibleCells.map(({ worktree, sessions }, idx) => {
              const normId = normalizePath(worktree.path);
              const isLast = idx === visibleCells.length - 1;
              return (
                <div key={worktree.path} className="relative pl-3.5 @max-[340px]/radar-nav:pl-2.5">
                  {isLast ? (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute left-0 top-0 h-1/2 w-2.5 @max-[340px]/radar-nav:w-2 border-l border-b rounded-bl-[5px]"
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
                        className="pointer-events-none absolute left-0 top-1/2 w-2.5 @max-[340px]/radar-nav:w-2 h-px"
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
