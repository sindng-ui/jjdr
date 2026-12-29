import React, { useCallback, useState } from "react";
import { BellRing, Check, Clock, Play, Plus, ShieldAlert, ShieldCheck, Sparkles, Trash2 } from "lucide-react";
import { useUiStore } from "../../../store/useUiStore";
import { setCodexDaybreakAutoContinue } from "../../../services/tauriBridge";
import { setAutoApproveScope } from "../../../services/tauriAutoApproveBridge";
import {
  BG_OVERLAY_DURATION_QUICK_PRESETS,
  BG_OVERLAY_POSITION_PRESETS,
  MAX_BG_OVERLAY_DURATION_SECS,
  MIN_BG_OVERLAY_DURATION_SECS,
  normalizeBgOverlayDurationSecs,
  normalizeBgOverlayPosition,
} from "../../../utils/bgOverlay";
import { AppModeSettingsSection } from "./AppModeSettingsSection";
import { SymbolIndexSettingsSection } from "./SymbolIndexSettingsSection";
import { PerformanceSettingsSection } from "./PerformanceSettingsSection";
import { WorktreeStorageSettingsSection } from "./WorktreeStorageSettingsSection";
import { SessionMaintenanceSection } from "./SessionMaintenanceSection";
import { normalizeCodexYoloMode } from "../../../utils/agents";
import type {
  AppSettings,
  AutoApproveScope,
  BgOverlayPosition,
  CodexYoloMode,
  PromptPreset,
} from "../../../types/domain";

interface GeneralSettingsTabProps {
  draft: AppSettings;
  onChangeDraft: (updater: (prev: AppSettings) => AppSettings) => void;
  onToggleBgOverlay: () => void;
  onSelectBgOverlayPosition: (position: BgOverlayPosition) => void;
  onChangeBgOverlayDuration: (secs: number) => void;
  onPreviewBgOverlay: () => void;
  onToggleSymbolIndex: () => void;
  onUpdatePerformance: (patch: Partial<AppSettings>) => void;
  onSymbolCacheCleared?: () => void;
}

