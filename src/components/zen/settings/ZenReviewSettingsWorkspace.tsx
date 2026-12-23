import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowLeft,
  FileText,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { useAppStore } from "../../../store/useAppStore";
import { useUiStore } from "../../../store/useUiStore";
import { saveSettings } from "../../../services/tauriBridge";
import {
  analyzeModelTierWarnings,
  DEFAULT_REVIEW_COMMENT_FIX_PROMPT,
  normalizeTeamSettings,
} from "../../../utils/teamSettings";
import type {
  AppSettings,
  TeamOrchestrationSettings,
} from "../../../types/domain";
import { ZenReviewModelsPanel } from "./ZenReviewModelsPanel";
import { ZenReviewPromptsPanel } from "./ZenReviewPromptsPanel";
import { ZenReviewFiltersPanel } from "./ZenReviewFiltersPanel";
import { ZenReviewDiagnosticsPanel } from "./ZenReviewDiagnosticsPanel";

type ReviewSettingsSubTab = "models" | "prompts" | "filters" | "diagnostics";

const SUB_TABS: Array<{
  id: ReviewSettingsSubTab;
  label: string;
  Icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
}> = [
  { id: "models", label: "Models & Workers", Icon: Sparkles },
  { id: "prompts", label: "Prompts", Icon: FileText },
  { id: "filters", label: "Filters", Icon: ShieldAlert },
  { id: "diagnostics", label: "Diagnostics", Icon: Activity },
];

function extractDetailFields(team: TeamOrchestrationSettings) {
  return {
    model_tier_high: team.model_tier_high,
    model_tier_medium: team.model_tier_medium,
    model_tier_low: team.model_tier_low,
    global_max_auto_review_workers: team.global_max_auto_review_workers,
    per_project_max_workers: team.per_project_max_workers,
    ack_teardown_mode: team.ack_teardown_mode,
    review_prompt_template: team.review_prompt_template,
    rereview_prompt_template: team.rereview_prompt_template,
    comment_fix_prompt_template: team.comment_fix_prompt_template,
    reject_excluded_labels: team.reject_excluded_labels,
    reject_excluded_branches: team.reject_excluded_branches,
    reject_disabled_project_ids: team.reject_disabled_project_ids,
    reject_allowed_authors: team.reject_allowed_authors,
    reject_blocked_authors: team.reject_blocked_authors,
    reject_max_queue_size: team.reject_max_queue_size,
    auto_sparse_skip_large_dirs: team.auto_sparse_skip_large_dirs,
    worktree_sparse_exclude_paths: team.worktree_sparse_exclude_paths,
  };
}

