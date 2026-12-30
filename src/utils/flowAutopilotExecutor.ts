import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import {
  readTerminalScreenTail,
  readTextFile,
  requestPreviewRefresh,
} from "../services/tauriBridge";
import {
  flowAppendPrLog,
  flowDetectBranchPr,
  flowPrepareStagePrompt,
  flowRecordReviewEvent,
  flowSyncPrStatus,
  flowUpdateAutopilot,
} from "../services/tauriFlowBridge";
import {
  dismissPrReviewPrompt,
  inspectPrForReviewRequest,
  listAuthoredTeamReviews,
  pollGithubReviewsNow,
  submitTeamReviewRequest,
} from "../services/tauriTeamBridge";
import { getFlowStageDescriptor } from "./flowRegistry";
import { buildFlowDocAbsPath, detectSelfReviewNeedsFix } from "./flowMachine";
import { extractPrUrlFromPreviewLines } from "./flowViewState";
import {
  dispatchFlowPromptToSession,
  findLiveAiSessionForWorktree,
  isFlowPaneDispatchActive,
  withFlowPaneDispatchGuard,
} from "./flowWorkspace";
import { selectWorktreeAiLivenessMask } from "./flowLiveness";
import { normalizePath } from "../workers/dashboardLogic";
import {
  normalizeGithubHandle,
  readFavoriteReviewers,
  recordRecentReviewers,
  REVIEW_MODEL_TIER_META,
} from "./teamReviews";
import {
  evaluateFlowHumanDecision,
  type FlowHumanDecisionResult,
} from "./flowHumanDecision";
import {
  AUTOPILOT_DISPATCH_BARRIER_MS,
  AUTOPILOT_NO_RESPONSE_TIMEOUT_MS,
  isFlowAutopilotRunning,
  markFlowAutopilotDispatchBarrier,
  resolveAutopilotStageStep,
  selectAutopilotFavoriteReviewers,
  unregisterAutopilotImmediateAdvance,
  type AutopilotNextStep,
} from "./flowAutopilot";
import type { ReviewModelTier } from "../types/domain";
import type { FlowAutopilotPauseReason, FlowStageId, FlowState } from "../types/flow";

export type AutopilotPauseCallback = (
  normWt: string,
  wtPath: string,
  reason: FlowAutopilotPauseReason,
  detail: string,
  autoResumable: boolean
) => Promise<void>;

export async function checkFlowHumanDecisionForWorktree(
  wtPath: string,
  flow: FlowState,
  hasFreshDoc: boolean
): Promise<FlowHumanDecisionResult> {
  const liveAddr = findLiveAiSessionForWorktree(wtPath);
  const app = useAppStore.getState();
  const terminal = liveAddr ? app.terminals[liveAddr] ?? null : null;
  const previewLines = liveAddr ? app.previews[liveAddr]?.lines ?? [] : [];
  let rawTailLines: string[] | null = null;
  if (liveAddr) {
    rawTailLines = await readTerminalScreenTail(liveAddr, 28).catch(() => null);
  }
  const desc = getFlowStageDescriptor(flow.current_stage, flow);
  return evaluateFlowHumanDecision({
    stage: flow.current_stage,
    stageKind: desc.kind,
    hasFreshDoc,
    terminal,
    previewLines,
    rawTailLines,
    isAutopilot: true,
  });
}

