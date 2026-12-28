import React, { useEffect, useRef, useState } from "react";
import { Compass, FileText, SkipForward } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import { isPlainShellTerminal, normalizePath } from "../../workers/dashboardLogic";
import { selectWorktreeAiLivenessMask } from "../../utils/flowLiveness";
import { resolveFlowChipSummary, resolveFlowGateActions } from "../../utils/flowMachine";
import {
  dispatchFlowPromptToSession,
  openFlowWorkspace,
  withFlowPaneDispatchGuard,
} from "../../utils/flowWorkspace";
import { acknowledgeReadySession } from "../../utils/sessionAck";
import { flowPrepareStagePrompt } from "../../services/tauriFlowBridge";

interface FlowZenGateBannerProps {
  projectId: string | null;
  projectName: string;
  worktreePath: string;
  branch: string;
  sessionAddress: string;
  omitPrPrefix?: boolean;
}

/**
 * O(1) Flow gate bridge embedded cleanly inside `ZenHeroCard`.
 * Lets the user open the `Alt+W` Flow document approval view in 1 click,
 * or immediately skip Self-Review to PR right from the Zen card when Build finishes.
 */
export const FlowZenGateBanner = React.memo(function FlowZenGateBanner({
  projectId,
  projectName,
  worktreePath,
  branch,
  sessionAddress,
  omitPrPrefix = false,
}: FlowZenGateBannerProps) {
  const normWt = normalizePath(worktreePath);
  const flow = useFlowStore((s) => s.flowsByWorktree[normWt] ?? null);
  const livenessMask = useAppStore((s) => {
    if (!flow) return 0 as const;
    return selectWorktreeAiLivenessMask(s.terminals, sessionAddress, normWt);
  });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (!flow || !projectId) return null;

  const isAiRunning = livenessMask === 2;
  const hasLiveAiSession = livenessMask >= 1;
  const summary = resolveFlowChipSummary(flow, {
    isAiRunning,
    hasLiveAiSession,
    omitPrPrefix,
  });
  const isBuildGate =
    flow.current_stage === "build" &&
    flow.stages.build?.status === "awaiting_approval" &&
    !isAiRunning;

  const gatePreview = isBuildGate ? resolveFlowGateActions(flow) : null;
  const quickBuildTarget =
    flow.preset === "hotfix" && gatePreview?.primary?.targetStage === "pr"
      ? gatePreview.primary
      : gatePreview?.skip ?? null;

  const handleQuickSkipReviewToPr = async () => {
    if (busyRef.current) return;
    const gate = resolveFlowGateActions(flow);
    const useHotfixPrimary =
      flow.preset === "hotfix" && gate.primary?.targetStage === "pr";
    const quickTargetStage = useHotfixPrimary
      ? gate.primary?.targetStage ?? "pr"
      : gate.skip?.targetStage ?? "pr";
    const quickPromptKind = useHotfixPrimary
      ? gate.primary?.promptKind ?? "pr_create"
      : gate.skip?.promptKind ?? "pr_create";
    if (
      selectWorktreeAiLivenessMask(
        useAppStore.getState().terminals,
        sessionAddress,
        normWt
      ) === 2
    ) {
      useUiStore
        .getState()
        .showToast("AI가 현재 작업 중입니다. 완료 후 진행해 주세요.", "info", 2400);
      return;
    }
    busyRef.current = true;
    if (mountedRef.current) setBusy(true);
    try {
      await withFlowPaneDispatchGuard(async () => {
        const prepared = await flowPrepareStagePrompt({
          project_id: projectId,
          worktree_path: worktreePath,
          kind: quickPromptKind,
          target_stage: quickTargetStage,
          mark_current: "done",
          session_mode: "same_session",
        });
        useFlowStore.getState().upsertFlow(worktreePath, prepared.state);
        const dispatchedAddr = await dispatchFlowPromptToSession({
          projectId,
          worktreePath,
          branch,
          currentAddress: sessionAddress,
          promptInstruction: prepared.prompt_instruction,
          sessionMode: "same_session",
        });
        const allSessions = useAppStore.getState().computed.allSessions;
        const matched =
          (dispatchedAddr
            ? allSessions.find(
                (s) =>
                  s.address === dispatchedAddr && !isPlainShellTerminal(s.terminal)
              )
            : undefined) ??
          allSessions.find(
            (s) =>
              normalizePath(s.worktreePath) === normWt &&
              !isPlainShellTerminal(s.terminal)
          );
        if (matched) {
          acknowledgeReadySession(matched, {
            playSfx: false,
            incrementDailyCount: true,
            showFeedbackToast: false,
          });
        }
        useUiStore
          .getState()
          .showToast(
            "자체 리뷰를 스킵하고 PR 생성을 시작했습니다.",
            "success",
            2800
          );
      });
    } catch (err) {
      useUiStore.getState().showToast(String(err), "error");
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <div
      className="px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-2 flex-wrap"
      style={{
        background:
          summary.tone === "warn"
            ? "var(--warn-soft)"
            : summary.needsApproval
            ? "var(--accent-soft)"
            : "var(--pill-bg)",
        border: `1px solid ${
          summary.tone === "warn"
            ? "var(--warn-border)"
            : summary.needsApproval
            ? "var(--accent-border)"
            : "var(--pill-border)"
        }`,
      }}
    >
      <div className="flex items-center gap-2 min-w-0">
        <Compass
          className="w-3.5 h-3.5 shrink-0"
          style={{
            color: summary.tone === "warn" ? "var(--warn-fg)" : "var(--accent)",
          }}
        />
        <span
          className="text-[11px] font-extrabold shrink-0"
          style={{
            color: summary.tone === "warn" ? "var(--warn-fg)" : "var(--accent)",
          }}
        >
          Flow · {summary.label}
        </span>
        {flow.goal.trim().length > 0 && (
          <span
            className="text-[11px] truncate"
            style={{ color: "var(--text-secondary)" }}
            title={flow.goal}
          >
            {flow.goal}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {isBuildGate && quickBuildTarget && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleQuickSkipReviewToPr()}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
            style={{ color: "var(--text-secondary)" }}
            title={quickBuildTarget.label}
          >
            <SkipForward className="w-3 h-3 shrink-0" />
            <span>
              {busy
                ? "전달 중…"
                : flow.preset === "hotfix" && quickBuildTarget.targetStage === "pr"
                ? "PR 생성 (Hotfix)"
                : quickBuildTarget.targetStage === "pr"
                ? "리뷰 스킵 → PR"
                : quickBuildTarget.label}
            </span>
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            openFlowWorkspace({
              projectId,
              projectName,
              worktreePath,
              branch,
              address: sessionAddress,
              stage: flow.current_stage,
              returnToZenInbox: true,
            })
          }
          className="jjdr-primary-btn inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer disabled:opacity-40"
        >
          <FileText className="w-3 h-3 shrink-0" />
          <span>문서 · 결재 (Alt+W)</span>
        </button>
      </div>
    </div>
  );
});
