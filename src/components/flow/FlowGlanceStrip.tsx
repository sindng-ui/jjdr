import React from "react";
import { Check, Compass, FileText, SkipForward } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { normalizePath } from "../../workers/dashboardLogic";
import { selectWorktreeAiLivenessMask } from "../../utils/flowLiveness";
import {
  getFlowStageRecord,
  resolveFlowChipSummary,
} from "../../utils/flowMachine";
import {
  formatFlowStepperStageLabel,
  getEffectiveFlowPipeline,
} from "../../utils/flowRegistry";
import { openFlowWorkspace } from "../../utils/flowWorkspace";

interface FlowGlanceStripProps {
  projectId: string;
  projectName: string;
  worktreePath: string;
  branch: string;
  sessionAddress?: string | null;
}

/**
 * O(1) Flow status & 1-click `Alt+W` gate card for `RadarGlanceStage`.
 * Returns `null` for Quick (non-Flow) worktrees.
 */
export const FlowGlanceStrip = React.memo(function FlowGlanceStrip({
  projectId,
  projectName,
  worktreePath,
  branch,
  sessionAddress = null,
}: FlowGlanceStripProps) {
  const normWt = normalizePath(worktreePath);
  const flow = useFlowStore((s) => s.flowsByWorktree[normWt] ?? null);
  const livenessMask = useAppStore((s) => {
    if (!flow) return 0 as const;
    return selectWorktreeAiLivenessMask(s.terminals, sessionAddress, normWt);
  });
  if (!flow) return null;

  const isAiRunning = livenessMask === 2;
  const hasLiveAiSession = livenessMask >= 1;
  const summary = resolveFlowChipSummary(flow, {
    isAiRunning,
    hasLiveAiSession,
  });

  return (
    <div
      className="rounded-2xl p-4 flex flex-col gap-3"
      style={{
        background: summary.needsApproval
          ? "var(--action-soft)"
          : "var(--card-bg)",
        border: `1px solid ${
          summary.needsApproval ? "var(--action-border)" : "var(--card-border)"
        }`,
      }}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <Compass
            className="w-4 h-4 shrink-0"
            style={{
              color: isAiRunning
                ? "var(--run-fg)"
                : summary.needsApproval
                ? "var(--action-fg)"
                : summary.tone === "warn"
                ? "var(--warn-fg)"
                : "var(--accent)",
            }}
          />
          <span
            className="text-xs font-extrabold truncate"
            style={{ color: "var(--text-primary)" }}
            title={flow.goal.trim() || branch}
          >
            {flow.goal.trim() || branch}
          </span>
        </div>
        <button
          type="button"
          onClick={() =>
            openFlowWorkspace({
              projectId,
              projectName,
              worktreePath,
              branch,
              address: sessionAddress,
              stage: flow.current_stage,
            })
          }
          className="jjdr-primary-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer shrink-0"
        >
          <FileText className="w-3.5 h-3.5" />
          <span>
            {summary.needsApproval ? `${summary.label} 열기` : "Flow 문서 열기"}
          </span>
        </button>
      </div>

      <div className="flex items-center gap-1.5 flex-wrap">
        {getEffectiveFlowPipeline(flow).map((stage) => {
          const rec = getFlowStageRecord(flow, stage);
          const isCurrent = flow.current_stage === stage;
          const isDone = rec.status === "done";
          const isSkipped = rec.status === "skipped";
          const isAwait =
            rec.status === "awaiting_approval" && !(isCurrent && isAiRunning);
          return (
            <button
              key={stage}
              type="button"
              onClick={() =>
                openFlowWorkspace({
                  projectId,
                  projectName,
                  worktreePath,
                  branch,
                  address: sessionAddress,
                  stage,
                })
              }
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-bold cursor-pointer"
              style={
                isAwait
                  ? {
                      background: "var(--card-bg)",
                      border: "1px solid var(--action-fg)",
                      color: "var(--action-fg)",
                    }
                  : isCurrent
                  ? isAiRunning
                    ? {
                        background: "var(--run-soft)",
                        border: "1px solid var(--run-border)",
                        color: "var(--run-fg)",
                      }
                    : {
                        background: "var(--accent-soft)",
                        border: "1px solid var(--accent-border)",
                        color: "var(--accent)",
                      }
                  : isDone
                  ? {
                      background: "var(--ready-soft)",
                      border: "1px solid var(--ready-border)",
                      color: "var(--ready-fg)",
                    }
                  : {
                      background: "transparent",
                      border: `1px ${isSkipped ? "dashed" : "solid"} var(--divider)`,
                      color: "var(--text-faint)",
                    }
              }
            >
              {isDone ? (
                <Check className="w-2.5 h-2.5" />
              ) : isSkipped ? (
                <SkipForward className="w-2.5 h-2.5" />
              ) : isCurrent && isAiRunning ? (
                <span
                  className="jjdr-run-spinner jjdr-run-spinner-xs"
                  aria-hidden="true"
                />
              ) : null}
              <span>{formatFlowStepperStageLabel(flow, stage)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
});
