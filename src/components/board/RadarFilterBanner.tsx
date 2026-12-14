import React from "react";
import { X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useUiStore } from "../../store/useUiStore";
import { useAppStore } from "../../store/useAppStore";

/**
 * Isolated Radar active-filter pill banner so search keystrokes and group changes
 * do not force the full `RadarBoardView` tree to re-render.
 */
export const RadarFilterBanner = React.memo(function RadarFilterBanner() {
  const { selectedProjectId, searchQuery, activeGroup } = useUiStore(
    useShallow((s) => ({
      selectedProjectId: s.selectedProjectId,
      searchQuery: s.searchQuery,
      activeGroup: s.activeGroup,
    }))
  );
  const selectedProjectName = useAppStore((s) =>
    selectedProjectId
      ? s.projects.find((p) => p.id === selectedProjectId)?.name ?? ""
      : ""
  );

  const trimmedSearch = searchQuery.trim();
  const hasFilter =
    Boolean(selectedProjectId) ||
    trimmedSearch.length > 0 ||
    (activeGroup !== "" && activeGroup !== "All");

  if (!hasFilter) return null;

  return (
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
          {selectedProjectName ? ` · ${selectedProjectName}` : ""}
          {trimmedSearch ? ` · "${trimmedSearch}"` : ""}
          {activeGroup !== "All" ? ` · ${activeGroup}` : ""}
        </span>
        <button
          type="button"
          onClick={() => useUiStore.getState().clearFilters()}
          className="inline-flex items-center gap-1 hover:underline text-xs font-bold cursor-pointer shrink-0"
          style={{ color: "var(--accent)" }}
        >
          <X className="w-3 h-3" />
          초기화
        </button>
      </div>
    </div>
  );
});
