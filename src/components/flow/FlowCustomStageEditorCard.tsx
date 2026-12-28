import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, FileText, Sparkles, Wrench, X } from "lucide-react";
import type {
  CustomStageMode,
  FlowCustomStageSpec,
  FlowStageId,
  RepoSkillInfo,
} from "../../types/flow";
import {
  CUSTOM_STAGE_TEMPLATES,
  type CustomStageTemplate,
} from "../../utils/flowPipelineConfig";

export interface CustomStageEditorSubmitPayload {
  existingId?: string;
  label: string;
  shortLabel: string;
  mode: CustomStageMode;
  skill: string;
  promptHint: string;
  allowCodeEdits: boolean;
  skipInHotfix: boolean;
  insertAfterStageId?: FlowStageId;
}

interface FlowCustomStageEditorCardProps {
  editingSpec: FlowCustomStageSpec | null;
  insertAfterOptions: ReadonlyArray<{ id: FlowStageId; label: string }>;
  discoveredSkills: readonly RepoSkillInfo[];
  skillListId: string;
  onSubmit: (payload: CustomStageEditorSubmitPayload) => void;
  onCancel: () => void;
}

/**
 * Clean inline form for adding or editing a project-scoped custom Flow stage.
 * Zero-Blur, `React.memo`.
 */
