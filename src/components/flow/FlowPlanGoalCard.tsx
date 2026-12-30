import React, { useEffect, useState } from "react";
import { ArrowRight, Play, Settings2, SkipForward } from "lucide-react";
import type { FlowPresetId } from "../../types/flow";
import {
  FLOW_PRESET_META,
  FLOW_PRESET_ORDER,
  getFlowStageDocFile,
} from "../../utils/flowMachine";
import { getStageNumberCode } from "../../utils/flowRegistry";
import { FlowAutopilotToggle } from "./FlowAutopilotToggle";

interface FlowPlanGoalCardProps {
  projectId: string;
  worktreePath?: string;
  branch: string;
  initialGoal: string;
  initialPreset?: FlowPresetId;
  initialAutopilot?: boolean;
  isEditingExisting: boolean;
  isCiOnly: boolean;
  busy: boolean;
  skipNextLabel?: string;
  pipelinePreviewLabels?: readonly string[];
  onStartPlan: (goal: string, preset: FlowPresetId, autopilot: boolean) => void;
  onSkipToBuild: (autopilot?: boolean) => void;
  onCancelEdit?: () => void;
  onOpenPipelineConfig?: () => void;
}

/**
 * Step 1 Plan Goal Entry card harmonized with the luxury minimal Flow card system.
 * Zero-Blur, `React.memo`.
 */
