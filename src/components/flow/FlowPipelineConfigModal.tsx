import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Plus,
  RotateCcw,
  Settings2,
  Sparkles,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import {
  flowDiscoverRepoSkills,
  flowSaveProjectConfig,
} from "../../services/tauriFlowBridge";
import type {
  FlowCustomStageSpec,
  FlowSkillChainMode,
  FlowStageId,
  RepoSkillInfo,
} from "../../types/flow";
import {
  FLOW_STAGE_ORDER,
  getFlowStageDescriptor,
  isBuiltinFlowStage,
} from "../../utils/flowRegistry";
import {
  buildInitialPipelineDraft,
  createCustomStageFromRepoSkill,
  generateCustomDocFilename,
  generateCustomStageId,
  insertStageIntoPipeline,
  MAX_CUSTOM_FLOW_STAGES,
  movePipelineStage,
  OPTIONAL_BUILTIN_STAGES,
  toggleOptionalBuiltinStage,
} from "../../utils/flowPipelineConfig";
import {
  DisabledOptionalStageChip,
  FlowPipelineStageRow,
} from "./FlowPipelineStageRow";
import {
  FlowCustomStageEditorCard,
  type CustomStageEditorSubmitPayload,
} from "./FlowCustomStageEditorCard";

const SKILL_DATALIST_ID = "jjdr-flow-repo-skills-list";

/**
 * Unified per-project Flow pipeline & company skill-chain configuration modal.
 * Supports:
 * - Dynamic custom stages (DocGate / ActionGate) inserted anywhere between Plan and Cleanup
 * - Per-stage skill mapping for ALL built-in + custom stages
 * - Automatic repo skill discovery (`.agents/skills`, `.claude/skills`, `.claude/commands`, etc.)
 *   with autocomplete and 1-click "add custom stage from skill"
 * - 2-way skill invocation mode (`prompt` vs `direct_slash`)
 * Zero-Blur, `React.lazy`, `z-[60]` (safely layers above `ProjectModal`).
 */
