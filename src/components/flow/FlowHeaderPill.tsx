import React from "react";
import { Compass } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import { normalizePath } from "../../workers/dashboardLogic";
import { selectWorktreeAiLivenessMask } from "../../utils/flowLiveness";
import { resolveFlowChipSummary } from "../../utils/flowMachine";
import { openFlowWorkspace } from "../../utils/flowWorkspace";
import { closeDocTerminalSplitMode } from "../../utils/docSplitWorkspace";

interface FlowHeaderPillProps {
  projectId?: string | null;
  projectName?: string | null;
  worktreePath?: string | null;
  branch?: string | null;
  sessionAddress?: string | null;
  omitPrPrefix?: boolean;
}

const PILL_TONE_STYLE: Record<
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
  omitPrPrefix = false,
}: FlowHeaderPillProps) {
  const normWt = worktreePath ? normalizePath(worktreePath) : "";
  const flow = useFlowStore((s) =>
    normWt ? s.flowsByWorktree[normWt] ?? null : null
  );
  const livenessMask = useAppStore((s) => {
    if (!flow || !normWt) return 0 as const;
    return selectWorktreeAiLivenessMask(
      s.terminals,
      sessionAddress ?? null,
      normWt
    );
  });

  if (!flow || !projectId || !worktreePath) return null;

  const isAiRunning = livenessMask === 2;
  const hasLiveAiSession = livenessMask >= 1;
  const summary = resolveFlowChipSummary(flow, {
    isAiRunning,
    hasLiveAiSession,
    omitPrPrefix,
  });

  const handleClick = () => {
    const ui = useUiStore.getState();
    const activeWs = useFlowStore.getState().activeFlowWorkspace;
    if (
      ui.docTerminalSplitMode &&
      activeWs &&
      normalizePath(activeWs.worktreePath) === normWt &&
      !activeWs.browseAllFiles
    ) {
      closeDocTerminalSplitMode();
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
      style={PILL_TONE_STYLE[summary.tone] ?? PILL_TONE_STYLE.run}
    >
      {isAiRunning ? (
        <span
          className="jjdr-run-spinner jjdr-run-spinner-xs"
          aria-hidden="true"
        />
      ) : (
        <Compass className="w-3.5 h-3.5 shrink-0" />
      )}
      <span>{summary.label}</span>
    </button>
  );
});
