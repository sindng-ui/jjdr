import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  FileText,
  PlugZap,
  RotateCcw,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import type {
  AppSettings,
  TeamOrchestrationSettings,
  ThemeId,
} from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { useReviewOnlyUiStore } from "../../store/reviewOnlyUiStore";
import { saveSettings } from "../../services/tauriBridge";
import {
  DEFAULT_REVIEW_COMMENT_FIX_PROMPT,
  normalizeTeamSettings,
  validateTeamSettings,
} from "../../utils/teamSettings";
import { ZenReviewPromptsPanel } from "../zen/settings/ZenReviewPromptsPanel";
import { ZenReviewFiltersPanel } from "../zen/settings/ZenReviewFiltersPanel";
import { ReviewOnlyConnectionTab } from "./ReviewOnlyConnectionTab";
import { ReviewOnlyModelsTab } from "./ReviewOnlyModelsTab";
import { ReviewOnlyModeTab } from "./ReviewOnlyModeTab";

type ReviewOnlySettingsTabId =
  | "connection"
  | "models"
  | "prompts"
  | "filters"
  | "mode";

const TABS: Array<{
  id: ReviewOnlySettingsTabId;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "connection", label: "연결·레포", Icon: PlugZap },
  { id: "models", label: "AI 모델", Icon: Sparkles },
  { id: "prompts", label: "프롬프트", Icon: FileText },
  { id: "filters", label: "필터", Icon: ShieldAlert },
  { id: "mode", label: "모드·외관", Icon: SlidersHorizontal },
];

/**
 * In-place 5-tab settings workspace sized comfortably for 380~700px partial window.
 */