export const FlowCustomStageEditorCard = React.memo(
  function FlowCustomStageEditorCard({
    editingSpec,
    insertAfterOptions,
    discoveredSkills,
    skillListId,
    onSubmit,
    onCancel,
  }: FlowCustomStageEditorCardProps) {
    const [label, setLabel] = useState(editingSpec?.label ?? "");
    const [shortLabel, setShortLabel] = useState(editingSpec?.short_label ?? "");
    const [mode, setMode] = useState<CustomStageMode>(
      editingSpec?.mode ?? "doc_gate"
    );
    const [skill, setSkill] = useState(editingSpec?.skill ?? "");
    const [promptHint, setPromptHint] = useState(editingSpec?.prompt_hint ?? "");
    const [allowCodeEdits, setAllowCodeEdits] = useState(
      editingSpec?.allow_code_edits ?? false
    );
    const [skipInHotfix, setSkipInHotfix] = useState(
      editingSpec?.skip_in_hotfix ?? true
    );
    const [insertAfter, setInsertAfter] = useState<FlowStageId>(
      insertAfterOptions[0]?.id ?? "plan"
    );
    const [showMore, setShowMore] = useState(Boolean(editingSpec?.prompt_hint));
    const insertAfterOptionsRef = useRef(insertAfterOptions);
    insertAfterOptionsRef.current = insertAfterOptions;

    // Reset editor fields ONLY when switching which stage is being edited
    useEffect(() => {
      if (editingSpec) {
        setLabel(editingSpec.label);
        setShortLabel(editingSpec.short_label ?? "");
        setMode(editingSpec.mode);
        setSkill(editingSpec.skill ?? "");
        setPromptHint(editingSpec.prompt_hint ?? "");
        setAllowCodeEdits(editingSpec.allow_code_edits);
        setSkipInHotfix(editingSpec.skip_in_hotfix);
        setShowMore(Boolean(editingSpec.prompt_hint));
      } else {
        setLabel("");
        setShortLabel("");
        setMode("doc_gate");
        setSkill("");
        setPromptHint("");
        setAllowCodeEdits(false);
        setSkipInHotfix(true);
        setInsertAfter(insertAfterOptionsRef.current[0]?.id ?? "plan");
        setShowMore(false);
      }
    }, [editingSpec]);

    // Clamp insertAfter only if the currently chosen anchor stage was removed from the pipeline
    useEffect(() => {
      if (editingSpec || insertAfterOptions.length === 0) return;
      setInsertAfter((prev) =>
        insertAfterOptions.some((o) => o.id === prev)
          ? prev
          : insertAfterOptions[0].id
      );
    }, [editingSpec, insertAfterOptions]);

    const applyTemplate = (tpl: CustomStageTemplate) => {
      setLabel(tpl.label);
      setShortLabel(tpl.shortLabel);
      setMode(tpl.mode);
      setAllowCodeEdits(tpl.allowCodeEdits);
      setSkipInHotfix(tpl.skipInHotfix);
      setPromptHint(tpl.promptHint);
      if (insertAfterOptions.some((o) => o.id === tpl.insertAfter)) {
        setInsertAfter(tpl.insertAfter);
      }
      setShowMore(true);
    };

    const handleModeChange = (nextMode: CustomStageMode) => {
      setMode(nextMode);
      if (!editingSpec) {
        setAllowCodeEdits(nextMode === "action_gate");
      }
    };

    const handleSave = () => {
      const cleanLabel = label.trim();
      if (!cleanLabel) return;
      onSubmit({
        existingId: editingSpec?.id,
        label: cleanLabel,
        shortLabel: shortLabel.trim(),
        mode,
        skill: skill.trim(),
        promptHint: promptHint.trim(),
        allowCodeEdits,
        skipInHotfix,
        insertAfterStageId: editingSpec ? undefined : insertAfter,
      });
    };

    return (
      <div
        className="rounded-2xl p-4 flex flex-col gap-3 text-xs"
        style={{
          background: "var(--input-bg)",
          border: "1px solid var(--accent-border)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span
            className="font-bold text-xs"
            style={{ color: "var(--accent)" }}
          >
            {editingSpec
              ? `커스텀 단계 편집 — ${editingSpec.label}`
              : "새 커스텀 단계 추가"}
          </span>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 rounded-full hover:bg-black/10 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Quick Templates when adding */}
        {!editingSpec && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <span
              className="inline-flex items-center gap-1 text-[10.5px] font-semibold"
              style={{ color: "var(--text-faint)" }}
            >
              <Sparkles className="w-3 h-3" />
              <span>빠른 템플릿:</span>
            </span>
            {CUSTOM_STAGE_TEMPLATES.map((tpl) => (
              <button
                key={tpl.key}
                type="button"
                onClick={() => applyTemplate(tpl)}
                className="jjdr-pill px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                {tpl.label}
              </button>
            ))}
          </div>
        )}

        {/* Row 1: Name + Mode */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label
              className="block mb-1 font-semibold text-[11px]"
              style={{ color: "var(--text-secondary)" }}
            >
              단계 이름 *
            </label>
            <input
              type="text"
              autoFocus
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleSave();
                }
              }}
              placeholder="예: 아키텍처 설계, QA 검증"
              maxLength={40}
              className="jjdr-input w-full px-3 py-1.5 rounded-full text-xs"
            />
          </div>

          <div>
            <label
              className="block mb-1 font-semibold text-[11px]"
              style={{ color: "var(--text-secondary)" }}
            >
              단계 유형
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => handleModeChange("doc_gate")}
                className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer"
                style={
                  mode === "doc_gate"
                    ? {
                        background: "var(--accent-soft)",
                        border: "1px solid var(--accent-border)",
                        color: "var(--accent)",
                      }
                    : {
                        background: "var(--card-bg)",
                        border: "1px solid var(--divider)",
                        color: "var(--text-muted)",
                      }
                }
              >
                <FileText className="w-3 h-3" />
                <span>문서 결재</span>
              </button>
              <button
                type="button"
                onClick={() => handleModeChange("action_gate")}
                className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer"
                style={
                  mode === "action_gate"
                    ? {
                        background: "var(--ready-soft)",
                        border: "1px solid var(--ready-border)",
                        color: "var(--ready-fg)",
                      }
                    : {
                        background: "var(--card-bg)",
                        border: "1px solid var(--divider)",
                        color: "var(--text-muted)",
                      }
                }
              >
                <Wrench className="w-3 h-3" />
                <span>작업 실행</span>
              </button>
            </div>
          </div>
        </div>

        {/* Row 2: Skill + Insert Position */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label
              className="block mb-1 font-semibold text-[11px]"
              style={{ color: "var(--text-secondary)" }}
            >
              연결 스킬 (선택)
            </label>
            <input
              type="text"
              list={discoveredSkills.length > 0 ? skillListId : undefined}
              value={skill}
              onChange={(e) => setSkill(e.target.value)}
              placeholder="예: /company-design"
              maxLength={120}
              className="jjdr-input w-full px-3 py-1.5 rounded-full font-mono-code text-[11px]"
            />
          </div>

          {!editingSpec && insertAfterOptions.length > 0 && (
            <div>
              <label
                className="block mb-1 font-semibold text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                삽입 위치
              </label>
              <select
                value={insertAfter}
                onChange={(e) => setInsertAfter(e.target.value)}
                className="jjdr-input w-full px-3 py-1.5 rounded-full text-[11px]"
              >
                {insertAfterOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    '{opt.label}' 다음
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Collapsible Advanced Options */}
        <div>
          <button
            type="button"
            onClick={() => setShowMore((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-semibold cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            {showMore ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
            <span>상세 지시 & 옵션 (선택)</span>
          </button>

          {showMore && (
            <div className="mt-2.5 space-y-2.5">
              <div>
                <label
                  className="block mb-1 text-[11px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  AI 안내 지시 (스킬이 있으면 비워두어도 됩니다)
                </label>
                <textarea
                  rows={2}
                  value={promptHint}
                  onChange={(e) => setPromptHint(e.target.value)}
                  maxLength={1000}
                  placeholder="예: API 스펙과 DB 스키마 변경안을 정리해 주세요."
                  className="jjdr-input w-full px-3 py-2 rounded-xl text-[11px] resize-y"
                />
              </div>

              <div className="flex items-center gap-4 flex-wrap text-[11px]">
                <label
                  className="inline-flex items-center gap-1.5 cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <input
                    type="checkbox"
                    checked={allowCodeEdits}
                    onChange={(e) => setAllowCodeEdits(e.target.checked)}
                  />
                  <span>이 단계에서 소스 코드 수정 허용</span>
                </label>
                <label
                  className="inline-flex items-center gap-1.5 cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <input
                    type="checkbox"
                    checked={skipInHotfix}
                    onChange={(e) => setSkipInHotfix(e.target.checked)}
                  />
                  <span>Hotfix 프리셋에서 자동 스킵</span>
                </label>
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-1.5 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1 rounded-full text-[11px] cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            취소
          </button>
          <button
            type="button"
            disabled={!label.trim()}
            onClick={handleSave}
            className="jjdr-primary-btn px-3.5 py-1 rounded-full text-[11px] font-bold cursor-pointer disabled:opacity-40"
          >
            {editingSpec ? "단계 수정 적용" : "파이프라인에 추가"}
          </button>
        </div>
      </div>
    );
  }
);
