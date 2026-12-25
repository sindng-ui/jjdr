import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import { readTextFile } from "../../services/tauriBridge";
import { flowCheckStageDoc } from "../../services/tauriFlowBridge";
import {
  buildFlowDocAbsPath,
  detectSelfReviewNeedsFix,
  FLOW_STAGE_ORDER,
  getFlowStageDocFile,
  getFlowStageRecord,
  resolveFlowGateActions,
} from "../../utils/flowMachine";
import {
  invalidateFlowDocSync,
  syncFlowStageDocInLeftPane,
} from "../../utils/flowWorkspace";
import {
  isFlowStageInterrupted,
  resolveFlowPaneMode,
} from "../../utils/flowViewState";
import { useFlowDispatchHandoff } from "../../hooks/useFlowDispatchHandoff";
import { useFlowPaneActions } from "../../hooks/useFlowPaneActions";
import { isPlainShellTerminal, normalizePath } from "../../workers/dashboardLogic";
import type { TerminalInfo } from "../../types/domain";
import type { FlowStageId, FlowState } from "../../types/flow";
import { FlowStepperHeader } from "./FlowStepperHeader";
import { FlowDocEditor } from "./FlowDocEditor";
import { FlowGateActionBar } from "./FlowGateActionBar";
import { FlowPlanGoalCard } from "./FlowPlanGoalCard";
import { FlowWorkingHero, type FlowPrWorkingMode } from "./FlowWorkingHero";
import {
  FlowDecisionHeroCard,
  type FlowPrReviewState,
} from "./FlowDecisionHeroCard";
import { FlowCodeReviewWorkspace } from "./FlowCodeReviewWorkspace";
import { FlowCleanupWorkspace } from "./FlowCleanupWorkspace";
import { selectWorktreeAuthoredReview } from "../../utils/worktreeReviewStatus";

const MarkdownViewerModal = lazy(() =>
  import("../modals/MarkdownViewerModal").then((m) => ({ default: m.MarkdownViewerModal }))
);
const CodeViewerModal = lazy(() =>
  import("../modals/CodeViewerModal").then((m) => ({ default: m.CodeViewerModal }))
);

function terminalBelongsToWorktree(term: TerminalInfo, normWt: string): boolean {
  if (!normWt) return false;
  const labelWt = term.labels?.["jjdr.worktree"]
    ? normalizePath(term.labels["jjdr.worktree"])
    : "";
  if (labelWt === normWt) return true;
  const cwdWt = term.cwd ? normalizePath(term.cwd) : "";
  return cwdWt === normWt;
}

/**
 * Single zero-allocation primitive liveness bitmask for a specific Flow worktree:
 * 0 = no live AI session, 1 = live idle AI session, 2 = live running AI session.
 * Strictly scopes `attached` fast-path to `normWt` so switching the right drawer
 * to another worktree never contaminates this Flow's running/interrupted state.
 */
function selectWorktreeAiLivenessMask(
  terminals: Record<string, TerminalInfo>,
  attachedAddress: string | null,
  normWt: string
): 0 | 1 | 2 {
  if (!normWt) return 0;
  let mask: 0 | 1 | 2 = 0;
  const attached = attachedAddress ? terminals[attachedAddress] : undefined;
  if (
    attached &&
    attached.state === "live" &&
    !isPlainShellTerminal(attached) &&
    terminalBelongsToWorktree(attached, normWt)
  ) {
    const st = (attached.status?.state ?? "").toLowerCase();
    if (st === "working" || st === "running") return 2;
    mask = 1;
  }
  for (const addr in terminals) {
    const term = terminals[addr];
    if (!term || term.state !== "live" || isPlainShellTerminal(term)) continue;
    if (!terminalBelongsToWorktree(term, normWt)) continue;
    const st = (term.status?.state ?? "").toLowerCase();
    if (st === "working" || st === "running") return 2;
    mask = 1;
  }
  return mask;
}

