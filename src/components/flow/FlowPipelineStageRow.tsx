import React, { useMemo } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  FileText,
  Pencil,
  Trash2,
  Wrench,
} from "lucide-react";
import type {
  FlowCustomStageSpec,
  FlowStageId,
  RepoSkillInfo,
} from "../../types/flow";
import {
  getFlowStageDescriptor,
  isBuiltinFlowStage,
} from "../../utils/flowRegistry";
import {
  detectPossiblyMisconfiguredCodeReviewSkill,
  getStageSkillPlaceholder,
  getStageSkillRoleHint,
} from "../../utils/flowCodeReviewLoop";

interface FlowPipelineStageRowProps {
  index: number;
  totalCount: number;
  stageId: FlowStageId;
  customSpec?: FlowCustomStageSpec;
  skillValue: string;
  skillListId: string;
  discoveredSkills: readonly RepoSkillInfo[];
  canMoveUp: boolean;
  canMoveDown: boolean;
  isOptionalBuiltin: boolean;
  onChangeSkill: (stageId: FlowStageId, skill: string) => void;
  onMove: (index: number, delta: -1 | 1) => void;
  onEditCustom?: (spec: FlowCustomStageSpec) => void;
  onDeleteCustom?: (stageId: string) => void;
  onToggleOptionalBuiltin?: (stageId: "self_review" | "code_review") => void;
}

/**
 * Single stage row inside `FlowPipelineConfigModal`:
 * displays dynamic stage sequence number, built-in/custom mode badge, inline
 * skill input with repo skill autocomplete (`datalist`), and reorder/edit/delete controls.
 * Zero-Blur, `React.memo`.
 */
