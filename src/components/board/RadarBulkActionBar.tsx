import React, { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { MatrixProjectLane } from "../../types/domain";
import { useUiStore } from "../../store/useUiStore";
import { normalizePath } from "../../workers/dashboardLogic";

interface RadarBulkActionBarProps {
  matrixLanes: MatrixProjectLane[];
}

/**
 * Isolated multi-select worktree cleanup bar so toggling bulk selection checkboxes
 * never re-renders the entire `RadarBoardView`.
 */
export const RadarBulkActionBar = React.memo(function RadarBulkActionBar({
  matrixLanes,
}: RadarBulkActionBarProps) {
  const { bulkSelectMode, bulkSelectedKeys } = useUiStore(
    useShallow((s) => ({
      bulkSelectMode: s.radarBulkSelectMode,
      bulkSelectedKeys: s.radarSelectedWorktreeKeys,
    }))
  );

  const deletableCells = useMemo(() => {
    if (!bulkSelectMode) return [];
    return matrixLanes.flatMap((lane) =>
      lane.cells
        .filter((c) => !c.worktree.is_main)
        .map((c) => ({
          cardKey: `wt::${lane.project.id}::${normalizePath(c.worktree.path)}`,
          projectId: lane.project.id,
          worktree: c.worktree,
          sessions: c.sessions,
        }))
    );
  }, [bulkSelectMode, matrixLanes]);

  if (!bulkSelectMode) return null;

  const mergedKeys = deletableCells
    .filter((item) => item.worktree.is_merged)
    .map((item) => item.cardKey);
  const selectedItems = deletableCells.filter((item) =>
    Boolean(bulkSelectedKeys[item.cardKey])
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
            onClick={() => useUiStore.getState().setRadarBulkWorktrees(mergedKeys)}
            className="jjdr-pill px-2 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer"
            style={{ color: "var(--ready-fg)" }}
          >
            머지됨 선택 ({mergedKeys.length})
          </button>
        )}
        <button
          type="button"
          onClick={() => useUiStore.getState().clearRadarBulkSelection()}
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
          useUiStore.getState().openBatchTeardownModal(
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
});