export async function probeAutopilotBranchPrOnce(opts: {
  normWt: string;
  wtPath: string;
  projectId: string;
  branch: string;
  flow: FlowState;
  isFirstAttempt: boolean;
  isDisposed: () => boolean;
  onPause: AutopilotPauseCallback;
}): Promise<"found" | "paused" | "not_found"> {
  const { normWt, wtPath, projectId, branch, flow, isFirstAttempt, isDisposed, onPause } =
    opts;
  const liveAddr = findLiveAiSessionForWorktree(wtPath);
  if (liveAddr && isFirstAttempt) {
    void requestPreviewRefresh(liveAddr).catch(() => {});
  }
  const decision = await checkFlowHumanDecisionForWorktree(wtPath, flow, false);
  if (isDisposed()) return "paused";
  if (decision.kind !== "none" && decision.reason) {
    await onPause(
      normWt,
      wtPath,
      decision.reason,
      decision.detail ?? "PR 생성 중 확인이 필요합니다.",
      decision.autoResumable
    );
    return "paused";
  }

  let found: { prNumber: number; prUrl: string } | null = null;
  const latestApp = useAppStore.getState();
  if (liveAddr) {
    const lines = latestApp.previews[liveAddr]?.lines ?? [];
    found = extractPrUrlFromPreviewLines(lines);
  }
  if (!found && branch.trim()) {
    const detected = await flowDetectBranchPr(
      projectId,
      wtPath,
      branch.trim()
    ).catch(() => null);
    if (detected && detected.pr_number > 0 && detected.pr_url) {
      found = { prNumber: detected.pr_number, prUrl: detected.pr_url };
    }
  }
  if (!found) return "not_found";

  const updated = await flowSyncPrStatus({
    worktreePath: wtPath,
    prNumber: found.prNumber,
    prUrl: found.prUrl,
    hasChangesRequested: false,
    allApproved: false,
    isMerged: false,
  }).catch(() => null);
  if (updated && !isDisposed()) {
    useFlowStore.getState().upsertFlow(wtPath, updated);
    const activeWs = useFlowStore.getState().activeFlowWorkspace;
    if (
      activeWs &&
      normalizePath(activeWs.worktreePath) === normWt &&
      activeWs.viewingStage === "pr" &&
      updated.current_stage !== "pr"
    ) {
      useFlowStore.getState().setViewingFlowStage(updated.current_stage);
    }
    const team = useAppStore.getState().settings.team;
    if (team?.enabled && team.track_outgoing_prs !== false) {
      void pollGithubReviewsNow(false).catch(() => {});
    }
    return "found";
  }
  return "not_found";
}

