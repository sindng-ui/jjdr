import React from "react";
import { PerformanceSettingsSection } from "./PerformanceSettingsSection";
import { SymbolIndexSettingsSection } from "./SymbolIndexSettingsSection";
import type { AppSettings } from "../../../types/domain";

interface PerformanceIndexSettingsTabProps {
  draft: AppSettings;
  onUpdatePerformance: (patch: Partial<AppSettings>) => void;
  onToggleSymbolIndex: () => void;
  onSymbolCacheCleared?: () => void;
}

export const PerformanceIndexSettingsTab = React.memo(
  function PerformanceIndexSettingsTab({
    draft,
    onUpdatePerformance,
    onToggleSymbolIndex,
    onSymbolCacheCleared,
  }: PerformanceIndexSettingsTabProps) {
    return (
      <div className="space-y-5">
        <PerformanceSettingsSection
          draft={draft}
          onUpdatePerformance={onUpdatePerformance}
          showTopDivider={false}
        />
        <SymbolIndexSettingsSection
          enabled={draft.symbol_index_enabled ?? false}
          onToggle={onToggleSymbolIndex}
          onCleared={onSymbolCacheCleared}
        />
      </div>
    );
  }
);
