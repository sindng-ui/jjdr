import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import { readTextFile } from "../services/tauriBridge";
import {
  flowCheckStageDoc,
  flowExportDoc,
  flowPrepareStagePrompt,
  flowSaveDoc,
  flowSkipToStage,
  flowStartPlan,
  flowTransitionStage,
} from "../services/tauriFlowBridge";
import { toggleDocTerminalSplitMode } from "../utils/docSplitWorkspace";
import {
  buildFlowDocAbsPath,
  FLOW_STAGE_META,
  type FlowGateActionModel,
} from "../utils/flowMachine";
import {
  completeZenFlowAndReturnToInbox,
  dismissTrustFolderPromptIfNeeded,
  dispatchFlowPromptToSession,
  findLiveAiSessionForWorktree,
  withFlowPaneDispatchGuard,
} from "../utils/flowWorkspace";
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
    if (mountedRef.current) {
      setBusy(next);
    }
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
      const ui = useUiStore.getState();
      const ws = useFlowStore.getState().activeFlowWorkspace;
      if (
        !ui.docTerminalSplitMode ||
        ui.companionMode ||
        ui.codeViewerTarget ||
        !ws ||
        ws.browseAllFiles ||
        ws.editingDoc ||
        normalizePath(ws.worktreePath) !== normalizePath(worktreePath)
      ) {
        return;
      }
      useFlowStore.getState().bumpFlowDocVersion(worktreePath);
      const nextAbs =
        res.abs_path ?? buildFlowDocAbsPath(worktreePath, currentDocFilename);
      const nextRel = `.jjdr-flow/${currentDocFilename}`;
      const curTarget = ui.markdownViewerTarget;
      if (
        !curTarget ||
        curTarget.absolutePath !== nextAbs ||
        curTarget.relativePath !== nextRel ||
        curTarget.rootPath !== worktreePath
      ) {
        ui.setMarkdownViewerTarget({
          absolutePath: nextAbs,
          relativePath: nextRel,
          projectName,
          rootPath: worktreePath,
        });
      }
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
    }) => {
      if (busyRef.current) return;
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
            showToast(
              opts.normalToast,
              opts.toastKind ?? "success",
              opts.toastDuration ?? 2600
            );
          }
        });
      } catch (err) {
        if (isSameWorktree()) clearDispatchHandoff();
        showToast(String(err), "error", 5000);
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
    async (target: FlowStageId) => {
      if (busyRef.current) return;
      setBusyGuarded(true);
      try {
        const updated = await flowSkipToStage(worktreePath, target);
        useFlowStore.getState().upsertFlow(worktreePath, updated);
        if (isSameWorktree()) {
          setViewingFlowStage(target);
        }
        showToast(
          `'${FLOW_STAGE_META[target].label}' 단계로 이동했습니다.`,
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
    toggleDocTerminalSplitMode();
  }, []);

  const handleStartEditDoc = useCallback(async () => {
    if (!currentDocFilename || busyRef.current) return;
    const reqWt = normalizePath(worktreePath);
    const reqStage = viewingStage;
    const abs = buildFlowDocAbsPath(worktreePath, currentDocFilename);
    const existing = await readTextFile(abs)
      .then((r) => r.content)
      .catch(() => `# ${FLOW_STAGE_META[viewingStage].label}\n\n`);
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
    async (choice: FlowSessionChoice, isDraftPr: boolean) => {
      const primary = gateModel.primary;
      if (!primary || busyRef.current) return;

      if (primary.id === "open_teardown") {
        const normWt = normalizePath(worktreePath);
        const app = useAppStore.getState();
        const wts = app.worktreesByProject[projectId] ?? [];
        const wt = wts.find((w) => normalizePath(w.path) === normWt);
        const addrs = app.computed.allSessions
          .filter((s) => normalizePath(s.worktreePath) === normWt)
          .map((s) => s.address);
        useUiStore.getState().setTeardownTarget({
          projectId,
          worktreePath,
          branch: wt?.branch || branch,
          dirtyCount: wt?.dirty_count ?? 0,
          isMerged: wt?.is_merged ?? false,
          terminalAddresses: addrs,
        });
        return;
      }

      if (
        (primary.id === "advance_to_code_review" ||
          primary.id === "complete_code_review") &&
        primary.targetStage
      ) {
        setBusyGuarded(true);
        try {
          const updated = await flowTransitionStage(
            worktreePath,
            primary.targetStage,
            primary.markCurrent ?? "done",
            null
          );
          useFlowStore.getState().upsertFlow(worktreePath, updated);
          if (isSameWorktree()) {
            setViewingFlowStage(primary.targetStage);
          }
          playZenTicketStampSfx(readStoredZenSfxEnabled());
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
            is_draft_pr: isDraftPr,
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
      zenToast: "PR 초안(03-pr-draft.md) 작성을 시작했습니다 · Zen Inbox로 복귀",
      normalToast: "PR 초안(03-pr-draft.md) 작성을 시작했습니다.",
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
      if (isSameWorktree()) {
        setViewingFlowStage(skip.targetStage);
      }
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
        const returnedToZen = completeZenFlowAndReturnToInbox({
          worktreePath,
          address: addr,
          toastMessage: `로컬 검증 실행 요청 (${cmd}) · Zen Inbox로 복귀`,
          playSfx: false,
        });
        if (!returnedToZen) {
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
    async (goalText: string, preset?: FlowPresetId) => {
      const trimmed = goalText.trim();
      if (!trimmed || busyRef.current) return;
      await executeFlowDispatch({
        prepare: () =>
          flowStartPlan({
            project_id: projectId,
            worktree_path: worktreePath,
            goal: trimmed,
            preset: preset ?? flow.preset ?? "full",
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

  const handleResumeInterruptedStage = useCallback(async () => {
    if (busyRef.current) return;
    const spec = resolveInterruptedResumeSpec(viewingStage, {
      prNumber: flow.pr_number,
      stageNote: flow.stages?.[viewingStage]?.note,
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
      promptInstruction: flow.pr_number
        ? `Continue working on PR #${flow.pr_number} (${flow.branch}). Check git status and address any remaining review items.`
        : `Continue working on branch ${flow.branch}. Check git status and summarize current progress.`,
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
    flow.stages,
    projectId,
    worktreePath,
    handleStartPlanWithGoal,
    executeFlowDispatch,
  ]);

  const handleDispatchPrFixPrompt = useCallback(
    async (prompt: string, label: string) => {
      if (busyRef.current) return;
      await executeFlowDispatch({
        promptInstruction: prompt,
        zenToast: `${label} 지시를 전달했습니다 · Zen Inbox로 복귀`,
        normalToast: `${label} 지시를 AI에게 전달했습니다.`,
      });
    },
    [executeFlowDispatch]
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

  const handleManualDocCheck = useCallback(async () => {
    try {
      const res = await flowCheckStageDoc(worktreePath, viewingStage);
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
    handleResumeInterruptedStage,
    handleDispatchPrFixPrompt,
    handleGeneratePrSummary,
    handleManualDocCheck,
  };
}