export async function executeAutopilotFavoriteReviewRequest(opts: {
  normWt: string;
  wtPath: string;
  projectId: string;
  flow: FlowState;
  isDisposed: () => boolean;
  onPause: AutopilotPauseCallback;
}): Promise<"done" | "retryable_error"> {
  const { normWt, wtPath, projectId, flow, isDisposed, onPause } = opts;
  const prNumber = flow.pr_number;
  const prUrl = flow.pr_url;
  if (prNumber == null || !prUrl) return "done";

  try {
    // Brief GitHub API propagation grace right after `gh pr create`
    await new Promise<void>((r) => setTimeout(r, 500));
    if (isDisposed()) return "done";

    const liveFlow = useFlowStore.getState().flowsByWorktree[normWt];
    if (!liveFlow || !isFlowAutopilotRunning(liveFlow)) return "done";
    if (
      liveFlow.autopilot?.review_requested_pr === prNumber ||
      (liveFlow.review_tracker?.request_count ?? 0) > 0
    ) {
      const completed = await flowUpdateAutopilot({
        worktree_path: wtPath,
        action: "complete",
        pr_number: prNumber,
      });
      if (!isDisposed()) useFlowStore.getState().upsertFlow(wtPath, completed);
      return "done";
    }

    let candidate = await inspectPrForReviewRequest({
      projectId,
      worktreePath: wtPath,
      prNumber,
      prUrlHint: prUrl,
      manual: true,
    }).catch(() => null);
    if (!candidate && !isDisposed()) {
      await new Promise<void>((r) => setTimeout(r, 2_500));
      if (isDisposed()) return "done";
      candidate = await inspectPrForReviewRequest({
        projectId,
        worktreePath: wtPath,
        prNumber,
        prUrlHint: prUrl,
        manual: true,
      }).catch(() => null);
    }
    if (isDisposed()) return "done";

    if (!candidate) {
      await onPause(
        normWt,
        wtPath,
        "review_request_failed",
        `PR #${prNumber} 정보를 GitHub에서 조회하지 못해 리뷰 자동 요청을 멈췄습니다.`,
        false
      );
      return "retryable_error";
    }

    if (candidate.is_draft) {
      await onPause(
        normWt,
        wtPath,
        "pr_is_draft",
        `PR #${prNumber}이 Draft 상태여서 자동 리뷰를 요청할 수 없습니다.`,
        false
      );
      return "retryable_error";
    }

    const appState = useAppStore.getState();
    const myGithubId =
      appState.settings.team?.github_id_override?.trim() ||
      appState.teamSnapshot?.github_id?.trim() ||
      null;
    const favoriteHandles = readFavoriteReviewers(candidate.repo_url);
    const picked = selectAutopilotFavoriteReviewers({
      favoriteHandles,
      myGithubId,
      prAuthorId: candidate.author_id,
      alreadyRequestedIds: candidate.already_requested_reviewers,
    });

    if (picked.reviewerIds.length === 0) {
      await onPause(
        normWt,
        wtPath,
        "no_favorite_reviewers",
        "이 레포에 지정 가능한 즐겨찾기 리뷰어가 없어 수동 지정이 필요합니다.",
        false
      );
      return "retryable_error";
    }

    const firstRes = await submitTeamReviewRequest({
      project_id: candidate.project_id,
      worktree_path: candidate.worktree_path,
      repo_url: candidate.repo_url,
      pr_number: candidate.pr_number,
      pr_url: candidate.pr_url,
      pr_title: candidate.pr_title,
      base_branch: candidate.base_branch,
      head_branch: candidate.head_branch,
      head_sha: candidate.head_sha,
      reviewer_ids: picked.reviewerIds,
      reviewer_tiers: picked.reviewerTiers,
    });

    const sentIds = [...firstRes.reviewers_sent];
    const sentNorm = new Set(
      sentIds.map((id) => normalizeGithubHandle(id) || id.toLowerCase())
    );
    const sentTiers: Record<string, ReviewModelTier> = {};
    for (const id of firstRes.reviewers_sent) {
      const normId = normalizeGithubHandle(id) || id;
      sentTiers[id] = picked.reviewerTiers[normId] ?? picked.reviewerTiers[id] ?? "medium";
    }
    const skippedIds = [...(firstRes.skipped_reviewers ?? [])];
    const failedIds = [...(firstRes.failed_reviewers ?? [])];
    let unresolvedFailed: string[] = [...failedIds];

    // 1-shot backup replenishment if any slot failed (e.g. HTTP 422 non-collaborator)
    if (failedIds.length > 0 && picked.backupHandles.length > 0 && !isDisposed()) {
      const backupIds: string[] = [];
      const backupTiers: Record<string, ReviewModelTier> = {};
      for (let i = 0; i < failedIds.length && i < picked.backupHandles.length; i += 1) {
        const failedHandle = failedIds[i];
        const normFailed = normalizeGithubHandle(failedHandle) || failedHandle;
        const backupHandle = picked.backupHandles[i];
        const slotTier =
          picked.reviewerTiers[normFailed] ?? picked.reviewerTiers[failedHandle] ?? "medium";
        backupIds.push(backupHandle);
        backupTiers[backupHandle] = slotTier;
      }
      if (backupIds.length > 0) {
        const backupRes = await submitTeamReviewRequest({
          project_id: candidate.project_id,
          worktree_path: candidate.worktree_path,
          repo_url: candidate.repo_url,
          pr_number: candidate.pr_number,
          pr_url: candidate.pr_url,
          pr_title: candidate.pr_title,
          base_branch: candidate.base_branch,
          head_branch: candidate.head_branch,
          head_sha: candidate.head_sha,
          reviewer_ids: backupIds,
          reviewer_tiers: backupTiers,
        }).catch(() => null);
        if (backupRes) {
          const backupSentNorm = new Set<string>();
          for (const id of backupRes.reviewers_sent) {
            const normKey = normalizeGithubHandle(id) || id.toLowerCase();
            backupSentNorm.add(normKey);
            if (!sentNorm.has(normKey)) {
              sentNorm.add(normKey);
              sentIds.push(id);
              const normId = normalizeGithubHandle(id) || id;
              sentTiers[id] = backupTiers[normId] ?? backupTiers[id] ?? "medium";
            }
          }
          const unreplacedInitial = failedIds.slice(backupIds.length);
          const backupFailed =
            backupRes.failed_reviewers && backupRes.failed_reviewers.length > 0
              ? backupRes.failed_reviewers
              : backupIds.filter(
                  (id) => !backupSentNorm.has(normalizeGithubHandle(id) || id.toLowerCase())
                );
          const deduped: string[] = [];
          const seenFailed = new Set<string>();
          for (const raw of [...unreplacedInitial, ...backupFailed]) {
            const key = normalizeGithubHandle(raw) || raw.toLowerCase();
            if (seenFailed.has(key)) continue;
            seenFailed.add(key);
            deduped.push(raw);
          }
          unresolvedFailed = deduped;
        }
      }
    }

    if (isDisposed()) return "done";

    if (sentIds.length > 0) {
      recordRecentReviewers(candidate.repo_url, sentIds);
      useUiStore
        .getState()
        .undismissAuthoredReviewByPr(candidate.repo_url, candidate.pr_number);
      useUiStore.getState().setPendingPrReviewPrompt(null);
      void dismissPrReviewPrompt(
        candidate.repo_url,
        candidate.pr_number,
        candidate.head_sha
      ).catch(() => {});

      const targetSummary = sentIds
        .map(
          (id) =>
            `@${id}(${REVIEW_MODEL_TIER_META[sentTiers[id] ?? "medium"].label})`
        )
        .join(", ");

      const tracked = await flowRecordReviewEvent({
        worktreePath: wtPath,
        kind: "requested",
        reviewers: sentIds,
        summary: `${targetSummary} 자동 리뷰 요청 (Autopilot)`,
        dedupeKey: `autopilot_req:${candidate.pr_number}:${Date.now()}`,
      }).catch(() => null);
      if (tracked) {
        useFlowStore.getState().upsertFlow(wtPath, tracked);
      }

      const logged = await flowAppendPrLog(
        wtPath,
        `[Round 1] PR #${candidate.pr_number} 자동 리뷰 요청 (Autopilot): ${targetSummary}`
      ).catch(() => null);
      if (logged) {
        useFlowStore.getState().upsertFlow(wtPath, logged);
        useFlowStore.getState().bumpFlowDocVersion(wtPath);
      }

      const completed = await flowUpdateAutopilot({
        worktree_path: wtPath,
        action: "complete",
        pr_number: candidate.pr_number,
      });
      if (!isDisposed()) {
        useFlowStore.getState().upsertFlow(wtPath, completed);
        const failedSuffix =
          unresolvedFailed.length > 0
            ? ` · 지정 실패: ${unresolvedFailed.map((r) => `@${r}`).join(", ")}`
            : "";
        const noteSuffix = `${picked.shortageNote ? ` · ${picked.shortageNote}` : ""}${failedSuffix}`;
        useUiStore
          .getState()
          .showToast(
            `✅ 자동 진행 완료 · PR #${candidate.pr_number} 리뷰 요청: ${targetSummary}${noteSuffix}`,
            "success",
            5000
          );
      }
      void listAuthoredTeamReviews()
        .then((rows) => useAppStore.getState().setAuthoredReviews(rows))
        .catch(() => {});
      return "done";
    }

    if (skippedIds.length > 0) {
      const completed = await flowUpdateAutopilot({
        worktree_path: wtPath,
        action: "complete",
        pr_number: candidate.pr_number,
      });
      if (!isDisposed()) {
        useFlowStore.getState().upsertFlow(wtPath, completed);
      }
      return "done";
    }

    await onPause(
      normWt,
      wtPath,
      "review_request_failed",
      firstRes.gh_error ||
        `즐겨찾기 리뷰어 지정에 실패했습니다 (${failedIds.map((r) => `@${r}`).join(", ")}).`,
      false
    );
    return "retryable_error";
  } catch (err) {
    await onPause(
      normWt,
      wtPath,
      "review_request_failed",
      `자동 리뷰 요청 실패: ${String(err)}`,
      false
    );
    return "retryable_error";
  }
}