export const FlowPlanGoalCard = React.memo(function FlowPlanGoalCard({
  projectId,
  worktreePath,
  branch,
  initialGoal,
  initialPreset = "full",
  initialAutopilot = false,
  isEditingExisting,
  isCiOnly,
  busy,
  skipNextLabel = "구현",
  pipelinePreviewLabels,
  onStartPlan,
  onSkipToBuild,
  onCancelEdit,
  onOpenPipelineConfig,
}: FlowPlanGoalCardProps) {
  const [draft, setDraft] = useState(initialGoal);
  const [preset, setPreset] = useState<FlowPresetId>(initialPreset);
  const [autopilot, setAutopilot] = useState<boolean>(initialAutopilot);

  useEffect(() => {
    setDraft(initialGoal);
  }, [initialGoal, worktreePath, branch]);

  useEffect(() => {
    setPreset(initialPreset);
  }, [initialPreset, worktreePath, branch]);

  useEffect(() => {
    setAutopilot(initialAutopilot);
  }, [initialAutopilot, worktreePath, branch]);

  useEffect(() => {
    if (!isEditingExisting || !onCancelEdit) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || busy) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCancelEdit();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isEditingExisting, onCancelEdit, busy]);

  const submit = () => {
    const trimmed = draft.trim();
    if (!trimmed || busy) return;
    onStartPlan(trimmed, preset, autopilot);
  };

  return (
    <div
      data-flow-feedback-open={isEditingExisting ? "true" : undefined}
      className="flex-1 min-h-0 overflow-y-auto px-6 py-8 flex items-center justify-center"
    >
      <div
        className="relative w-full max-w-[500px] rounded-[22px] overflow-hidden flex flex-col"
        style={{
          background:
            "radial-gradient(65% 55% at 0% 0%, var(--accent-soft) 0%, transparent 72%), var(--card-bg)",
          border: "1px solid var(--card-border)",
          boxShadow: "var(--card-shadow)",
        }}
      >
        {/* Crisp 2px architectural top accent hairline */}
        <div
          className="h-[2px] w-full shrink-0"
          style={{
            background:
              "linear-gradient(90deg, transparent 0%, var(--accent) 48%, transparent 100%)",
          }}
        />

        <div className="p-7 flex flex-col gap-5">
          {/* Top Telemetry Row */}
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-2">
              <span
                className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                style={{ background: "var(--accent)" }}
              />
              <span
                className="font-mono-code text-[10.5px] font-bold tracking-[0.14em] uppercase"
                style={{ color: "var(--accent)" }}
              >
                {getStageNumberCode(null, "plan")}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {isCiOnly && (
                <span
                  className="font-mono-code text-[10px] font-semibold tracking-wider uppercase px-2 py-0.5 rounded-md shrink-0"
                  style={{
                    background: "var(--warn-soft)",
                    border: "1px solid var(--warn-border)",
                    color: "var(--warn-fg)",
                  }}
                >
                  CI ONLY
                </span>
              )}
              <span
                className="font-mono-code text-[11px] truncate max-w-[160px]"
                style={{ color: "var(--text-muted)" }}
              >
                {branch}
              </span>
            </div>
          </div>

          {/* Editorial Title Block */}
          <div className="flex flex-col gap-1.5 text-left">
            <h2
              className="text-[20px] font-extrabold tracking-tight leading-snug"
              style={{ color: "var(--text-primary)" }}
            >
              개발 목표를 입력하세요
            </h2>
            <p
              className="text-[12.5px] leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              우측 AI가 코드를 분석해{" "}
              <code
                className="font-mono-code font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                {getFlowStageDocFile("plan") ?? "01-plan.md"}
              </code>{" "}
              계획서를 먼저 작성합니다.
            </p>
          </div>

          {/* Flow Preset Selector */}
          <div className="flex flex-col gap-1.5">
            <span
              className="font-mono-code text-[10px] font-bold tracking-[0.14em] uppercase"
              style={{ color: "var(--text-muted)" }}
            >
              FLOW PRESET
            </span>
            <div
              className="grid grid-cols-3 gap-1 p-1 rounded-xl"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--divider)",
              }}
            >
              {FLOW_PRESET_ORDER.map((pid) => {
                const meta = FLOW_PRESET_META[pid];
                const active = preset === pid;
                return (
                  <button
                    key={pid}
                    type="button"
                    disabled={busy}
                    onClick={() => setPreset(pid)}
                    className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer transition-colors disabled:opacity-40"
                    style={{
                      background: active ? "var(--accent-soft)" : "transparent",
                      border: `1px solid ${active ? "var(--accent-border)" : "transparent"}`,
                      color: active ? "var(--text-primary)" : "var(--text-muted)",
                    }}
                  >
                    {meta.label}
                  </button>
                );
              })}
            </div>
            <p
              className="text-[11px] leading-snug"
              style={{ color: "var(--text-faint)" }}
            >
              {FLOW_PRESET_META[preset].description}
            </p>
            {pipelinePreviewLabels && pipelinePreviewLabels.length > 0 && (
              <div className="mt-1 flex items-center justify-between gap-2 flex-wrap">
                <span
                  className="text-[10.5px] font-mono-code truncate"
                  style={{ color: "var(--text-muted)" }}
                  title={pipelinePreviewLabels.join(" › ")}
                >
                  {pipelinePreviewLabels.join(" › ")}
                </span>
                {onOpenPipelineConfig && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={onOpenPipelineConfig}
                    className="inline-flex items-center gap-1 text-[10.5px] font-semibold cursor-pointer hover:underline disabled:opacity-40 shrink-0"
                    style={{ color: "var(--accent)" }}
                  >
                    <Settings2 className="w-3 h-3" />
                    <span>단계·스킬 설정</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Per-Flow Autopilot Toggle (Default OFF) */}
          <FlowAutopilotToggle
            variant="card"
            enabled={autopilot}
            projectId={projectId}
            disabled={busy}
            onToggle={setAutopilot}
          />

          {/* Clean Goal Input */}
          <div className="flex flex-col gap-1.5">
            <label
              className="font-mono-code text-[10px] font-bold tracking-[0.14em] uppercase"
              style={{ color: "var(--text-muted)" }}
            >
              GOAL
            </label>
            <textarea
              rows={5}
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat) {
                  return;
                }
                if (
                  (e.ctrlKey || e.metaKey) &&
                  !e.altKey &&
                  !e.shiftKey &&
                  e.key === "Enter"
                ) {
                  e.preventDefault();
                  submit();
                } else if (
                  e.key === "Escape" &&
                  !busy &&
                  isEditingExisting &&
                  onCancelEdit
                ) {
                  e.stopPropagation();
                  onCancelEdit();
                }
              }}
              placeholder="무엇을 구현하거나 개선할지 입력하세요. 이슈 본문을 붙여넣어도 됩니다."
              className="jjdr-input w-full px-4 py-3 rounded-2xl text-xs leading-relaxed resize-y"
            />
          </div>

          {/* Primary Action + Quiet Footer */}
          <button
            type="button"
            disabled={!draft.trim() || busy}
            onClick={submit}
            className="jjdr-primary-btn w-full px-4 py-3.5 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer disabled:opacity-40"
          >
            <span className="text-[13.5px] font-extrabold inline-flex items-center gap-2">
              <Play className="w-3.5 h-3.5 shrink-0" />
              <span>{busy ? "AI에게 전달 중…" : "계획서 작성 시작"}</span>
            </span>
            <div className="inline-flex items-center gap-1.5 shrink-0">
              <span className="px-2 py-0.5 rounded-md text-[10px] font-mono-code font-semibold bg-black/20">
                Ctrl+Enter
              </span>
              <ArrowRight className="w-4 h-4 opacity-90" />
            </div>
          </button>

          <div
            className="pt-3.5 flex items-center justify-between gap-2 flex-wrap"
            style={{ borderTop: "1px solid var(--divider)" }}
          >
            {isEditingExisting && onCancelEdit ? (
              <button
                type="button"
                disabled={busy}
                onClick={onCancelEdit}
                className="text-[11px] font-medium cursor-pointer hover:underline"
                style={{ color: "var(--text-muted)" }}
              >
                취소
              </button>
            ) : (
              <span
                className="text-[11px]"
                style={{ color: "var(--text-faint)" }}
              >
                승인 전까지 소스 코드는 수정하지 않습니다
              </span>
            )}

            {!isEditingExisting && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onSkipToBuild(autopilot)}
                className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer hover:underline disabled:opacity-40"
                style={{ color: "var(--text-muted)" }}
                title={`계획 단계를 건너뛰고 바로 ${skipNextLabel} 단계로 이동`}
              >
                <SkipForward className="w-3 h-3" />
                <span>계획 스킵 → 바로 {skipNextLabel}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
