import React, { useCallback } from "react";
import { Compass, FileText } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { normalizePath } from "../../workers/dashboardLogic";
import { selectWorktreeAiLivenessMask } from "../../utils/flowLiveness";
import { resolveFlowChipSummary } from "../../utils/flowMachine";
import { openFlowWorkspace } from "../../utils/flowWorkspace";
import type { FlowStageId } from "../../types/flow";
import { FlowStepRail } from "./FlowStepRail";

interface FlowGlanceStripProps {
  projectId: string;
  projectName: string;
  worktreePath: string;
  branch: string;
  sessionAddress?: string | null;
}

/**
 * O(1) Flow status & 1-click `Alt+W` gate card for `RadarGlanceStage`.
 * Shares `FlowStepRail` with `FlowStepperHeader` for 1:1 visual continuity.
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

  const handleSelectStage = useCallback(
    (stage: FlowStageId) => {
      openFlowWorkspace({
        projectId,
        projectName,
        worktreePath,
        branch,
        address: sessionAddress,
        stage,
      });
    },
    [projectId, projectName, worktreePath, branch, sessionAddress]
  );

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
          onClick={() => handleSelectStage(flow.current_stage)}
          className="jjdr-primary-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer shrink-0"
        >
          <FileText className="w-3.5 h-3.5" />
          <span>
            {summary.needsApproval ? `${summary.label} 열기` : "Flow 문서 열기"}
          </span>
        </button>
      </div>

      <FlowStepRail
        flow={flow}
        isAiRunning={isAiRunning}
        variant="glance"
        onSelectStage={handleSelectStage}
      />
    </div>
  );
});
