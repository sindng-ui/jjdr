import { useEffect, useRef } from "react";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import { readTextFile } from "../services/tauriBridge";
import { flowCheckStageDoc } from "../services/tauriFlowBridge";
import { buildFlowDocAbsPath } from "../utils/flowMachine";
import {
  getFlowStageDescriptor,
  inspectFlowStageDoc,
} from "../utils/flowRegistry";
import {
  invalidateFlowDocSync,
  syncFlowStageDocInLeftPane,
} from "../utils/flowWorkspace";
import type { FlowPaneMode } from "../utils/flowViewState";
import type {
  FlowCustomStageSpec,
  FlowStageId,
  FlowStageStatus,
} from "../types/flow";

export interface UseFlowStageDocSyncInput {
  worktreePath: string;
  projectName: string;
  viewingStage: FlowStageId;
  customStages?: readonly FlowCustomStageSpec[] | null;
  viewingStatus: FlowStageStatus;
  viewingDocUpdatedMs: number;
  viewingDocRevision: number;
  docVersionTick: number;
  currentDocFilename: string | null;
  prNumber: number | null | undefined;
  needsGoalEntry: boolean;
  isCreatingPr: boolean;
  isWorkspaceStage: boolean;
  explicitDocPreview: boolean;
  hasApprovedPlanRef: boolean;
  peekPlanDuringBuild: boolean;
  isViewingCurrentStage: boolean;
  isAiRunning: boolean;
  dispatchPending: boolean;
  paneMode: FlowPaneMode;
  setDocSyncResolved: (v: boolean) => void;
  setPeekPlanDuringBuild: (v: boolean) => void;
  setExplicitDocPreview: (v: boolean) => void;
  setPrDraftExists: (v: boolean) => void;
  setSelfReviewNeedsFix: (v: boolean) => void;
  openStageDocIfReady: (res: {
    exists: boolean;
    non_empty: boolean;
    abs_path?: string | null;
  }) => void;
}

/**
 * Capability-driven stage document synchronizer for `FlowLeftPaneShell`:
 * 1. Syncs the left-pane Markdown viewer whenever stage/version/doc-meta changes & runs `inspectFlowStageDoc`.
 * 2. Re-checks stage doc on `isAiRunning: true -> false` edge transitions.
 * 3. Runs a foreground-only 2.5s safety poll when `working_hero` waits for a doc while AI appears idle.
 */
