import React, { useState } from "react";
import { LayoutGrid, Palette, Terminal } from "lucide-react";
import type { AppSettings, ThemeId } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { useReviewOnlyUiStore } from "../../store/reviewOnlyUiStore";
import { saveSettings } from "../../services/tauriBridge";
import { windowApplyReviewOnlyMode } from "../../services/tauriReviewOnlyBridge";
import { readSavedFullWindowBounds } from "../../utils/companionLayout";
import { THEME_PRESETS } from "../../utils/themes";
import { ZenReviewDiagnosticsPanel } from "../zen/settings/ZenReviewDiagnosticsPanel";

interface ReviewOnlyModeTabProps {
  settings: AppSettings;
  onSelectTheme: (theme: ThemeId) => void;
  onPatchRootSettings: (patch: Partial<AppSettings>) => void;
}

/**
 * Mode switching (Review-Only -> Full Mode), 7-Theme Zero-Blur selector,
 * power/performance toggles, and Auto-Review Diagnostic Log viewer.
 */
export const ReviewOnlyModeTab = React.memo(function ReviewOnlyModeTab({
  settings,
  onSelectTheme,
  onPatchRootSettings,
}: ReviewOnlyModeTabProps) {
  const showToast = useUiStore((s) => s.showToast);
  const [switchingMode, setSwitchingMode] = useState(false);

  const handleSwitchToFullMode = async () => {
    if (switchingMode) return;
    setSwitchingMode(true);
    try {
      const latest = useAppStore.getState().settings;
      const next: AppSettings = {
        ...latest,
        app_mode: "full",
      };
      const saved = await saveSettings(next);
      useAppStore.getState().setSettings(saved);
      useReviewOnlyUiStore.getState().resetReviewOnlyUi();
      await windowApplyReviewOnlyMode(false, readSavedFullWindowBounds());
      showToast("일반 모드(Full Mission Control)로 전환되었습니다", "success", 2000);
    } catch (err) {
      showToast(`모드 전환 실패: ${String(err)}`, "error");
    } finally {
      setSwitchingMode(false);
    }
  };

  return (
    <div className="space-y-3 text-xs">
      {/* Switch back to Full Mode */}
      <section
        className="rounded-2xl p-3.5 space-y-2.5"
        style={{
          background: "var(--input-bg)",
          border: "1px solid var(--accent-border)",
        }}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div
              className="font-bold text-xs inline-flex items-center gap-1.5"
              style={{ color: "var(--text-primary)" }}
            >
              <LayoutGrid className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
              앱 동작 모드: 리뷰 전용 모드
            </div>
            <p
              className="text-[10.5px] mt-1 leading-relaxed"
              style={{ color: "var(--text-muted)" }}
            >
              현재 Radar · Queue · Zen · 작업 실행 기능을 숨기고 작은 Partial 창에서
              PR 자동 리뷰에만 집중하고 있습니다. 필요 시 언제든 일반 모드로 복귀할 수
              있습니다.
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={switchingMode}
          onClick={() => void handleSwitchToFullMode()}
          className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-bold cursor-pointer disabled:opacity-45"
          style={{ color: "var(--accent)" }}
        >
          <LayoutGrid className="w-3.5 h-3.5" />
          <span>{switchingMode ? "전환 중..." : "일반 모드(Full)로 전환"}</span>
        </button>
      </section>

      {/* Theme Selector */}
      <section
        className="rounded-2xl p-3.5 space-y-2"
        style={{
          background: "var(--input-bg)",
          border: "1px solid var(--input-border)",
        }}
      >
        <div
          className="font-bold text-xs inline-flex items-center gap-1.5"
          style={{ color: "var(--text-primary)" }}
        >
          <Palette className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
          테마 (Zero-Blur)
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {THEME_PRESETS.map((t) => {
            const active = settings.theme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onSelectTheme(t.id)}
                className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-left cursor-pointer"
                style={{
                  background: active ? "var(--accent-soft)" : "var(--card-bg)",
                  border: `1px solid ${
                    active ? "var(--accent)" : "var(--divider)"
                  }`,
                }}
              >
                <span
                  className="w-3.5 h-3.5 rounded-full shrink-0"
                  style={{
                    background: t.swatches.accent,
                    border: "1px solid var(--divider)",
                  }}
                />
                <span
                  className="text-[11px] font-semibold truncate"
                  style={{ color: "var(--text-primary)" }}
                >
                  {t.name}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Power & Performance Toggles */}
      <section
        className="rounded-2xl p-3.5 space-y-2"
        style={{
          background: "var(--input-bg)",
          border: "1px solid var(--input-border)",
        }}
      >
        <div
          className="font-bold text-xs inline-flex items-center gap-1.5"
          style={{ color: "var(--text-primary)" }}
        >
          <Terminal className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
          절전 & 모션
        </div>
        <label className="flex items-center justify-between gap-2 cursor-pointer">
          <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
            백그라운드 / 모니터 OFF 자동 절전
          </span>
          <input
            type="checkbox"
            checked={settings.bg_power_save_enabled ?? true}
            onChange={(e) =>
              onPatchRootSettings({ bg_power_save_enabled: e.target.checked })
            }
          />
        </label>
        <label className="flex items-center justify-between gap-2 cursor-pointer">
          <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
            저전력 애니메이션 (무한 모션 끄기)
          </span>
          <input
            type="checkbox"
            checked={settings.low_power_animations ?? false}
            onChange={(e) =>
              onPatchRootSettings({ low_power_animations: e.target.checked })
            }
          />
        </label>
      </section>

      {/* Diagnostics Log (Reused from Zen Review Settings) */}
      <ZenReviewDiagnosticsPanel />
    </div>
  );
});
