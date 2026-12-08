import React, { useCallback, useMemo } from "react";
import { Check, ChevronLeft, ChevronRight, Palette } from "lucide-react";
import { THEME_PRESETS } from "../../../utils/themes";
import type { ThemeId } from "../../../types/domain";

interface ThemeCarouselPickerProps {
  activeTheme: ThemeId;
  onSelectTheme: (themeId: ThemeId) => void;
}

/**
 * Compact 1-card horizontal carousel theme switcher with bottom dot indicators (`...`)
 * so 7+ themes take minimal vertical space while supporting instant live preview.
 * Zero-Blur & React.memo.
 */
export const ThemeCarouselPicker = React.memo(function ThemeCarouselPicker({
  activeTheme,
  onSelectTheme,
}: ThemeCarouselPickerProps) {
  const activeIdx = useMemo(() => {
    const found = THEME_PRESETS.findIndex((t) => t.id === activeTheme);
    return found >= 0 ? found : 0;
  }, [activeTheme]);

  const preset = THEME_PRESETS[activeIdx] ?? THEME_PRESETS[0];
  const total = THEME_PRESETS.length;

  const stepTheme = useCallback(
    (delta: number) => {
      const nextIdx = (activeIdx + delta + total) % total;
      const nextPreset = THEME_PRESETS[nextIdx];
      if (nextPreset) {
        onSelectTheme(nextPreset.id);
      }
    },
    [activeIdx, total, onSelectTheme]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepTheme(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepTheme(1);
      }
    },
    [stepTheme]
  );

  const swatchColors = [
    preset.swatches.shell,
    preset.swatches.stage,
    preset.swatches.card,
    preset.swatches.accent,
    preset.swatches.ready,
    preset.swatches.action,
  ];

  return (
    <div
      className="space-y-2.5 outline-none"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label="테마 선택 캐러셀 (좌우 방향키로 전환)"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <Palette className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
          <span
            className="font-bold text-xs"
            style={{ color: "var(--text-primary)" }}
          >
            테마 선택 (좌우 넘김 · 즉시 적용)
          </span>
        </div>
        <span
          className="text-[11px] font-mono-code tabular-nums"
          style={{ color: "var(--text-muted)" }}
        >
          Zero-Blur · {activeIdx + 1} / {total}
        </span>
      </div>

      <div
        className="rounded-2xl p-3 flex items-center gap-2.5"
        style={{
          background: "var(--input-bg)",
          border: "1.5px solid var(--accent-border)",
        }}
      >
        <button
          type="button"
          onClick={() => stepTheme(-1)}
          title="이전 테마 (←)"
          aria-label="이전 테마"
          className="jjdr-pill w-8 h-8 rounded-full inline-flex items-center justify-center shrink-0 cursor-pointer transition-transform active:scale-95"
          style={{ color: "var(--text-secondary)" }}
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-center gap-3">
          {/* Compact Miniature App Frame Preview */}
          <div
            className="h-14 sm:w-44 shrink-0 rounded-xl p-1.5 flex items-center gap-1.5"
            style={{
              background: preset.swatches.shell,
              border: "1px solid rgba(128, 128, 128, 0.22)",
            }}
          >
            <div
              className="w-5 h-full rounded-lg opacity-85"
              style={{ background: preset.swatches.card }}
            />
            <div
              className="flex-1 h-full rounded-lg p-1.5 flex flex-col justify-between"
              style={{ background: preset.swatches.stage }}
            >
              <div className="flex items-center justify-between gap-1">
                <div
                  className="w-12 h-2.5 rounded-md"
                  style={{ background: preset.swatches.card }}
                />
                <div className="flex items-center gap-1">
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ background: preset.swatches.accent }}
                  />
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ background: preset.swatches.ready }}
                  />
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ background: preset.swatches.action }}
                  />
                </div>
              </div>
              <div
                className="w-full h-3 rounded-md opacity-90"
                style={{ background: preset.swatches.card }}
              />
            </div>
          </div>

          {/* Theme Meta + Swatches */}
          <div className="flex-1 min-w-0 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className="font-bold text-xs truncate"
                  style={{ color: "var(--text-primary)" }}
                >
                  {preset.name}
                </span>
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded-full shrink-0"
                  style={{
                    background: "var(--pill-bg)",
                    color: "var(--text-muted)",
                  }}
                >
                  {preset.tagline}
                </span>
              </div>
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0"
                style={{
                  background: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                <Check className="w-2.5 h-2.5" />
                적용 중
              </span>
            </div>

            <p
              className="text-[11px] leading-snug truncate"
              style={{ color: "var(--text-muted)" }}
            >
              {preset.description}
            </p>

            <div className="flex items-center gap-1.5 pt-0.5">
              {swatchColors.map((hex, i) => (
                <span
                  key={`${preset.id}-sw-${i}`}
                  title={hex}
                  className="w-3.5 h-3.5 rounded-full"
                  style={{
                    background: hex,
                    border: "1px solid rgba(128, 128, 128, 0.28)",
                  }}
                />
              ))}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => stepTheme(1)}
          title="다음 테마 (→)"
          aria-label="다음 테마"
          className="jjdr-pill w-8 h-8 rounded-full inline-flex items-center justify-center shrink-0 cursor-pointer transition-transform active:scale-95"
          style={{ color: "var(--text-secondary)" }}
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      {/* Bottom Dot Indicators (... style) */}
      <div className="flex items-center justify-center gap-1.5 pt-0.5">
        {THEME_PRESETS.map((item, idx) => {
          const isCurrent = idx === activeIdx;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTheme(item.id)}
              title={`${item.name} (${item.tagline})`}
              aria-label={`${item.name} 테마 선택`}
              aria-current={isCurrent ? "true" : undefined}
              className="h-2 rounded-full cursor-pointer transition-[width,background-color] duration-200"
              style={{
                width: isCurrent ? "20px" : "8px",
                background: isCurrent ? "var(--accent)" : "var(--input-border)",
              }}
            />
          );
        })}
      </div>
    </div>
  );
});