interface FlowLeftPaneShellProps {
  flow: FlowState;
  worktreePath: string;
  projectId: string;
  projectName: string;
  branch: string;
}

export const FlowLeftPaneShell = React.memo(function FlowLeftPaneShell({
  flow,
  worktreePath,
  projectId,
  projectName,
  branch,
}: FlowLeftPaneShellProps) {
  const activeWs = useFlowStore((s) => s.activeFlowWorkspace);
  const setViewingFlowStage = useFlowStore((s) => s.setViewingFlowStage);
  const setFlowEditingDoc = useFlowStore((s) => s.setFlowEditingDoc);
  const hasCodeDoc = useUiStore((s) => s.codeViewerTarget !== null);
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const showToast = useUiStore((s) => s.showToast);

  const project = useAppStore((s) =>
    s.projects.find((p) => p.id === projectId)
  );

  const normWt = normalizePath(worktreePath);
  const aiLivenessMask = useAppStore((s) =>
    selectWorktreeAiLivenessMask(s.terminals, attachedAddress, normWt)
  );
  const isAiRunning = aiLivenessMask === 2;
  const hasLiveAiSession = aiLivenessMask > 0;

  const viewingStage: FlowStageId = activeWs?.viewingStage ?? flow.current_stage;
  const editingDoc = Boolean(activeWs?.editingDoc);
  const docVersionTick = activeWs?.docVersionTick ?? 0;
  const isViewingCurrentStage = viewingStage === flow.current_stage;

  const prReviewState: FlowPrReviewState = useAppStore((s) => {
    if (viewingStage !== "code_review" || flow.pr_number == null) return "none";
    const review = selectWorktreeAuthoredReview(s, {
      isMain: false,
      isAutoReview: false,
      project,
      branch,
      prNumber: flow.pr_number,
      prUrl: flow.pr_url,
    });
    const assignments = review?.assignments ?? [];
    if (assignments.length === 0) return "none";
    if (
      assignments.some(
        (a) => a.status === "changes_requested" || a.status === "commented"
      )
    ) {
      return "feedback";
    }
    if (assignments.every((a) => a.status === "approved")) {
      return "approved";
    }
    return "waiting";
  });

  const [editingGoal, setEditingGoal] = useState(false);
  const [peekPlanDuringBuild, setPeekPlanDuringBuild] = useState(false);
  const [explicitDocPreview, setExplicitDocPreview] = useState(false);
  const [finishingPrCreate, setFinishingPrCreate] = useState(false);
  const [feedbackDispatchActive, setFeedbackDispatchActive] = useState(false);
  const [docSyncResolved, setDocSyncResolved] = useState(false);
  const [editorInitialContent, setEditorInitialContent] = useState("");
  const [selfReviewNeedsFix, setSelfReviewNeedsFix] = useState(false);
  const [prDraftExists, setPrDraftExists] = useState(false);

  const expectedDocFile =
    viewingStage === "build" && peekPlanDuringBuild
      ? "01-plan.md"
      : getFlowStageDocFile(viewingStage, flow);
  const expectedRelPath = expectedDocFile
    ? `.jjdr-flow/${expectedDocFile}`
    : null;
  const hasMarkdownDoc = useUiStore((s) => {
    const t = s.markdownViewerTarget;
    if (!t || !expectedRelPath) return false;
    return (
      normalizePath(t.rootPath) === normWt &&
      t.relativePath === expectedRelPath
    );
  });
  const { dispatchPending, beginDispatchHandoff, clearDispatchHandoff } =
    useFlowDispatchHandoff(worktreePath, isAiRunning);

  // Ensure activeFlowWorkspace is always seeded whenever FlowLeftPaneShell is mounted
  useEffect(() => {
    const cur = useFlowStore.getState().activeFlowWorkspace;
    if (!cur || normalizePath(cur.worktreePath) !== normWt) {
      useFlowStore.getState().setActiveFlowWorkspace({
        worktreePath,
        projectId,
        projectName,
        branch,
        viewingStage: flow.current_stage,
        browseAllFiles: false,
        editingDoc: false,
        docVersionTick: 0,
        returnToZenInbox: useUiStore.getState().viewMode === "zen",
        openedAtMs: Date.now(),
      });
    }
  }, [normWt, worktreePath, projectId, projectName, branch, flow.current_stage]);

  // Reset transient local states whenever worktree or viewing stage changes
  useEffect(() => {
    setEditingGoal(false);
    setEditorInitialContent("");
    setSelfReviewNeedsFix(false);
    setPrDraftExists(false);
    setExplicitDocPreview(false);
    setFinishingPrCreate(false);
    setFeedbackDispatchActive(false);
  }, [normWt]);

  useEffect(() => {
    setPeekPlanDuringBuild(false);
    setExplicitDocPreview(false);
    if (viewingStage !== "self_review") setSelfReviewNeedsFix(false);
    if (viewingStage !== "pr") setPrDraftExists(false);
  }, [viewingStage, normWt]);

  const effectiveAiRunning = isAiRunning || dispatchPending;
  const prevCurrentStageRef = useRef(flow.current_stage);
  useEffect(() => {
    const prevStage = prevCurrentStageRef.current;
    prevCurrentStageRef.current = flow.current_stage;
    if (prevStage === "pr" && flow.current_stage === "code_review") {
      if (effectiveAiRunning) {
        setFinishingPrCreate(true);
      }
      if (useFlowStore.getState().activeFlowWorkspace?.viewingStage === "pr") {
        setViewingFlowStage("code_review");
      }
    }
  }, [flow.current_stage, effectiveAiRunning, setViewingFlowStage]);

  useEffect(() => {
    if (!effectiveAiRunning) {
      setFinishingPrCreate(false);
      setFeedbackDispatchActive(false);
    }
  }, [effectiveAiRunning]);

  const planRec = getFlowStageRecord(flow, "plan");
  const viewingRec = getFlowStageRecord(flow, viewingStage);
  const needsGoalEntry =
    viewingStage === "plan" &&
    (!flow.goal.trim() || planRec.status === "pending" || editingGoal);

  const hasApprovedPlanRef =
    viewingStage === "build" &&
    Boolean(planRec.doc_updated_ms || planRec.status === "done");

  const viewingStatus = viewingRec.status;
  const viewingDocUpdatedMs = viewingRec.doc_updated_ms ?? 0;
  const viewingDocRevision = viewingRec.doc_revision ?? 0;
  const isCreatingPr =
    viewingStage === "pr" &&
    flow.pr_number == null &&
    viewingRec.note === "creating_pr";
  const isWorkspaceStage =
    viewingStage === "code_review" || viewingStage === "cleanup";

  // Sync doc viewer & verdict when worktree/stage/version OR backend doc metadata changes
  useEffect(() => {
    let cancelled = false;
    setDocSyncResolved(false);
    void (async () => {
      if (
        needsGoalEntry ||
        isCreatingPr ||
        (viewingStage === "build" && !peekPlanDuringBuild) ||
        (isWorkspaceStage && !explicitDocPreview)
      ) {
        invalidateFlowDocSync();
        if (useUiStore.getState().markdownViewerTarget) {
          useUiStore.getState().setMarkdownViewerTarget(null);
        }
        if (viewingStage === "pr") setPrDraftExists(false);
        if (!cancelled) setDocSyncResolved(true);
        return;
      }
      const docStageToShow: FlowStageId =
        viewingStage === "build" && hasApprovedPlanRef ? "plan" : viewingStage;
      const opened = await syncFlowStageDocInLeftPane(
        worktreePath,
        projectName,
        docStageToShow
      );
      if (cancelled) return;
      if (viewingStage === "build" && peekPlanDuringBuild && !opened) {
        setPeekPlanDuringBuild(false);
        showToast("승인된 계획서(01-plan.md) 파일을 찾지 못했습니다.", "info", 2400);
      }
      if (isWorkspaceStage && explicitDocPreview && !opened) {
        setExplicitDocPreview(false);
        showToast("해당 단계 문서를 찾지 못했습니다.", "info", 2400);
      }
      if (viewingStage === "pr") {
        setPrDraftExists(flow.pr_number == null && opened);
      }
      if (viewingStage === "self_review" && opened) {
        const abs = buildFlowDocAbsPath(worktreePath, "02-self-review.md");
        const content = await readTextFile(abs)
          .then((r) => r.content)
          .catch(() => null);
        if (!cancelled) {
          setSelfReviewNeedsFix(detectSelfReviewNeedsFix(content));
        }
      } else if (viewingStage === "self_review") {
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
    docVersionTick,
    viewingStatus,
    viewingDocUpdatedMs,
    viewingDocRevision,
    needsGoalEntry,
    isCreatingPr,
    isWorkspaceStage,
    explicitDocPreview,
    flow.pr_number,
    hasApprovedPlanRef,
    peekPlanDuringBuild,
    showToast,
  ]);

  const gateModel = useMemo(
    () =>
      resolveFlowGateActions(flow, {
        buildPolicy: project?.build_policy ?? null,
        verifyCommand: project?.verify_command ?? null,
        selfReviewNeedsFix,
        prDraftExists,
        hasPrFeedback: prReviewState === "feedback",
      }),
    [
      flow,
      project?.build_policy,
      project?.verify_command,
      selfReviewNeedsFix,
      prDraftExists,
      prReviewState,
    ]
  );

  const currentDocFilename = getFlowStageDocFile(viewingStage, flow);

  const {
    busy,
    handleSelectStage,
    openStageDocIfReady,
    handleSkipToStage,
    handleExportDoc,
    handleBrowseFiles,
    handleExitSplit,
    handleStartEditDoc,
    runPrimaryAction,
    handleSaveEditedDoc,
    handleRunSecondaryDirectPr,
    handleRunSecondaryPrDraft,
    handleRunSkip,
    handleSubmitFeedback,
    handleRunLocalVerify,
    handleStartPlanWithGoal,
    handleResumeInterruptedStage,
    handleDispatchPrFixPrompt,
    handleGeneratePrSummary,
    handleManualDocCheck,
  } = useFlowPaneActions({
    flow,
    worktreePath,
    projectId,
    projectName,
    branch,
    viewingStage,
    isViewingCurrentStage,
    currentDocFilename,
    attachedAddress,
    verifyCommand: project?.verify_command,
    isAiRunning,
    dispatchPending,
    gateModel,
    beginDispatchHandoff,
    clearDispatchHandoff,
    setEditingGoal,
    setEditorInitialContent,
  });

  // Stable callbacks for React.memo children (zero inline arrows in JSX)
  const handleSkipToBuild = useCallback(
    () => void handleSkipToStage("build"),
    [handleSkipToStage]
  );
  const handleSkipToPlan = useCallback(
    () => void handleSkipToStage("plan"),
    [handleSkipToStage]
  );
  const handleCancelEditGoal = useCallback(() => setEditingGoal(false), []);
  const handleOpenEditGoal = useCallback(() => setEditingGoal(true), []);
  const handleCancelEditDoc = useCallback(
    () => setFlowEditingDoc(false),
    [setFlowEditingDoc]
  );
  const handlePeekPlan = useCallback(() => setPeekPlanDuringBuild(true), []);
  const handleReturnToWorking = useCallback(() => {
    setPeekPlanDuringBuild(false);
    setExplicitDocPreview(false);
  }, []);
  const handleOpenExplicitDoc = useCallback(() => setExplicitDocPreview(true), []);
  const handleAdvanceToCleanup = useCallback(() => {
    void runPrimaryAction(
      { mode: "same_session", customAgent: null, label: "같은 세션" },
      false
    );
  }, [runPrimaryAction]);
  const handleDispatchPrFixTracked = useCallback(
    async (prompt: string, label: string) => {
      setFeedbackDispatchActive(true);
      await handleDispatchPrFixPrompt(prompt, label);
    },
    [handleDispatchPrFixPrompt]
  );
  const handleReturnToCurrentStage = useCallback(
    () => setViewingFlowStage(flow.current_stage),
    [setViewingFlowStage, flow.current_stage]
  );
  const handleStartPlanAgain = useCallback(
    () => void handleStartPlanWithGoal(flow.goal, flow.preset),
    [handleStartPlanWithGoal, flow.goal, flow.preset]
  );
  const handleReturnFromCodeViewer = useCallback(() => {
    useUiStore.getState().setCodeViewerTarget(null);
    void syncFlowStageDocInLeftPane(
      worktreePath,
      projectName,
      hasApprovedPlanRef && peekPlanDuringBuild ? "plan" : viewingStage
    );
  }, [worktreePath, projectName, hasApprovedPlanRef, peekPlanDuringBuild, viewingStage]);

  const completedDocStages = useMemo(
    () =>
      FLOW_STAGE_ORDER.filter((s) => {
        if (s === viewingStage) return false;
        const f = getFlowStageDocFile(s, flow);
        const rec = getFlowStageRecord(flow, s);
        return Boolean(f && (rec.doc_updated_ms || rec.status === "done"));
      }),
    [flow, viewingStage]
  );

  const paneMode = resolveFlowPaneMode({
    needsGoalEntry,
    editingDoc,
    hasDocFilename: Boolean(currentDocFilename),
    hasCodeDoc,
    hasMarkdownDoc,
    docSyncResolved,
    explicitDocPreview,
    viewingStage,
    viewingStatus,
    viewingDocUpdatedMs,
    isViewingCurrentStage,
    peekPlanDuringBuild,
    isAiRunning,
    dispatchPending,
    waitingForAnswer: flow.waiting_for_answer,
    hasLiveAiSession,
  });

  const isInterrupted = isFlowStageInterrupted({
    flow,
    viewingStage,
    isViewingCurrentStage,
    isAiRunning,
    dispatchPending,
    hasLiveAiSession,
    hasMarkdownDoc,
  });

  const prevIsAiRunningRef = useRef(isAiRunning);
  useEffect(() => {
    const wasRunning = prevIsAiRunningRef.current;
    prevIsAiRunningRef.current = isAiRunning;
    if (
      !wasRunning ||
      isAiRunning ||
      !isViewingCurrentStage ||
      isCreatingPr ||
      (viewingStage !== "plan" &&
        viewingStage !== "build" &&
        viewingStage !== "self_review" &&
        viewingStage !== "pr" &&
        viewingStage !== "cleanup")
    ) {
      return;
    }
    let cancelled = false;
    void flowCheckStageDoc(worktreePath, viewingStage)
      .then((res) => {
        if (cancelled) return;
        useFlowStore.getState().upsertFlow(worktreePath, res.state);
        if (viewingStage !== "cleanup") {
          openStageDocIfReady(res);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    isAiRunning,
    isViewingCurrentStage,
    isCreatingPr,
    viewingStage,
    worktreePath,
    openStageDocIfReady,
  ]);

  useEffect(() => {
    if (
      paneMode !== "working_hero" ||
      isAiRunning ||
      dispatchPending ||
      isCreatingPr ||
      !currentDocFilename
    ) {
      return;
    }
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
      void flowCheckStageDoc(worktreePath, viewingStage)
        .then((res) => {
          if (cancelled) return;
          useFlowStore.getState().upsertFlow(worktreePath, res.state);
          openStageDocIfReady(res);
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    }, 2_500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [
    paneMode,
    isAiRunning,
    dispatchPending,
    isCreatingPr,
    currentDocFilename,
    worktreePath,
    viewingStage,
    openStageDocIfReady,
  ]);

  const prWorkingMode: FlowPrWorkingMode | undefined =
    viewingStage === "pr"
      ? viewingRec.note === "drafting_pr"
        ? "drafting"
        : "creating"
      : viewingStage === "code_review"
      ? finishingPrCreate
        ? "finishing_create"
        : feedbackDispatchActive || prReviewState === "feedback"
        ? "feedback"
        : "general"
      : undefined;

  const loadingDocName =
    viewingStage === "build" && peekPlanDuringBuild
      ? "01-plan.md"
      : currentDocFilename;

  return (
    <div
      className="flex-1 min-h-0 flex flex-col rounded-[18px] overflow-hidden"
      style={{
        background: "var(--stage-solid)",
        border: "1px solid var(--card-border)",
      }}
    >
      <FlowStepperHeader
        flow={flow}
        viewingStage={viewingStage}
        canExportCurrentDoc={Boolean(currentDocFilename && hasMarkdownDoc)}
        returnToZenInbox={Boolean(activeWs?.returnToZenInbox)}
        busy={busy}
        isAiRunning={effectiveAiRunning}
        onSelectStage={handleSelectStage}
        onSkipToStage={handleSkipToStage}
        onExportDoc={handleExportDoc}
        onBrowseFiles={handleBrowseFiles}
        onExitSplit={handleExitSplit}
      />

      {/* Mutually exclusive center workspace view */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {paneMode === "goal_entry" ? (
          <FlowPlanGoalCard
            worktreePath={worktreePath}
            branch={branch}
            initialGoal={flow.goal}
            initialPreset={flow.preset ?? "full"}
            isEditingExisting={editingGoal && Boolean(flow.goal.trim())}
            isCiOnly={
              (project?.build_policy ?? "").trim().toLowerCase() === "ci_only"
            }
            busy={busy}
            onStartPlan={handleStartPlanWithGoal}
            onSkipToBuild={handleSkipToBuild}
            onCancelEdit={handleCancelEditGoal}
          />
        ) : paneMode === "doc_editor" && currentDocFilename ? (
          <FlowDocEditor
            filename={currentDocFilename}
            initialContent={editorInitialContent}
            canApproveAfterSave={
              isViewingCurrentStage &&
              Boolean(gateModel.primary) &&
              !effectiveAiRunning
            }
            approveLabel={gateModel.primary?.label}
            onSave={handleSaveEditedDoc}
            onCancel={handleCancelEditDoc}
          />
        ) : paneMode === "code_viewer" ? (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div
              className="px-3 py-1.5 flex items-center justify-between text-[11px] shrink-0"
              style={{
                background: "var(--accent-soft)",
                borderBottom: "1px solid var(--accent-border)",
                color: "var(--accent)",
              }}
            >
              <span>코드 참조 열람 중</span>
              <button
                type="button"
                onClick={handleReturnFromCodeViewer}
                className="font-bold hover:underline cursor-pointer"
              >
                ← Flow 문서로 돌아가기 (Esc)
              </button>
            </div>
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <Suspense fallback={null}>
                <CodeViewerModal inlineMode />
              </Suspense>
            </div>
          </div>
        ) : paneMode === "working_hero" ? (
          <FlowWorkingHero
            flow={flow}
            worktreePath={worktreePath}
            stage={viewingStage}
            prWorkingMode={prWorkingMode}
            attachedAddress={attachedAddress}
            hasApprovedPlanRef={hasApprovedPlanRef}
            isAiRunning={effectiveAiRunning}
            skipLabel={gateModel.skip?.label ?? null}
            busy={busy}
            onManualDocCheck={handleManualDocCheck}
            onPeekPlan={handlePeekPlan}
            onRetryPrompt={
              viewingStage === "plan" && flow.goal.trim()
                ? handleStartPlanAgain
                : undefined
            }
            onForceSkip={handleRunSkip}
          />
        ) : paneMode === "markdown_viewer" ? (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <FlowGateActionBar
              model={gateModel}
              worktreePath={worktreePath}
              busy={busy}
              isAiRunning={effectiveAiRunning}
              waitingForStageDoc={false}
              isViewingCurrentStage={isViewingCurrentStage}
              canEditViewingDoc={Boolean(currentDocFilename)}
              onRunPrimary={runPrimaryAction}
              onRunSecondaryDirectPr={handleRunSecondaryDirectPr}
              onRunSecondaryPrDraft={handleRunSecondaryPrDraft}
              onRunSkip={handleRunSkip}
              onSubmitFeedback={handleSubmitFeedback}
              onStartEditDoc={handleStartEditDoc}
              onRunLocalVerify={handleRunLocalVerify}
              onReturnToCurrentStage={handleReturnToCurrentStage}
              onReturnToWorking={
                peekPlanDuringBuild || explicitDocPreview
                  ? handleReturnToWorking
                  : undefined
              }
            />
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <Suspense fallback={null}>
                <MarkdownViewerModal
                  inlineMode
                  embeddedInFlow
                  reloadNonce={docVersionTick}
                />
              </Suspense>
            </div>
          </div>
        ) : paneMode === "loading_doc" ? (
          <div
            className="flex-1 min-h-0 flex items-center justify-center text-xs font-mono-code"
            style={{ color: "var(--text-muted)" }}
          >
            {loadingDocName} 불러오는 중…
          </div>
        ) : viewingStage === "code_review" ? (
          <FlowCodeReviewWorkspace
            flow={flow}
            worktreePath={worktreePath}
            projectId={projectId}
            branch={branch}
            isViewingCurrentStage={isViewingCurrentStage}
            isAiRunning={effectiveAiRunning}
            prReviewState={prReviewState}
            busy={busy}
            completedDocStages={completedDocStages}
            onAdvanceToCleanup={handleAdvanceToCleanup}
            onDispatchPrFixPrompt={handleDispatchPrFixTracked}
            onOpenPrLog={handleOpenExplicitDoc}
            onSelectStage={handleSelectStage}
            onReturnToCurrentStage={handleReturnToCurrentStage}
          />
        ) : viewingStage === "cleanup" ? (
          <FlowCleanupWorkspace
            flow={flow}
            worktreePath={worktreePath}
            projectId={projectId}
            projectName={projectName}
            branch={branch}
            isViewingCurrentStage={isViewingCurrentStage}
            isAiRunning={effectiveAiRunning}
            busy={busy}
            completedDocStages={completedDocStages}
            onGeneratePrSummary={handleGeneratePrSummary}
            onOpenSummaryDoc={handleOpenExplicitDoc}
            onSelectStage={handleSelectStage}
            onSkipToPlan={handleSkipToPlan}
            onReturnToCurrentStage={handleReturnToCurrentStage}
          />
        ) : (
          <FlowDecisionHeroCard
            flow={flow}
            worktreePath={worktreePath}
            viewingStage={viewingStage}
            isViewingCurrentStage={isViewingCurrentStage}
            isInterrupted={isInterrupted}
            isAiRunning={effectiveAiRunning}
            model={gateModel}
            busy={busy}
            hasApprovedPlanRef={hasApprovedPlanRef}
            completedDocStages={completedDocStages}
            onRunPrimary={runPrimaryAction}
            onRunSecondaryPrDraft={handleRunSecondaryPrDraft}
            onRunSkip={handleRunSkip}
            onRunLocalVerify={handleRunLocalVerify}
            onStartPlanAgain={handleStartPlanAgain}
            onResumeInterrupted={handleResumeInterruptedStage}
            onEditGoal={handleOpenEditGoal}
            onManualDocCheck={handleManualDocCheck}
            onPeekPlan={handlePeekPlan}
            onSelectStage={handleSelectStage}
            onSkipToPlan={handleSkipToPlan}
            onReturnToCurrentStage={handleReturnToCurrentStage}
          />
        )}
      </div>
    </div>
  );
});
