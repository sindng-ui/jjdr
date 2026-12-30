import React from "react";
import { LayoutGrid } from "lucide-react";
import { ThemeCarouselPicker } from "./ThemeCarouselPicker";
import {
  SlidingPillTabs,
  type SlidingPillOption,
} from "../../shared/SlidingPillTabs";
import {
  DEFAULT_RADAR_NAV_WIDTH_PX,
  MAX_RADAR_NAV_WIDTH_PX,
  MIN_RADAR_NAV_WIDTH_PX,
} from "../../../utils/terminalSplit";
import type {
  AppSettings,
  RootCardMode,
  ThemeId,
} from "../../../types/domain";

const ROOT_MODE_OPTIONS: ReadonlyArray<SlidingPillOption<RootCardMode>> = [
  { value: "header_chip", label: "헤더 칩 (추천)", title: "Worktree가 있으면 헤더에 컴팩트 칩으로 접기" },
  { value: "card", label: "그리드 카드", title: "기존처럼 일반 Worktree 카드로 표시" },
  { value: "hidden", label: "숨기기", title: "Worktree가 있을 때 ROOT 표시 안 함" },
];

interface AppearanceSettingsTabProps {
  draft: AppSettings;
  radarNavWidthPx: number;
  onSelectTheme: (themeId: ThemeId) => void;
  onSelectRootMode: (mode: RootCardMode) => void;
  onChangeRadarNavWidth: (px: number) => void;
  onToggleMergeOverlap: (checked: boolean) => void;
}

export const AppearanceSettingsTab = React.memo(function AppearanceSettingsTab({
  draft,
  radarNavWidthPx,
  onSelectTheme,
  onSelectRootMode,
  onChangeRadarNavWidth,
  onToggleMergeOverlap,
}: AppearanceSettingsTabProps) {
  return (
    <div className="space-y-5">
      {/* 7-Theme Compact Horizontal Carousel Switcher */}
      <div id="settings-theme">
        <ThemeCarouselPicker
          activeTheme={draft.theme}
          onSelectTheme={onSelectTheme}
        />
      </div>

      {/* Radar Navigator Width Slider */}
      <div
        id="settings-radar-layout"
        className="pt-4 space-y-2.5"
        style={{ borderTop: "1px solid var(--divider)" }}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <LayoutGrid
              className="w-3.5 h-3.5"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="font-bold text-xs"
              style={{ color: "var(--text-primary)" }}
            >
              Radar 좌측 통합 트리 너비
            </span>
          </div>
          <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
            경계선 드래그로도 조절 가능
          </span>
        </div>

        <div
          className="rounded-2xl p-3.5 space-y-2"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <div
                className="text-xs font-bold"
                style={{ color: "var(--text-primary)" }}
              >
                좌측 프로젝트·Worktree 트리 폭
              </div>
              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                Glance 및 터미널 모드에서 동일한 경계선을 유지합니다 ({MIN_RADAR_NAV_WIDTH_PX}px –{" "}
                {MAX_RADAR_NAV_WIDTH_PX}px)
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span
                className="text-xs font-mono-code font-bold tabular-nums px-2 py-0.5 rounded-full"
                style={{ background: "var(--pill-bg)", color: "var(--accent)" }}
              >
                {radarNavWidthPx}px
              </span>
              {radarNavWidthPx !== DEFAULT_RADAR_NAV_WIDTH_PX && (
                <button
                  type="button"
                  onClick={() => onChangeRadarNavWidth(DEFAULT_RADAR_NAV_WIDTH_PX)}
                  className="text-[11px] font-semibold hover:underline cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  기본값
                </button>
              )}
            </div>
          </div>
          <input
            type="range"
            min={MIN_RADAR_NAV_WIDTH_PX}
            max={MAX_RADAR_NAV_WIDTH_PX}
            step={10}
            value={radarNavWidthPx}
            onChange={(e) => onChangeRadarNavWidth(Number(e.target.value))}
            aria-label="Radar navigator width"
            className="w-full h-1.5 cursor-pointer accent-[var(--accent)]"
          />
          <div
            className="flex items-center justify-between text-[10px] font-mono-code tabular-nums"
            style={{ color: "var(--text-faint)" }}
          >
            <span>{MIN_RADAR_NAV_WIDTH_PX}px</span>
            <span>{DEFAULT_RADAR_NAV_WIDTH_PX}px</span>
            <span>480px</span>
            <span>{MAX_RADAR_NAV_WIDTH_PX}px</span>
          </div>
        </div>
      </div>

      {/* ROOT Card Display Mode */}
      <div
        id="settings-root-card"
        className="pt-4 space-y-2.5"
        style={{ borderTop: "1px solid var(--divider)" }}
      >
        <div className="flex items-center justify-between">
          <span
            className="font-bold text-xs"
            style={{ color: "var(--text-primary)" }}
          >
            프로젝트 ROOT 카드 표시 방식
          </span>
          <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
            원클릭 즉시 적용
          </span>
        </div>
        <div className="flex flex-col gap-2">
          <SlidingPillTabs
            options={ROOT_MODE_OPTIONS}
            value={(draft.root_card_mode ?? "header_chip") as RootCardMode}
            onChange={onSelectRootMode}
            className="self-start"
          />
          <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
            {(draft.root_card_mode ?? "header_chip") === "header_chip"
              ? "Worktree가 있으면 프로젝트 헤더에 컴팩트 칩으로 접어 공간을 절약합니다."
              : draft.root_card_mode === "card"
              ? "기존처럼 일반 Worktree 카드로 목록에 함께 표시합니다."
              : "Worktree가 있을 때 ROOT 카드를 목록에서 숨깁니다."}
          </p>
        </div>
      </div>

      {/* Radar Board Badges */}
      <div
        id="settings-radar-badges"
        className="pt-4 space-y-2"
        style={{ borderTop: "1px solid var(--divider)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <span
            className="font-bold text-xs"
            style={{ color: "var(--text-primary)" }}
          >
            Radar 보드 표시 옵션
          </span>
          <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
            Save Settings 시 적용
          </span>
        </div>
        <label
          className="flex items-center gap-2.5 cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          <input
            type="checkbox"
            checked={draft.show_merge_overlap}
            onChange={(e) => onToggleMergeOverlap(e.target.checked)}
          />
          Merge Overlap Radar 뱃지 표시 (2개 이상 Worktree에서 동일 파일 수정 시 경고)
        </label>
      </div>
    </div>
  );
});
