import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import {
  getFlowStageDocFile,
  getFlowStageRecord,
  resolveFlowGateActions,
} from "../../utils/flowMachine";
import {
  getEffectiveFlowPipeline,
  getFlowStageDescriptor,
  getNextActiveStage,
} from "../../utils/flowRegistry";
import { syncFlowStageDocInLeftPane } from "../../utils/flowWorkspace";
import {
  isFlowStageInterrupted,
  resolveFlowPaneMode,
} from "../../utils/flowViewState";
import { useFlowDispatchHandoff } from "../../hooks/useFlowDispatchHandoff";
import { useFlowPaneActions } from "../../hooks/useFlowPaneActions";
import { useFlowStageDocSync } from "../../hooks/useFlowStageDocSync";
import { flowFindCandidateDocs } from "../../services/tauriFlowBridge";
import { isPlainShellTerminal, normalizePath } from "../../workers/dashboardLogic";
import type { TerminalInfo } from "../../types/domain";
import {
  FLOW_STAGE_NOTE_CREATING_PR,
  FLOW_STAGE_NOTE_DRAFTING_PR,
  type FlowCandidateDoc,
  type FlowStageId,
  type FlowState,
} from "../../types/flow";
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

function sameCandidateDocs(
  a: readonly FlowCandidateDoc[],
  b: readonly FlowCandidateDoc[]
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].relative_path !== b[i].relative_path ||
      a[i].updated_ms !== b[i].updated_ms ||
      a[i].size_bytes !== b[i].size_bytes ||
      (a[i].title_preview ?? null) !== (b[i].title_preview ?? null)
    ) {
      return false;
    }
  }
  return true;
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

  const project = useAppStore((s) =>
    s.projects.find((p) => p.id === projectId)
  );

  const normWt = normalizePath(worktreePath);
  const aiLivenessMask = useAppStore((s) =>
    selectWorktreeAiLivenessMask(s.terminals, attachedAddress, normWt)
  );
  const worktreeDirtyCount = useAppStore((s) => {
    const wts = s.worktreesByProject[projectId];
    if (!wts) return 0;
    for (const wt of wts) {
      if (normalizePath(wt.path) === normWt) return wt.dirty_count ?? 0;
    }
    return 0;
  });
  const isAiRunning = aiLivenessMask === 2;
  const hasLiveAiSession = aiLivenessMask > 0;

  const viewingStage: FlowStageId = activeWs?.viewingStage ?? flow.current_stage;
  const viewingDesc = getFlowStageDescriptor(viewingStage, flow);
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
  const [candidateDocs, setCandidateDocs] = useState<FlowCandidateDoc[]>([]);

  const expectedDocFile =
    viewingDesc.capabilities.canPeekApprovedPlan && peekPlanDuringBuild
      ? getFlowStageDocFile("plan")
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
    setCandidateDocs((prev) => (prev.length === 0 ? prev : []));
  }, [normWt]);

  useEffect(() => {
    setPeekPlanDuringBuild(false);
    setExplicitDocPreview(false);
    const desc = getFlowStageDescriptor(viewingStage, flow);
    if (!desc.inspectDoc) setSelfReviewNeedsFix(false);
    if (desc.docRole !== "optional_draft") {
      setPrDraftExists(false);
    }
  }, [viewingStage, normWt, flow.custom_stages]);

  const effectiveAiRunning = isAiRunning || dispatchPending;
  const prevCurrentStageRef = useRef(flow.current_stage);
  useEffect(() => {
    const prevStage = prevCurrentStageRef.current;
    prevCurrentStageRef.current = flow.current_stage;
    if (prevStage === "pr" && flow.current_stage !== "pr") {
      if (effectiveAiRunning && flow.current_stage === "code_review") {
        setFinishingPrCreate(true);
      }
      if (useFlowStore.getState().activeFlowWorkspace?.viewingStage === "pr") {
        setViewingFlowStage(flow.current_stage);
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
    Boolean(viewingDesc.capabilities.supportsGoalEntry) &&
    (!flow.goal.trim() || planRec.status === "pending" || editingGoal);

  const hasApprovedPlanRef =
    Boolean(viewingDesc.capabilities.canPeekApprovedPlan) &&
    Boolean(planRec.doc_updated_ms || planRec.status === "done");

  const viewingStatus = viewingRec.status;
  const viewingDocUpdatedMs = viewingRec.doc_updated_ms ?? 0;
  const viewingDocRevision = viewingRec.doc_revision ?? 0;
  const isCreatingPr =
    viewingDesc.docRole === "optional_draft" &&
    flow.pr_number == null &&
    viewingRec.note === FLOW_STAGE_NOTE_CREATING_PR;
  const isWorkspaceStage = Boolean(viewingDesc.capabilities.usesDedicatedWorkspace);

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
    handleRunCurrentStagePrompt,
    handleResumeInterruptedStage,
    handleDispatchPrFixPrompt,
    handleGeneratePrSummary,
    handleRequestSyncStageDoc,
    handleSyncStageToNextDone,
    handleImportCandidateDoc,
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
    customStages: flow.custom_stages,
  });

  useFlowStageDocSync({
    worktreePath,
    projectName,
    viewingStage,
    customStages: flow.custom_stages,
    viewingStatus,
    viewingDocUpdatedMs,
    viewingDocRevision,
    docVersionTick,
    currentDocFilename,
    prNumber: flow.pr_number,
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

  // Idea A: Discover recently modified worktree Markdown files ONLY when an active doc_gate
  // settles in decision_hero without its expected `.jjdr-flow/<doc>` artifact (0-cost otherwise).
  const viewingStageStartedMs = viewingRec.started_ms ?? flow.created_ms ?? 0;
  const shouldProbeCandidateDocs =
    paneMode === "decision_hero" &&
    isViewingCurrentStage &&
    viewingDesc.kind === "doc_gate" &&
    viewingStatus === "active" &&
    !hasMarkdownDoc &&
    !effectiveAiRunning;
  useEffect(() => {
    if (!shouldProbeCandidateDocs) {
      setCandidateDocs((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    let cancelled = false;
    void flowFindCandidateDocs(worktreePath, viewingStage, viewingStageStartedMs)
      .then((found) => {
        if (!cancelled) {
          setCandidateDocs((prev) => (sameCandidateDocs(prev, found) ? prev : found));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCandidateDocs((prev) => (prev.length === 0 ? prev : []));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    shouldProbeCandidateDocs,
    worktreePath,
    viewingStage,
    viewingStageStartedMs,
    docVersionTick,
    flow.waiting_for_answer,
    worktreeDirtyCount,
  ]);

  const nextStageAfterPlan = getNextActiveStage(flow, "plan") ?? "build";
  const nextStageAfterPlanLabel = getFlowStageDescriptor(
    nextStageAfterPlan,
    flow
  ).shortLabel;
  const pipelinePreviewLabels = useMemo(
    () =>
      getEffectiveFlowPipeline(flow).map(
        (s) => getFlowStageDescriptor(s, flow).shortLabel
      ),
    [flow]
  );

  // Stable callbacks for React.memo children (zero inline arrows in JSX)
  const handleOpenPipelineConfig = useCallback(() => {
    useFlowStore
      .getState()
      .setPipelineConfigTarget({ projectId, worktreePath });
  }, [projectId, worktreePath]);
  const handleSkipPlan = useCallback(
    () => void handleSkipToStage(nextStageAfterPlan),
    [handleSkipToStage, nextStageAfterPlan]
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
      getEffectiveFlowPipeline(flow).filter((s) => {
        if (s === viewingStage) return false;
        const f = getFlowStageDocFile(s, flow);
        const rec = getFlowStageRecord(flow, s);
        return Boolean(f && (rec.doc_updated_ms || rec.status === "done"));
      }),
    [flow, viewingStage]
  );

  const prWorkingMode: FlowPrWorkingMode | undefined =
    viewingStage === "pr"
      ? viewingRec.note === FLOW_STAGE_NOTE_DRAFTING_PR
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
    viewingDesc.capabilities.canPeekApprovedPlan && peekPlanDuringBuild
      ? getFlowStageDocFile("plan")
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
        onOpenPipelineConfig={handleOpenPipelineConfig}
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
            skipNextLabel={nextStageAfterPlanLabel}
            pipelinePreviewLabels={pipelinePreviewLabels}
            onStartPlan={handleStartPlanWithGoal}
            onSkipToBuild={handleSkipPlan}
            onCancelEdit={handleCancelEditGoal}
            onOpenPipelineConfig={handleOpenPipelineConfig}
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
              viewingDesc.capabilities.supportsGoalEntry && flow.goal.trim()
                ? handleStartPlanAgain
                : viewingDesc.capabilities.enterPromptKind
                ? handleRunCurrentStagePrompt
                : undefined
            }
            onForceSkip={handleRunSkip}
          />
        ) : paneMode === "markdown_viewer" ? (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <FlowGateActionBar
              model={gateModel}
              flow={flow}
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
            primaryAdvanceLabel={gateModel.primary?.label}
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
            hasLiveAiSession={hasLiveAiSession}
            dirtyCount={worktreeDirtyCount}
            candidateDocs={candidateDocs}
            model={gateModel}
            busy={busy}
            hasApprovedPlanRef={hasApprovedPlanRef}
            completedDocStages={completedDocStages}
            onRunPrimary={runPrimaryAction}
            onRunSecondaryPrDraft={handleRunSecondaryPrDraft}
            onRunSkip={handleRunSkip}
            onRunLocalVerify={handleRunLocalVerify}
            onStartPlanAgain={handleStartPlanAgain}
            onRunCurrentStagePrompt={handleRunCurrentStagePrompt}
            onResumeInterrupted={handleResumeInterruptedStage}
            onRequestSyncStageDoc={handleRequestSyncStageDoc}
            onStartEditDoc={handleStartEditDoc}
            onSyncToNextDone={handleSyncStageToNextDone}
            onImportCandidateDoc={handleImportCandidateDoc}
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
