import { useCallback, useEffect, useRef, useState } from "react";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import { readTextFile } from "../services/tauriBridge";
import {
  flowCheckStageDoc,
  flowExportDoc,
  flowImportStageDoc,
  flowPrepareStagePrompt,
  flowSaveDoc,
  flowSetAutopilot,
  flowSkipToStage,
  flowStartPlan,
  flowTransitionStage,
  flowUpdateAutopilot,
} from "../services/tauriFlowBridge";
import { closeDocTerminalSplitMode } from "../utils/docSplitWorkspace";
import { buildFlowDocAbsPath, type FlowGateActionModel } from "../utils/flowMachine";
import { getFlowStageDescriptor, getNextActiveStage } from "../utils/flowRegistry";
import { buildFlowTeardownTarget, buildResumeFallbackPrompt, runPauseFlowAutopilot, runResumeFlowAutopilot, runSetFlowAutopilot, syncStageDocTargetInUi } from "../utils/flowPaneDispatchHelpers";
import { completeZenFlowAndReturnToInbox, dismissTrustFolderPromptIfNeeded, dispatchFlowPromptToSession, findLiveAiSessionForWorktree, withFlowPaneDispatchGuard } from "../utils/flowWorkspace";
import { acknowledgeWorktreeFlowSessions, markFlowDispatched } from "../utils/zenFlowRouting";
import { resolveInterruptedResumeSpec } from "../utils/flowViewState";
import { dispatchQuickReply } from "../utils/quickReply";
import { playZenTicketStampSfx, readStoredZenSfxEnabled } from "../utils/zenSound";
import { normalizePath } from "../workers/dashboardLogic";
import type { FlowPresetId, FlowStageId, FlowState } from "../types/flow";
import type { FlowSessionChoice } from "../components/flow/FlowGateActionBar";

export interface UseFlowPaneActionsInput {
  flow: FlowState;
  worktreePath: string;
  projectId: string;
  projectName: string;
  branch: string;
  viewingStage: FlowStageId;
  isViewingCurrentStage: boolean;
  currentDocFilename: string | null;
  attachedAddress: string | null;
  verifyCommand: string | null | undefined;
  isAiRunning: boolean;
  dispatchPending: boolean;
  gateModel: FlowGateActionModel;
  beginDispatchHandoff: () => void;
  clearDispatchHandoff: () => void;
  setEditingGoal: (v: boolean) => void;
  setEditorInitialContent: (v: string) => void;
}

