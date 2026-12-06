import React, { useCallback } from "react";
import type { EnrichedSession } from "../../types/domain";
import { useUiStore } from "../../store/useUiStore";
import { readSavedFullWindowSize } from "../../utils/companionLayout";
import { windowToggleCompanionSize } from "../../services/tauriCompanionBridge";
import { CompanionNowCard } from "./CompanionNowCard";
import { CompanionActiveList } from "./CompanionActiveList";
import { CompanionReviewsStrip } from "./CompanionReviewsStrip";
import { CompanionQuickDispatchBar } from "./CompanionQuickDispatchBar";

/**
 * Unified vertical Companion Rail view automatically rendered when the main
 * window width shrinks <= 560px. Combines NOW (1 actionable card) -> ACTIVE
 * (working AI list) -> REVIEWS (live PR strip) -> Quick Dispatch footer.
 */
export const CompanionRailView = React.memo(function CompanionRailView() {
  const handleOpenTerminal = useCallback((cardKey: string, address: string) => {
    const ui = useUiStore.getState();
    ui.setSelectedCardKey(cardKey);
    ui.setSelectedAddress(address);
    ui.setAttachedAddress(address);
    ui.setTerminalDrawerOpen(true);

    const saved = readSavedFullWindowSize();
    void windowToggleCompanionSize(false, saved.width, saved.height).catch(
      () => {}
    );
  }, []);

  const handleOpenDiff = useCallback((session: EnrichedSession) => {
    if (!session.projectId) return;
    useUiStore.getState().setDiffTarget({
      projectId: session.projectId,
      worktreePath: session.worktreePath,
      branch: session.branch,
    });
  }, []);

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-2.5 p-2.5 overflow-hidden">
      <CompanionNowCard
        onOpenTerminal={handleOpenTerminal}
        onOpenDiff={handleOpenDiff}
      />
      <CompanionActiveList
        onOpenTerminal={handleOpenTerminal}
        onOpenDiff={handleOpenDiff}
      />
      <CompanionReviewsStrip />
      <CompanionQuickDispatchBar />
    </div>
  );
});