export const ReviewOnlySettingsView = React.memo(
  function ReviewOnlySettingsView() {
    const savedSettings = useAppStore((s) => s.settings);
    const projects = useAppStore((s) => s.projects);
    const showToast = useUiStore((s) => s.showToast);
    const setSettingsOpen = useReviewOnlyUiStore(
      (s) => s.setReviewOnlySettingsOpen
    );

    const normalizedSaved = useMemo(
      () => normalizeTeamSettings(savedSettings.team),
      [savedSettings.team]
    );

    const [activeTab, setActiveTab] =
      useState<ReviewOnlySettingsTabId>("connection");
    const [draftTeam, setDraftTeam] = useState<TeamOrchestrationSettings>(
      () => normalizedSaved
    );
    const [saving, setSaving] = useState(false);
    const [resetNonce, setResetNonce] = useState(0);

    const savedJson = useMemo(
      () => JSON.stringify(normalizedSaved),
      [normalizedSaved]
    );
    const draftJson = useMemo(() => JSON.stringify(draftTeam), [draftTeam]);
    const isDirty = savedJson !== draftJson;

    useEffect(() => {
      setDraftTeam((prev) =>
        JSON.stringify(prev) === savedJson ? normalizedSaved : prev
      );
    }, [normalizedSaved, savedJson]);

    const patchTeam = useCallback(
      (patch: Partial<TeamOrchestrationSettings>) => {
        setDraftTeam((prev) => ({ ...prev, ...patch }));
      },
      []
    );

    const handleReset = useCallback(() => {
      setDraftTeam(normalizedSaved);
      setResetNonce((n) => n + 1);
      showToast("변경 사항을 되돌렸습니다", "info", 1400);
    }, [normalizedSaved, showToast]);

    const handleSave = useCallback(async () => {
      if (saving) return;
      const normDraft = normalizeTeamSettings({ ...draftTeam, enabled: true });
      const err = validateTeamSettings(normDraft);
      if (err) {
        showToast(err, "error");
        return;
      }
      setSaving(true);
      try {
        const latest = useAppStore.getState().settings;
        const nextSettings: AppSettings = {
          ...latest,
          app_mode: "review_only",
          team: normDraft,
        };
        const saved = await saveSettings(nextSettings);
        useAppStore.getState().setSettings(saved);
        setDraftTeam(normalizeTeamSettings(saved.team));
        showToast("자동 리뷰 설정이 저장되었습니다", "success", 1800);
      } catch (e) {
        showToast(`설정 저장 실패: ${String(e)}`, "error");
      } finally {
        setSaving(false);
      }
    }, [draftTeam, saving, showToast]);

    const handleSelectTheme = useCallback((theme: ThemeId) => {
      const latest = useAppStore.getState().settings;
      const next = { ...latest, theme };
      useAppStore.getState().setSettings(next);
      void saveSettings(next).catch(() => {});
    }, []);

    const handlePatchRootSettings = useCallback(
      (patch: Partial<AppSettings>) => {
        const latest = useAppStore.getState().settings;
        const next = { ...latest, ...patch };
        useAppStore.getState().setSettings(next);
        void saveSettings(next).catch(() => {});
      },
      []
    );

    return (
      <div className="flex-1 min-h-0 flex flex-col gap-2.5 p-3 overflow-hidden">
        {/* Top Action Bar */}
        <div className="flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setSettingsOpen(false)}
              title="리뷰 화면으로 돌아가기 (Esc)"
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer shrink-0"
              style={{ color: "var(--text-primary)" }}
            >
              <ArrowLeft className="w-3 h-3" />
              <span>돌아가기</span>
            </button>
            {isDirty && (
              <span
                className="text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0"
                style={{
                  background: "var(--warn-soft)",
                  color: "var(--warn-fg)",
                }}
              >
                미저장
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isDirty && (
              <button
                type="button"
                disabled={saving}
                onClick={handleReset}
                className="jjdr-pill p-1.5 rounded-full cursor-pointer disabled:opacity-40"
                title="변경 되돌리기"
                style={{ color: "var(--text-secondary)" }}
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              disabled={!isDirty || saving}
              onClick={() => void handleSave()}
              className="jjdr-primary-btn inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer disabled:opacity-45"
            >
              <Save className="w-3 h-3" />
              <span>{saving ? "저장 중..." : "저장"}</span>
            </button>
          </div>
        </div>

        {/* 5 Compact Sub-Tabs */}
        <div
          className="flex items-center gap-1 overflow-x-auto shrink-0 pb-0.5"
        >
          {TABS.map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer shrink-0 transition-colors"
                style={
                  active
                    ? {
                        background: "var(--pill-active-bg)",
                        color: "var(--pill-active-fg)",
                      }
                    : {
                        background: "var(--card-idle-bg)",
                        border: "1px solid var(--divider)",
                        color: "var(--text-muted)",
                      }
                }
              >
                <Icon className="w-3 h-3" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {/* Scrollable Tab Body */}
        <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 pb-2">
          {activeTab === "connection" && (
            <ReviewOnlyConnectionTab
              team={draftTeam}
              projects={projects}
              onPatchTeam={patchTeam}
            />
          )}
          {activeTab === "models" && (
            <ReviewOnlyModelsTab team={draftTeam} onPatchTeam={patchTeam} />
          )}
          {activeTab === "prompts" && (
            <ZenReviewPromptsPanel
              reviewPromptTemplate={draftTeam.review_prompt_template}
              rereviewPromptTemplate={draftTeam.rereview_prompt_template}
              commentFixPromptTemplate={
                draftTeam.comment_fix_prompt_template ??
                DEFAULT_REVIEW_COMMENT_FIX_PROMPT
              }
              onPatchTeam={patchTeam}
            />
          )}
          {activeTab === "filters" && (
            <ZenReviewFiltersPanel
              rejectExcludedLabels={draftTeam.reject_excluded_labels}
              rejectExcludedBranches={draftTeam.reject_excluded_branches}
              rejectAllowedAuthors={draftTeam.reject_allowed_authors}
              rejectBlockedAuthors={draftTeam.reject_blocked_authors}
              rejectDisabledProjectIds={draftTeam.reject_disabled_project_ids}
              rejectMaxQueueSize={draftTeam.reject_max_queue_size}
              autoSparseSkipLargeDirs={draftTeam.auto_sparse_skip_large_dirs}
              worktreeSparseExcludePaths={draftTeam.worktree_sparse_exclude_paths}
              projects={projects}
              resetNonce={resetNonce}
              onPatchTeam={patchTeam}
            />
          )}
          {activeTab === "mode" && (
            <ReviewOnlyModeTab
              settings={savedSettings}
              onSelectTheme={handleSelectTheme}
              onPatchRootSettings={handlePatchRootSettings}
            />
          )}
        </div>
      </div>
    );
  }
);
