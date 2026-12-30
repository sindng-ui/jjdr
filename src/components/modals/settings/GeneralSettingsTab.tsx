import React, { useCallback } from "react";
import { AppModeSettingsSection } from "./AppModeSettingsSection";
import { BgOverlaySettingsSection } from "./BgOverlaySettingsSection";
import type {
  AppMode,
  AppSettings,
  BgOverlayPosition,
} from "../../../types/domain";

interface GeneralSettingsTabProps {
  draft: AppSettings;
  onChangeDraft: (updater: (prev: AppSettings) => AppSettings) => void;
  onToggleBgOverlay: () => void;
  onSelectBgOverlayPosition: (position: BgOverlayPosition) => void;
  onChangeBgOverlayDuration: (secs: number) => void;
  onPreviewBgOverlay: () => void;
}

export const GeneralSettingsTab = React.memo(function GeneralSettingsTab({
  draft,
  onChangeDraft,
  onToggleBgOverlay,
  onSelectBgOverlayPosition,
  onChangeBgOverlayDuration,
  onPreviewBgOverlay,
}: GeneralSettingsTabProps) {
  const handleSelectAppMode = useCallback(
    (nextMode: AppMode) => {
      onChangeDraft((prev) => ({
        ...prev,
        app_mode: nextMode,
      }));
    },
    [onChangeDraft]
  );

  return (
    <div className="space-y-5">
      {/* App Mode Selector (Full vs Review-Only Compact Mode) */}
      <AppModeSettingsSection
        appMode={draft.app_mode === "review_only" ? "review_only" : "full"}
        onSelectAppMode={handleSelectAppMode}
      />

      {/* Background Top-Priority Card Overlay HUD */}
      <BgOverlaySettingsSection
        draft={draft}
        onChangeDraft={onChangeDraft}
        onToggleBgOverlay={onToggleBgOverlay}
        onSelectBgOverlayPosition={onSelectBgOverlayPosition}
        onChangeBgOverlayDuration={onChangeBgOverlayDuration}
        onPreviewBgOverlay={onPreviewBgOverlay}
        showTopDivider
      />

      {/* General Behavior & Alert Rules */}
      <div
        id="settings-behavior-alerts"
        className="pt-4 space-y-2.5"
        style={{ borderTop: "1px solid var(--divider)" }}
      >
        <label className="flex items-center justify-between gap-3">
          <span style={{ color: "var(--text-secondary)" }}>
            Stuck warning threshold (minutes in Working state)
          </span>
          <input
            type="number"
            min={0}
            max={60}
            value={draft.stuck_minutes}
            onChange={(e) =>
              onChangeDraft((prev) => ({
                ...prev,
                stuck_minutes: Number(e.target.value),
              }))
            }
            className="jjdr-input w-20 px-3 py-1.5 rounded-full text-right font-mono-code"
          />
        </label>

        <label
          className="flex items-center gap-2.5 cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          <input
            type="checkbox"
            checked={draft.notify_on_blocked}
            onChange={(e) =>
              onChangeDraft((prev) => ({
                ...prev,
                notify_on_blocked: e.target.checked,
              }))
            }
          />
          Calm OS notification when an AI session is Blocked / Error
        </label>
      </div>
    </div>
  );
});