export const FlowPipelineStageRow = React.memo(function FlowPipelineStageRow({
  index,
  stageId,
  customSpec,
  skillValue,
  skillListId,
  discoveredSkills,
  canMoveUp,
  canMoveDown,
  isOptionalBuiltin,
  onChangeSkill,
  onMove,
  onEditCustom,
  onDeleteCustom,
  onToggleOptionalBuiltin,
}: FlowPipelineStageRowProps) {
  const isBuiltin = isBuiltinFlowStage(stageId);
  const desc = useMemo(
    () =>
      getFlowStageDescriptor(
        stageId,
        customSpec ? { custom_stages: [customSpec] } : null
      ),
    [stageId, customSpec]
  );
  const numText = String(index + 1).padStart(2, "0");
  const isDocMode = customSpec ? customSpec.mode === "doc_gate" : Boolean(desc.docFile);
  const roleHint = !customSpec ? getStageSkillRoleHint(stageId) : null;
  const skillPlaceholder = getStageSkillPlaceholder(stageId);
  const misconfigWarn =
    stageId === "code_review"
      ? detectPossiblyMisconfiguredCodeReviewSkill(skillValue)
      : null;

  return (
    <div
      className="px-3 py-2.5 rounded-2xl flex flex-col gap-1.5"
      style={{
        background: isBuiltin ? "var(--card-bg)" : "var(--accent-soft)",
        border: `1px solid ${
          misconfigWarn
            ? "var(--warn-border)"
            : isBuiltin
            ? "var(--card-border)"
            : "var(--accent-border)"
        }`,
      }}
    >
      <div className="flex items-center gap-2.5 flex-wrap sm:flex-nowrap">
      {/* Order number + stage identity */}
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <span
          className="font-mono-code text-[10.5px] font-bold w-6 text-center shrink-0 tabular-nums"
          style={{ color: isBuiltin ? "var(--text-faint)" : "var(--accent)" }}
        >
          {numText}
        </span>

        <span
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[9.5px] font-mono-code font-bold uppercase shrink-0"
          style={
            isBuiltin
              ? {
                  background: "var(--pill-bg)",
                  border: "1px solid var(--divider)",
                  color: "var(--text-muted)",
                }
              : isDocMode
              ? {
                  background: "var(--card-bg)",
                  border: "1px solid var(--accent-border)",
                  color: "var(--accent)",
                }
              : {
                  background: "var(--ready-soft)",
                  border: "1px solid var(--ready-border)",
                  color: "var(--ready-fg)",
                }
          }
          title={
            isBuiltin
              ? "기본 단계"
              : isDocMode
              ? `커스텀 문서 결재 (${customSpec?.doc_file ?? "c-*.md"})`
              : "커스텀 작업 실행 (Action Gate)"
          }
        >
          {!isBuiltin &&
            (isDocMode ? (
              <FileText className="w-2.5 h-2.5 shrink-0" />
            ) : (
              <Wrench className="w-2.5 h-2.5 shrink-0" />
            ))}
          <span>{isBuiltin ? "기본" : isDocMode ? "DOC" : "ACT"}</span>
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="text-xs font-bold truncate"
              style={{ color: "var(--text-primary)" }}
              title={desc.label}
            >
              {desc.label}
            </span>
            {customSpec?.doc_file && (
              <span
                className="hidden md:inline font-mono-code text-[10px] truncate"
                style={{ color: "var(--text-faint)" }}
              >
                {customSpec.doc_file}
              </span>
            )}
          </div>
          {(customSpec?.prompt_hint || roleHint) && (
            <div
              className="text-[10.5px] truncate"
              style={{
                color:
                  stageId === "code_review"
                    ? "var(--accent)"
                    : "var(--text-muted)",
              }}
              title={customSpec?.prompt_hint || roleHint || undefined}
            >
              {customSpec?.prompt_hint || roleHint}
            </div>
          )}
        </div>
      </div>

      {/* Inline Skill Input (free text + discovered repo skills datalist) */}
      <div className="flex items-center gap-1.5 shrink-0 w-full sm:w-56">
        <input
          type="text"
          list={discoveredSkills.length > 0 ? skillListId : undefined}
          value={skillValue}
          onChange={(e) => onChangeSkill(stageId, e.target.value)}
          placeholder={skillPlaceholder}
          className="jjdr-input w-full px-2.5 py-1 rounded-full font-mono-code text-[11px]"
          aria-label={`${desc.label} 스킬`}
        />
      </div>

      {/* Stage controls */}
      <div className="flex items-center gap-0.5 shrink-0">
        {!isBuiltin && customSpec ? (
          <>
            <button
              type="button"
              disabled={!canMoveUp}
              onClick={() => onMove(index, -1)}
              title="위로 이동"
              className="p-1 rounded-full hover:bg-black/10 cursor-pointer disabled:opacity-25 disabled:cursor-default"
              style={{ color: "var(--text-secondary)" }}
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!canMoveDown}
              onClick={() => onMove(index, 1)}
              title="아래로 이동"
              className="p-1 rounded-full hover:bg-black/10 cursor-pointer disabled:opacity-25 disabled:cursor-default"
              style={{ color: "var(--text-secondary)" }}
            >
              <ArrowDown className="w-3.5 h-3.5" />
            </button>
            {onEditCustom && (
              <button
                type="button"
                onClick={() => onEditCustom(customSpec)}
                title="커스텀 단계 상세 편집"
                className="p-1 rounded-full hover:bg-black/10 cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            )}
            {onDeleteCustom && (
              <button
                type="button"
                onClick={() => onDeleteCustom(customSpec.id)}
                title="커스텀 단계 삭제"
                className="p-1 rounded-full hover:bg-black/10 cursor-pointer"
                style={{ color: "var(--action-fg)" }}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </>
        ) : isOptionalBuiltin && onToggleOptionalBuiltin ? (
          <button
            type="button"
            onClick={() =>
              onToggleOptionalBuiltin(stageId as "self_review" | "code_review")
            }
            title="이 선택 기본 단계를 파이프라인에서 제외"
            className="p-1 rounded-full hover:bg-black/10 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <Eye className="w-3.5 h-3.5" />
          </button>
        ) : (
          <span
            className="w-[26px] text-center text-[10px] font-mono-code opacity-40"
            style={{ color: "var(--text-faint)" }}
            title="필수 기본 앵커 단계"
          >
            •
          </span>
        )}
      </div>
      </div>

      {misconfigWarn && (
        <div
          className="ml-8 px-2.5 py-1.5 rounded-xl flex items-start gap-1.5 text-[10.5px] leading-snug"
          style={{
            background: "var(--warn-soft)",
            border: "1px solid var(--warn-border)",
            color: "var(--warn-fg)",
          }}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{misconfigWarn}</span>
        </div>
      )}
    </div>
  );
});

interface DisabledOptionalStageChipProps {
  stageId: "self_review" | "code_review";
  onEnable: (stageId: "self_review" | "code_review") => void;
}

export const DisabledOptionalStageChip = React.memo(
  function DisabledOptionalStageChip({
    stageId,
    onEnable,
  }: DisabledOptionalStageChipProps) {
    const desc = getFlowStageDescriptor(stageId);
    return (
      <button
        type="button"
        onClick={() => onEnable(stageId)}
        className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
        style={{ color: "var(--text-muted)" }}
        title={`제외된 '${desc.label}' 단계 다시 포함`}
      >
        <EyeOff className="w-3 h-3 opacity-70" />
        <span>+ {desc.label} 다시 포함</span>
      </button>
    );
  }
);
