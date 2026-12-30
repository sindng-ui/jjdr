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
import { useFlowPrDetection } from "../../hooks/useFlowPrDetection";
import { useFlowStageDocSync } from "../../hooks/useFlowStageDocSync";
import {
  flowFindCandidateDocs,
  flowGetBuildSummary,
} from "../../services/tauriFlowBridge";
import { normalizePath } from "../../workers/dashboardLogic";
import { selectWorktreeAiLivenessMask } from "../../utils/flowLiveness";
import {
  FLOW_STAGE_NOTE_CREATING_PR,
  FLOW_STAGE_NOTE_DRAFTING_PR,
  type FlowBuildFileStat,
  type FlowBuildSummary,
  type FlowCandidateDoc,
  type FlowStageId,
  type FlowState,
} from "../../types/flow";
import { FlowStepperHeader } from "./FlowStepperHeader";
import { FlowAutopilotBanner } from "./FlowAutopilotBanner";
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
import { sameCandidateDocs } from "../../utils/flowPaneDispatchHelpers";

const MarkdownViewerModal = lazy(() =>
  import("../modals/MarkdownViewerModal").then((m) => ({ default: m.MarkdownViewerModal }))
);
const CodeViewerModal = lazy(() =>
  import("../modals/CodeViewerModal").then((m) => ({ default: m.CodeViewerModal }))
);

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
  const viewingStage: FlowStageId = activeWs?.viewingStage ?? flow.current_stage;
  const viewingDesc = getFlowStageDescriptor(viewingStage, flow);
  const isCodeEditActionGate =
    viewingStage === "build" ||
    (viewingDesc.kind === "action_gate" &&
      Boolean(
        flow.custom_stages?.find((c) => c.id === viewingStage)?.allow_code_edits
      ));
  const aiLivenessMask = useAppStore((s) =>
    selectWorktreeAiLivenessMask(s.terminals, attachedAddress, normWt)
  );
  const worktreeGitStatsSig = useAppStore((s) => {
    const wts = s.worktreesByProject[projectId];
    if (!wts) return "0:0:0";
    for (const wt of wts) {
      if (normalizePath(wt.path) === normWt) {
        const d = wt.dirty_count ?? 0;
        const a = isCodeEditActionGate ? (wt.added_lines ?? 0) : 0;
        const del = isCodeEditActionGate ? (wt.deleted_lines ?? 0) : 0;
        return `${d}:${a}:${del}`;
      }
    }
    return "0:0:0";
  });
  const [wtDirtyStr = "0", wtAddStr = "0", wtDelStr = "0"] =
    worktreeGitStatsSig.split(":");
  const worktreeDirtyCount = Number(wtDirtyStr) || 0;
  const worktreeAddedLines = Number(wtAddStr) || 0;
  const worktreeDeletedLines = Number(wtDelStr) || 0;
  const isAiRunning = aiLivenessMask === 2;
  const hasLiveAiSession = aiLivenessMask > 0;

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

  const displayName = useAppStore(
    (s) => s.worktreeMeta[normWt]?.display_name ?? null
  );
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
  const [buildSummary, setBuildSummary] = useState<FlowBuildSummary | null>(null);
  const [buildSummaryLoading, setBuildSummaryLoading] = useState(false);
  const [buildSummaryNonce, setBuildSummaryNonce] = useState(0);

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
    setBuildSummary(null);
    setBuildSummaryLoading(false);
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
    handleDispatchCodeReviewFix,
    handleGeneratePrSummary,
    handleRequestSyncStageDoc,
    handleSyncStageToNextDone,
    handleImportCandidateDoc,
    handleManualDocCheck,
    handleToggleAutopilot,
    handlePauseAutopilot,
    handleResumeAutopilot,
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

  const { prDetecting, detectNow: detectBranchPrNow } = useFlowPrDetection({
    projectId,
    worktreePath,
    branch: branch || flow.branch,
    isCreatingPr: isViewingCurrentStage && isCreatingPr,
    hasPrNumber: flow.pr_number != null,
    effectiveAiRunning,
    attachedAddress,
  });

  const handleManualDetectBranchPr = useCallback(() => {
    void detectBranchPrNow({ manual: true });
  }, [detectBranchPrNow]);

  const paneMode = resolveFlowPaneMode({
    needsGoalEntry,
    editingDoc,
    hasDocFilename: Boolean(currentDocFilename),
    hasCodeDoc,
    hasMarkdownDoc,
    docSyncResolved,
    explicitDocPreview,
    prDetecting: viewingStage === "pr" && prDetecting,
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

  const buildStageStatus = flow.stages[viewingStage]?.status ?? "pending";
  const buildStageCompletedMs = flow.stages[viewingStage]?.completed_ms ?? 0;
  // On-demand lightweight Build / code-edit ActionGate artifact summary (0 polling)
  const shouldLoadBuildSummary =
    isCodeEditActionGate && paneMode === "decision_hero";
  useEffect(() => {
    if (!shouldLoadBuildSummary) {
      setBuildSummaryLoading(false);
      return;
    }
    let cancelled = false;
    setBuildSummaryLoading(true);
    void flowGetBuildSummary(projectId, worktreePath)
      .then((res) => {
        if (!cancelled) setBuildSummary(res);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setBuildSummaryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    shouldLoadBuildSummary,
    projectId,
    worktreePath,
    worktreeDirtyCount,
    worktreeAddedLines,
    worktreeDeletedLines,
    buildStageStatus,
    buildStageCompletedMs,
    flow.waiting_for_answer,
    docVersionTick,
    buildSummaryNonce,
  ]);

  const handleRefreshBuildSummary = useCallback(() => {
    setBuildSummaryNonce((n) => n + 1);
  }, []);
  const handleOpenBuildFullDiff = useCallback(() => {
    useUiStore.getState().setDiffTarget({
      projectId,
      worktreePath,
      branch,
    });
  }, [projectId, worktreePath, branch]);
  const handleOpenBuildFile = useCallback(
    (file: FlowBuildFileStat) => {
      if (file.status === "deleted") {
        useUiStore.getState().setDiffTarget({
          projectId,
          worktreePath,
          branch,
        });
        return;
      }
      const sep = worktreePath.includes("\\") ? "\\" : "/";
      const base = worktreePath.replace(/[\\/]+$/, "");
      const relNormalized = file.path.replace(/^[/\\]+/, "");
      const absolutePath = `${base}${sep}${
        sep === "\\" ? relNormalized.replace(/\//g, "\\") : relNormalized
      }`;
      useUiStore.getState().setCodeViewerTarget({
        absolutePath,
        relativePath: relNormalized.replace(/\\/g, "/"),
        projectName,
        rootPath: worktreePath,
        projectId,
        repoPath: project?.repo_path,
      });
    },
    [projectId, worktreePath, branch, projectName, project?.repo_path]
  );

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
    (autopilot?: boolean) =>
      void handleSkipToStage(nextStageAfterPlan, "skipped", autopilot),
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
  const handleDispatchCodeReviewFixTracked = useCallback(
    async (opts: {
      reviewers: string[];
      feedback?: string;
      prNumber?: number | null;
    }): Promise<boolean> => {
      setFeedbackDispatchActive(true);
      const ok = await handleDispatchCodeReviewFix(opts);
      if (!ok) {
        setFeedbackDispatchActive(false);
      }
      return ok;
    },
    [handleDispatchCodeReviewFix]
  );
  const handleReturnToCurrentStage = useCallback(
    () => setViewingFlowStage(flow.current_stage),
    [setViewingFlowStage, flow.current_stage]
  );
  const handleDisableAutopilot = useCallback(
    () => void handleToggleAutopilot(false),
    [handleToggleAutopilot]
  );
  const handleSelectCodeReview = useCallback(
    () => handleSelectStage("code_review"),
    [handleSelectStage]
  );
  const handleStartPlanAgain = useCallback(
    () => void handleStartPlanWithGoal(flow.goal, flow.preset),
    [handleStartPlanWithGoal, flow.goal, flow.preset]
  );
  const handleReturnFromCodeViewer = useCallback(() => {
    useUiStore.getState().setCodeViewerTarget(null);
    const targetStage =
      hasApprovedPlanRef && peekPlanDuringBuild ? "plan" : viewingStage;
    const latestFlow = useFlowStore.getState().flowsByWorktree[normWt] ?? null;
    if (getFlowStageDocFile(targetStage, latestFlow)) {
      void syncFlowStageDocInLeftPane(worktreePath, projectName, targetStage);
    }
  }, [normWt, worktreePath, projectName, hasApprovedPlanRef, peekPlanDuringBuild, viewingStage]);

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
        : prDetecting && !effectiveAiRunning
        ? "detecting"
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

  const isStaleRevisionDoc = Boolean(
    isViewingCurrentStage &&
      !effectiveAiRunning &&
      viewingDesc.kind === "doc_gate" &&
      viewingStatus === "active" &&
      viewingRec.started_ms &&
      viewingDocUpdatedMs > 0 &&
      viewingDocUpdatedMs < viewingRec.started_ms
  );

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
        worktreeName={displayName?.trim() || branch || flow.branch}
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
        onToggleAutopilot={handleToggleAutopilot}
      />

      <FlowAutopilotBanner
        flow={flow}
        worktreePath={worktreePath}
        busy={busy}
        onPause={handlePauseAutopilot}
        onResume={handleResumeAutopilot}
        onDisable={handleDisableAutopilot}
        onOpenCodeReview={handleSelectCodeReview}
      />

      {/* Mutually exclusive center workspace view */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {paneMode === "goal_entry" ? (
          <FlowPlanGoalCard
            projectId={projectId}
            worktreePath={worktreePath}
            branch={branch}
            initialGoal={flow.goal}
            initialPreset={flow.preset ?? "full"}
            initialAutopilot={Boolean(flow.autopilot?.enabled)}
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
                {currentDocFilename || peekPlanDuringBuild
                  ? "← Flow 문서로 돌아가기 (Esc)"
                  : "← Flow로 돌아가기 (Esc)"}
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
              isStaleRevisionDoc={isStaleRevisionDoc}
              isViewingCurrentStage={isViewingCurrentStage}
              canEditViewingDoc={Boolean(currentDocFilename)}
              onRunPrimary={runPrimaryAction}
              onRunSecondaryDirectPr={handleRunSecondaryDirectPr}
              onRunSecondaryPrDraft={handleRunSecondaryPrDraft}
              onRunSkip={handleRunSkip}
              onSubmitFeedback={handleSubmitFeedback}
              onStartEditDoc={handleStartEditDoc}
              onRunLocalVerify={handleRunLocalVerify}
              onManualDocCheck={handleManualDocCheck}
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
            onDispatchCodeReviewFix={handleDispatchCodeReviewFixTracked}
            onOpenPipelineConfig={handleOpenPipelineConfig}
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
            fallbackAddedLines={worktreeAddedLines}
            fallbackDeletedLines={worktreeDeletedLines}
            showBuildArtifacts={isCodeEditActionGate}
            buildSummary={isCodeEditActionGate ? buildSummary : null}
            buildSummaryLoading={isCodeEditActionGate && buildSummaryLoading}
            prDetecting={viewingStage === "pr" && prDetecting}
            onDetectBranchPr={handleManualDetectBranchPr}
            onRefreshBuildSummary={handleRefreshBuildSummary}
            onOpenBuildFullDiff={handleOpenBuildFullDiff}
            onOpenBuildFile={handleOpenBuildFile}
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