export interface DispatchedStageSnapshot {
  liveAddr: string;
  prevTurn: number;
  state: FlowState;
}

export async function dispatchAutopilotStagePrompt(opts: {
  normWt: string;
  wtPath: string;
  projectId: string;
  branch: string;
  prevStage: FlowStageId;
  step: Extract<
    AutopilotNextStep,
    { type: "dispatch_stage" | "dispatch_self_review_fix" }
  >;
  isDisposed: () => boolean;
  onPause: AutopilotPauseCallback;
}): Promise<DispatchedStageSnapshot | null> {
  const { normWt, wtPath, projectId, branch, prevStage, step, isDisposed, onPause } =
    opts;
  const liveAddr = findLiveAiSessionForWorktree(wtPath);
  if (!liveAddr) {
    await onPause(
      normWt,
      wtPath,
      "session_interrupted",
      "연결된 AI 세션이 종료되어 자동 진행을 멈췄습니다.",
      false
    );
    return null;
  }

  const isFix = step.type === "dispatch_self_review_fix";
  if (isFix) {
    const bumped = await flowUpdateAutopilot({
      worktree_path: wtPath,
      action: "record_self_review_fix",
    });
    if (isDisposed()) return null;
    useFlowStore.getState().upsertFlow(wtPath, bumped);
  }

  const prepared = await flowPrepareStagePrompt({
    project_id: projectId,
    worktree_path: wtPath,
    kind: isFix ? "self_review_fix" : step.kind,
    target_stage: isFix ? undefined : step.targetStage,
    mark_current: isFix ? undefined : step.markCurrent,
    session_mode: "same_session",
    is_draft_pr: false,
  });
  if (isDisposed()) return null;

  const prevTurn = useAppStore.getState().terminals[liveAddr]?.turn ?? 0;
  markFlowAutopilotDispatchBarrier(normWt, AUTOPILOT_DISPATCH_BARRIER_MS);
  useFlowStore.getState().upsertFlow(wtPath, prepared.state);

  const activeWs = useFlowStore.getState().activeFlowWorkspace;
  if (
    activeWs &&
    normalizePath(activeWs.worktreePath) === normWt &&
    activeWs.viewingStage === prevStage &&
    step.targetStage !== prevStage
  ) {
    useFlowStore.getState().setViewingFlowStage(step.targetStage);
  }

  const dispatchedAddr =
    (await withFlowPaneDispatchGuard(() =>
      dispatchFlowPromptToSession({
        projectId,
        worktreePath: wtPath,
        branch,
        currentAddress: liveAddr,
        promptInstruction: prepared.prompt_instruction,
        sessionMode: "same_session",
        stealFocus: false,
      })
    )) ?? liveAddr;
  if (isDisposed()) return null;

  useUiStore
    .getState()
    .showToast(`⚡ 자동 진행 (${branch}): '${step.targetLabel}' 단계 시작`, "info", 2600);

  return { liveAddr: dispatchedAddr, prevTurn, state: prepared.state };
}