export const ZenReviewSettingsWorkspace = React.memo(
  function ZenReviewSettingsWorkspace() {
    const currentTeam = useAppStore((s) => s.settings.team);
    const projects = useAppStore((s) => s.projects);
    const setZenReviewSettingsOpen = useUiStore(
      (s) => s.setZenReviewSettingsOpen
    );
    const showToast = useUiStore((s) => s.showToast);

    const normalizedSaved = useMemo(
      () => normalizeTeamSettings(currentTeam),
      [currentTeam]
    );

    const [activeTab, setActiveTab] = useState<ReviewSettingsSubTab>("models");
    const [draft, setDraft] = useState<TeamOrchestrationSettings>(
      () => normalizedSaved
    );
    const [saving, setSaving] = useState(false);
    const [resetNonce, setResetNonce] = useState(0);

    // Sync initial draft when saved settings change externally (e.g., SettingsModal saved)
    // while keeping local edits if already dirty
    const savedDetailJson = useMemo(
      () => JSON.stringify(extractDetailFields(normalizedSaved)),
      [normalizedSaved]
    );
    const draftDetailJson = useMemo(
      () => JSON.stringify(extractDetailFields(draft)),
      [draft]
    );
    const isDirty = savedDetailJson !== draftDetailJson;

    useEffect(() => {
      setDraft((prev) => {
        const prevJson = JSON.stringify(extractDetailFields(prev));
        if (prevJson === savedDetailJson) {
          return normalizedSaved;
        }
        return prev;
      });
    }, [normalizedSaved, savedDetailJson]);

    const patchTeam = useCallback(
      (patch: Partial<TeamOrchestrationSettings>) => {
        setDraft((prev) => ({ ...prev, ...patch }));
      },
      []
    );

    const handleReset = useCallback(() => {
      setDraft(normalizedSaved);
      setResetNonce((n) => n + 1);
      showToast("변경 사항을 되돌렸습니다", "info", 1500);
    }, [normalizedSaved, showToast]);

    const handleSave = useCallback(async () => {
      if (saving) return;
      setSaving(true);
      try {
        // Safely merge ONLY review-detail fields onto the latest persisted AppSettings
        // so SettingsModal infra fields (`enabled`, `enabled_since_ms`, `host`, `id`, `paused`) are never clobbered
        const latestSettings = useAppStore.getState().settings;
        const latestTeam = normalizeTeamSettings(latestSettings.team);
        const normalizedDraft = normalizeTeamSettings(draft);
        const mergedTeam: TeamOrchestrationSettings = {
          ...latestTeam,
          ...extractDetailFields(normalizedDraft),
        };
        const toSave: AppSettings = {
          ...latestSettings,
          team: mergedTeam,
        };
        const saved = await saveSettings(toSave);
        useAppStore.getState().setSettings(saved);
        setDraft(normalizeTeamSettings(saved.team));
        showToast("자동 리뷰 세부 설정이 저장되었습니다", "success", 2000);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`설정 저장 실패: ${msg}`, "error");
      } finally {
        setSaving(false);
      }
    }, [draft, saving, showToast]);

    const hasModelWarn = useMemo(
      () =>
        analyzeModelTierWarnings(draft).some((w) => w.severity === "warn"),
      [draft]
    );

    return (
      <div className="flex-1 min-h-0 flex flex-col gap-3 pt-3">
        {/* Full-Width Top Bar: Back | Sub-Tabs | Reset & Save */}
        <div
          className="rounded-2xl px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap shrink-0"
          style={{
            background: "var(--card-bg)",
            border: "1px solid var(--card-border)",
          }}
        >
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={() => setZenReviewSettingsOpen(false)}
              title="Reviews 보드로 돌아가기 (Esc)"
              className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold cursor-pointer"
              style={{ color: "var(--text-primary)" }}
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Reviews</span>
            </button>

            <div className="flex items-center gap-2">
              <span
                className="text-sm font-extrabold tracking-tight"
                style={{ color: "var(--text-primary)" }}
              >
                Auto-Review Settings
              </span>
              {isDirty && (
                <span
                  className="text-[11px] font-bold px-2 py-0.5 rounded-full"
                  style={{
                    background: "var(--warn-soft)",
                    border: "1px solid var(--warn-border)",
                    color: "var(--warn-fg)",
                  }}
                >
                  미저장 변경
                </span>
              )}
            </div>
          </div>

          {/* Center Sub-Tabs */}
          <div className="jjdr-pill inline-flex items-center rounded-full p-0.5 text-xs flex-wrap">
            {SUB_TABS.map(({ id, label, Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full cursor-pointer transition-colors ${
                    active ? "jjdr-pill-active font-bold" : "font-medium"
                  }`}
                  style={active ? undefined : { color: "var(--text-muted)" }}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                  {id === "models" && hasModelWarn && (
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ background: "var(--warn-fg)" }}
                      title="Fallback 모델 설정 경고가 있습니다"
                    />
                  )}
                </button>
              );
            })}
          </div>

          {/* Right Save Controls */}
          <div className="flex items-center gap-2 shrink-0">
            {isDirty && (
              <button
                type="button"
                disabled={saving}
                onClick={handleReset}
                className="jjdr-pill inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-40"
                style={{ color: "var(--text-secondary)" }}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            )}
            <button
              type="button"
              disabled={!isDirty || saving}
              onClick={() => void handleSave()}
              className="jjdr-primary-btn inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-bold cursor-pointer disabled:opacity-45"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? "Saving..." : "Save Changes"}</span>
            </button>
          </div>
        </div>

        {/* Full-Width Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 pb-2">
          {activeTab === "models" && (
            <ZenReviewModelsPanel
              tierHigh={draft.model_tier_high}
              tierMedium={draft.model_tier_medium}
              tierLow={draft.model_tier_low}
              globalMaxAutoReviewWorkers={draft.global_max_auto_review_workers}
              perProjectMaxWorkers={draft.per_project_max_workers}
              ackTeardownMode={draft.ack_teardown_mode}
              onPatchTeam={patchTeam}
            />
          )}
          {activeTab === "prompts" && (
            <ZenReviewPromptsPanel
              reviewPromptTemplate={draft.review_prompt_template}
              rereviewPromptTemplate={draft.rereview_prompt_template}
              commentFixPromptTemplate={
                draft.comment_fix_prompt_template ??
                DEFAULT_REVIEW_COMMENT_FIX_PROMPT
              }
              onPatchTeam={patchTeam}
            />
          )}
          {activeTab === "filters" && (
            <ZenReviewFiltersPanel
              rejectExcludedLabels={draft.reject_excluded_labels}
              rejectExcludedBranches={draft.reject_excluded_branches}
              rejectAllowedAuthors={draft.reject_allowed_authors}
              rejectBlockedAuthors={draft.reject_blocked_authors}
              rejectDisabledProjectIds={draft.reject_disabled_project_ids}
              rejectMaxQueueSize={draft.reject_max_queue_size}
              autoSparseSkipLargeDirs={draft.auto_sparse_skip_large_dirs}
              worktreeSparseExcludePaths={draft.worktree_sparse_exclude_paths}
              projects={projects}
              resetNonce={resetNonce}
              onPatchTeam={patchTeam}
            />
          )}
          {activeTab === "diagnostics" && <ZenReviewDiagnosticsPanel />}
        </div>
      </div>
    );
  }
);
