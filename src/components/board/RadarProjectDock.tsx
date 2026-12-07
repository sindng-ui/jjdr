import React, { useCallback, useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { CheckSquare, Eye, EyeOff, Layers, Plus } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { isAutoReviewWorktreePath } from "../../utils/radarAutoReview";

type DockAppState = ReturnType<typeof useAppStore.getState>;
const dockPulseCache = new WeakMap<
  DockAppState["computed"],
  {
    projects: DockAppState["projects"];
    worktreesByProject: DockAppState["worktreesByProject"];
    sigs: string[];
  }
>();
import { reorderProjects } from "../../services/tauriBridge";
import { usePointerReorder } from "../../hooks/usePointerReorder";

interface ProjectPulseStats {
  needs: number;
  ready: number;
  running: number;
  totalWorktrees: number;
}

/**
 * Top 1-row Project Pulse Dock for Radar v2:
 * shows every project's live pulse dots at a glance, supports 1-click project filtering
 * (Alt+0..9), drag-to-reorder persistence, Quiet Standby toggle, and +Project CTA.
 */
export const RadarProjectDock = React.memo(function RadarProjectDock() {
  const projects = useAppStore((s) => s.projects);

  const selectedProjectId = useUiStore((s) => s.selectedProjectId);
  const setSelectedProjectId = useUiStore((s) => s.setSelectedProjectId);
  const toggleSelectedProjectId = useUiStore((s) => s.toggleSelectedProjectId);
  const radarQuietStandby = useUiStore((s) => s.radarQuietStandby);
  const toggleRadarQuietStandby = useUiStore((s) => s.toggleRadarQuietStandby);
  const radarBulkSelectMode = useUiStore((s) => s.radarBulkSelectMode);
  const toggleRadarBulkSelectMode = useUiStore((s) => s.toggleRadarBulkSelectMode);
  const setProjectModalProject = useUiStore((s) => s.setProjectModalProject);
  const showToast = useUiStore((s) => s.showToast);

  const dockListRef = useRef<HTMLDivElement>(null);
  const projectIds = useMemo(() => projects.map((p) => p.id), [projects]);

  // Subscribe only to compact per-project pulse counts with WeakMap caching on `computed`
  // so 30ms applyBatch ticks hit O(1) cache and 280ms preview ticks never re-render the dock.
  const pulseSignatures = useAppStore(
    useShallow((s) => {
      const hit = dockPulseCache.get(s.computed);
      if (
        hit &&
        hit.projects === s.projects &&
        hit.worktreesByProject === s.worktreesByProject
      ) {
        return hit.sigs;
      }
      const wtBucket = new Map<string, "needs_you" | "ready" | "running">();
      const rank = { needs_you: 3, ready: 2, running: 1 } as const;
      for (const sess of s.computed.allSessions) {
        if (!sess.projectId) continue;
        if (
          sess.terminal.labels["jjdr.role"] === "auto_review" ||
          isAutoReviewWorktreePath(sess.worktreePath)
        ) {
          continue;
        }
        if (
          sess.bucket !== "needs_you" &&
          sess.bucket !== "ready" &&
          sess.bucket !== "running"
        ) {
          continue;
        }
        const key = `${sess.projectId}::${(sess.worktreePath ?? "").toLowerCase()}`;
        const prev = wtBucket.get(key);
        if (!prev || rank[sess.bucket] > rank[prev]) {
          wtBucket.set(key, sess.bucket);
        }
      }
      const countsByProj = new Map<
        string,
        { needs: number; ready: number; running: number }
      >();
      for (const [key, bucket] of wtBucket.entries()) {
        const projId = key.slice(0, key.indexOf("::"));
        let entry = countsByProj.get(projId);
        if (!entry) {
          entry = { needs: 0, ready: 0, running: 0 };
          countsByProj.set(projId, entry);
        }
        if (bucket === "needs_you") entry.needs += 1;
        else if (bucket === "ready") entry.ready += 1;
        else entry.running += 1;
      }
      const sigs = s.projects.map((p) => {
        const c = countsByProj.get(p.id);
        const nonAutoWt = (s.worktreesByProject[p.id] ?? []).filter(
          (w) => !isAutoReviewWorktreePath(w.path)
        ).length;
        const totalWt = Math.max(1, nonAutoWt);
        return `${p.id}|${c?.needs ?? 0}|${c?.ready ?? 0}|${c?.running ?? 0}|${totalWt}`;
      });
      dockPulseCache.set(s.computed, {
        projects: s.projects,
        worktreesByProject: s.worktreesByProject,
        sigs,
      });
      return sigs;
    })
  );

  const statsByProject = useMemo(() => {
    const map = new Map<string, ProjectPulseStats>();
    for (const sig of pulseSignatures) {
      const [id, needsStr, readyStr, runningStr, totalStr] = sig.split("|");
      map.set(id, {
        needs: Number(needsStr),
        ready: Number(readyStr),
        running: Number(runningStr),
        totalWorktrees: Number(totalStr),
      });
    }
    return map;
  }, [pulseSignatures]);

  const handleReorderProjects = useCallback(
    async (nextIds: string[]) => {
      const prev = useAppStore.getState().projects;
      const byId = new Map(prev.map((p) => [p.id, p]));
      const optimistic = nextIds
        .map((id) => byId.get(id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p));
      useAppStore.getState().setProjects(optimistic);
      try {
        const persisted = await reorderProjects(nextIds);
        useAppStore.getState().setProjects(persisted);
      } catch (e) {
        useAppStore.getState().setProjects(prev);
        showToast(`프로젝트 순서 저장 실패: ${String(e)}`, "error");
      }
    },
    [showToast]
  );

  const { draggingId, overId, startDrag, shouldSuppressClick } =
    usePointerReorder({
      ids: projectIds,
      containerRef: dockListRef,
      onReorder: (nextIds) => void handleReorderProjects(nextIds),
      disabled: projects.length <= 1,
      itemAttribute: "data-dock-project-id",
      allowSelfButton: true,
    });

  return (
    <div
      className="px-4 py-2.5 flex items-center justify-between gap-3 shrink-0 select-none"
      style={{ borderBottom: "1px solid var(--divider)" }}
    >
      {/* Left: All + Project Pulse Chips */}
      <div className="flex-1 flex items-center gap-2 overflow-x-auto min-w-0 py-0.5">
        <button
          type="button"
          onClick={() => setSelectedProjectId(null)}
          title="전체 프로젝트 보기 (Alt+0)"
          className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-[13px] font-bold transition-colors shrink-0 cursor-pointer ${
            selectedProjectId === null ? "jjdr-pill-active" : "jjdr-pill"
          }`}
          style={
            selectedProjectId === null
              ? undefined
              : { color: "var(--text-secondary)" }
          }
        >
          <Layers className="w-3.5 h-3.5" />
          <span>전체</span>
          <span className="text-[11px] font-mono-code opacity-75 tabular-nums">
            {projects.length}
          </span>
        </button>

        <div ref={dockListRef} className="flex items-center gap-2 min-w-0">
          {projects.map((proj, idx) => {
            const st = statsByProject.get(proj.id) ?? {
              needs: 0,
              ready: 0,
              running: 0,
              totalWorktrees: 1,
            };
            const isSelected = selectedProjectId === proj.id;
            const isDragging = draggingId === proj.id;
            const isDropTarget =
              overId === proj.id && draggingId !== null && !isDragging;

            // Build compact visual pulse dots (max 5 dots for calm glanceability)
            const dots: Array<{ color: string; pulse?: boolean }> = [];
            for (let i = 0; i < Math.min(st.needs, 3); i++) {
              dots.push({ color: "var(--action-fg)", pulse: true });
            }
            for (let i = 0; i < Math.min(st.ready, 3); i++) {
              dots.push({ color: "var(--ready-fg)", pulse: true });
            }
            for (let i = 0; i < Math.min(st.running, 3); i++) {
              dots.push({ color: "var(--run-fg)", pulse: true });
            }
            const visibleDots = dots.slice(0, 5);
            const activeTotal = st.needs + st.ready + st.running;

            return (
              <button
                key={proj.id}
                type="button"
                data-dock-project-id={proj.id}
                onPointerDown={(e) => startDrag(proj.id, e)}
                onClick={() => {
                  if (shouldSuppressClick()) return;
                  toggleSelectedProjectId(proj.id);
                }}
                title={`${proj.name}${
                  idx < 9 ? ` (Alt+${idx + 1})` : ""
                } · 클릭 필터 / 드래그 순서 변경`}
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-[13px] transition-all shrink-0 cursor-pointer ${
                  isSelected ? "jjdr-pill-active font-bold" : "jjdr-pill font-semibold"
                }`}
                style={{
                  color: isSelected
                    ? undefined
                    : activeTotal > 0
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                  opacity: isDragging ? 0.45 : 1,
                  boxShadow: isDropTarget
                    ? "inset 0 0 0 1.5px var(--accent)"
                    : isSelected
                    ? `inset 0 0 0 1.5px ${proj.color}`
                    : undefined,
                }}
              >
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: proj.color }}
                />
                <span className="truncate max-w-[150px]">{proj.name}</span>

                {visibleDots.length > 0 ? (
                  <span className="inline-flex items-center gap-1 ml-0.5">
                    {visibleDots.map((d, dotIdx) => (
                      <span
                        key={dotIdx}
                        className={`w-2 h-2 rounded-full ${
                          d.pulse ? "jjdr-dot-pulse" : ""
                        }`}
                        style={{ backgroundColor: d.color }}
                      />
                    ))}
                    {activeTotal > 5 && (
                      <span
                        className="text-[10px] font-mono-code font-bold"
                        style={{ color: "var(--text-muted)" }}
                      >
                        +{activeTotal - 5}
                      </span>
                    )}
                  </span>
                ) : (
                  <span
                    className="w-1.5 h-1.5 rounded-full opacity-35"
                    style={{ backgroundColor: "var(--text-faint)" }}
                  />
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setProjectModalProject("new")}
          title="새 Git 프로젝트 등록"
          aria-label="새 Git 프로젝트 등록"
          className="jjdr-pill w-7 h-7 inline-flex items-center justify-center rounded-full shrink-0 transition-colors cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Right: Bulk Cleanup + Quiet Standby Toggle */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={toggleRadarBulkSelectMode}
          title="여러 Worktree를 체크박스로 한 번에 선택해 일괄 삭제"
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
            radarBulkSelectMode ? "jjdr-pill-active" : "jjdr-pill"
          }`}
          style={
            radarBulkSelectMode
              ? {
                  background: "var(--action-soft)",
                  border: "1px solid var(--action-border)",
                  color: "var(--action-fg)",
                }
              : { color: "var(--text-secondary)" }
          }
        >
          <CheckSquare className="w-3.5 h-3.5" />
          <span>다중 정리</span>
        </button>

        <button
          type="button"
          onClick={toggleRadarQuietStandby}
          title={
            radarQuietStandby
              ? "대기(Standby) Worktree 자동 접힘 켜짐 · 클릭하면 모두 펼치기"
              : "모든 Worktree 펼침 상태 · 클릭하면 대기 Worktree 접기"
          }
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
            radarQuietStandby ? "jjdr-pill-active" : "jjdr-pill"
          }`}
          style={
            radarQuietStandby ? undefined : { color: "var(--text-secondary)" }
          }
        >
          {radarQuietStandby ? (
            <EyeOff className="w-3.5 h-3.5" />
          ) : (
            <Eye className="w-3.5 h-3.5" />
          )}
          <span>Active 집중</span>
        </button>
      </div>
    </div>
  );
});