export type SelfReviewDocNudgeOutcome =
  | { status: "nudged"; liveAddr: string; prevTurn: number; state: FlowState }
  | { status: "paused" | "noop" };

export async function runAutopilotSelfReviewDocNudge(opts: {
  normWt: string;
  wtPath: string;
  projectId: string;
  branch: string;
  flow: FlowState;
  alreadyNudged: boolean;
  isDisposed: () => boolean;
  onPause: AutopilotPauseCallback;
}): Promise<SelfReviewDocNudgeOutcome> {
  const { normWt, wtPath, projectId, branch, flow, alreadyNudged, isDisposed, onPause } =
    opts;
  const decision = await checkFlowHumanDecisionForWorktree(wtPath, flow, false);
  if (isDisposed()) return { status: "noop" };
  if (decision.kind !== "none" && decision.reason) {
    await onPause(
      normWt,
      wtPath,
      decision.reason,
      decision.detail ?? "자체 리뷰 수정 중 확인이 필요합니다.",
      decision.autoResumable
    );
    return { status: "paused" };
  }
  if (alreadyNudged) {
    await onPause(
      normWt,
      wtPath,
      "missing_doc",
      "자체 리뷰 수정 후 02-self-review.md가 갱신되지 않아 정지했습니다.",
      false
    );
    return { status: "paused" };
  }
  const liveAddr = findLiveAiSessionForWorktree(wtPath);
  if (!liveAddr) return { status: "noop" };
  const prepared = await flowPrepareStagePrompt({
    project_id: projectId,
    worktree_path: wtPath,
    kind: "sync_stage_doc",
    session_mode: "same_session",
  });
  if (isDisposed()) return { status: "noop" };
  const prevTurn = useAppStore.getState().terminals[liveAddr]?.turn ?? 0;
  markFlowAutopilotDispatchBarrier(normWt, AUTOPILOT_DISPATCH_BARRIER_MS);
  useFlowStore.getState().upsertFlow(wtPath, prepared.state);
  const dispatchedAddr =
    (await withFlowPaneDispatchGuard(() =>
      dispatchFlowPromptToSession({
        projectId,
        worktreePath: wtPath,
        branch,
        currentAddress: liveAddr,
        promptInstruction: prepared.prompt_instruction,
        sessionMode: "same_session",
        stealFocus: false,
      })
    )) ?? liveAddr;
  if (isDisposed()) return { status: "noop" };
  return { status: "nudged", liveAddr: dispatchedAddr, prevTurn, state: prepared.state };
}

