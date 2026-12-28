import React from "react";
import { Compass } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import { normalizePath } from "../../workers/dashboardLogic";
import { resolveFlowChipSummary } from "../../utils/flowMachine";
import { openFlowWorkspace } from "../../utils/flowWorkspace";
import { toggleDocTerminalSplitMode } from "../../utils/docSplitWorkspace";

interface FlowHeaderPillProps {
  projectId?: string | null;
  projectName?: string | null;
  worktreePath?: string | null;
  branch?: string | null;
  sessionAddress?: string | null;
}

/**
 * O(1) Flow toggle pill inside `TerminalDrawerHeader` (right next to `#PR` badge).
 * Clicking opens/closes the `Alt+W` Flow document split pane in 0ms.
 */
export const FlowHeaderPill = React.memo(function FlowHeaderPill({
  projectId,
  projectName,
  worktreePath,
  branch,
  sessionAddress,
}: FlowHeaderPillProps) {
  const normWt = worktreePath ? normalizePath(worktreePath) : "";
  const flow = useFlowStore((s) =>
    normWt ? s.flowsByWorktree[normWt] ?? null : null
  );
  const isAiRunning = useAppStore((s) => {
    if (!sessionAddress) return false;
    const st = (s.terminals[sessionAddress]?.status?.state ?? "").toLowerCase();
    return st === "working" || st === "running";
  });

  if (!flow || !projectId || !worktreePath) return null;

  const summary = resolveFlowChipSummary(flow, { isAiRunning });

  const handleClick = () => {
    const ui = useUiStore.getState();
    const activeWs = useFlowStore.getState().activeFlowWorkspace;
    if (
      ui.docTerminalSplitMode &&
      activeWs &&
      normalizePath(activeWs.worktreePath) === normWt &&
      !activeWs.browseAllFiles
    ) {
      toggleDocTerminalSplitMode();
      return;
    }
    openFlowWorkspace({
      projectId,
      projectName: projectName || "Project",
      worktreePath,
      branch: branch || flow.branch,
      address: sessionAddress ?? null,
      stage: flow.current_stage,
      returnToZenInbox: ui.viewMode === "zen",
    });
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      title={`${summary.tooltip} (클릭하여 좌측 Flow 문서 열기/닫기)`}
      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11.5px] font-bold shrink-0 whitespace-nowrap cursor-pointer transition-opacity hover:opacity-90"
      style={
        summary.needsApproval
          ? {
              background: "var(--action-soft)",
              border: "1px solid var(--action-border)",
              color: "var(--action-fg)",
            }
          : {
              background: "var(--accent-soft)",
              border: "1px solid var(--accent-border)",
              color: "var(--accent)",
            }
      }
    >
      <Compass className="w-3.5 h-3.5 shrink-0" />
      <span>{summary.label}</span>
    </button>
  );
});
