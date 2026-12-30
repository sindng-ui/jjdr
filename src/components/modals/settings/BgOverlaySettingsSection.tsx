import React from "react";
import { BellRing, Check, Clock, Play } from "lucide-react";
import {
  BG_OVERLAY_DURATION_QUICK_PRESETS,
  BG_OVERLAY_POSITION_PRESETS,
  MAX_BG_OVERLAY_DURATION_SECS,
  MIN_BG_OVERLAY_DURATION_SECS,
  normalizeBgOverlayDurationSecs,
  normalizeBgOverlayPosition,
} from "../../../utils/bgOverlay";
import type { AppSettings, BgOverlayPosition } from "../../../types/domain";

interface BgOverlaySettingsSectionProps {
  draft: AppSettings;
  onChangeDraft: (updater: (prev: AppSettings) => AppSettings) => void;
  onToggleBgOverlay: () => void;
  onSelectBgOverlayPosition: (position: BgOverlayPosition) => void;
  onChangeBgOverlayDuration: (secs: number) => void;
  onPreviewBgOverlay: () => void;
  showTopDivider?: boolean;
}

export const BgOverlaySettingsSection = React.memo(
  function BgOverlaySettingsSection({
    draft,
    onChangeDraft,
    onToggleBgOverlay,
    onSelectBgOverlayPosition,
    onChangeBgOverlayDuration,
    onPreviewBgOverlay,
    showTopDivider = true,
  }: BgOverlaySettingsSectionProps) {
    const enabled = draft.bg_overlay_enabled ?? false;
    const durationSecs = normalizeBgOverlayDurationSecs(
      draft.bg_overlay_duration_secs
    );

    return (
      <div
        id="settings-bg-overlay"
        className={showTopDivider ? "pt-4 space-y-2.5" : "space-y-2.5"}
        style={
          showTopDivider ? { borderTop: "1px solid var(--divider)" } : undefined
        }
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <BellRing
              className="w-3.5 h-3.5"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="font-bold text-xs"
              style={{ color: "var(--text-primary)" }}
            >
              백그라운드 최우선 카드 알림 (HUD)
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onPreviewBgOverlay}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{ color: "var(--accent)" }}
            >
              <Play className="w-3 h-3" />
              미리보기
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              onClick={onToggleBgOverlay}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer transition-colors"
              style={{
                background: enabled ? "var(--accent)" : "var(--pill-bg)",
                color: enabled ? "#ffffff" : "var(--text-muted)",
                border: "1px solid var(--pill-border)",
              }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{
                  background: enabled ? "#ffffff" : "var(--text-faint)",
                }}
              />
              {enabled ? "ON" : "OFF"}
            </button>
          </div>
        </div>

        <p
          className="text-[11px] leading-snug"
          style={{ color: "var(--text-muted)" }}
        >
          jjdr이 백그라운드에 있을 때 가장 급한 카드(Needs You → Ready)를 포커스 방해
          없이 화면에 크게 띄워줍니다. 클릭하면 해당 카드로 즉시 이동합니다.
        </p>

        <div
          className="grid grid-cols-3 gap-2.5"
          style={{ opacity: enabled ? 1 : 0.48 }}
        >
          {BG_OVERLAY_POSITION_PRESETS.map((opt) => {
            const active =
              normalizeBgOverlayPosition(draft.bg_overlay_position) === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={!enabled}
                onClick={() => onSelectBgOverlayPosition(opt.id)}
                className="jjdr-card-lift text-left rounded-2xl p-2.5 cursor-pointer disabled:cursor-not-allowed flex flex-col gap-1"
                style={{
                  background: active ? "var(--accent-soft)" : "var(--input-bg)",
                  border: `1.5px solid ${
                    active ? "var(--accent)" : "var(--input-border)"
                  }`,
                }}
              >
                <div className="flex items-center justify-between gap-1">
                  <span
                    className="font-bold text-xs"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {opt.label}
                  </span>
                  {active && (
                    <span
                      className="w-4 h-4 rounded-full inline-flex items-center justify-center shrink-0"
                      style={{ background: "var(--accent)", color: "#ffffff" }}
                    >
                      <Check className="w-2.5 h-2.5" />
                    </span>
                  )}
                </div>
                <span
                  className="text-[11px] leading-snug"
                  style={{ color: "var(--text-muted)" }}
                >
                  {opt.desc}
                </span>
              </button>
            );
          })}
        </div>

        {/* HUD Auto-Hide Duration Setting (5 ~ 3600s, default 10s) */}
        <div
          className="rounded-2xl p-3 space-y-2"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 min-w-0">
              <Clock
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span
                className="font-semibold text-xs"
                style={{ color: "var(--text-primary)" }}
              >
                알림 표시 시간 (초)
              </span>
              <span
                className="text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                ({MIN_BG_OVERLAY_DURATION_SECS}~{MAX_BG_OVERLAY_DURATION_SECS}초 · 기본 10초)
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <input
                type="number"
                min={MIN_BG_OVERLAY_DURATION_SECS}
                max={MAX_BG_OVERLAY_DURATION_SECS}
                value={draft.bg_overlay_duration_secs ?? durationSecs}
                onChange={(e) => {
                  const raw = Number(e.target.value);
                  onChangeDraft((prev) => ({
                    ...prev,
                    bg_overlay_duration_secs: Number.isFinite(raw) ? raw : 10,
                  }));
                }}
                onBlur={(e) => {
                  const clamped = normalizeBgOverlayDurationSecs(
                    Number(e.target.value)
                  );
                  onChangeBgOverlayDuration(clamped);
                }}
                className="jjdr-input w-24 px-3 py-1 rounded-full text-right font-mono-code"
              />
              <span
                className="text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                초
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {BG_OVERLAY_DURATION_QUICK_PRESETS.map((preset) => {
              const active = durationSecs === preset.secs;
              return (
                <button
                  key={preset.secs}
                  type="button"
                  onClick={() => onChangeBgOverlayDuration(preset.secs)}
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer transition-colors"
                  style={
                    active
                      ? {
                          background: "var(--accent)",
                          color: "#ffffff",
                        }
                      : {
                          background: "var(--pill-bg)",
                          color: "var(--text-secondary)",
                          border: "1px solid var(--pill-border)",
                        }
                  }
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }
);