export function useFlowStageDocSync({
  worktreePath,
  projectName,
  viewingStage,
  customStages,
  viewingStatus,
  viewingDocUpdatedMs,
  viewingDocRevision,
  docVersionTick,
  currentDocFilename,
  prNumber,
  needsGoalEntry,
  isCreatingPr,
  isWorkspaceStage,
  explicitDocPreview,
  hasApprovedPlanRef,
  peekPlanDuringBuild,
  isViewingCurrentStage,
  isAiRunning,
  dispatchPending,
  paneMode,
  setDocSyncResolved,
  setPeekPlanDuringBuild,
  setExplicitDocPreview,
  setPrDraftExists,
  setSelfReviewNeedsFix,
  openStageDocIfReady,
}: UseFlowStageDocSyncInput): void {
  const showToast = useUiStore((s) => s.showToast);

  // 1. Sync doc viewer & run stage-specific markdown inspection when stage/meta changes
  useEffect(() => {
    let cancelled = false;
    setDocSyncResolved(false);
    const desc = getFlowStageDescriptor(
      viewingStage,
      customStages ? { custom_stages: customStages } : null
    );

    void (async () => {
      if (
        needsGoalEntry ||
        isCreatingPr ||
        (desc.kind === "action_gate" && !peekPlanDuringBuild) ||
        (isWorkspaceStage && !explicitDocPreview)
      ) {
        invalidateFlowDocSync();
        if (useUiStore.getState().markdownViewerTarget) {
          useUiStore.getState().setMarkdownViewerTarget(null);
        }
        if (desc.docRole === "optional_draft") setPrDraftExists(false);
        if (!cancelled) setDocSyncResolved(true);
        return;
      }

      const docStageToShow: FlowStageId =
        desc.capabilities.canPeekApprovedPlan && hasApprovedPlanRef
          ? "plan"
          : viewingStage;
      const opened = await syncFlowStageDocInLeftPane(
        worktreePath,
        projectName,
        docStageToShow
      );
      if (cancelled) return;

      if (desc.capabilities.canPeekApprovedPlan && peekPlanDuringBuild && !opened) {
        setPeekPlanDuringBuild(false);
        showToast("승인된 계획서(01-plan.md) 파일을 찾지 못했습니다.", "info", 2400);
      }
      if (isWorkspaceStage && explicitDocPreview && !opened) {
        setExplicitDocPreview(false);
        showToast("해당 단계 문서를 찾지 못했습니다.", "info", 2400);
      }
      if (desc.docRole === "optional_draft") {
        setPrDraftExists(prNumber == null && opened);
      }
      if (desc.inspectDoc && desc.docFile && opened) {
        const abs = buildFlowDocAbsPath(worktreePath, desc.docFile);
        const content = await readTextFile(abs)
          .then((r) => r.content)
          .catch(() => null);
        if (!cancelled) {
          setSelfReviewNeedsFix(
            inspectFlowStageDoc(
              viewingStage,
              content,
              customStages ? { custom_stages: customStages } : null
            ).needsFix
          );
        }
      } else if (desc.inspectDoc) {
        setSelfReviewNeedsFix(false);
      }
      if (!cancelled) setDocSyncResolved(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [
    worktreePath,
    projectName,
    viewingStage,
    customStages,
    docVersionTick,
    viewingStatus,
    viewingDocUpdatedMs,
    viewingDocRevision,
    needsGoalEntry,
    isCreatingPr,
    isWorkspaceStage,
    explicitDocPreview,
    prNumber,
    hasApprovedPlanRef,
    peekPlanDuringBuild,
    setDocSyncResolved,
    setPeekPlanDuringBuild,
    setExplicitDocPreview,
    setPrDraftExists,
    setSelfReviewNeedsFix,
    showToast,
  ]);

  // 2. Check stage doc immediately when AI transitions from running -> idle
  //    Scoped by `(worktreePath, viewingStage)` so switching worktrees never fires a bogus edge,
  //    and skips `action_gate` (handled with grace confirmation by `useFlowSync`).
  const prevAiRunStateRef = useRef<{
    wt: string;
    stage: FlowStageId;
    running: boolean;
  }>({ wt: worktreePath, stage: viewingStage, running: isAiRunning });
  useEffect(() => {
    const prev = prevAiRunStateRef.current;
    const sameContext = prev.wt === worktreePath && prev.stage === viewingStage;
    const wasRunning = sameContext && prev.running;
    prevAiRunStateRef.current = {
      wt: worktreePath,
      stage: viewingStage,
      running: isAiRunning,
    };
    const desc = getFlowStageDescriptor(
      viewingStage,
      customStages ? { custom_stages: customStages } : null
    );
    if (
      !wasRunning ||
      isAiRunning ||
      !isViewingCurrentStage ||
      isCreatingPr ||
      desc.kind === "action_gate" ||
      !desc.capabilities.supportsDocCheckOnAiIdle
    ) {
      return;
    }
    let cancelled = false;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    void flowCheckStageDoc(worktreePath, viewingStage, {
      markWaitingIfMissing: false,
    })
      .then((res) => {
        if (cancelled) return;
        useFlowStore.getState().upsertFlow(worktreePath, res.state);
        if (desc.capabilities.autoOpenDocOnComplete && res.exists && res.non_empty) {
          openStageDocIfReady(res);
          return;
        }
        // Single 800ms read-only recheck catches Windows NTFS flush latency after AI turn end
        if (desc.kind === "doc_gate" && desc.capabilities.autoOpenDocOnComplete) {
          flushTimer = setTimeout(() => {
            flushTimer = null;
            if (cancelled) return;
            void flowCheckStageDoc(worktreePath, viewingStage, {
              markWaitingIfMissing: false,
            })
              .then((recheck) => {
                if (cancelled) return;
                useFlowStore.getState().upsertFlow(worktreePath, recheck.state);
                openStageDocIfReady(recheck);
              })
              .catch(() => {});
          }, 800);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    };
  }, [
    isAiRunning,
    isViewingCurrentStage,
    isCreatingPr,
    viewingStage,
    customStages,
    worktreePath,
    openStageDocIfReady,
  ]);

  // 3. Foreground-only safety poll when waiting for doc creation on working_hero (2.5s)
  //    or when an active doc_gate sits in decision_hero without its doc yet (4s).
  //    Always uses `markWaitingIfMissing: false` so polling never pollutes `waiting_for_answer`.
  useEffect(() => {
    const desc = getFlowStageDescriptor(
      viewingStage,
      customStages ? { custom_stages: customStages } : null
    );
    const pollWorkingHero = paneMode === "working_hero";
    const pollMissingDocDecision =
      paneMode === "decision_hero" &&
      isViewingCurrentStage &&
      viewingStatus === "active" &&
      desc.kind === "doc_gate";
    if (
      (!pollWorkingHero && !pollMissingDocDecision) ||
      isAiRunning ||
      dispatchPending ||
      isCreatingPr ||
      !currentDocFilename
    ) {
      return;
    }
    const intervalMs = pollWorkingHero ? 2_500 : 4_000;
    let cancelled = false;
    let inFlight = false;
    const timer = setInterval(() => {
      if (
        cancelled ||
        inFlight ||
        (typeof document !== "undefined" &&
          (document.hidden ||
            document.documentElement.dataset.jjdrIdle === "true")) ||
        useUiStore.getState().mainInBackground
      ) {
        return;
      }
      inFlight = true;
      void flowCheckStageDoc(worktreePath, viewingStage, {
        markWaitingIfMissing: false,
      })
        .then((res) => {
          if (cancelled) return;
          useFlowStore.getState().upsertFlow(worktreePath, res.state);
          openStageDocIfReady(res);
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    }, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [
    paneMode,
    isViewingCurrentStage,
    viewingStatus,
    customStages,
    isAiRunning,
    dispatchPending,
    isCreatingPr,
    currentDocFilename,
    worktreePath,
    viewingStage,
    openStageDocIfReady,
  ]);
}