export interface ActiveDispatchTracker {
  flowId: string;
  stage: FlowStageId;
  docRev: number;
  docUpdatedMs: number;
  prNumber: number | null;
  prevTurn: number;
  sawRunning: boolean;
  watchdogTimer: ReturnType<typeof setTimeout> | null;
}

export interface WorktreeAutopilotRuntime {
  inFlight: boolean;
  countdownKey: string | null;
  countdownTimer: ReturnType<typeof setTimeout> | null;
  permissionTimer: ReturnType<typeof setTimeout> | null;
  sessionLostTimer: ReturnType<typeof setTimeout> | null;
  activeDispatch: ActiveDispatchTracker | null;
  prDetectTimer: ReturnType<typeof setTimeout> | null;
  prDetectAttempt: number;
  prDetectKey: string | null;
  selfReviewNudgeTimer: ReturnType<typeof setTimeout> | null;
  selfReviewNudgedKey: string | null;
  reviewRequestAttemptKey: string | null;
  lastResumeSeq: number;
  manualResumeBypassKey: string | null;
}

export function buildAutopilotResumeSnapshotKey(
  flow: FlowState,
  terminalTurn: number
): string {
  const rev = flow.stages?.[flow.current_stage]?.doc_revision ?? 0;
  return `${flow.id}::${flow.current_stage}::${rev}::${terminalTurn}`;
}

export function isAutopilotFlowStillEligibleForStage(
  normWt: string,
  expectedStage: FlowStageId,
  expectedStatus: string | undefined
): boolean {
  if (isFlowPaneDispatchActive()) return false;
  const flowStore = useFlowStore.getState();
  const latestFlow = flowStore.flowsByWorktree[normWt];
  if (!latestFlow || !isFlowAutopilotRunning(latestFlow)) return false;
  if (latestFlow.current_stage !== expectedStage) return false;
  if (latestFlow.stages?.[expectedStage]?.status !== expectedStatus) return false;
  const latestWs = flowStore.activeFlowWorkspace;
  if (latestWs?.editingDoc && normalizePath(latestWs.worktreePath) === normWt) {
    return false;
  }
  return (
    selectWorktreeAiLivenessMask(useAppStore.getState().terminals, null, normWt) !== 2
  );
}

