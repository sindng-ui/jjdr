import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Palette,
  Plug,
  Settings,
  SlidersHorizontal,
  Users,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useReviewOnlyUiStore } from "../../store/reviewOnlyUiStore";
import { useUiStore } from "../../store/useUiStore";
import {
  clearSymbolIndexCache,
  hideBgOverlay,
  saveSettings,
  showBgOverlay,
} from "../../services/tauriBridge";
import { windowApplyReviewOnlyMode } from "../../services/tauriReviewOnlyBridge";
import { writeSavedFullWindowBounds } from "../../utils/companionLayout";
import { readSavedReviewOnlyBounds } from "../../utils/reviewOnlyLayout";
import {
  buildPreviewBgOverlayPayload,
  normalizeBgOverlayDurationSecs,
  normalizeBgOverlayPosition,
} from "../../utils/bgOverlay";
import {
  normalizeTeamSettings,
  validateTeamSettings,
} from "../../utils/teamSettings";
import { normalizePerformanceSettings } from "../../utils/performanceSettings";
import { validateWorktreeRoot } from "../../services/tauriWorktreeStorageBridge";
import { AppearanceSettingsTab } from "./settings/AppearanceSettingsTab";
import { GeneralSettingsTab } from "./settings/GeneralSettingsTab";
import { TeamOrchestrationSettingsTab } from "./settings/TeamOrchestrationSettingsTab";
import { IntegrationsSettingsTab } from "./settings/IntegrationsSettingsTab";
import type {
  AppSettings,
  BgOverlayPosition,
  RootCardMode,
  ThemeId,
} from "../../types/domain";
import type { SettingsTabId } from "../../store/uiStoreTypes";

const SETTINGS_TABS: Array<{
  id: SettingsTabId;
  label: string;
  desc: string;
  Icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
}> = [
  {
    id: "appearance",
    label: "Appearance",
    desc: "테마 · 레이더 · ROOT",
    Icon: Palette,
  },
  {
    id: "general",
    label: "General & HUD",
    desc: "알림 · HUD · 프리셋",
    Icon: SlidersHorizontal,
  },
  {
    id: "team",
    label: "Team Orchestration",
    desc: "GitHub 자동 리뷰 · ETag 폴링",
    Icon: Users,
  },
  {
    id: "integrations",
    label: "Bridges & Updates",
    desc: "Gemini 훅 · 업데이트",
    Icon: Plug,
  },
];

