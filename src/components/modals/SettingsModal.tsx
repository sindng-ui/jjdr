import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Settings, X } from "lucide-react";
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
import { SettingsSidebar } from "./settings/SettingsSidebar";
import { AppearanceSettingsTab } from "./settings/AppearanceSettingsTab";
import { GeneralSettingsTab } from "./settings/GeneralSettingsTab";
import { AiAutomationSettingsTab } from "./settings/AiAutomationSettingsTab";
import { CliBridgesSettingsTab } from "./settings/CliBridgesSettingsTab";
import { TeamOrchestrationSettingsTab } from "./settings/TeamOrchestrationSettingsTab";
import { WorktreeStorageSettingsTab } from "./settings/WorktreeStorageSettingsTab";
import { PerformanceIndexSettingsTab } from "./settings/PerformanceIndexSettingsTab";
import { SystemUpdatesSettingsTab } from "./settings/SystemUpdatesSettingsTab";
import {
  computeUnsavedSettingsTabs,
  getSettingsTabMeta,
  normalizeSettingsTabId,
} from "./settings/settingsCatalog";
import type {
  AppSettings,
  BgOverlayPosition,
  RootCardMode,
  ThemeId,
} from "../../types/domain";
import type { SettingsTabId } from "../../store/uiStoreTypes";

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
  const savedSettings = useAppStore((s) => s.settings);

  const [activeTab, setActiveTab] = useState<SettingsTabId>(() =>
    normalizeSettingsTabId(requestedTab)
  );
  const [localScrollTarget, setLocalScrollTarget] = useState<string | null>(
    null
  );
  const [draft, setDraft] = useState<AppSettings>(() =>
    useAppStore.getState().settings
  );
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [localRadarWidth, setLocalRadarWidth] = useState<number>(radarNavWidthPx);
  const radarWidthTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightedElRef = useRef<HTMLElement | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);

  const clearHighlight = useCallback(() => {
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    if (highlightedElRef.current) {
      delete highlightedElRef.current.dataset.jjdrSettingsHighlight;
      highlightedElRef.current = null;
    }
  }, []);

  useEffect(() => {
    setLocalRadarWidth(radarNavWidthPx);
  }, [radarNavWidthPx]);

  useEffect(() => {
    return () => {
      if (radarWidthTimerRef.current !== null) {
        clearTimeout(radarWidthTimerRef.current);
      }
      clearHighlight();
    };
  }, [clearHighlight]);

  useEffect(() => {
    if (open) {
      setActiveTab(normalizeSettingsTabId(requestedTab));
    }
  }, [open, requestedTab]);

  useEffect(() => {
    if (open && scrollTarget) {
      setActiveTab(normalizeSettingsTabId(requestedTab));
    }
  }, [open, requestedTab, scrollTarget]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const latest = useAppStore.getState().settings;
      const nextDraft: AppSettings = {
        ...latest,
        team: normalizeTeamSettings(latest.team),
      };
      draftRef.current = nextDraft;
      setDraft(nextDraft);
      setLocalScrollTarget(null);
      clearHighlight();
    }
    wasOpenRef.current = open;
  }, [open, clearHighlight]);

  const normalizedRequestedTab = normalizeSettingsTabId(requestedTab);
  const activeAnchorTarget =
    localScrollTarget ??
    (scrollTarget && activeTab === normalizedRequestedTab
      ? scrollTarget
      : null);

  useEffect(() => {
    if (!open || !activeAnchorTarget) return;
    const isFromStore =
      localScrollTarget === null && scrollTarget === activeAnchorTarget;
    const timer = setTimeout(() => {
      const container = bodyScrollRef.current;
      const rawEl = document.getElementById(activeAnchorTarget);
      const el = rawEl && container?.contains(rawEl) ? rawEl : null;
      if (el) {
        clearHighlight();
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        el.dataset.jjdrSettingsHighlight = "true";
        highlightedElRef.current = el;
        highlightTimerRef.current = setTimeout(() => {
          highlightTimerRef.current = null;
          if (highlightedElRef.current === el) {
            delete el.dataset.jjdrSettingsHighlight;
            highlightedElRef.current = null;
          }
        }, 1400);
      }
      if (isFromStore) {
        clearScrollTarget();
      } else {
        setLocalScrollTarget(null);
      }
    }, 60);
    return () => clearTimeout(timer);
  }, [
    open,
    activeTab,
    activeAnchorTarget,
    localScrollTarget,
    scrollTarget,
    clearScrollTarget,
    clearHighlight,
  ]);

  const unsavedTabsKey = useMemo(() => {
    const set = computeUnsavedSettingsTabs(savedSettings, draft);
    return set.size === 0 ? "" : Array.from(set).sort().join(",");
  }, [savedSettings, draft]);

  const unsavedTabs = useMemo<ReadonlySet<SettingsTabId>>(
    () =>
      new Set(
        unsavedTabsKey ? (unsavedTabsKey.split(",") as SettingsTabId[]) : []
      ),
    [unsavedTabsKey]
  );

  const handleSelectTab = useCallback(
    (tab: SettingsTabId) => {
      setLocalScrollTarget(null);
      if (useUiStore.getState().settingsScrollTarget !== null) {
        clearScrollTarget();
      }
      clearHighlight();
      setActiveTab(tab);
      if (bodyScrollRef.current) {
        bodyScrollRef.current.scrollTop = 0;
      }
    },
    [clearHighlight, clearScrollTarget]
  );

  const handleJumpToSearchItem = useCallback(
    (tab: SettingsTabId, anchorId: string) => {
      if (useUiStore.getState().settingsScrollTarget !== null) {
        clearScrollTarget();
      }
      setActiveTab(tab);
      setLocalScrollTarget(anchorId);
    },
    [clearScrollTarget]
  );

  const persistImmediatePatch = useCallback((patch: Partial<AppSettings>) => {
    const nextDraft: AppSettings = { ...draftRef.current, ...patch };
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    const persistedNext: AppSettings = {
      ...useAppStore.getState().settings,
      ...patch,
    };
    useAppStore.getState().setSettings(persistedNext);
    void saveSettings(persistedNext).catch(() => {});
  }, []);

  const handleSelectTheme = useCallback(
    (themeId: ThemeId) => {
      persistImmediatePatch({ theme: themeId });
    },
    [persistImmediatePatch]
  );

  const handleSelectRootMode = useCallback(
    (mode: RootCardMode) => {
      persistImmediatePatch({ root_card_mode: mode });
    },
    [persistImmediatePatch]
  );

  const handleToggleMergeOverlap = useCallback((checked: boolean) => {
    setDraft((prev) => ({ ...prev, show_merge_overlap: checked }));
  }, []);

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
    const nextEnabled = !(draftRef.current.bg_overlay_enabled ?? false);
    persistImmediatePatch({ bg_overlay_enabled: nextEnabled });
    if (!nextEnabled) {
      void hideBgOverlay(true).catch(() => {});
    }
  }, [persistImmediatePatch]);

  const handleToggleSymbolIndex = useCallback(() => {
    const nextEnabled = !(draftRef.current.symbol_index_enabled ?? false);
    persistImmediatePatch({ symbol_index_enabled: nextEnabled });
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
  }, [persistImmediatePatch, showToast]);

  const handleUpdatePerformance = useCallback(
    (patch: Partial<AppSettings>) => {
      const base: AppSettings = {
        ...useAppStore.getState().settings,
        ...patch,
      };
      const norm = normalizePerformanceSettings(base);
      persistImmediatePatch(norm);
    },
    [persistImmediatePatch]
  );

  const handleSelectBgOverlayPosition = useCallback(
    (position: BgOverlayPosition) => {
      persistImmediatePatch({ bg_overlay_position: position });
    },
    [persistImmediatePatch]
  );

  const handleChangeBgOverlayDuration = useCallback(
    (secs: number) => {
      const clamped = normalizeBgOverlayDurationSecs(secs);
      persistImmediatePatch({ bg_overlay_duration_secs: clamped });
    },
    [persistImmediatePatch]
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
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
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
        handleSelectTab("team");
        showToast(validationErr, "error");
        return;
      }

      const trimmedWtRoot = (draft.worktree_root_dir ?? "").trim();
      if (trimmedWtRoot) {
        const rootCheck = await validateWorktreeRoot(trimmedWtRoot).catch(
          () => null
        );
        if (rootCheck && !rootCheck.ok) {
          handleSelectTab("storage");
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
        ...latestState,
        show_merge_overlap: draft.show_merge_overlap,
        app_mode: nextAppMode,
        stuck_minutes: draft.stuck_minutes,
        notify_on_blocked: draft.notify_on_blocked,
        bg_overlay_duration_secs: normalizeBgOverlayDurationSecs(
          draft.bg_overlay_duration_secs
        ),
        codex_yolo_mode: draft.codex_yolo_mode,
        ...normalizePerformanceSettings(latestState),
        worktree_root_dir: trimmedWtRoot || null,
        worktree_root_apply_to_auto_review:
          draft.worktree_root_apply_to_auto_review ?? true,
        hdd_low_io_mode: draft.hdd_low_io_mode ?? true,
        prompt_presets: cleanedPresets,
        team: mergedTeam,
        update_channel: latestState.update_channel,
        skipped_update_version: latestSkipped,
      };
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
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const activeTabMeta = getSettingsTabMeta(activeTab);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "var(--modal-overlay)" }}
    >
      <div className="jjdr-modal w-[94vw] max-w-[960px] h-[min(84vh,760px)] rounded-[22px] overflow-hidden flex flex-col">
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

        {/* 2-Column Body: Grouped Searchable Sidebar + Focused Right Content */}
        <div className="flex-1 min-h-0 flex">
          <SettingsSidebar
            activeTab={activeTab}
            teamState={teamState}
            unsavedTabs={unsavedTabs}
            onSelectTab={handleSelectTab}
            onJumpToSearchItem={handleJumpToSearchItem}
          />

          <div
            ref={bodyScrollRef}
            className="flex-1 min-w-0 p-5 text-xs overflow-y-auto"
          >
            {/* Focused Tab Header Banner */}
            <div
              className="pb-3.5 mb-4"
              style={{ borderBottom: "1px solid var(--divider)" }}
            >
              <div
                className="text-sm font-bold"
                style={{ color: "var(--text-primary)" }}
              >
                {activeTabMeta.headerTitle}
              </div>
              <div
                className="text-[11px] mt-0.5"
                style={{ color: "var(--text-muted)" }}
              >
                {activeTabMeta.headerSubtitle}
              </div>
            </div>

            {activeTab === "appearance" && (
              <AppearanceSettingsTab
                draft={draft}
                radarNavWidthPx={localRadarWidth}
                onSelectTheme={handleSelectTheme}
                onSelectRootMode={handleSelectRootMode}
                onChangeRadarNavWidth={handleChangeRadarWidthSmooth}
                onToggleMergeOverlap={handleToggleMergeOverlap}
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
              />
            )}
            {activeTab === "ai" && (
              <AiAutomationSettingsTab draft={draft} onChangeDraft={setDraft} />
            )}
            {activeTab === "bridges" && <CliBridgesSettingsTab />}
            {activeTab === "team" && (
              <TeamOrchestrationSettingsTab
                draft={draft}
                onChangeDraft={setDraft}
              />
            )}
            {activeTab === "storage" && (
              <WorktreeStorageSettingsTab
                draft={draft}
                onChangeDraft={setDraft}
              />
            )}
            {activeTab === "performance" && (
              <PerformanceIndexSettingsTab
                draft={draft}
                onUpdatePerformance={handleUpdatePerformance}
                onToggleSymbolIndex={handleToggleSymbolIndex}
                onSymbolCacheCleared={handleSymbolCacheCleared}
              />
            )}
            {activeTab === "system" && <SystemUpdatesSettingsTab />}
          </div>
        </div>

        {/* Footer */}
        <div
          className="px-5 py-3.5 flex items-center justify-between gap-3 shrink-0"
          style={{
            background: "var(--modal-footer)",
            borderTop: "1px solid var(--divider)",
          }}
        >
          <div className="min-w-0">
            {unsavedTabs.size > 0 && (
              <span
                className="inline-flex max-w-full items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full"
                style={{
                  background: "var(--warn-soft)",
                  color: "var(--warn-fg)",
                }}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ background: "var(--warn-fg)" }}
                />
                <span className="truncate">
                  미저장 변경 사항 있음 ({unsavedTabs.size}개 탭 · Save Settings를 눌러 저장)
                </span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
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
              disabled={saving}
              onClick={() => void handleSave()}
              className="jjdr-primary-btn px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {saving ? "Saving..." : "Save Settings"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
