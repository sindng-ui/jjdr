import React, { useCallback } from "react";
import type { EnrichedSession } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { toggleCompanionWindowMode } from "../../services/tauriCompanionBridge";
import { CompanionNowCard } from "./CompanionNowCard";
import { CompanionActiveList } from "./CompanionActiveList";
import { CompanionReviewsStrip } from "./CompanionReviewsStrip";
import { CompanionQuickDispatchBar } from "./CompanionQuickDispatchBar";

/**
 * Unified vertical Companion Rail view automatically rendered when the main
 * window width shrinks <= 560px. Combines NOW (1 actionable card) -> ACTIVE
 * (working AI list) -> REVIEWS (live PR strip) -> Quick Dispatch footer.
 * When 0 AI workers are active and Team Reviews is enabled, collapses Active
 * to a 1-line bar and expands Reviews to reclaim the empty vertical space.
 */
export const CompanionRailView = React.memo(function CompanionRailView() {
  const hasRunning = useAppStore((s) => s.computed.byBucket.running.length > 0);
  const teamEnabled = useAppStore((s) => s.settings.team?.enabled ?? false);
  const expandReviews = !hasRunning && teamEnabled;

  const handleOpenTerminal = useCallback((cardKey: string, address: string) => {
    const ui = useUiStore.getState();
    if (ui.searchQuery) ui.setSearchQuery("");
    if (ui.selectedProjectId) ui.setSelectedProjectId(null);
    if (ui.activeGroup !== "All") ui.setActiveGroup("All");
    if (ui.viewMode !== "radar") {
      ui.setViewMode("radar");
    }
    ui.selectCardAndAttach({
      cardKey,
      address,
      attach: true,
      remember: true,
      focusTerminal: true,
    });

    void toggleCompanionWindowMode(false).catch(() => {});
  }, []);

  const handleOpenDiff = useCallback((session: EnrichedSession) => {
    if (!session.projectId) return;
    useUiStore.getState().setDiffTarget({
      projectId: session.projectId,
      worktreePath: session.worktreePath,
      branch: session.branch,
    });
    void toggleCompanionWindowMode(false).catch(() => {});
  }, []);

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-2.5 p-2.5 overflow-hidden">
      <CompanionNowCard
        onOpenTerminal={handleOpenTerminal}
        onOpenDiff={handleOpenDiff}
      />
      <CompanionActiveList
        collapsedEmpty={expandReviews}
        onOpenTerminal={handleOpenTerminal}
        onOpenDiff={handleOpenDiff}
      />
      <CompanionReviewsStrip
        expanded={expandReviews}
        onOpenTerminal={handleOpenTerminal}
      />
      <CompanionQuickDispatchBar />
    </div>
  );
});