export function useFlowPaneActions({
  flow,
  worktreePath,
  projectId,
  projectName,
  branch,
  viewingStage,
  isViewingCurrentStage,
  currentDocFilename,
  attachedAddress,
  verifyCommand,
  isAiRunning,
  dispatchPending,
  gateModel,
  beginDispatchHandoff,
  clearDispatchHandoff,
  setEditingGoal,
  setEditorInitialContent,
}: UseFlowPaneActionsInput) {
  const setViewingFlowStage = useFlowStore((s) => s.setViewingFlowStage);
  const setFlowEditingDoc = useFlowStore((s) => s.setFlowEditingDoc);
  const setFlowBrowseAllFiles = useFlowStore((s) => s.setFlowBrowseAllFiles);
  const showToast = useUiStore((s) => s.showToast);

  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const activeWorktreeRef = useRef(worktreePath);
  const viewingStageRef = useRef(viewingStage);

  activeWorktreeRef.current = worktreePath;
  viewingStageRef.current = viewingStage;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const setBusyGuarded = useCallback((next: boolean) => {
    busyRef.current = next;
    if (mountedRef.current) setBusy(next);
  }, []);

  const isSameWorktree = useCallback(
    () =>
      mountedRef.current &&
      normalizePath(activeWorktreeRef.current) === normalizePath(worktreePath),
    [worktreePath]
  );

  const handleSelectStage = useCallback(
    (stage: FlowStageId) => {
      clearDispatchHandoff();
      useUiStore.getState().setCodeViewerTarget(null);
      setViewingFlowStage(stage);
    },
    [clearDispatchHandoff, setViewingFlowStage]
  );

  const openStageDocIfReady = useCallback(
    (res: { exists: boolean; non_empty: boolean; abs_path?: string | null }) => {
      if (!res.exists || !res.non_empty || !currentDocFilename) return;
      if (!mountedRef.current) return;
      if (
        normalizePath(activeWorktreeRef.current) !== normalizePath(worktreePath) ||
        viewingStageRef.current !== viewingStage
      ) {
        return;
      }
      syncStageDocTargetInUi({
        worktreePath,
        projectName,
        docFilename: currentDocFilename,
        absPath: res.abs_path,
      });
    },
    [currentDocFilename, worktreePath, viewingStage, projectName]
  );

  const executeFlowDispatch = useCallback(
    async (opts: {
      prepare?: () => Promise<{ state: FlowState; prompt_instruction: string }>;
      promptInstruction?: string;
      targetStage?: FlowStageId | null;
      sessionMode?: FlowSessionChoice["mode"];
      customAgent?: string | null;
      playStampSfx?: boolean;
      onBeforeDispatch?: () => void;
      zenToast: string;
      normalToast: string;
      toastKind?: "success" | "info";
      toastDuration?: number;
    }): Promise<boolean> => {
      if (busyRef.current) return false;
      setBusyGuarded(true);
      try {
        await withFlowPaneDispatchGuard(async () => {
          let instruction = opts.promptInstruction ?? "";
          if (opts.prepare) {
            const prepared = await opts.prepare();
            if (isSameWorktree()) beginDispatchHandoff();
            useFlowStore.getState().upsertFlow(worktreePath, prepared.state);
            if (isSameWorktree()) {
              opts.onBeforeDispatch?.();
              if (opts.targetStage) setViewingFlowStage(opts.targetStage);
            }
            instruction = prepared.prompt_instruction;
          } else if (isSameWorktree()) {
            beginDispatchHandoff();
          }
          const dispatchedAddr = await dispatchFlowPromptToSession({
            projectId,
            worktreePath,
            branch,
            currentAddress: attachedAddress,
            promptInstruction: instruction,
            sessionMode: opts.sessionMode ?? "same_session",
            customAgent: opts.customAgent,
          });
          if (isSameWorktree()) beginDispatchHandoff();
          markFlowDispatched(worktreePath);
          if (opts.playStampSfx) {
            playZenTicketStampSfx(readStoredZenSfxEnabled());
          }
          const returnedToZen = completeZenFlowAndReturnToInbox({
            worktreePath,
            address: attachedAddress ?? dispatchedAddr,
            toastMessage: opts.zenToast,
            playSfx: false,
          });
          if (!returnedToZen) {
            acknowledgeWorktreeFlowSessions(worktreePath, {
              address: attachedAddress ?? dispatchedAddr,
              includeNonPermNeedsYou: true,
            });
            showToast(
              opts.normalToast,
              opts.toastKind ?? "success",
              opts.toastDuration ?? 2600
            );
          }
        });
        return true;
      } catch (err) {
        if (isSameWorktree()) clearDispatchHandoff();
        showToast(String(err), "error", 5000);
        return false;
      } finally {
        setBusyGuarded(false);
      }
    },
    [
      setBusyGuarded,
      isSameWorktree,
      projectId,
      worktreePath,
      branch,
      attachedAddress,
      beginDispatchHandoff,
      clearDispatchHandoff,
      setViewingFlowStage,
      showToast,
    ]
  );

  const handleSkipToStage = useCallback(
    async (
      target: FlowStageId,
      markIntermediate: "skipped" | "done" = "skipped",
      enableAutopilot?: boolean
    ) => {
      if (busyRef.current) return;
      setBusyGuarded(true);
      try {
        let updated = await flowSkipToStage(
          worktreePath,
          target,
          markIntermediate
        );
        if (enableAutopilot === true) {
          updated = await flowSetAutopilot(worktreePath, true).catch(() => updated);
        } else if (updated.autopilot?.enabled && updated.autopilot.status === "running") {
          updated = await flowUpdateAutopilot({
            worktree_path: worktreePath,
            action: "pause",
            reason: "user_manual_jump",
            auto_resumable: false,
          }).catch(() => updated);
        }
        useFlowStore.getState().upsertFlow(worktreePath, updated);
        acknowledgeWorktreeFlowSessions(worktreePath, { includeNonPermNeedsYou: true });
        if (isSameWorktree()) setViewingFlowStage(target);
        const targetLabel = getFlowStageDescriptor(target, updated).label;
        showToast(
          markIntermediate === "done"
            ? `이전 단계를 완료로 맞추고 '${targetLabel}' 단계로 이동했습니다.`
            : `'${targetLabel}' 단계로 이동했습니다.`,
          "info",
          2600
        );
      } catch (err) {
        showToast(String(err), "error");
      } finally {
        setBusyGuarded(false);
      }
    },
    [setBusyGuarded, isSameWorktree, worktreePath, setViewingFlowStage, showToast]
  );

  const handleExportDoc = useCallback(async () => {
    if (!currentDocFilename) return;
    try {
      const exportedPath = await flowExportDoc(worktreePath, viewingStage);
      showToast(`docs/로 내보냄: ${exportedPath}`, "success", 3600);
    } catch (err) {
      showToast(String(err), "error");
    }
  }, [currentDocFilename, worktreePath, viewingStage, showToast]);

  const handleBrowseFiles = useCallback(() => {
    setFlowBrowseAllFiles(true);
    useUiStore.getState().setMarkdownViewerTarget(null);
    useUiStore.getState().setCodeViewerTarget(null);
  }, [setFlowBrowseAllFiles]);

  const handleExitSplit = useCallback(() => {
    closeDocTerminalSplitMode();
  }, []);

  const handleStartEditDoc = useCallback(async () => {
    if (!currentDocFilename || busyRef.current) return;
    const reqWt = normalizePath(worktreePath);
    const reqStage = viewingStage;
    const abs = buildFlowDocAbsPath(worktreePath, currentDocFilename);
    const existing = await readTextFile(abs)
      .then((r) => r.content)
      .catch(() => `# ${getFlowStageDescriptor(viewingStage, flow).label}\n\n`);
    if (
      !mountedRef.current ||
      normalizePath(activeWorktreeRef.current) !== reqWt ||
      viewingStageRef.current !== reqStage
    ) {
      return;
    }
    setEditorInitialContent(existing);
    setFlowEditingDoc(true);
  }, [
    currentDocFilename,
    worktreePath,
    viewingStage,
    setEditorInitialContent,
    setFlowEditingDoc,
  ]);

  const runPrimaryAction = useCallback(
    async (choice: FlowSessionChoice, _isDraftPr = false) => {
      const primary = gateModel.primary;
      if (!primary || busyRef.current) return;

      if (primary.id === "open_teardown") {
        useUiStore
          .getState()
          .setTeardownTarget(buildFlowTeardownTarget(projectId, worktreePath, branch));
        return;
      }

      if (!primary.promptKind && primary.targetStage) {
        setBusyGuarded(true);
        try {
          const updated = await flowTransitionStage(
            worktreePath,
            primary.targetStage,
            primary.markCurrent ?? "done",
            null
          );
          useFlowStore.getState().upsertFlow(worktreePath, updated);
          acknowledgeWorktreeFlowSessions(worktreePath, { includeNonPermNeedsYou: true });
          if (isSameWorktree()) setViewingFlowStage(primary.targetStage);
          if (primary.playStampSfx !== false) {
            playZenTicketStampSfx(readStoredZenSfxEnabled());
          }
        } catch (err) {
          showToast(String(err), "error");
        } finally {
          setBusyGuarded(false);
        }
        return;
      }

      if (!primary.promptKind) return;
      const promptKind = primary.promptKind;
      await executeFlowDispatch({
        prepare: () =>
          flowPrepareStagePrompt({
            project_id: projectId,
            worktree_path: worktreePath,
            kind: promptKind,
            target_stage: primary.targetStage,
            mark_current: primary.markCurrent,
            session_mode: choice.mode,
            is_draft_pr: false,
          }),
        targetStage: primary.targetStage,
        sessionMode: choice.mode,
        customAgent: choice.customAgent,
        playStampSfx: primary.playStampSfx,
        zenToast: `${primary.label} 지시를 AI에게 전달했습니다 · Zen Inbox로 복귀`,
        normalToast: `${primary.label} 지시를 AI에게 전달했습니다.`,
        toastDuration: 2800,
      });
    },
    [
      gateModel.primary,
      setBusyGuarded,
      isSameWorktree,
      worktreePath,
      projectId,
      branch,
      executeFlowDispatch,
      setViewingFlowStage,
      showToast,
    ]
  );

  const handleSaveEditedDoc = useCallback(
    async (content: string, approveAfter: boolean) => {
      if (busyRef.current) return;
      setBusyGuarded(true);
      let savedOk = false;
      try {
        const saved = await flowSaveDoc(worktreePath, viewingStage, content);
        useFlowStore.getState().upsertFlow(worktreePath, saved.state);
        if (isSameWorktree()) {
          setFlowEditingDoc(false);
          useFlowStore.getState().bumpFlowDocVersion(worktreePath);
        }
        showToast("문서를 저장했습니다.", "success", 2200);
        savedOk = true;
      } catch (err) {
        showToast(String(err), "error");
      } finally {
        setBusyGuarded(false);
      }
      if (
        savedOk &&
        approveAfter &&
        isSameWorktree() &&
        isViewingCurrentStage &&
        !isAiRunning &&
        !dispatchPending
      ) {
        await runPrimaryAction(
          { mode: "same_session", customAgent: null, label: "같은 세션" },
          false
        );
      }
    },
    [
      setBusyGuarded,
      isSameWorktree,
      worktreePath,
      viewingStage,
      setFlowEditingDoc,
      showToast,
      isViewingCurrentStage,
      isAiRunning,
      dispatchPending,
      runPrimaryAction,
    ]
  );

  const handleRunSecondaryDirectPr = useCallback(async () => {
    if (busyRef.current) return;
    await executeFlowDispatch({
      prepare: () =>
        flowPrepareStagePrompt({
          project_id: projectId,
          worktree_path: worktreePath,
          kind: "pr_create",
          target_stage: "pr",
          mark_current: "done",
          session_mode: "same_session",
        }),
      targetStage: "pr",
      playStampSfx: true,
      zenToast: "PR 생성 지시를 AI에게 전달했습니다 · Zen Inbox로 복귀",
      normalToast: "PR 생성 지시를 AI에게 전달했습니다.",
    });
  }, [projectId, worktreePath, executeFlowDispatch]);

  const handleRunSecondaryPrDraft = useCallback(async () => {
    if (busyRef.current) return;
    const stayingInPr = flow.current_stage === "pr";
    await executeFlowDispatch({
      prepare: () =>
        flowPrepareStagePrompt({
          project_id: projectId,
          worktree_path: worktreePath,
          kind: "pr_draft",
          target_stage: stayingInPr ? undefined : "pr",
          mark_current: stayingInPr ? undefined : "done",
          session_mode: "same_session",
        }),
      targetStage: "pr",
      zenToast: "PR 본문(03-pr-draft.md) 작성을 시작했습니다 · Zen Inbox로 복귀",
      normalToast: "PR 본문(03-pr-draft.md) 작성을 시작했습니다.",
    });
  }, [flow.current_stage, projectId, worktreePath, executeFlowDispatch]);

  const handleRunSkip = useCallback(async () => {
    const skip = gateModel.skip;
    if (!skip || busyRef.current) return;
    if (skip.promptKind) {
      const promptKind = skip.promptKind;
      await executeFlowDispatch({
        prepare: () =>
          flowPrepareStagePrompt({
            project_id: projectId,
            worktree_path: worktreePath,
            kind: promptKind,
            target_stage: skip.targetStage,
            mark_current: skip.markCurrent,
            session_mode: "same_session",
          }),
        targetStage: skip.targetStage,
        zenToast: `${skip.label} 시작 · Zen Inbox로 복귀`,
        normalToast: `${skip.label} 완료`,
        toastKind: "info",
        toastDuration: 2400,
      });
      return;
    }
    setBusyGuarded(true);
    try {
      const updated = await flowTransitionStage(
        worktreePath,
        skip.targetStage,
        skip.markCurrent,
        null
      );
      useFlowStore.getState().upsertFlow(worktreePath, updated);
      acknowledgeWorktreeFlowSessions(worktreePath, { includeNonPermNeedsYou: true });
      if (isSameWorktree()) setViewingFlowStage(skip.targetStage);
      showToast(`${skip.label} 완료`, "info", 2400);
    } catch (err) {
      showToast(String(err), "error", 5000);
    } finally {
      setBusyGuarded(false);
    }
  }, [
    gateModel.skip,
    setBusyGuarded,
    isSameWorktree,
    projectId,
    worktreePath,
    executeFlowDispatch,
    setViewingFlowStage,
    showToast,
  ]);

  const handleSubmitFeedback = useCallback(
    async (feedback: string) => {
      const kind = gateModel.revisePromptKind;
      if (!kind || busyRef.current) return;
      await executeFlowDispatch({
        prepare: () =>
          flowPrepareStagePrompt({
            project_id: projectId,
            worktree_path: worktreePath,
            kind,
            feedback,
          }),
        zenToast: "수정 요청을 AI에게 전달했습니다 · Zen Inbox로 복귀",
        normalToast: "수정 요청을 AI에게 전달했습니다.",
      });
    },
    [gateModel.revisePromptKind, projectId, worktreePath, executeFlowDispatch]
  );

  const handleRunLocalVerify = useCallback(async () => {
    const cmd = verifyCommand?.trim();
    if (!cmd || busyRef.current) return;
    const addr = findLiveAiSessionForWorktree(worktreePath, attachedAddress);
    if (!addr) {
      showToast("연결된 AI 세션이 없습니다.", "error");
      return;
    }
    setBusyGuarded(true);
    if (isSameWorktree()) beginDispatchHandoff();
    try {
      await withFlowPaneDispatchGuard(async () => {
        await dismissTrustFolderPromptIfNeeded(addr);
        await dispatchQuickReply(
          addr,
          `Run the project verification command \`${cmd}\` and fix any issues if needed.`
        );
        if (isSameWorktree()) beginDispatchHandoff();
        markFlowDispatched(worktreePath);
        const returnedToZen = completeZenFlowAndReturnToInbox({
          worktreePath,
          address: addr,
          toastMessage: `로컬 검증 실행 요청 (${cmd}) · Zen Inbox로 복귀`,
          playSfx: false,
        });
        if (!returnedToZen) {
          acknowledgeWorktreeFlowSessions(worktreePath, {
            address: addr,
            includeNonPermNeedsYou: true,
          });
          showToast(`로컬 검증 실행 요청: ${cmd}`, "info", 2800);
        }
      });
    } catch (err) {
      if (isSameWorktree()) clearDispatchHandoff();
      showToast(String(err), "error");
    } finally {
      setBusyGuarded(false);
    }
  }, [
    verifyCommand,
    worktreePath,
    attachedAddress,
    setBusyGuarded,
    isSameWorktree,
    beginDispatchHandoff,
    clearDispatchHandoff,
    showToast,
  ]);

  const handleStartPlanWithGoal = useCallback(
    async (goalText: string, preset?: FlowPresetId, autopilot?: boolean) => {
      const trimmed = goalText.trim();
      if (!trimmed || busyRef.current) return;
      await executeFlowDispatch({
        prepare: () =>
          flowStartPlan({
            project_id: projectId,
            worktree_path: worktreePath,
            goal: trimmed,
            preset: preset ?? flow.preset ?? "full",
            autopilot,
          }),
        targetStage: "plan",
        onBeforeDispatch: () => setEditingGoal(false),
        zenToast: "계획서(01-plan.md) 작성을 요청했습니다 · Zen Inbox로 복귀",
        normalToast: "우측 AI에게 계획서(01-plan.md) 작성을 요청했습니다.",
        toastDuration: 2800,
      });
    },
    [projectId, worktreePath, flow.preset, setEditingGoal, executeFlowDispatch]
  );

  const viewingStageNote = flow.stages?.[viewingStage]?.note ?? null;
  const handleRunCurrentStagePrompt = useCallback(async () => {
    if (busyRef.current) return;
    const desc = getFlowStageDescriptor(viewingStage, flow);
    if (desc.capabilities.supportsGoalEntry && flow.goal.trim()) {
      await handleStartPlanWithGoal(flow.goal, flow.preset);
      return;
    }
    const kind = desc.capabilities.enterPromptKind;
    if (!kind) return;
    await executeFlowDispatch({
      prepare: () =>
        flowPrepareStagePrompt({
          project_id: projectId,
          worktree_path: worktreePath,
          kind,
          session_mode: "same_session",
        }),
      zenToast: `${desc.label} 지시를 AI에게 전달했습니다 · Zen Inbox로 복귀`,
      normalToast: `${desc.label} 지시를 AI에게 전달했습니다.`,
    });
  }, [
    viewingStage,
    flow,
    projectId,
    worktreePath,
    handleStartPlanWithGoal,
    executeFlowDispatch,
  ]);

  const handleResumeInterruptedStage = useCallback(async () => {
    if (busyRef.current) return;
    const spec = resolveInterruptedResumeSpec(viewingStage, {
      prNumber: flow.pr_number,
      stageNote: viewingStageNote,
      customStages: flow.custom_stages,
    });
    if (spec.needsGoalStart && flow.goal.trim()) {
      await handleStartPlanWithGoal(flow.goal, flow.preset);
      return;
    }
    if (spec.promptKind) {
      const kind = spec.promptKind;
      await executeFlowDispatch({
        prepare: () =>
          flowPrepareStagePrompt({
            project_id: projectId,
            worktree_path: worktreePath,
            kind,
            session_mode: "same_session",
          }),
        zenToast: `${spec.label} · Zen Inbox로 복귀`,
        normalToast: `${spec.label}을 시작했습니다.`,
      });
      return;
    }
    await executeFlowDispatch({
      promptInstruction: buildResumeFallbackPrompt({
        pr_number: flow.pr_number,
        branch: flow.branch,
      }),
      zenToast: "AI 세션을 재연결했습니다 · Zen Inbox로 복귀",
      normalToast: "AI 세션을 재연결했습니다.",
      toastDuration: 2400,
    });
  }, [
    viewingStage,
    flow.goal,
    flow.preset,
    flow.pr_number,
    flow.branch,
    flow.custom_stages,
    viewingStageNote,
    projectId,
    worktreePath,
    handleStartPlanWithGoal,
    executeFlowDispatch,
  ]);

  const handleDispatchCodeReviewFix = useCallback(
    async (opts: {
      reviewers: string[];
      feedback?: string;
      prNumber?: number | null;
    }): Promise<boolean> => {
      if (busyRef.current) return false;
      const prLabel = opts.prNumber ? `PR #${opts.prNumber}` : "PR";
      return executeFlowDispatch({
        prepare: () =>
          flowPrepareStagePrompt({
            project_id: projectId,
            worktree_path: worktreePath,
            kind: "code_review_fix",
            reviewers: opts.reviewers,
            feedback: opts.feedback?.trim() || undefined,
            session_mode: "same_session",
          }),
        zenToast: `${prLabel} 지적사항 AI 수정 지시를 전달했습니다 · Zen Inbox로 복귀`,
        normalToast: `${prLabel} 지적사항 AI 수정 지시를 전달했습니다.`,
      });
    },
    [projectId, worktreePath, executeFlowDispatch]
  );

  const handleGeneratePrSummary = useCallback(async () => {
    if (busyRef.current) return;
    await executeFlowDispatch({
      prepare: () =>
        flowPrepareStagePrompt({
          project_id: projectId,
          worktree_path: worktreePath,
          kind: "pr_summary",
          session_mode: "same_session",
        }),
      targetStage: "cleanup",
      zenToast: "PR 회고 요약(05-summary.md) 작성을 시작했습니다 · Zen Inbox로 복귀",
      normalToast: "PR 회고 요약(05-summary.md) 작성을 시작했습니다.",
    });
  }, [projectId, worktreePath, executeFlowDispatch]);

  const handleRequestSyncStageDoc = useCallback(async () => {
    if (busyRef.current || !currentDocFilename) return;
    await executeFlowDispatch({
      prepare: () =>
        flowPrepareStagePrompt({
          project_id: projectId,
          worktree_path: worktreePath,
          kind: "sync_stage_doc",
          session_mode: "same_session",
        }),
      zenToast: `터미널 결과를 ${currentDocFilename}로 저장 요청했습니다 · Zen Inbox로 복귀`,
      normalToast: `우측 AI에게 방금 결과를 ${currentDocFilename}로 저장 요청했습니다.`,
      toastDuration: 2800,
    });
  }, [currentDocFilename, projectId, worktreePath, executeFlowDispatch]);

  const handleSyncStageToNextDone = useCallback(async () => {
    if (busyRef.current) return;
    const nextStage = getNextActiveStage(flow, flow.current_stage);
    if (!nextStage) return;
    setBusyGuarded(true);
    try {
      const updated = await flowTransitionStage(
        worktreePath,
        nextStage,
        "done",
        "same_session"
      );
      useFlowStore.getState().upsertFlow(worktreePath, updated);
      acknowledgeWorktreeFlowSessions(worktreePath, { includeNonPermNeedsYou: true });
      if (isSameWorktree()) setViewingFlowStage(nextStage);
      playZenTicketStampSfx(readStoredZenSfxEnabled());
      const nextLabel = getFlowStageDescriptor(nextStage, updated).label;
      showToast(
        `현재 단계를 완료로 맞추고 '${nextLabel}' 단계로 동기화했습니다.`,
        "success",
        2600
      );
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setBusyGuarded(false);
    }
  }, [
    flow,
    setBusyGuarded,
    worktreePath,
    isSameWorktree,
    setViewingFlowStage,
    showToast,
  ]);

  const handleImportCandidateDoc = useCallback(
    async (sourceRelativePath: string) => {
      if (busyRef.current || !currentDocFilename) return;
      setBusyGuarded(true);
      try {
        const imported = await flowImportStageDoc(
          worktreePath,
          viewingStage,
          sourceRelativePath
        );
        useFlowStore.getState().upsertFlow(worktreePath, imported.state);
        if (isSameWorktree()) {
          useFlowStore.getState().bumpFlowDocVersion(worktreePath);
          syncStageDocTargetInUi({
            worktreePath,
            projectName,
            docFilename: currentDocFilename,
            absPath: imported.abs_path,
          });
        }
        showToast(
          `'${sourceRelativePath}' 내용을 ${currentDocFilename}로 가져왔습니다.`,
          "success",
          2800
        );
      } catch (err) {
        showToast(String(err), "error", 4500);
      } finally {
        setBusyGuarded(false);
      }
    },
    [
      currentDocFilename,
      setBusyGuarded,
      worktreePath,
      viewingStage,
      isSameWorktree,
      projectName,
      showToast,
    ]
  );

  const handleManualDocCheck = useCallback(async () => {
    try {
      const res = await flowCheckStageDoc(worktreePath, viewingStage, {
        markWaitingIfMissing: false,
      });
      useFlowStore.getState().upsertFlow(worktreePath, res.state);
      if (res.exists && res.non_empty) {
        openStageDocIfReady(res);
      } else {
        showToast("아직 해당 단계 문서가 생성되지 않았습니다.", "info", 2200);
      }
    } catch (err) {
      showToast(String(err), "error");
    }
  }, [worktreePath, viewingStage, openStageDocIfReady, showToast]);

  const handleToggleAutopilot = useCallback(
    async (enabled: boolean) => {
      if (busyRef.current) return;
      await runSetFlowAutopilot(worktreePath, enabled);
    },
    [worktreePath]
  );

  const handlePauseAutopilot = useCallback(
    () => void runPauseFlowAutopilot(worktreePath),
    [worktreePath]
  );

  const handleResumeAutopilot = useCallback(
    () => void runResumeFlowAutopilot(worktreePath),
    [worktreePath]
  );

  return {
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
  };
}