export const FlowPipelineConfigModal = React.memo(
  function FlowPipelineConfigModal() {
    const target = useFlowStore((s) => s.pipelineConfigTarget);
    const setTarget = useFlowStore((s) => s.setPipelineConfigTarget);
    const showToast = useUiStore((s) => s.showToast);

    const project = useAppStore((s) =>
      target ? s.projects.find((p) => p.id === target.projectId) ?? null : null
    );

    const [pipeline, setPipeline] = useState<FlowStageId[]>([...FLOW_STAGE_ORDER]);
    const [customStages, setCustomStages] = useState<FlowCustomStageSpec[]>([]);
    const [stageSkills, setStageSkills] = useState<Record<string, string>>({});
    const [skillChainMode, setSkillChainMode] =
      useState<FlowSkillChainMode>("prompt");
    const [applyToCurrentWt, setApplyToCurrentWt] = useState(true);

    const [discoveredSkills, setDiscoveredSkills] = useState<RepoSkillInfo[]>([]);
    const [scanningSkills, setScanningSkills] = useState(false);
    const [showSkillsDrawer, setShowSkillsDrawer] = useState(false);

    const [editorOpen, setEditorOpen] = useState(false);
    const [editingSpec, setEditingSpec] = useState<FlowCustomStageSpec | null>(
      null
    );
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const customStagesRef = useRef(customStages);
    customStagesRef.current = customStages;
    const editingSpecRef = useRef(editingSpec);
    editingSpecRef.current = editingSpec;

    useEffect(() => {
      if (!target || !project) return;
      const draft = buildInitialPipelineDraft(project);
      setPipeline(draft.pipeline);
      setCustomStages(draft.customStages);
      setStageSkills(draft.stageSkills);
      setSkillChainMode(draft.skillChainMode);
      setApplyToCurrentWt(Boolean(target.worktreePath));
      setEditorOpen(false);
      setEditingSpec(null);
      setError(null);
      setShowSkillsDrawer(false);

      let cancelled = false;
      setDiscoveredSkills([]);
      setScanningSkills(true);
      void flowDiscoverRepoSkills(project.id)
        .then((list) => {
          if (!cancelled) setDiscoveredSkills(list);
        })
        .catch(() => {
          if (!cancelled) setDiscoveredSkills([]);
        })
        .finally(() => {
          if (!cancelled) setScanningSkills(false);
        });
      return () => {
        cancelled = true;
      };
    }, [target, project?.id]);

    const customMap = useMemo(() => {
      const m = new Map<string, FlowCustomStageSpec>();
      for (const c of customStages) m.set(c.id, c);
      return m;
    }, [customStages]);

    const disabledOptionalBuiltins = useMemo(
      () =>
        OPTIONAL_BUILTIN_STAGES.filter((id) => !pipeline.includes(id)) as Array<
          "self_review" | "code_review"
        >,
      [pipeline]
    );

    const insertAfterOptions = useMemo(
      () =>
        pipeline
          .filter((id) => id !== "cleanup")
          .map((id) => ({
            id,
            label: getFlowStageDescriptor(id, { custom_stages: customStages }).label,
          })),
      [pipeline, customStages]
    );

    const handleChangeSkill = useCallback(
      (stageId: FlowStageId, skill: string) => {
        setStageSkills((prev) => {
          const next = { ...prev };
          if (skill.trim()) next[stageId] = skill;
          else delete next[stageId];
          return next;
        });
        if (!isBuiltinFlowStage(stageId)) {
          setCustomStages((prev) =>
            prev.map((c) =>
              c.id === stageId ? { ...c, skill: skill.trim() || null } : c
            )
          );
        }
      },
      []
    );

    const handleMoveStage = useCallback((index: number, delta: -1 | 1) => {
      setPipeline((prev) => movePipelineStage(prev, index, delta));
    }, []);

    const handleEditCustom = useCallback((spec: FlowCustomStageSpec) => {
      setEditingSpec(spec);
      setEditorOpen(true);
    }, []);

    const handleCloseEditor = useCallback(() => {
      setEditorOpen(false);
      setEditingSpec(null);
    }, []);

    const handleDeleteCustom = useCallback((stageId: string) => {
      setCustomStages((prev) => prev.filter((c) => c.id !== stageId));
      setPipeline((prev) => prev.filter((id) => id !== stageId));
      setStageSkills((prev) => {
        if (!(stageId in prev)) return prev;
        const next = { ...prev };
        delete next[stageId];
        return next;
      });
      if (editingSpecRef.current?.id === stageId) {
        setEditingSpec(null);
        setEditorOpen(false);
      }
    }, []);

    const handleToggleOptionalBuiltin = useCallback(
      (stageId: "self_review" | "code_review") => {
        setPipeline((prev) => toggleOptionalBuiltinStage(prev, stageId));
      },
      []
    );

    const handleSubmitCustomEditor = useCallback(
      (payload: CustomStageEditorSubmitPayload) => {
        if (payload.existingId) {
          const existingId = payload.existingId;
          setCustomStages((prev) => {
            const usedDocs = new Set(
              prev
                .filter((c) => c.id !== existingId && c.doc_file)
                .map((c) => c.doc_file!)
            );
            return prev.map((c) => {
              if (c.id !== existingId) return c;
              const nextDocFile =
                payload.mode === "doc_gate"
                  ? c.doc_file || generateCustomDocFilename(existingId, usedDocs)
                  : null;
              return {
                ...c,
                label: payload.label,
                short_label: payload.shortLabel || null,
                mode: payload.mode,
                doc_file: nextDocFile,
                skill: payload.skill || null,
                prompt_hint: payload.promptHint || null,
                allow_code_edits: payload.allowCodeEdits,
                skip_in_hotfix: payload.skipInHotfix,
              };
            });
          });
          setStageSkills((prev) => {
            const next = { ...prev };
            if (payload.skill) next[existingId] = payload.skill;
            else delete next[existingId];
            return next;
          });
        } else {
          const curCustom = customStagesRef.current;
          if (curCustom.length >= MAX_CUSTOM_FLOW_STAGES) {
            setError(
              `커스텀 단계는 프로젝트당 최대 ${MAX_CUSTOM_FLOW_STAGES}개까지 추가할 수 있습니다.`
            );
            return;
          }
          const existingIds = new Set(curCustom.map((c) => c.id));
          const existingDocs = new Set(
            curCustom.map((c) => c.doc_file).filter((d): d is string => Boolean(d))
          );
          const id = generateCustomStageId(payload.label, existingIds);
          const docFile =
            payload.mode === "doc_gate"
              ? generateCustomDocFilename(id, existingDocs)
              : null;
          const nextSpec: FlowCustomStageSpec = {
            id,
            label: payload.label,
            short_label: payload.shortLabel || null,
            mode: payload.mode,
            doc_file: docFile,
            skill: payload.skill || null,
            prompt_hint: payload.promptHint || null,
            allow_code_edits: payload.allowCodeEdits,
            skip_in_hotfix: payload.skipInHotfix,
          };
          setCustomStages((prev) => [...prev, nextSpec]);
          setPipeline((prev) =>
            insertStageIntoPipeline(prev, id, payload.insertAfterStageId ?? "build")
          );
          if (payload.skill) {
            setStageSkills((prev) => ({ ...prev, [id]: payload.skill }));
          }
        }
        setEditorOpen(false);
        setEditingSpec(null);
        setError(null);
      },
      []
    );

    const handleQuickAddStageFromSkill = useCallback(
      (skill: RepoSkillInfo) => {
        const curCustom = customStagesRef.current;
        if (curCustom.length >= MAX_CUSTOM_FLOW_STAGES) {
          setError(
            `커스텀 단계는 프로젝트당 최대 ${MAX_CUSTOM_FLOW_STAGES}개까지 추가할 수 있습니다.`
          );
          return;
        }
        const existingIds = new Set(curCustom.map((c) => c.id));
        const existingDocs = new Set(
          curCustom.map((c) => c.doc_file).filter((d): d is string => Boolean(d))
        );
        const spec = createCustomStageFromRepoSkill(
          skill,
          existingIds,
          existingDocs
        );
        setCustomStages((prev) => [...prev, spec]);
        setPipeline((prev) => insertStageIntoPipeline(prev, spec.id, "build"));
        setStageSkills((prev) => ({ ...prev, [spec.id]: skill.invoke_token }));
        setError(null);
        showToast(
          `'${spec.label}' 단계를 파이프라인에 추가했습니다.`,
          "info",
          2000
        );
      },
      [showToast]
    );

    const handleResetDefaults = useCallback(() => {
      setPipeline([...FLOW_STAGE_ORDER]);
      setCustomStages([]);
      setStageSkills({});
      setSkillChainMode("prompt");
      setEditorOpen(false);
      setEditingSpec(null);
      setError(null);
    }, []);

    const handleSave = async () => {
      if (!target || !project || saving) return;
      setSaving(true);
      setError(null);
      try {
        const cleanedSkills: Record<string, string> = {};
        for (const [k, v] of Object.entries(stageSkills)) {
          const trimmed = v.trim();
          if (trimmed) cleanedSkills[k] = trimmed;
        }
        const syncedCustomStages = customStages.map((c) => ({
          ...c,
          skill: cleanedSkills[c.id] ?? c.skill ?? null,
        }));
        const res = await flowSaveProjectConfig({
          project_id: project.id,
          flow_pipeline: pipeline,
          flow_custom_stages: syncedCustomStages,
          flow_stage_skills: cleanedSkills,
          flow_skill_chain_mode: skillChainMode,
          apply_to_worktree_path:
            target.worktreePath && applyToCurrentWt ? target.worktreePath : null,
        });
        useAppStore.getState().setProjects(res.projects);
        if (res.updated_flow && target.worktreePath) {
          useFlowStore.getState().upsertFlow(target.worktreePath, res.updated_flow);
        }
        showToast(
          `'${project.name}' Flow 단계·스킬 설정을 저장했습니다.`,
          "success",
          2600
        );
        setTarget(null);
      } catch (err) {
        setError(String(err));
      } finally {
        setSaving(false);
      }
    };

    if (!target || !project) return null;

    return (
      <div
        className="fixed inset-0 z-[60] flex items-center justify-center p-4"
        style={{ background: "var(--modal-overlay)" }}
        onClick={() => !saving && setTarget(null)}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="jjdr-modal w-full max-w-2xl max-h-[86vh] rounded-[22px] overflow-hidden flex flex-col"
        >
          {/* Header */}
          <div
            className="px-5 py-4 flex items-center justify-between gap-2 shrink-0"
            style={{ borderBottom: "1px solid var(--divider)" }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Settings2
                className="w-4 h-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <h3
                className="text-sm font-extrabold truncate"
                style={{ color: "var(--text-primary)" }}
              >
                Flow 단계 & 스킬 체인 설정 — {project.name}
              </h3>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => setTarget(null)}
              className="p-1.5 rounded-full hover:bg-black/10 cursor-pointer disabled:opacity-40"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body */}
          <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 text-xs">
            {error && (
              <div
                className="p-3 rounded-2xl text-xs font-medium"
                style={{
                  background: "var(--action-soft)",
                  border: "1px solid var(--action-border)",
                  color: "var(--action-fg)",
                }}
              >
                {error}
              </div>
            )}

            {/* Top bar: Discovered Repo Skills + Skill Invocation Mode */}
            <div className="flex items-center justify-between gap-2.5 flex-wrap">
              <button
                type="button"
                onClick={() => setShowSkillsDrawer((v) => !v)}
                className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer"
                style={{
                  color:
                    discoveredSkills.length > 0
                      ? "var(--accent)"
                      : "var(--text-muted)",
                }}
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {scanningSkills
                    ? "레포 스킬 탐색 중…"
                    : `레포 스킬 ${discoveredSkills.length}개 감지`}
                </span>
                {discoveredSkills.length > 0 &&
                  (showSkillsDrawer ? (
                    <ChevronDown className="w-3 h-3" />
                  ) : (
                    <ChevronRight className="w-3 h-3" />
                  ))}
              </button>

              <div className="flex items-center gap-1.5 flex-wrap">
                <span
                  className="text-[11px] font-semibold"
                  style={{ color: "var(--text-muted)" }}
                >
                  스킬 호출:
                </span>
                <div
                  className="inline-flex p-0.5 rounded-full"
                  style={{
                    background: "var(--input-bg)",
                    border: "1px solid var(--divider)",
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setSkillChainMode("prompt")}
                    className="px-2.5 py-1 rounded-full text-[10.5px] font-bold cursor-pointer"
                    style={
                      skillChainMode === "prompt"
                        ? {
                            background: "var(--accent-soft)",
                            color: "var(--accent)",
                          }
                        : { color: "var(--text-muted)" }
                    }
                    title="모든 AI CLI(agy/claude/codex/gemini) 호환 — 프롬프트 지시로 스킬 실행"
                  >
                    프롬프트 연동 (기본)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSkillChainMode("direct_slash")}
                    className="px-2.5 py-1 rounded-full text-[10.5px] font-bold cursor-pointer"
                    style={
                      skillChainMode === "direct_slash"
                        ? {
                            background: "var(--accent-soft)",
                            color: "var(--accent)",
                          }
                        : { color: "var(--text-muted)" }
                    }
                    title="Claude Code 등 슬래시 명령 네이티브 CLI용 — /스킬명으로 직접 발송"
                  >
                    직접 호출 (/skill)
                  </button>
                </div>
              </div>
            </div>

            {/* Discovered Skills Expandable Drawer (Proposal A) */}
            {showSkillsDrawer && discoveredSkills.length > 0 && (
              <div
                className="rounded-2xl p-3 space-y-2"
                style={{
                  background: "var(--input-bg)",
                  border: "1px solid var(--divider)",
                }}
              >
                <div
                  className="text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  감지된 스킬은 각 단계 입력칸에서 자동완성되며, 아래 버튼으로 바로 커스텀 단계를 추가할 수 있습니다.
                </div>
                <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                  {discoveredSkills.map((sk) => (
                    <div
                      key={`${sk.source}:${sk.invoke_token}`}
                      className="px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2"
                      style={{
                        background: "var(--card-bg)",
                        border: "1px solid var(--card-border)",
                      }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="font-mono-code text-[11px] font-bold"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {sk.invoke_token}
                          </span>
                          <span
                            className="font-mono-code text-[9.5px] px-1.5 py-0.2 rounded"
                            style={{
                              background: "var(--pill-bg)",
                              color: "var(--text-faint)",
                            }}
                          >
                            {sk.source}
                          </span>
                        </div>
                        {sk.description && (
                          <div
                            className="text-[10.5px] truncate"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {sk.description}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={customStages.length >= MAX_CUSTOM_FLOW_STAGES}
                        onClick={() => handleQuickAddStageFromSkill(sk)}
                        className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer shrink-0 disabled:opacity-40"
                        style={{ color: "var(--accent)" }}
                      >
                        <Plus className="w-3 h-3" />
                        <span>단계 추가</span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Shared HTML datalist for instant skill autocomplete */}
            {discoveredSkills.length > 0 && (
              <datalist id={SKILL_DATALIST_ID}>
                {discoveredSkills.map((sk) => (
                  <option key={sk.invoke_token} value={sk.invoke_token}>
                    {sk.description ? `${sk.source} — ${sk.description}` : sk.source}
                  </option>
                ))}
              </datalist>
            )}

            {/* Pipeline Stage List */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span
                  className="font-mono-code text-[10.5px] font-bold tracking-wider uppercase"
                  style={{ color: "var(--text-muted)" }}
                >
                  FLOW PIPELINE ({pipeline.length}단계 · 커스텀 {customStages.length}/
                  {MAX_CUSTOM_FLOW_STAGES})
                </span>
                {!editorOpen && (
                  <button
                    type="button"
                    disabled={customStages.length >= MAX_CUSTOM_FLOW_STAGES}
                    onClick={() => {
                      setEditingSpec(null);
                      setEditorOpen(true);
                    }}
                    className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer disabled:opacity-40"
                    style={{
                      background: "var(--accent-soft)",
                      borderColor: "var(--accent-border)",
                      color: "var(--accent)",
                    }}
                  >
                    <Plus className="w-3 h-3" />
                    <span>커스텀 단계 추가</span>
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                {pipeline.map((stageId, idx) => {
                  const customSpec = customMap.get(stageId);
                  const isCustom = !isBuiltinFlowStage(stageId);
                  return (
                    <FlowPipelineStageRow
                      key={stageId}
                      index={idx}
                      totalCount={pipeline.length}
                      stageId={stageId}
                      customSpec={customSpec}
                      skillValue={stageSkills[stageId] ?? ""}
                      skillListId={SKILL_DATALIST_ID}
                      discoveredSkills={discoveredSkills}
                      canMoveUp={isCustom && idx > 1}
                      canMoveDown={isCustom && idx < pipeline.length - 2}
                      isOptionalBuiltin={
                        stageId === "self_review" || stageId === "code_review"
                      }
                      onChangeSkill={handleChangeSkill}
                      onMove={handleMoveStage}
                      onEditCustom={handleEditCustom}
                      onDeleteCustom={handleDeleteCustom}
                      onToggleOptionalBuiltin={handleToggleOptionalBuiltin}
                    />
                  );
                })}
              </div>

              {disabledOptionalBuiltins.length > 0 && (
                <div className="pt-1 flex items-center gap-1.5 flex-wrap">
                  {disabledOptionalBuiltins.map((id) => (
                    <DisabledOptionalStageChip
                      key={id}
                      stageId={id}
                      onEnable={handleToggleOptionalBuiltin}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* Inline Custom Stage Add/Edit Card */}
            {editorOpen && (
              <FlowCustomStageEditorCard
                editingSpec={editingSpec}
                insertAfterOptions={insertAfterOptions}
                discoveredSkills={discoveredSkills}
                skillListId={SKILL_DATALIST_ID}
                onSubmit={handleSubmitCustomEditor}
                onCancel={handleCloseEditor}
              />
            )}

            <p
              className="text-[11px] leading-relaxed"
              style={{ color: "var(--text-faint)" }}
            >
              스킬이 지정된 단계는 사내 스킬 양식을 최우선 실행하되, 다음 체인으로 자동 진행하지 않고 각 단계 경계에서 JJDR 결재 화면으로 정지합니다.
            </p>
          </div>

          {/* Footer */}
          <div
            className="px-5 py-3.5 flex items-center justify-between gap-2 flex-wrap shrink-0"
            style={{
              background: "var(--modal-footer)",
              borderTop: "1px solid var(--divider)",
            }}
          >
            <div className="flex items-center gap-3 flex-wrap">
              <button
                type="button"
                disabled={saving}
                onClick={handleResetDefaults}
                className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer hover:underline disabled:opacity-40"
                style={{ color: "var(--text-muted)" }}
              >
                <RotateCcw className="w-3 h-3" />
                <span>기본값 초기화</span>
              </button>

              {target.worktreePath && (
                <label
                  className="inline-flex items-center gap-1.5 text-[11px] font-medium cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <input
                    type="checkbox"
                    checked={applyToCurrentWt}
                    onChange={(e) => setApplyToCurrentWt(e.target.checked)}
                  />
                  <span>현재 Worktree Flow에도 즉시 반영</span>
                </label>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={saving}
                onClick={() => setTarget(null)}
                className="px-4 py-1.5 rounded-full text-xs cursor-pointer disabled:opacity-40"
                style={{ color: "var(--text-muted)" }}
              >
                취소
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="jjdr-primary-btn px-4 py-1.5 rounded-full text-xs font-bold cursor-pointer disabled:opacity-40"
              >
                {saving ? "저장 중…" : "저장"}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
);