export function createAutopilotActiveDispatchTracker(opts: {
  normWt: string;
  wtPath: string;
  rt: WorktreeAutopilotRuntime;
  stageLabel: string;
  snapshot: DispatchedStageSnapshot;
  isDisposed: () => boolean;
  onClearActiveDispatch: (normWt: string, rt: WorktreeAutopilotRuntime) => void;
  onPause: AutopilotPauseCallback;
}): ActiveDispatchTracker {
  const { normWt, wtPath, rt, stageLabel, snapshot, isDisposed, onClearActiveDispatch, onPause } = opts;
  const { liveAddr, prevTurn, state: nextState } = snapshot;
  const targetRec = nextState.stages?.[nextState.current_stage];
  if (rt.activeDispatch?.watchdogTimer) {
    clearTimeout(rt.activeDispatch.watchdogTimer);
  }
  const tracker: ActiveDispatchTracker = {
    flowId: nextState.id,
    stage: nextState.current_stage,
    docRev: targetRec?.doc_revision ?? 0,
    docUpdatedMs: targetRec?.doc_updated_ms ?? 0,
    prNumber: nextState.pr_number ?? null,
    prevTurn,
    sawRunning: false,
    watchdogTimer: setTimeout(() => {
      if (isDisposed() || rt.activeDispatch !== tracker) return;
      tracker.watchdogTimer = null;
      const flowNow = useFlowStore.getState().flowsByWorktree[normWt];
      if (!flowNow || !isFlowAutopilotRunning(flowNow)) {
        onClearActiveDispatch(normWt, rt);
        return;
      }
      const appNow = useAppStore.getState();
      const isRunningNow = selectWorktreeAiLivenessMask(appNow.terminals, null, normWt) === 2;
      const termNow = appNow.terminals[liveAddr];
      const curRec = flowNow.stages?.[tracker.stage];
      const progressed =
        tracker.sawRunning ||
        isRunningNow ||
        (termNow?.turn ?? 0) > tracker.prevTurn ||
        flowNow.current_stage !== tracker.stage ||
        (curRec?.doc_updated_ms ?? 0) > tracker.docUpdatedMs ||
        (curRec?.doc_revision ?? 0) > tracker.docRev ||
        (flowNow.pr_number ?? null) !== tracker.prNumber;
      if (progressed) {
        tracker.sawRunning = true;
        return;
      }
      void (async () => {
        const decision = await checkFlowHumanDecisionForWorktree(wtPath, flowNow, false);
        if (decision.kind !== "none" && decision.reason) {
          await onPause(
            normWt,
            wtPath,
            decision.reason,
            decision.detail ?? "AI가 확인을 기다리고 있습니다.",
            decision.autoResumable
          );
        } else {
          await onPause(
            normWt,
            wtPath,
            "dispatch_no_response",
            `'${stageLabel}' 지시 전송 후 AI 응답이 시작되지 않아 정지했습니다.`,
            true
          );
        }
      })();
    }, AUTOPILOT_NO_RESPONSE_TIMEOUT_MS),
  };
  rt.activeDispatch = tracker;
  return tracker;
}

export function createWorktreeAutopilotRuntime(): WorktreeAutopilotRuntime {
  return {
    inFlight: false,
    countdownKey: null,
    countdownTimer: null,
    permissionTimer: null,
    sessionLostTimer: null,
    activeDispatch: null,
    prDetectTimer: null,
    prDetectAttempt: 0,
    prDetectKey: null,
    selfReviewNudgeTimer: null,
    selfReviewNudgedKey: null,
    reviewRequestAttemptKey: null,
    lastResumeSeq: 0,
    manualResumeBypassKey: null,
  };
}

