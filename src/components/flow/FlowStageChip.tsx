import React from "react";
import { Zap } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { normalizePath } from "../../workers/dashboardLogic";
import { selectWorktreeAiLivenessMask } from "../../utils/flowLiveness";
import {
  getFlowStageRecord,
  resolveFlowChipSummary,
} from "../../utils/flowMachine";
import { getEffectiveFlowPipeline } from "../../utils/flowRegistry";
import { openFlowWorkspace } from "../../utils/flowWorkspace";

interface FlowStageChipProps {
  projectId: string;
  projectName: string;
  worktreePath: string;
  branch: string;
  sessionAddress?: string | null;
  isAiRunning?: boolean;
  showFullLabel?: boolean;
  omitPrPrefix?: boolean;
  returnToZenInbox?: boolean;
  hideSpinner?: boolean;
  compactMicroBarContainerClass?: string;
}

const TONE_STYLE: Record<
  "action" | "ready" | "run" | "warn" | "muted",
  React.CSSProperties
> = {
  action: {
    background: "var(--action-soft)",
    border: "1px solid var(--action-border)",
    color: "var(--action-fg)",
  },
  ready: {
    background: "var(--ready-soft)",
    border: "1px solid var(--ready-border)",
    color: "var(--ready-fg)",
  },
  run: {
    background: "var(--run-soft)",
    border: "1px solid var(--run-border)",
    color: "var(--run-fg)",
  },
  warn: {
    background: "var(--warn-soft)",
    border: "1px solid var(--warn-border)",
    color: "var(--warn-fg)",
  },
  muted: {
    background: "var(--pill-bg)",
    border: "1px solid var(--pill-border)",
    color: "var(--text-secondary)",
  },
};

const MICRO_SEG_DONE: React.CSSProperties = { background: "var(--ready-fg)" };
const MICRO_SEG_AWAIT: React.CSSProperties = { background: "var(--action-fg)" };
const MICRO_SEG_RUN: React.CSSProperties = { background: "var(--run-fg)" };
const MICRO_SEG_CURRENT: React.CSSProperties = { background: "var(--accent)" };
const MICRO_SEG_SKIPPED: React.CSSProperties = {
  background: "var(--text-faint)",
  opacity: 0.35,
};
const MICRO_SEG_PENDING: React.CSSProperties = { background: "var(--divider)" };

/**
 * O(1) ultra-slim Flow stage chip for `RadarWorktreeRow` and Zen Working rows.
 * Renders a compact 3px micro-segment progress bar when no spinner is shown,
 * plus an ultra-subtle Autopilot lightning indicator when active/paused.
 * Returns `null` (0 DOM, 0 re-renders) for Quick (non-Flow) worktrees.
 * Pass `hideSpinner` in rows that already render their own running spinner (e.g. Radar).
 */
export const FlowStageChip = React.memo(function FlowStageChip({
  projectId,
  projectName,
  worktreePath,
  branch,
  sessionAddress = null,
  isAiRunning,
  showFullLabel = false,
  omitPrPrefix = false,
  returnToZenInbox = false,
  hideSpinner = false,
  compactMicroBarContainerClass = "inline-flex",
}: FlowStageChipProps) {
  const normWt = normalizePath(worktreePath);
  const flow = useFlowStore((s) => s.flowsByWorktree[normWt] ?? null);
  const livenessMask = useAppStore((s) => {
    if (!flow) return 0 as const;
    return selectWorktreeAiLivenessMask(s.terminals, sessionAddress, normWt);
  });
  if (!flow) return null;

  const effectiveAiRunning = isAiRunning ?? livenessMask === 2;
  const hasLiveAiSession = livenessMask >= 1;
  const summary = resolveFlowChipSummary(flow, {
    isAiRunning: effectiveAiRunning,
    hasLiveAiSession,
    omitPrPrefix,
  });
  const style = TONE_STYLE[summary.tone] ?? TONE_STYLE.muted;
  const pipeline = getEffectiveFlowPipeline(flow);
  const compactBar = pipeline.length >= 8;
  const isAutopilotActive = Boolean(
    flow.autopilot?.enabled &&
      (flow.autopilot.status === "running" ||
        flow.autopilot.status === "paused")
  );

  return (
    <button
      type="button"
      data-no-drag="true"
      onClick={(e) => {
        e.stopPropagation();
        openFlowWorkspace({
          projectId,
          projectName,
          worktreePath,
          branch,
          address: sessionAddress,
          stage: flow.current_stage,
          returnToZenInbox,
        });
      }}
      title={summary.tooltip}
      style={style}
      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] font-bold shrink-0 whitespace-nowrap cursor-pointer transition-opacity hover:opacity-90"
    >
      {effectiveAiRunning && !hideSpinner ? (
        <span
          className="jjdr-run-spinner jjdr-run-spinner-xs"
          aria-hidden="true"
        />
      ) : (
        <span
          data-flow-chip-micro-bar="true"
          className={`${compactMicroBarContainerClass} items-center gap-[1.5px] shrink-0`}
          aria-hidden="true"
        >
          {pipeline.map((stage) => {
            const rec = getFlowStageRecord(flow, stage);
            const isCur = flow.current_stage === stage;
            const isAwait =
              rec.status === "awaiting_approval" && !(isCur && effectiveAiRunning);
            const segStyle =
              rec.status === "done"
                ? MICRO_SEG_DONE
                : isAwait
                ? MICRO_SEG_AWAIT
                : isCur
                ? effectiveAiRunning
                  ? MICRO_SEG_RUN
                  : MICRO_SEG_CURRENT
                : rec.status === "skipped"
                ? MICRO_SEG_SKIPPED
                : MICRO_SEG_PENDING;
            const widthClass = isCur
              ? compactBar
                ? "w-[5.5px]"
                : "w-[7.5px]"
              : compactBar
              ? "w-[2.5px]"
              : "w-[3px]";
            return (
              <span
                key={stage}
                className={`${widthClass} h-[3px] rounded-full shrink-0`}
                style={segStyle}
              />
            );
          })}
        </span>
      )}
      <span>{showFullLabel ? summary.label : summary.shortLabel}</span>
      {isAutopilotActive && (
        <Zap className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
      )}
    </button>
  );
});
