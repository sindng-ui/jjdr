import React from "react";
import { Activity, Gauge, Minus, Plus, RotateCcw } from "lucide-react";
import { useUiStore } from "../../../store/useUiStore";
import {
  ATTACH_HISTORY_STEP,
  computeSplitScrollbackLines,
  DEFAULT_ATTACH_HISTORY_LINES,
  DEFAULT_TERMINAL_SCROLLBACK_LINES,
  MAX_ATTACH_HISTORY_LINES,
  MAX_TERMINAL_SCROLLBACK_LINES,
  MIN_ATTACH_HISTORY_LINES,
  MIN_TERMINAL_SCROLLBACK_LINES,
  normalizeAttachHistoryLines,
  normalizeScrollbackLines,
  stepAttachHistoryLines,
  stepScrollbackLines,
  TERMINAL_SCROLLBACK_STEP,
} from "../../../utils/performanceSettings";
import type { AppSettings } from "../../../types/domain";

interface PerformanceSettingsSectionProps {
  draft: AppSettings;
  onUpdatePerformance: (patch: Partial<AppSettings>) => void;
  showTopDivider?: boolean;
}

export const PerformanceSettingsSection = React.memo(
  function PerformanceSettingsSection({
    draft,
    onUpdatePerformance,
    showTopDivider = true,
  }: PerformanceSettingsSectionProps) {
    const scrollback = normalizeScrollbackLines(draft.terminal_scrollback_lines);
    const splitScrollback = computeSplitScrollbackLines(scrollback);
    const attachHistory = normalizeAttachHistoryLines(
      draft.terminal_attach_history_lines
    );
    const bgPowerSave = draft.bg_power_save_enabled ?? true;
    const lowPowerAnims = draft.low_power_animations ?? false;

    const isDefaultAll =
      scrollback === DEFAULT_TERMINAL_SCROLLBACK_LINES &&
      attachHistory === DEFAULT_ATTACH_HISTORY_LINES &&
      bgPowerSave === true &&
      lowPowerAnims === false;

    return (
      <div
        id="settings-performance"
        className={showTopDivider ? "pt-4 space-y-3" : "space-y-3"}
        style={
          showTopDivider ? { borderTop: "1px solid var(--divider)" } : undefined
        }
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Gauge className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
            <span
              className="font-bold text-xs"
              style={{ color: "var(--text-primary)" }}
            >
              성능 & 터미널 메모리 최적화
            </span>
          </div>
          <button
            type="button"
            disabled={isDefaultAll}
            onClick={() =>
              onUpdatePerformance({
                terminal_scrollback_lines: DEFAULT_TERMINAL_SCROLLBACK_LINES,
                terminal_attach_history_lines: DEFAULT_ATTACH_HISTORY_LINES,
                bg_power_save_enabled: true,
                low_power_animations: false,
              })
            }
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            style={{ color: "var(--text-secondary)" }}
            title="성능 설정을 기본 권장값으로 복원"
          >
            <RotateCcw className="w-3 h-3" />
            <span>기본값 복원</span>
          </button>
        </div>

        <p
          className="text-[11px] leading-snug"
          style={{ color: "var(--text-muted)" }}
        >
          터미널 스크롤백과 초기 히스토리 상한을 조절해 RAM 사용량과 탭 전환 속도를
          최적화합니다. 과도한 메모리 급증을 막기 위해 안전한 최대 상한이 적용됩니다.
        </p>

        {/* Scrollback & Attach History Stepper Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {/* Primary XTerm Scrollback */}
          <div
            className="rounded-2xl p-3 space-y-2"
            style={{
              background: "var(--input-bg)",
              border: "1px solid var(--input-border)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div
                  className="text-xs font-bold"
                  style={{ color: "var(--text-primary)" }}
                >
                  터미널 Scrollback 상한
                </div>
                <div
                  className="text-[10.5px] mt-0.5"
                  style={{ color: "var(--text-muted)" }}
                >
                  기본 {DEFAULT_TERMINAL_SCROLLBACK_LINES.toLocaleString()}줄 · 최대{" "}
                  {MAX_TERMINAL_SCROLLBACK_LINES.toLocaleString()}줄 (Split{" "}
                  {splitScrollback.toLocaleString()}줄)
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <button
                type="button"
                disabled={scrollback <= MIN_TERMINAL_SCROLLBACK_LINES}
                onClick={() =>
                  onUpdatePerformance({
                    terminal_scrollback_lines: stepScrollbackLines(scrollback, -1),
                  })
                }
                aria-label="Scrollback 줄이기"
                title={`-${TERMINAL_SCROLLBACK_STEP.toLocaleString()}줄`}
                className="jjdr-pill w-8 h-8 rounded-full inline-flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>

              <div className="text-center">
                <span
                  className="text-sm font-extrabold font-mono-code tabular-nums"
                  style={{ color: "var(--accent)" }}
                >
                  {scrollback.toLocaleString()}
                </span>
                <span
                  className="text-[11px] ml-1"
                  style={{ color: "var(--text-muted)" }}
                >
                  lines
                </span>
              </div>

              <button
                type="button"
                disabled={scrollback >= MAX_TERMINAL_SCROLLBACK_LINES}
                onClick={() =>
                  onUpdatePerformance({
                    terminal_scrollback_lines: stepScrollbackLines(scrollback, 1),
                  })
                }
                aria-label="Scrollback 늘리기"
                title={`+${TERMINAL_SCROLLBACK_STEP.toLocaleString()}줄 (최대 ${MAX_TERMINAL_SCROLLBACK_LINES.toLocaleString()}줄)`}
                className="jjdr-pill w-8 h-8 rounded-full inline-flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Attach History Replay */}
          <div
            className="rounded-2xl p-3 space-y-2"
            style={{
              background: "var(--input-bg)",
              border: "1px solid var(--input-border)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div
                  className="text-xs font-bold"
                  style={{ color: "var(--text-primary)" }}
                >
                  탭 전환 Attach 히스토리
                </div>
                <div
                  className="text-[10.5px] mt-0.5"
                  style={{ color: "var(--text-muted)" }}
                >
                  기본 {DEFAULT_ATTACH_HISTORY_LINES.toLocaleString()}줄 · 최대{" "}
                  {MAX_ATTACH_HISTORY_LINES.toLocaleString()}줄
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <button
                type="button"
                disabled={attachHistory <= MIN_ATTACH_HISTORY_LINES}
                onClick={() =>
                  onUpdatePerformance({
                    terminal_attach_history_lines: stepAttachHistoryLines(
                      attachHistory,
                      -1
                    ),
                  })
                }
                aria-label="Attach 히스토리 줄이기"
                title={`-${ATTACH_HISTORY_STEP.toLocaleString()}줄`}
                className="jjdr-pill w-8 h-8 rounded-full inline-flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>

              <div className="text-center">
                <span
                  className="text-sm font-extrabold font-mono-code tabular-nums"
                  style={{ color: "var(--accent)" }}
                >
                  {attachHistory.toLocaleString()}
                </span>
                <span
                  className="text-[11px] ml-1"
                  style={{ color: "var(--text-muted)" }}
                >
                  lines
                </span>
              </div>

              <button
                type="button"
                disabled={attachHistory >= MAX_ATTACH_HISTORY_LINES}
                onClick={() =>
                  onUpdatePerformance({
                    terminal_attach_history_lines: stepAttachHistoryLines(
                      attachHistory,
                      1
                    ),
                  })
                }
                aria-label="Attach 히스토리 늘리기"
                title={`+${ATTACH_HISTORY_STEP.toLocaleString()}줄 (최대 ${MAX_ATTACH_HISTORY_LINES.toLocaleString()}줄)`}
                className="jjdr-pill w-8 h-8 rounded-full inline-flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Power Save & Low-Power Animation Toggles */}
        <div
          className="rounded-2xl p-3 space-y-2.5"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <label
            className="flex items-start justify-between gap-3 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <div className="space-y-0.5">
              <div
                className="text-xs font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                백그라운드(BG) 자동 절전 모드
              </div>
              <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                창이 비활성/백그라운드일 때 백엔드 폴링 주기를 30초로 완화하고 캔버스·무한
                애니메이션을 일시정지합니다. (포커스 복귀 시 즉시 재동기화)
              </div>
            </div>
            <input
              type="checkbox"
              className="mt-1 shrink-0"
              checked={bgPowerSave}
              onChange={(e) =>
                onUpdatePerformance({ bg_power_save_enabled: e.target.checked })
              }
            />
          </label>

          <label
            className="flex items-start justify-between gap-3 cursor-pointer pt-2"
            style={{
              color: "var(--text-secondary)",
              borderTop: "1px solid var(--divider)",
            }}
          >
            <div className="space-y-0.5">
              <div
                className="text-xs font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                상시 애니메이션 절전 (Low-Power UI)
              </div>
              <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                포그라운드에서도 상태 점 펄스·회전 스피너·Zen 배경 모션을 최소화하여
                AI 다중 실행 시 GPU/CPU 부하를 낮춥니다.
              </div>
            </div>
            <input
              type="checkbox"
              className="mt-1 shrink-0"
              checked={lowPowerAnims}
              onChange={(e) =>
                onUpdatePerformance({ low_power_animations: e.target.checked })
              }
            />
          </label>

          <div
            className="flex items-center justify-between gap-3 pt-2"
            style={{ borderTop: "1px solid var(--divider)" }}
          >
            <div className="space-y-0.5">
              <div
                className="text-xs font-semibold flex items-center gap-1.5"
                style={{ color: "var(--text-primary)" }}
              >
                <Activity className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
                실시간 성능 프로파일러 HUD
              </div>
              <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                워커 지연·배치 빈도·스토어 맵·Rust 메모리 통계를 우하단에 표시합니다 (닫힘 시 0-cost · Ctrl+Shift+Alt+P).
              </div>
            </div>
            <button
              type="button"
              onClick={() => useUiStore.getState().togglePerfHud()}
              className="jjdr-pill px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer shrink-0"
              style={{ color: "var(--text-primary)" }}
            >
              HUD 토글
            </button>
          </div>
        </div>
      </div>
    );
  }
);