export const GeneralSettingsTab = React.memo(function GeneralSettingsTab({
  draft,
  onChangeDraft,
  onToggleBgOverlay,
  onSelectBgOverlayPosition,
  onChangeBgOverlayDuration,
  onPreviewBgOverlay,
  onToggleSymbolIndex,
  onUpdatePerformance,
  onSymbolCacheCleared,
}: GeneralSettingsTabProps) {
  const codexDaybreakAutoContinue = useUiStore(
    (s) => s.codexDaybreakAutoContinue
  );
  const autoApproveScope = useUiStore((s) => s.autoApproveScope);
  const setAutoApproveStatus = useUiStore((s) => s.setAutoApproveStatus);
  const showToast = useUiStore((s) => s.showToast);
  const [daybreakBusy, setDaybreakBusy] = useState(false);
  const [scopeBusy, setScopeBusy] = useState(false);

  const handleSelectAutoApproveScope = useCallback(
    async (nextScope: AutoApproveScope) => {
      if (scopeBusy || nextScope === autoApproveScope) return;
      setScopeBusy(true);
      try {
        const next = await setAutoApproveScope(nextScope);
        setAutoApproveStatus(next);
        showToast(
          nextScope === "all"
            ? "자동승인 범위: 모든 세션 (개발 워크트리 포함)"
            : "자동승인 범위: 자동 리뷰 전용 (기본값)",
          "info",
          2400
        );
      } catch (err) {
        showToast(`자동승인 범위 변경 실패: ${String(err)}`, "error");
      } finally {
        setScopeBusy(false);
      }
    },
    [autoApproveScope, scopeBusy, setAutoApproveStatus, showToast]
  );

  const handleToggleCodexDaybreak = useCallback(async () => {
    if (daybreakBusy) return;
    setDaybreakBusy(true);
    try {
      const next = await setCodexDaybreakAutoContinue(
        !codexDaybreakAutoContinue
      );
      setAutoApproveStatus(next);
    } finally {
      setDaybreakBusy(false);
    }
  }, [daybreakBusy, codexDaybreakAutoContinue, setAutoApproveStatus]);

  const durationSecs = normalizeBgOverlayDurationSecs(
    draft.bg_overlay_duration_secs
  );
  const presets: PromptPreset[] = draft.prompt_presets ?? [];

  const handleAddPreset = () => {
    const next: PromptPreset = {
      id: `preset-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 6)}`,
      label: "",
      prompt: "",
    };
    onChangeDraft((prev) => ({
      ...prev,
      prompt_presets: [...(prev.prompt_presets ?? []), next],
    }));
  };

  const handleUpdatePreset = (
    id: string,
    field: "label" | "prompt",
    value: string
  ) => {
    onChangeDraft((prev) => ({
      ...prev,
      prompt_presets: (prev.prompt_presets ?? []).map((p) =>
        p.id === id ? { ...p, [field]: value } : p
      ),
    }));
  };

  const handleRemovePreset = (id: string) => {
    onChangeDraft((prev) => ({
      ...prev,
      prompt_presets: (prev.prompt_presets ?? []).filter((p) => p.id !== id),
    }));
  };
  return (
    <div className="space-y-5">
      {/* App Mode Selector (Full vs Review-Only Compact Mode) */}
      <AppModeSettingsSection
        appMode={draft.app_mode === "review_only" ? "review_only" : "full"}
        onSelectAppMode={(nextMode) =>
          onChangeDraft((prev) => ({
            ...prev,
            app_mode: nextMode,
          }))
        }
      />

      <div style={{ borderTop: "1px solid var(--divider)" }} />

      {/* Background Top-Priority Card Overlay HUD */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <BellRing className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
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
              aria-checked={draft.bg_overlay_enabled ?? false}
              onClick={onToggleBgOverlay}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer transition-colors"
              style={{
                background:
                  draft.bg_overlay_enabled ?? false
                    ? "var(--accent)"
                    : "var(--pill-bg)",
                color:
                  draft.bg_overlay_enabled ?? false
                    ? "#ffffff"
                    : "var(--text-muted)",
                border: "1px solid var(--pill-border)",
              }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{
                  background:
                    draft.bg_overlay_enabled ?? false
                      ? "#ffffff"
                      : "var(--text-faint)",
                }}
              />
              {draft.bg_overlay_enabled ?? false ? "ON" : "OFF"}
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
          style={{ opacity: draft.bg_overlay_enabled ?? false ? 1 : 0.48 }}
        >
          {BG_OVERLAY_POSITION_PRESETS.map((opt) => {
            const active =
              normalizeBgOverlayPosition(draft.bg_overlay_position) === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={!(draft.bg_overlay_enabled ?? false)}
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
              <Clock className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent)" }} />
              <span
                className="font-semibold text-xs"
                style={{ color: "var(--text-primary)" }}
              >
                알림 표시 시간 (초)
              </span>
              <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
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
                  const clamped = normalizeBgOverlayDurationSecs(Number(e.target.value));
                  onChangeBgOverlayDuration(clamped);
                }}
                className="jjdr-input w-24 px-3 py-1 rounded-full text-right font-mono-code"
              />
              <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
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

      {/* General Behavior Settings */}
      <div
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

        <label
          className="flex items-center gap-2.5 cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          <input
            type="checkbox"
            checked={draft.show_merge_overlap}
            onChange={(e) =>
              onChangeDraft((prev) => ({
                ...prev,
                show_merge_overlap: e.target.checked,
              }))
            }
          />
          Show Merge Overlap Radar badge (same relative file modified in 2+
          worktrees)
        </label>
      </div>

      {/* Performance, Scrollback & Background Power-Save */}
      <PerformanceSettingsSection
        draft={draft}
        onUpdatePerformance={onUpdatePerformance}
      />

      {/* Worktree Root Storage (Dev Drive / SSD) & HDD Low-IO Optimization */}
      <WorktreeStorageSettingsSection
        worktreeRootDir={draft.worktree_root_dir ?? ""}
        applyAutoReview={draft.worktree_root_apply_to_auto_review ?? true}
        hddLowIoMode={draft.hdd_low_io_mode ?? true}
        onChangeDraft={onChangeDraft}
      />

      {/* Symbol Jump Indexing (Opt-in, Default OFF) */}
      <SymbolIndexSettingsSection
        enabled={draft.symbol_index_enabled ?? false}
        onToggle={onToggleSymbolIndex}
        onCleared={onSymbolCacheCleared}
      />

      {/* User Pre-defined Prompt Presets (Restored) */}
      <div
        id="settings-prompt-presets"
        className="pt-4 space-y-2.5"
        style={{ borderTop: "1px solid var(--divider)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
            <span
              className="font-bold text-xs"
              style={{ color: "var(--text-primary)" }}
            >
              터미널 상단 원클릭 프롬프트 프리셋
            </span>
          </div>
          <button
            type="button"
            onClick={handleAddPreset}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
            style={{ color: "var(--accent)" }}
          >
            <Plus className="w-3 h-3" />
            추가
          </button>
        </div>

        <p
          className="text-[11px] leading-snug"
          style={{ color: "var(--text-muted)" }}
        >
          우측 터미널 드로어 상단에 버튼으로 표시되며, 클릭하면 활성 AI CLI에 즉시
          입력 및 전송됩니다. (변경 후 하단 Save Settings를 눌러 저장하세요)
        </p>

        {presets.length === 0 ? (
          <div
            className="rounded-2xl p-3 text-center text-[11px]"
            style={{
              background: "var(--input-bg)",
              border: "1px dashed var(--input-border)",
              color: "var(--text-muted)",
            }}
          >
            등록된 프롬프트 프리셋이 없습니다. [+ 추가]로 자주 쓰는 지시를 만들어보세요.
          </div>
        ) : (
          <div className="space-y-2">
            {presets.map((preset) => (
              <div key={preset.id} className="flex items-center gap-2">
                <input
                  type="text"
                  value={preset.label}
                  onChange={(e) =>
                    handleUpdatePreset(preset.id, "label", e.target.value)
                  }
                  placeholder="버튼 이름 (예: Run Tests)"
                  className="jjdr-input w-36 shrink-0 px-3 py-1.5 rounded-xl text-xs font-semibold"
                />
                <input
                  type="text"
                  value={preset.prompt}
                  onChange={(e) =>
                    handleUpdatePreset(preset.id, "prompt", e.target.value)
                  }
                  placeholder="전송할 프롬프트 내용..."
                  className="jjdr-input flex-1 min-w-0 px-3 py-1.5 rounded-xl text-xs"
                />
                <button
                  type="button"
                  onClick={() => handleRemovePreset(preset.id)}
                  title="프리셋 삭제"
                  className="p-1.5 rounded-xl hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 transition-colors cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Global Auto-Approve Target Scope */}
      <div
        className="space-y-2.5 pt-3 border-t"
        style={{ borderColor: "var(--pill-border)" }}
      >
        <div className="flex items-center gap-1.5">
          <ShieldCheck
            className="w-3.5 h-3.5"
            style={{ color: "var(--accent)" }}
          />
          <span
            className="font-bold text-xs"
            style={{ color: "var(--text-primary)" }}
          >
            자동승인 대상 범위
          </span>
        </div>
        <p
          className="text-[11px] leading-relaxed"
          style={{ color: "var(--text-muted)" }}
        >
          상단 바의 자동승인 모드가 ON일 때 권한 프롬프트를 자동으로 승인할 세션
          범위를 선택합니다. (변경 즉시 저장·적용됩니다)
        </p>
        <div
          role="radiogroup"
          aria-label="자동승인 대상 범위"
          className="grid grid-cols-1 sm:grid-cols-2 gap-2"
        >
          {(
            [
              {
                id: "auto_review_only" as const,
                title: "자동 리뷰만 자동승인 (기본값)",
                desc: "PR 자동 리뷰 세션의 권한 프롬프트만 자동 승인하고, 개발 중인 워크트리 세션은 직접 확인합니다.",
              },
              {
                id: "all" as const,
                title: "모든 세션 자동승인",
                desc: "자동 리뷰뿐 아니라 개발 중인 워크트리·외부 AI 세션의 권한 프롬프트까지 모두 자동 승인합니다.",
              },
            ] as const
          ).map((opt) => {
            const active = autoApproveScope === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={scopeBusy}
                onClick={() => void handleSelectAutoApproveScope(opt.id)}
                className="text-left rounded-2xl p-3 transition-colors cursor-pointer disabled:opacity-60"
                style={{
                  background: active ? "var(--accent-soft)" : "var(--input-bg)",
                  border: `1px solid ${
                    active ? "var(--accent)" : "var(--input-border)"
                  }`,
                }}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span
                    className="text-xs font-bold"
                    style={{
                      color: active ? "var(--accent)" : "var(--text-primary)",
                    }}
                  >
                    {opt.title}
                  </span>
                  {active && (
                    <Check
                      className="w-3.5 h-3.5 shrink-0"
                      style={{ color: "var(--accent)" }}
                    />
                  )}
                </div>
                <p
                  className="text-[11px] leading-snug"
                  style={{ color: "var(--text-muted)" }}
                >
                  {opt.desc}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Codex Autonomous (YOLO) Execution Mode */}
      <div
        className="space-y-2.5 pt-3 border-t"
        style={{ borderColor: "var(--pill-border)" }}
      >
        <div className="flex items-center gap-1.5">
          <ShieldCheck
            className="w-3.5 h-3.5"
            style={{ color: "var(--accent)" }}
          />
          <span
            className="font-bold text-xs"
            style={{ color: "var(--text-primary)" }}
          >
            Codex 자율 실행 모드 (YOLO)
          </span>
        </div>
        <p
          className="text-[11px] leading-relaxed"
          style={{ color: "var(--text-muted)" }}
        >
          Codex CLI 실행 시 적용할 자율 승인 플래그를 선택합니다. 회사 조직 정책이
          기본 자동 승인(--approve-for-me)을 제한해 파일 수정마다 Yes/No를 묻는다면
          워크스페이스 쓰기 모드로 전환하세요. (변경 후 하단 Save Settings를 눌러 저장하세요)
        </p>
        <div
          role="radiogroup"
          aria-label="Codex 자율 실행 모드 (YOLO)"
          className="grid grid-cols-1 sm:grid-cols-2 gap-2"
        >
          {(
            [
              {
                id: "bypass" as CodexYoloMode,
                title: "자동 승인 (Approve-for-me · 기본값)",
                desc: "--no-daemon --no-alt-screen --approve-for-me를 사용합니다. Inline 모드로 Codex CLI 세션을 실행하며 승인 프롬프트를 자동 승인합니다.",
              },
              {
                id: "workspace_write" as CodexYoloMode,
                title: "워크스페이스 쓰기 (회사 정책 호환)",
                desc: "--no-daemon --no-alt-screen --sandbox workspace-write --ask-for-approval never를 사용합니다. 회사 Managed Policy가 bypass를 막을 때 권장합니다.",
              },
            ] as const
          ).map((opt) => {
            const active =
              normalizeCodexYoloMode(draft.codex_yolo_mode) === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() =>
                  onChangeDraft((prev) => ({
                    ...prev,
                    codex_yolo_mode: opt.id,
                  }))
                }
                className="text-left rounded-2xl p-3 transition-colors cursor-pointer"
                style={{
                  background: active ? "var(--accent-soft)" : "var(--input-bg)",
                  border: `1px solid ${
                    active ? "var(--accent)" : "var(--input-border)"
                  }`,
                }}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span
                    className="text-xs font-bold"
                    style={{
                      color: active ? "var(--accent)" : "var(--text-primary)",
                    }}
                  >
                    {opt.title}
                  </span>
                  {active && (
                    <Check
                      className="w-3.5 h-3.5 shrink-0"
                      style={{ color: "var(--accent)" }}
                    />
                  )}
                </div>
                <p
                  className="text-[11px] leading-snug"
                  style={{ color: "var(--text-muted)" }}
                >
                  {opt.desc}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Codex Cybersecurity Filter (Daybreak) Auto-Continue */}
      <div
        className="space-y-2 pt-3 border-t"
        style={{ borderColor: "var(--pill-border)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <ShieldAlert
              className="w-3.5 h-3.5"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="font-bold text-xs"
              style={{ color: "var(--text-primary)" }}
            >
              Codex 보안 필터(Daybreak) 자동 계속 진행
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={codexDaybreakAutoContinue}
            disabled={daybreakBusy}
            onClick={() => void handleToggleCodexDaybreak()}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer transition-colors disabled:opacity-60"
            style={{
              background: codexDaybreakAutoContinue
                ? "var(--accent)"
                : "var(--pill-bg)",
              color: codexDaybreakAutoContinue
                ? "#ffffff"
                : "var(--text-muted)",
              border: "1px solid var(--pill-border)",
            }}
          >
            {codexDaybreakAutoContinue ? "ON" : "OFF"}
          </button>
        </div>
        <p
          className="text-[11px] leading-relaxed"
          style={{ color: "var(--text-muted)" }}
        >
          Codex CLI가 OpenAI 사이버보안 필터(&quot;apply for Daybreak&quot;)로
          중단되면 일반 개발·디버깅 맥락임을 알리는 후속 프롬프트를 자동 전송합니다.
          무한 루프 방지를 위해 세션당 최대 2회까지만 재시도합니다.
        </p>
      </div>

      <SessionMaintenanceSection />
    </div>
  );
});
