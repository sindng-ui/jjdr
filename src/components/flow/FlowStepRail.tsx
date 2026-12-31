import React, { useMemo } from "react";
import { Check } from "lucide-react";
import type { FlowStageId, FlowState } from "../../types/flow";
import { getFlowStageRecord } from "../../utils/flowMachine";
import {
  formatFlowStepperStageLabel,
  getEffectiveFlowPipeline,
  getFlowStageDescriptor,
} from "../../utils/flowRegistry";

export interface FlowStepRailProps {
  flow: FlowState;
  viewingStage?: FlowStageId;
  isAiRunning: boolean;
  variant: "header" | "glance";
  onSelectStage: (stage: FlowStageId) => void;
}

const RUNNING_TRACK_STYLE: React.CSSProperties = {
  background: "var(--run-soft)",
};

const RUNNING_BEAM_STYLE: React.CSSProperties = {
  background:
    "linear-gradient(90deg, transparent 0%, var(--run-fg) 50%, transparent 100%)",
};

const AWAITING_BAR_STYLE: React.CSSProperties = {
  background: "var(--action-fg)",
};

const CURRENT_BAR_STYLE: React.CSSProperties = {
  background: "var(--accent)",
};

const DONE_BAR_STYLE: React.CSSProperties = {
  background: "var(--ready-fg)",
};

const SKIPPED_BAR_STYLE: React.CSSProperties = {
  borderBottom: "1.5px dashed var(--text-faint)",
};

const PENDING_BAR_STYLE: React.CSSProperties = {
  background: "var(--divider)",
};

const VIEWING_DIFFERENT_STYLE: React.CSSProperties = {
  background: "var(--accent-soft)",
  boxShadow: "inset 0 -2px 0 var(--accent)",
};

const VIEWING_CURRENT_STYLE: React.CSSProperties = {
  background: "var(--ghost-hover)",
};

const DOT_RUN_STYLE: React.CSSProperties = {
  background: "var(--run-fg)",
};

const DOT_ACTION_STYLE: React.CSSProperties = {
  background: "var(--action-fg)",
};

const DOT_ACCENT_STYLE: React.CSSProperties = {
  background: "var(--accent)",
};

const CHECK_READY_STYLE: React.CSSProperties = {
  color: "var(--ready-fg)",
};

const ACTION_BADGE_STYLE: React.CSSProperties = {
  color: "var(--action-fg)",
};

/**
 * Connected Architectural Rail shared by `FlowStepperHeader` and `FlowGlanceStrip`.
 * Renders an equal-column connected progress track with distinct state bars,
 * GPU-composited `.jjdr-flow-beam` sweep while AI is running, and clear separation
 * between the live `current_stage` and a past `viewingStage`.
 * Zero-Blur, O(N) over effective pipeline, `React.memo`.
 */