export function clearWorktreeAutopilotRuntimeTimers(
  normWt: string,
  wtPath: string,
  rt: WorktreeAutopilotRuntime
): void {
  if (rt.countdownTimer !== null) {
    clearTimeout(rt.countdownTimer);
    rt.countdownTimer = null;
  }
  if (rt.countdownKey !== null) {
    rt.countdownKey = null;
    unregisterAutopilotImmediateAdvance(normWt);
    useFlowStore.getState().setAutopilotCountdown(wtPath, null);
  }
  if (rt.permissionTimer !== null) {
    clearTimeout(rt.permissionTimer);
    rt.permissionTimer = null;
  }
  if (rt.sessionLostTimer !== null) {
    clearTimeout(rt.sessionLostTimer);
    rt.sessionLostTimer = null;
  }
  if (rt.activeDispatch?.watchdogTimer) {
    clearTimeout(rt.activeDispatch.watchdogTimer);
    rt.activeDispatch.watchdogTimer = null;
  }
  if (rt.prDetectTimer !== null) {
    clearTimeout(rt.prDetectTimer);
    rt.prDetectTimer = null;
  }
  if (rt.selfReviewNudgeTimer !== null) {
    clearTimeout(rt.selfReviewNudgeTimer);
    rt.selfReviewNudgeTimer = null;
  }
}

export async function resolveVerifiedAutopilotStep(opts: {
  normWt: string;
  wtPath: string;
  flow: FlowState;
  baseStep: AutopilotNextStep;
  assignmentsCount: number;
  teamEnabled: boolean;
  trackOutgoing: boolean;
  skipHumanDecisionCheck?: boolean;
  isDisposed: () => boolean;
  onPause: AutopilotPauseCallback;
}): Promise<
  Extract<
    AutopilotNextStep,
    { type: "dispatch_stage" | "dispatch_self_review_fix" | "transition_stage" }
  > | null
> {
  const {
    normWt,
    wtPath,
    flow,
    baseStep,
    assignmentsCount,
    teamEnabled,
    trackOutgoing,
    skipHumanDecisionCheck,
    isDisposed,
    onPause,
  } = opts;
  const curStage = flow.current_stage;
  const curDesc = getFlowStageDescriptor(curStage, flow);
  const curStatus = flow.stages?.[curStage]?.status;
  const hasFreshDoc = curDesc.kind === "doc_gate" && curStatus === "awaiting_approval";

  if (curStatus !== "pending" && !skipHumanDecisionCheck) {
    const decision = await checkFlowHumanDecisionForWorktree(wtPath, flow, hasFreshDoc);
    if (isDisposed()) return null;
    if (decision.kind !== "none" && decision.reason) {
      await onPause(
        normWt,
        wtPath,
        decision.reason,
        decision.detail ?? "AI가 확인이나 결정을 기다리고 있습니다.",
        decision.autoResumable
      );
      return null;
    }
  }

  let resolvedStep: AutopilotNextStep = baseStep;
  if (curStage === "self_review" && curStatus === "awaiting_approval") {
    const reviewPath = buildFlowDocAbsPath(
      wtPath,
      curDesc.docFile ?? "02-self-review.md"
    );
    const md = await readTextFile(reviewPath)
      .then((r) => r.content)
      .catch(() => null);
    if (isDisposed()) return null;
    resolvedStep = resolveAutopilotStageStep({
      flow,
      hasLiveAiSession: true,
      isAiRunning: false,
      isEditingDoc: false,
      selfReviewNeedsFix: detectSelfReviewNeedsFix(md),
      assignmentsCount,
      teamEnabled,
      trackOutgoing,
    });
  }

  if (resolvedStep.type === "pause") {
    await onPause(
      normWt,
      wtPath,
      resolvedStep.reason,
      resolvedStep.detail,
      resolvedStep.autoResumable
    );
    return null;
  }
  if (
    resolvedStep.type === "dispatch_stage" ||
    resolvedStep.type === "dispatch_self_review_fix" ||
    resolvedStep.type === "transition_stage"
  ) {
    return resolvedStep;
  }
  return null;
}