export const SettingsModal = React.memo(function SettingsModal() {
  const open = useUiStore((s) => s.settingsOpen);
  const setOpen = useUiStore((s) => s.setSettingsOpen);
  const requestedTab = useUiStore((s) => s.settingsTab);
  const scrollTarget = useUiStore((s) => s.settingsScrollTarget);
  const clearScrollTarget = useUiStore((s) => s.clearSettingsScrollTarget);
  const radarNavWidthPx = useUiStore((s) => s.radarNavWidthPx);
  const setRadarNavWidthPx = useUiStore((s) => s.setRadarNavWidthPx);
  const showToast = useUiStore((s) => s.showToast);
  const teamState = useAppStore((s) => s.teamSnapshot?.state ?? "disabled");

  const [activeTab, setActiveTab] = useState<SettingsTabId>("appearance");
  const [draft, setDraft] = useState<AppSettings>(() =>
    useAppStore.getState().settings
  );
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [localRadarWidth, setLocalRadarWidth] = useState<number>(radarNavWidthPx);
  const radarWidthTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    setLocalRadarWidth(radarNavWidthPx);
  }, [radarNavWidthPx]);

  useEffect(() => {
    return () => {
      if (radarWidthTimerRef.current !== null) {
        clearTimeout(radarWidthTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (open) {
      setActiveTab(requestedTab);
    }
  }, [open, requestedTab]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const latest = useAppStore.getState().settings;
      const nextDraft: AppSettings = {
        ...latest,
        team: normalizeTeamSettings(latest.team),
      };
      draftRef.current = nextDraft;
      setDraft(nextDraft);
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open || !scrollTarget) return;
    if (activeTab !== requestedTab) return;
    const timer = setTimeout(() => {
      const container = bodyScrollRef.current;
      const el = container?.querySelector<HTMLElement>(`#${scrollTarget}`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      clearScrollTarget();
    }, 60);
    return () => clearTimeout(timer);
  }, [open, activeTab, requestedTab, scrollTarget, clearScrollTarget]);

  const persistImmediate = useCallback((next: AppSettings) => {
    draftRef.current = next;
    setDraft(next);
    useAppStore.getState().setSettings(next);
    void saveSettings(next).catch(() => {});
  }, []);

  const handleSelectTheme = useCallback(
    (themeId: ThemeId) => {
      persistImmediate({ ...draftRef.current, theme: themeId });
    },
    [persistImmediate]
  );

  const handleSelectRootMode = useCallback(
    (mode: RootCardMode) => {
      persistImmediate({ ...draftRef.current, root_card_mode: mode });
    },
    [persistImmediate]
  );

  const handleChangeRadarWidthSmooth = useCallback(
    (px: number) => {
      setLocalRadarWidth(px);
      if (radarWidthTimerRef.current !== null) {
        clearTimeout(radarWidthTimerRef.current);
      }
      radarWidthTimerRef.current = setTimeout(() => {
        radarWidthTimerRef.current = null;
        setRadarNavWidthPx(px);
      }, 90);
    },
    [setRadarNavWidthPx]
  );

  const handleToggleBgOverlay = useCallback(() => {
    const prev = draftRef.current;
    const nextEnabled = !(prev.bg_overlay_enabled ?? false);
    persistImmediate({ ...prev, bg_overlay_enabled: nextEnabled });
    if (!nextEnabled) {
      void hideBgOverlay(true).catch(() => {});
    }
  }, [persistImmediate]);

  const handleToggleSymbolIndex = useCallback(() => {
    const prev = draftRef.current;
    const nextEnabled = !(prev.symbol_index_enabled ?? false);
    persistImmediate({ ...prev, symbol_index_enabled: nextEnabled });
    if (!nextEnabled) {
      void clearSymbolIndexCache(false).catch(() => {});
      showToast("심볼 인덱싱 꺼짐 — RAM 인덱스 해제됨", "info", 1800);
    } else {
      showToast(
        "심볼 인덱싱 켜짐 — Ctrl+P를 열면 해당 프로젝트만 백그라운드 시동합니다",
        "success",
        2600
      );
    }
  }, [persistImmediate, showToast]);

  const handleUpdatePerformance = useCallback(
    (patch: Partial<AppSettings>) => {
      const merged: AppSettings = { ...draftRef.current, ...patch };
      const norm = normalizePerformanceSettings(merged);
      persistImmediate({ ...merged, ...norm });
    },
    [persistImmediate]
  );

  const handleSelectBgOverlayPosition = useCallback(
    (position: BgOverlayPosition) => {
      persistImmediate({ ...draftRef.current, bg_overlay_position: position });
    },
    [persistImmediate]
  );

  const handleChangeBgOverlayDuration = useCallback(
    (secs: number) => {
      const clamped = normalizeBgOverlayDurationSecs(secs);
      persistImmediate({
        ...draftRef.current,
        bg_overlay_duration_secs: clamped,
      });
    },
    [persistImmediate]
  );

  const handlePreviewBgOverlay = useCallback(() => {
    const cur = useAppStore.getState().settings;
    const pos = normalizeBgOverlayPosition(cur.bg_overlay_position);
    const dur = normalizeBgOverlayDurationSecs(cur.bg_overlay_duration_secs);
    const { computed, worktreeMeta } = useAppStore.getState();
    const payload = buildPreviewBgOverlayPayload(
      computed.allSessions,
      pos,
      cur.theme,
      worktreeMeta,
      dur
    );
    void showBgOverlay(payload, true).catch(() => {});
  }, []);

  const handleSymbolCacheCleared = useCallback(
    () => showToast("심볼 RAM 및 디스크 캐시를 비웠습니다", "success", 1800),
    [showToast]
  );

  if (!open) return null;

  const handleSave = async () => {
    const latestState = useAppStore.getState().settings;
    const latestTeam = normalizeTeamSettings(latestState.team);
    const draftTeam = normalizeTeamSettings(draft.team);
    const nextAppMode =
      draft.app_mode === "review_only" ? "review_only" : "full";
    const enteringReviewOnly =
      (latestState.app_mode ?? "full") !== "review_only" &&
      nextAppMode === "review_only";
    // Preserve detailed review settings managed in Zen -> Reviews while saving Settings infra fields
    const mergedTeam = {
      ...latestTeam,
      enabled: enteringReviewOnly ? true : draftTeam.enabled,
      github_host_override: draftTeam.github_host_override,
      github_id_override: draftTeam.github_id_override,
      auto_review_paused: draftTeam.auto_review_paused,
      track_outgoing_prs: draftTeam.track_outgoing_prs,
      poll_interval_secs: draftTeam.poll_interval_secs,
    };
    const validationErr = validateTeamSettings(mergedTeam);
    if (validationErr) {
      setActiveTab("team");
      showToast(validationErr, "error");
      return;
    }

    const trimmedWtRoot = (draft.worktree_root_dir ?? "").trim();
    if (trimmedWtRoot) {
      const rootCheck = await validateWorktreeRoot(trimmedWtRoot).catch(
        () => null
      );
      if (rootCheck && !rootCheck.ok) {
        setActiveTab("general");
        showToast(
          rootCheck.error ?? "유효하지 않은 Worktree 저장 경로입니다.",
          "error",
          5000
        );
        return;
      }
    }

    const latestSkipped = latestState.skipped_update_version ?? null;
    const cleanedPresets = (draft.prompt_presets ?? [])
      .map((p) => ({
        id: p.id || `preset-${Date.now().toString(36)}`,
        label: p.label.trim(),
        prompt: p.prompt.trim(),
      }))
      .filter((p) => p.label.length > 0 && p.prompt.length > 0);
    const toSave: AppSettings = {
      ...draft,
      app_mode: nextAppMode,
      bg_overlay_duration_secs: normalizeBgOverlayDurationSecs(
        draft.bg_overlay_duration_secs
      ),
      ...normalizePerformanceSettings(draft),
      worktree_root_dir: trimmedWtRoot || null,
      worktree_root_apply_to_auto_review:
        draft.worktree_root_apply_to_auto_review ?? true,
      hdd_low_io_mode: draft.hdd_low_io_mode ?? true,
      prompt_presets: cleanedPresets,
      team: mergedTeam,
      skipped_update_version: latestSkipped,
    };
    try {
      const saved = await saveSettings(toSave);
      if (enteringReviewOnly) {
        void hideBgOverlay(true).catch(() => {});
        const prevBounds = await windowApplyReviewOnlyMode(
          true,
          readSavedReviewOnlyBounds()
        ).catch(() => null);
        if (prevBounds) {
          writeSavedFullWindowBounds(prevBounds);
        }
        useReviewOnlyUiStore.getState().setPartialWindowApplied(true);
      }
      useAppStore.getState().setSettings(saved);
      if (!mergedTeam.enabled) {
        useUiStore.getState().setZenReviewSettingsOpen(false);
      }
      if (enteringReviewOnly) {
        showToast("리뷰 전용 모드로 전환되었습니다", "success", 2000);
      } else {
        showToast("설정이 저장되었습니다", "success");
      }
      setOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`설정 저장 실패: ${msg}`, "error");
    }
  };

  const teamDotColor =
    teamState === "active"
      ? "var(--ready-fg)"
      : teamState === "paused"
      ? "var(--warn-fg)"
      : teamState === "error"
      ? "var(--action-fg)"
      : "var(--text-faint)";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "var(--modal-overlay)" }}
    >
      <div
        className="jjdr-modal w-[94vw] max-w-[940px] h-[min(84vh,760px)] rounded-[22px] overflow-hidden flex flex-col"
      >
        {/* Header */}
        <div
          className="px-5 py-3.5 flex items-center justify-between shrink-0"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-2.5">
            <Settings className="w-4 h-4" style={{ color: "var(--accent)" }} />
            <h3
              className="text-sm font-bold"
              style={{ color: "var(--text-primary)" }}
            >
              Mission Control Settings
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="p-1.5 rounded-full hover:bg-black/10 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 2-Column Body: Left Sidebar Tabs + Wide Right Content */}
        <div className="flex-1 min-h-0 flex">
          <nav
            className="w-[212px] shrink-0 p-3 space-y-1.5 overflow-y-auto"
            style={{
              background: "var(--sidebar-bg, var(--input-bg))",
              borderRight: "1px solid var(--divider)",
            }}
          >
            {SETTINGS_TABS.map(({ id, label, desc, Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className="w-full text-left rounded-2xl px-3 py-2.5 cursor-pointer flex items-start gap-2.5 transition-colors"
                  style={{
                    background: active ? "var(--accent-soft)" : "transparent",
                    border: `1px solid ${
                      active ? "var(--accent)" : "transparent"
                    }`,
                  }}
                >
                  <Icon
                    className="w-4 h-4 mt-0.5 shrink-0"
                    style={{
                      color: active ? "var(--accent)" : "var(--text-muted)",
                    }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className="text-xs font-bold truncate"
                        style={{
                          color: active
                            ? "var(--text-primary)"
                            : "var(--text-secondary)",
                        }}
                      >
                        {label}
                      </span>
                      {id === "team" && (
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ background: teamDotColor }}
                          title={`GitHub Auto-Review: ${teamState}`}
                        />
                      )}
                    </div>
                    <div
                      className="text-[10px] mt-0.5 truncate"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {desc}
                    </div>
                  </div>
                </button>
              );
            })}
          </nav>

          <div
            ref={bodyScrollRef}
            className="flex-1 min-w-0 p-5 text-xs overflow-y-auto"
          >
            {activeTab === "appearance" && (
              <AppearanceSettingsTab
                draft={draft}
                radarNavWidthPx={localRadarWidth}
                onSelectTheme={handleSelectTheme}
                onSelectRootMode={handleSelectRootMode}
                onChangeRadarNavWidth={handleChangeRadarWidthSmooth}
              />
            )}
            {activeTab === "general" && (
              <GeneralSettingsTab
                draft={draft}
                onChangeDraft={setDraft}
                onToggleBgOverlay={handleToggleBgOverlay}
                onSelectBgOverlayPosition={handleSelectBgOverlayPosition}
                onChangeBgOverlayDuration={handleChangeBgOverlayDuration}
                onPreviewBgOverlay={handlePreviewBgOverlay}
                onToggleSymbolIndex={handleToggleSymbolIndex}
                onUpdatePerformance={handleUpdatePerformance}
                onSymbolCacheCleared={handleSymbolCacheCleared}
              />
            )}
            {activeTab === "team" && (
              <TeamOrchestrationSettingsTab
                draft={draft}
                onChangeDraft={setDraft}
              />
            )}
            {activeTab === "integrations" && <IntegrationsSettingsTab />}
          </div>
        </div>

        {/* Footer */}
        <div
          className="px-5 py-3.5 flex justify-end gap-2 shrink-0"
          style={{
            background: "var(--modal-footer)",
            borderTop: "1px solid var(--divider)",
          }}
        >
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="px-4 py-1.5 rounded-full text-xs font-medium cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            Close
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            className="jjdr-primary-btn px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
          >
            Save Settings
          </button>
        </div>
      </div>
    </div>
  );
});
