import React, { useCallback, useMemo } from "react";
import { Inbox, List, Orbit, Send, Sparkles, Volume2, VolumeX } from "lucide-react";
import type { ZenModeTab } from "../../store/useUiStore";
import type { ZenCardStyle } from "../../utils/zenQueue";
import type { ZenDispatchViewMode } from "../../utils/zenDispatchCosmos";
import type { ChillBackdropConfig } from "../../utils/zenChillBackdrop";
import { ZenChillBackdropPicker } from "./ZenChillBackdropPicker";
import {
  SlidingPillTabs,
  type SlidingPillOption,
} from "../shared/SlidingPillTabs";

interface ZenModeTopBarProps {
  zenModeTab: ZenModeTab;
  actionableCount: number;
  totalDispatchAvailable: number;
  styleMode: ZenCardStyle;
  dispatchViewMode: ZenDispatchViewMode;
  isAllClearStage: boolean;
  chillConfig: ChillBackdropConfig;
  peekSceneryOnly: boolean;
  photoVersion: number;
  sfxEnabled: boolean;
  clearedToday: number;
  onSelectInbox: () => void;
  onSelectDispatch: () => void;
  onChangeStyle: (style: ZenCardStyle) => void;
  onChangeDispatchViewMode: (mode: ZenDispatchViewMode) => void;
  onChangeChillConfig: (next: ChillBackdropConfig) => void;
  onTogglePeekScenery: () => void;
  onPhotoChanged: () => void;
  onToggleSfx: () => void;
  onOpenRecap: () => void;
}

export const ZenModeTopBar = React.memo(function ZenModeTopBar({
  zenModeTab,
  actionableCount,
  totalDispatchAvailable,
  styleMode,
  dispatchViewMode,
  isAllClearStage,
  chillConfig,
  peekSceneryOnly,
  photoVersion,
  sfxEnabled,
  clearedToday,
  onSelectInbox,
  onSelectDispatch,
  onChangeStyle,
  onChangeDispatchViewMode,
  onChangeChillConfig,
  onTogglePeekScenery,
  onPhotoChanged,
  onToggleSfx,
  onOpenRecap,
}: ZenModeTopBarProps) {
  const tabOptions = useMemo<ReadonlyArray<SlidingPillOption<ZenModeTab>>>(
    () => [
      {
        value: "inbox",
        title: "Focus on actionable review cards",
        label: (
          <>
            <Inbox className="w-3.5 h-3.5" />
            <span>Inbox</span>
            {actionableCount > 0 && (
              <span
                className="text-[10px] font-mono-code px-1.5 py-0.2 rounded-full"
                style={{
                  background: "var(--action-soft)",
                  color: "var(--action-fg)",
                }}
              >
                {actionableCount}
              </span>
            )}
          </>
        ),
      },
      {
        value: "dispatch",
        title: "Hire or assign a standby worker (Ctrl+Shift+D)",
        label: (
          <>
            <Send className="w-3.5 h-3.5" />
            <span>Dispatch</span>
            {totalDispatchAvailable > 0 && (
              <span
                className="text-[10px] font-mono-code px-1.5 py-0.2 rounded-full"
                style={{
                  background: "var(--ready-soft)",
                  color: "var(--ready-fg)",
                }}
              >
                {totalDispatchAvailable}
              </span>
            )}
          </>
        ),
      },
    ],
    [actionableCount, totalDispatchAvailable]
  );

  const styleOptions = useMemo<ReadonlyArray<SlidingPillOption<ZenCardStyle>>>(
    () => [
      { value: "holo_stamp", label: "Holo + Lever" },
      { value: "desk_stamp" as ZenCardStyle, label: "Desk Stamp" },
    ],
    []
  );

  const dispatchStyleOptions = useMemo<
    ReadonlyArray<SlidingPillOption<ZenDispatchViewMode>>
  >(
    () => [
      {
        value: "cosmos",
        title: "1-Screen 차분한 우주 스위치보드",
        label: (
          <>
            <Orbit className="w-3 h-3" />
            <span>우주</span>
          </>
        ),
      },
      {
        value: "list",
        title: "고정 우선순위 스위치보드 리스트 (좁은 폭 최적화)",
        label: (
          <>
            <List className="w-3 h-3" />
            <span>리스트</span>
          </>
        ),
      },
    ],
    []
  );

  const handleSelectZenTab = useCallback(
    (next: ZenModeTab) => {
      if (next === "inbox") onSelectInbox();
      else onSelectDispatch();
    },
    [onSelectInbox, onSelectDispatch]
  );

  return (
    <div className="relative z-20 flex items-center justify-between gap-2 flex-wrap shrink-0 select-none">
      <div className="flex items-center gap-2.5 flex-wrap">
        <SlidingPillTabs
          options={tabOptions}
          value={zenModeTab}
          onChange={handleSelectZenTab}
        />

        {zenModeTab === "dispatch" ? (
          <SlidingPillTabs
            options={dispatchStyleOptions}
            value={dispatchViewMode}
            onChange={onChangeDispatchViewMode}
            size="xs"
          />
        ) : (
          <SlidingPillTabs
            options={styleOptions}
            value={styleMode}
            onChange={onChangeStyle}
            size="xs"
          />
        )}
      </div>

      <div className="flex items-center gap-2">
        {isAllClearStage && (
          <ZenChillBackdropPicker
            config={chillConfig}
            peekSceneryOnly={peekSceneryOnly}
            photoVersion={photoVersion}
            onChange={onChangeChillConfig}
            onTogglePeekScenery={onTogglePeekScenery}
            onPhotoChanged={onPhotoChanged}
          />
        )}

        <button
          type="button"
          onClick={onToggleSfx}
          title={
            sfxEnabled
              ? "Zen SFX & Chill Sound ON (click to mute all)"
              : "Zen SFX & Chill Sound muted (click to enable)"
          }
          className="jjdr-pill h-7 w-7 rounded-full inline-flex items-center justify-center cursor-pointer transition-colors"
          style={{
            color: sfxEnabled ? "var(--text-primary)" : "var(--text-faint)",
          }}
        >
          {sfxEnabled ? (
            <Volume2 className="w-3.5 h-3.5" />
          ) : (
            <VolumeX className="w-3.5 h-3.5" />
          )}
        </button>

        <button
          type="button"
          onClick={onOpenRecap}
          title="View Daily Work Recap & copy Standup Markdown"
          className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-mono-code font-semibold tabular-nums cursor-pointer transition-transform active:scale-[0.98]"
          style={{ color: "var(--warn-fg)" }}
        >
          <Sparkles className="w-3 h-3" />
          {clearedToday} Cleared Today
        </button>
      </div>
    </div>
  );
});