export const FlowStepRail = React.memo(function FlowStepRail({
  flow,
  viewingStage,
  isAiRunning,
  variant,
  onSelectStage,
}: FlowStepRailProps) {
  const pipeline = getEffectiveFlowPipeline(flow);
  const isCompact = pipeline.length >= 7;
  const gridStyle = useMemo<React.CSSProperties>(
    () => ({
      gridTemplateColumns: `repeat(${Math.max(1, pipeline.length)}, minmax(0, 1fr))`,
    }),
    [pipeline.length]
  );

  return (
    <div
      data-flow-step-rail={variant}
      className="grid gap-1 pt-0.5"
      style={gridStyle}
    >
      {pipeline.map((stage) => {
        const meta = getFlowStageDescriptor(stage, flow);
        const rec = getFlowStageRecord(flow, stage);
        const isCurrent = flow.current_stage === stage;
        const isViewing = variant === "header" && viewingStage === stage;
        const isViewingDifferent = isViewing && !isCurrent;
        const isRunningHere = isCurrent && isAiRunning;
        const isAwaiting = rec.status === "awaiting_approval" && !isRunningHere;
        const isDone = rec.status === "done";
        const isSkipped = rec.status === "skipped";

        const statusLabelKo =
          rec.status === "awaiting_approval"
            ? isRunningHere
              ? "진행 중"
              : "결재 대기"
            : rec.status === "active"
            ? "진행 중"
            : isDone
            ? "완료"
            : isSkipped
            ? "건너뜀"
            : "대기";

        const labelColor = isRunningHere
          ? "var(--run-fg)"
          : isAwaiting
          ? "var(--action-fg)"
          : isCurrent
          ? "var(--text-primary)"
          : isDone
          ? "var(--text-secondary)"
          : isSkipped
          ? "var(--text-faint)"
          : "var(--text-muted)";

        const labelWeightClass =
          isRunningHere || isAwaiting || isCurrent
            ? "font-extrabold"
            : isDone
            ? "font-semibold"
            : isSkipped
            ? "font-normal line-through opacity-75"
            : "font-medium";

        const tileStyle: React.CSSProperties | undefined = isViewingDifferent
          ? VIEWING_DIFFERENT_STYLE
          : isViewing && isCurrent
          ? VIEWING_CURRENT_STYLE
          : undefined;

        const stageLabel = formatFlowStepperStageLabel(flow, stage);

        return (
          <button
            key={stage}
            type="button"
            data-flow-rail-stage={stage}
            data-flow-rail-viewing={isViewing ? "true" : undefined}
            data-flow-rail-current={isCurrent ? "true" : undefined}
            onClick={() => onSelectStage(stage)}
            title={`${meta.label} (${statusLabelKo}) — ${meta.description}`}
            style={tileStyle}
            className={`text-left rounded-lg ${
              variant === "header" ? "px-1.5 pt-1.5 pb-1" : "px-1 pt-1 pb-0.5"
            } flex flex-col gap-1 cursor-pointer transition-colors ${
              isViewingDifferent ? "" : "jjdr-ghost-btn"
            }`}
          >
            {/* Top segment progress track */}
            {isRunningHere ? (
              <span
                className="relative block h-[3px] w-full rounded-full overflow-hidden"
                style={RUNNING_TRACK_STYLE}
              >
                <span
                  className="jjdr-flow-beam absolute inset-y-0 left-0 w-1/2 rounded-full"
                  style={RUNNING_BEAM_STYLE}
                />
              </span>
            ) : isAwaiting ? (
              <span
                className="block h-[3px] w-full rounded-full"
                style={AWAITING_BAR_STYLE}
              />
            ) : isCurrent ? (
              <span
                className="block h-[3px] w-full rounded-full"
                style={CURRENT_BAR_STYLE}
              />
            ) : isDone ? (
              <span
                className="block h-[2.5px] w-full rounded-full opacity-85"
                style={DONE_BAR_STYLE}
              />
            ) : isSkipped ? (
              <span
                className="block h-[2px] w-full opacity-55"
                style={SKIPPED_BAR_STYLE}
              />
            ) : (
              <span
                className="block h-[2px] w-full rounded-full"
                style={PENDING_BAR_STYLE}
              />
            )}

            {/* Bottom label row */}
            <div className="flex items-center justify-between gap-1 min-w-0">
              <span
                className={`inline-flex items-center gap-1 min-w-0 ${
                  variant === "header" ? "text-[11px]" : "text-[10.5px]"
                } ${labelWeightClass} truncate`}
                style={{ color: labelColor }}
              >
                {isRunningHere ? (
                  <span
                    className="jjdr-dot-pulse inline-block w-1.5 h-1.5 rounded-full shrink-0"
                    style={DOT_RUN_STYLE}
                    aria-hidden="true"
                  />
                ) : isAwaiting ? (
                  <span
                    className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                    style={DOT_ACTION_STYLE}
                    aria-hidden="true"
                  />
                ) : isCurrent ? (
                  <span
                    className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                    style={DOT_ACCENT_STYLE}
                    aria-hidden="true"
                  />
                ) : isDone ? (
                  <Check
                    className="w-2.5 h-2.5 shrink-0"
                    style={CHECK_READY_STYLE}
                    aria-hidden="true"
                  />
                ) : null}
                <span className="truncate">{stageLabel}</span>
              </span>

              {variant === "header" && isAwaiting && !isCompact && (
                <span
                  className="text-[9.5px] font-bold opacity-85 shrink-0"
                  style={ACTION_BADGE_STYLE}
                >
                  결재
                </span>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );
});
