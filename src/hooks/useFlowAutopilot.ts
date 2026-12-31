import { useEffect } from "react";
import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import {
  flowTransitionStage,
  flowUpdateAutopilot,
} from "../services/tauriFlowBridge";
import {
  isPermissionApprovalPending,
  isPlainShellTerminal,
  normalizePath,
} from "../workers/dashboardLogic";
import { selectWorktreeAiLivenessMask } from "../utils/flowLiveness";
import {
  findLiveAiSessionForWorktree,
  isFlowPaneDispatchActive,
} from "../utils/flowWorkspace";
import {
  acknowledgeWorktreeFlowSessions,
  markFlowDispatched,
} from "../utils/zenFlowRouting";
import {
  computeWorktreeTopBucket,
  MAX_TRACKED_BUCKETS,
  setLruEntry,
} from "../utils/flowSyncHelpers";
import { selectCanonicalWorktreeAuthoredReview } from "../utils/worktreeReviewStatus";
import { selectWorktreeMatchedOpenPr } from "../utils/worktreePrBadge";
import { normalizePrNumber } from "../utils/missionDetector";
import {
  AUTOPILOT_PERMISSION_GRACE_MS,
  AUTOPILOT_SESSION_LOST_GRACE_MS,
  AUTOPILOT_STAGE_HANDOFF_DELAY_MS,
  buildAutopilotSelfReviewNudgeKey,
  buildLiveAiAddressByWorktree,
  clearFlowAutopilotDispatchBarrier,
  getAutopilotManualResumeSeq,
  isFlowAutopilotDispatchBarrierActive,
  isFlowAutopilotRunning,
  isFlowAutopilotWatchable,
  registerAutopilotImmediateAdvance,
  resolveAutopilotStageStep,
  shouldPauseAutopilotOnAppRestart,
  unregisterAutopilotImmediateAdvance,
  type AutopilotNextStep,
} from "../utils/flowAutopilot";
import {
  buildAutopilotResumeSnapshotKey,
  clearWorktreeAutopilotRuntimeTimers,
  createAutopilotActiveDispatchTracker,
  createWorktreeAutopilotRuntime,
  dispatchAutopilotStagePrompt,
  executeAutopilotFavoriteReviewRequest,
  isAutopilotFlowStillEligibleForStage,
  probeAutopilotBranchPrOnce,
  resolveVerifiedAutopilotStep,
  runAutopilotSelfReviewDocNudge,
  type WorktreeAutopilotRuntime,
} from "../utils/flowAutopilotExecutor";
import type { EnrichedSession } from "../types/domain";
import type { FlowAutopilotPauseReason, FlowStageId, FlowState } from "../types/flow";

const PR_DETECT_DELAYS_MS = [300, 2_500, 5_500] as const;

/**
 * Global 0-rerender background Flow Autopilot orchestrator mounted in `AppSyncControllers`.
 * - 0-cost fast path when zero flows have `autopilot.enabled === true`.
 * - Runs even when `FlowLeftPaneShell` is closed and never steals user terminal focus.
 * - Delegates PR probing & favorite-reviewer assignment to `flowAutopilotExecutor.ts`.
 */
export function useFlowAutopilot(): void {
  useEffect(() => {
    let disposed = false;
    const bootedAtMs = Date.now();
    const bootCheckedWts = new Map<string, true>();
    const runtimeByWt = new Map<string, WorktreeAutopilotRuntime>();
    const lastConsumedResumeSeqByWt = new Map<string, number>();
    const lastBucketByWt = new Map<string, string>();
    const resumingInFlight = new Set<string>();
    const pauseInFlight = new Set<string>();

    const isDisposed = () => disposed;

    const getRuntime = (normWt: string): WorktreeAutopilotRuntime => {
      let rt = runtimeByWt.get(normWt);
      if (!rt) {
        rt = createWorktreeAutopilotRuntime();
        setLruEntry(runtimeByWt, normWt, rt, MAX_TRACKED_BUCKETS);
      }
      return rt;
    };

    const cancelCountdown = (
      normWt: string,
      wtPath: string,
      rt: WorktreeAutopilotRuntime
    ) => {
      if (rt.countdownTimer !== null) {
        clearTimeout(rt.countdownTimer);
        rt.countdownTimer = null;
      }
      if (rt.countdownKey !== null) {
        rt.countdownKey = null;
        unregisterAutopilotImmediateAdvance(normWt);
        useFlowStore.getState().setAutopilotCountdown(wtPath, null);
      }
    };

    const clearActiveDispatch = (normWt: string, rt: WorktreeAutopilotRuntime) => {
      if (rt.activeDispatch?.watchdogTimer) {
        clearTimeout(rt.activeDispatch.watchdogTimer);
      }
      rt.activeDispatch = null;
      clearFlowAutopilotDispatchBarrier(normWt);
    };

    const clearSessionLostTimer = (rt: WorktreeAutopilotRuntime) => {
      if (rt.sessionLostTimer !== null) {
        clearTimeout(rt.sessionLostTimer);
        rt.sessionLostTimer = null;
      }
    };

    const pauseFlow = async (
      normWt: string,
      wtPath: string,
      reason: FlowAutopilotPauseReason,
      detail: string,
      autoResumable: boolean
    ) => {
      if (disposed || pauseInFlight.has(normWt)) return;
      const cur = useFlowStore.getState().flowsByWorktree[normWt];
      if (!cur || !isFlowAutopilotRunning(cur)) return;
      pauseInFlight.add(normWt);
      const rt = getRuntime(normWt);
      cancelCountdown(normWt, wtPath, rt);
      clearSessionLostTimer(rt);
      clearActiveDispatch(normWt, rt);
      try {
        const updated = await flowUpdateAutopilot({
          worktree_path: wtPath,
          action: "pause",
          reason,
          detail,
          auto_resumable: autoResumable,
        });
        if (!disposed) {
          useFlowStore.getState().upsertFlow(wtPath, updated);
          useUiStore
            .getState()
            .showToast(`자동 진행 일시정지 (${cur.branch}): ${detail}`, "info", 4600);
        }
      } catch {
        // Non-fatal
      } finally {
        pauseInFlight.delete(normWt);
      }
    };

    const resumeFlowIfAutoResumable = async (normWt: string, wtPath: string) => {
      if (disposed || resumingInFlight.has(normWt)) return;
      const cur = useFlowStore.getState().flowsByWorktree[normWt];
      if (
        !cur?.autopilot?.enabled ||
        cur.autopilot.status !== "paused" ||
        !cur.autopilot.auto_resumable
      ) {
        return;
      }
      resumingInFlight.add(normWt);
      try {
        const updated = await flowUpdateAutopilot({
          worktree_path: wtPath,
          action: "resume",
        });
        if (!disposed) {
          useFlowStore.getState().upsertFlow(wtPath, updated);
          useUiStore
            .getState()
            .showToast(
              `AI가 재개되어 '${cur.branch}' 자동 진행을 복귀했습니다.`,
              "info",
              2800
            );
        }
      } catch {
        // Non-fatal
      } finally {
        resumingInFlight.delete(normWt);
      }
    };

    const armActiveDispatchTracker = (
      normWt: string,
      wtPath: string,
      rt: WorktreeAutopilotRuntime,
      stageLabel: string,
      snapshot: { liveAddr: string; prevTurn: number; state: FlowState }
    ) => {
      createAutopilotActiveDispatchTracker({
        normWt,
        wtPath,
        rt,
        stageLabel,
        snapshot,
        isDisposed,
        onClearActiveDispatch: clearActiveDispatch,
        onPause: pauseFlow,
      });
    };

    const dispatchStageWithWatchdog = async (opts: {
      normWt: string;
      wtPath: string;
      projectId: string;
      branch: string;
      prevStage: FlowStageId;
      step: Extract<
        AutopilotNextStep,
        { type: "dispatch_stage" | "dispatch_self_review_fix" }
      >;
    }) => {
      const { normWt, wtPath, projectId, branch, prevStage, step } = opts;
      const rt = getRuntime(normWt);
      if (rt.inFlight || disposed) return;
      const latestFlow = useFlowStore.getState().flowsByWorktree[normWt];
      if (!latestFlow || !isFlowAutopilotRunning(latestFlow)) return;

      rt.inFlight = true;
      try {
        const dispatched = await dispatchAutopilotStagePrompt({
          normWt,
          wtPath,
          projectId,
          branch,
          prevStage,
          step,
          isDisposed,
          onPause: pauseFlow,
        });
        if (!dispatched || disposed) return;
        markFlowDispatched(wtPath);
        acknowledgeWorktreeFlowSessions(wtPath, {
          address: dispatched.liveAddr,
          includeNonPermNeedsYou: true,
        });
        armActiveDispatchTracker(normWt, wtPath, rt, step.targetLabel, dispatched);
      } catch (err) {
        await pauseFlow(normWt, wtPath, "terminal_error", `단계 전달 실패: ${String(err)}`, false);
      } finally {
        rt.inFlight = false;
      }
    };

    const runBackgroundPrDetectShot = (
      normWt: string,
      wtPath: string,
      projectId: string,
      branch: string,
      flowId: string,
      startedMs: number
    ) => {
      const rt = getRuntime(normWt);
      const detectKey = `${flowId}::${startedMs}`;
      if (rt.prDetectKey !== detectKey) {
        if (rt.prDetectTimer !== null) clearTimeout(rt.prDetectTimer);
        rt.prDetectTimer = null;
        rt.prDetectKey = detectKey;
        rt.prDetectAttempt = 0;
      }
      if (rt.prDetectTimer !== null || rt.inFlight) return;
      if (rt.prDetectAttempt >= PR_DETECT_DELAYS_MS.length) return;

      const delayMs = PR_DETECT_DELAYS_MS[rt.prDetectAttempt];
      rt.prDetectTimer = setTimeout(() => {
        rt.prDetectTimer = null;
        if (disposed) return;
        const curFlow = useFlowStore.getState().flowsByWorktree[normWt];
        if (
          !curFlow ||
          curFlow.id !== flowId ||
          !isFlowAutopilotRunning(curFlow) ||
          curFlow.current_stage !== "pr" ||
          curFlow.pr_number != null
        ) {
          return;
        }
        if (selectWorktreeAiLivenessMask(useAppStore.getState().terminals, null, normWt) === 2) {
          return;
        }
        rt.inFlight = true;
        const attemptIdx = rt.prDetectAttempt;
        rt.prDetectAttempt += 1;
        void probeAutopilotBranchPrOnce({
          normWt,
          wtPath,
          projectId,
          branch,
          flow: curFlow,
          isFirstAttempt: attemptIdx === 0,
          isDisposed,
          onPause: pauseFlow,
        })
          .then((outcome) => {
            rt.inFlight = false;
            if (disposed || outcome !== "not_found") return;
            if (rt.prDetectAttempt < PR_DETECT_DELAYS_MS.length) {
              runBackgroundPrDetectShot(normWt, wtPath, projectId, branch, flowId, startedMs);
            } else {
              void pauseFlow(
                normWt,
                wtPath,
                "pr_not_detected",
                "PR 생성 완료 후 열린 PR을 찾지 못했습니다. 터미널이나 GitHub에서 확인해 주세요.",
                false
              );
            }
          })
          .catch(() => {
            rt.inFlight = false;
          });
      }, delayMs);
    };

    const scheduleCountdownAndRun = (opts: {
      normWt: string;
      wtPath: string;
      projectId: string;
      branch: string;
      flow: FlowState;
      step: Extract<
        AutopilotNextStep,
        { type: "dispatch_stage" | "dispatch_self_review_fix" | "transition_stage" }
      >;
    }) => {
      const { normWt, wtPath, projectId, branch, flow, step } = opts;
      const rt = getRuntime(normWt);
      const rec = flow.stages?.[flow.current_stage];
      const key = `${flow.id}::${flow.current_stage}::${rec?.status ?? ""}::${
        rec?.doc_revision ?? 0
      }::${rec?.doc_updated_ms ?? 0}::${step.type}::${step.targetStage}`;
      if (rt.countdownKey === key) return;
      cancelCountdown(normWt, wtPath, rt);

      const executeNow = () => {
        cancelCountdown(normWt, wtPath, rt);
        if (
          disposed ||
          !isAutopilotFlowStillEligibleForStage(normWt, flow.current_stage, rec?.status)
        ) {
          return;
        }
        rt.manualResumeBypassKey = null;
        if (step.type === "transition_stage") {
          rt.inFlight = true;
          void flowTransitionStage(wtPath, step.targetStage, step.markCurrent, null)
            .then((updated) => {
              if (disposed) return;
              useFlowStore.getState().upsertFlow(wtPath, updated);
              acknowledgeWorktreeFlowSessions(wtPath, { includeNonPermNeedsYou: true });
              const activeWs = useFlowStore.getState().activeFlowWorkspace;
              if (
                activeWs &&
                normalizePath(activeWs.worktreePath) === normWt &&
                activeWs.viewingStage === flow.current_stage
              ) {
                useFlowStore.getState().setViewingFlowStage(step.targetStage);
              }
            })
            .catch((err) => pauseFlow(normWt, wtPath, "terminal_error", String(err), false))
            .finally(() => {
              rt.inFlight = false;
            });
          return;
        }
        void dispatchStageWithWatchdog({
          normWt,
          wtPath,
          projectId,
          branch,
          prevStage: flow.current_stage,
          step,
        });
      };

      const deadlineMs = Date.now() + AUTOPILOT_STAGE_HANDOFF_DELAY_MS;
      rt.countdownKey = key;
      registerAutopilotImmediateAdvance(normWt, executeNow);
      useFlowStore.getState().setAutopilotCountdown(wtPath, {
        targetStage: step.targetStage,
        targetLabel: step.targetLabel,
        deadlineMs,
        actionKind: step.type,
      });
      rt.countdownTimer = setTimeout(executeNow, AUTOPILOT_STAGE_HANDOFF_DELAY_MS);
    };

    const scheduleSelfReviewMissingDocRecovery = (
      normWt: string,
      wtPath: string,
      projectId: string,
      branch: string,
      flow: FlowState
    ) => {
      const rt = getRuntime(normWt);
      const nudgeKey = buildAutopilotSelfReviewNudgeKey(flow);
      if (rt.selfReviewNudgeTimer !== null || rt.inFlight) return;
      rt.selfReviewNudgeTimer = setTimeout(() => {
        rt.selfReviewNudgeTimer = null;
        if (disposed) return;
        const curFlow = useFlowStore.getState().flowsByWorktree[normWt];
        if (
          !curFlow ||
          !isFlowAutopilotRunning(curFlow) ||
          curFlow.current_stage !== "self_review" ||
          curFlow.stages?.self_review?.status !== "active"
        ) {
          return;
        }
        if (selectWorktreeAiLivenessMask(useAppStore.getState().terminals, null, normWt) === 2) {
          return;
        }
        rt.inFlight = true;
        const alreadyNudged = rt.selfReviewNudgedKey === nudgeKey;
        void runAutopilotSelfReviewDocNudge({
          normWt,
          wtPath,
          projectId,
          branch,
          flow: curFlow,
          alreadyNudged,
          isDisposed,
          onPause: pauseFlow,
        })
          .then((res) => {
            if (res.status === "nudged" && !disposed) {
              rt.selfReviewNudgedKey = nudgeKey;
              armActiveDispatchTracker(normWt, wtPath, rt, "자체 리뷰 문서 동기화", res);
            }
          })
          .catch(() => {})
          .finally(() => {
            rt.inFlight = false;
          });
      }, 1_100);
    };

    const evaluateAutopilotFlows = () => {
      if (disposed) return;
      const app = useAppStore.getState();
      if (!app.hydrated || (app.settings.app_mode ?? "full") === "review_only") return;
      const flows = useFlowStore.getState().flowsByWorktree;
      let anyWatchable = false;
      for (const normWt in flows) {
        if (isFlowAutopilotWatchable(flows[normWt])) {
          anyWatchable = true;
          break;
        }
      }
      if (!anyWatchable) {
        for (const [normWt, rt] of runtimeByWt.entries()) {
          clearWorktreeAutopilotRuntimeTimers(normWt, normWt, rt);
        }
        runtimeByWt.clear();
        return;
      }

      const activeWs = useFlowStore.getState().activeFlowWorkspace;
      const teamEnabled = app.settings.team?.enabled ?? false;
      const trackOutgoing = app.settings.team?.track_outgoing_prs !== false;
      const liveAiAddrByWt = buildLiveAiAddressByWorktree(app.terminals);

      const sessionsByFlowWt = new Map<string, EnrichedSession[]>();
      for (const sess of app.computed.allSessions) {
        const normSessWt = normalizePath(sess.worktreePath);
        if (!isFlowAutopilotWatchable(flows[normSessWt])) continue;
        const arr = sessionsByFlowWt.get(normSessWt);
        if (arr) arr.push(sess);
        else sessionsByFlowWt.set(normSessWt, [sess]);
      }

      const liveEnabledWts = new Set<string>();
      for (const proj of app.projects) {
        const worktrees = app.worktreesByProject[proj.id] ?? [];
        for (const wt of worktrees) {
          const normWt = normalizePath(wt.path);
          const flow = flows[normWt];
          if (!isFlowAutopilotWatchable(flow)) continue;
          liveEnabledWts.add(normWt);

          const rt = getRuntime(normWt);
          const wtAiSessions = (sessionsByFlowWt.get(normWt) ?? []).filter(
            (s) => !isPlainShellTerminal(s.terminal)
          );
          const livenessMask = selectWorktreeAiLivenessMask(app.terminals, null, normWt);
          const isAiRunning = livenessMask === 2;
          const liveAiAddrNow = liveAiAddrByWt.get(normWt) ?? null;
          const hasLiveAiSession =
            livenessMask > 0 ||
            wtAiSessions.some((s) => s.terminal.state === "live") ||
            Boolean(liveAiAddrNow);
          if (hasLiveAiSession) {
            clearSessionLostTimer(rt);
          }
          const prevBucket = lastBucketByWt.get(normWt);
          const curBucket = computeWorktreeTopBucket(wtAiSessions);
          setLruEntry(lastBucketByWt, normWt, curBucket, MAX_TRACKED_BUCKETS);

          const resumeSeq = getAutopilotManualResumeSeq(normWt);
          if (resumeSeq > (lastConsumedResumeSeqByWt.get(normWt) ?? 0)) {
            setLruEntry(lastConsumedResumeSeqByWt, normWt, resumeSeq, MAX_TRACKED_BUCKETS);
            rt.lastResumeSeq = resumeSeq;
            rt.reviewRequestAttemptKey = null;
            rt.prDetectAttempt = 0;
            rt.prDetectKey = null;
            rt.selfReviewNudgedKey = null;
            const liveTurn = liveAiAddrNow ? app.terminals[liveAiAddrNow]?.turn ?? 0 : 0;
            rt.manualResumeBypassKey = buildAutopilotResumeSnapshotKey(flow, liveTurn);
          }

          if (!bootCheckedWts.has(normWt)) {
            setLruEntry(bootCheckedWts, normWt, true, MAX_TRACKED_BUCKETS);
            if (shouldPauseAutopilotOnAppRestart(flow, isAiRunning, bootedAtMs)) {
              void pauseFlow(
                normWt,
                wt.path,
                "app_restarted",
                "앱 재시작 직후 안전을 위해 자동 진행을 일시정지했습니다.",
                false
              );
              continue;
            }
          }

          if (rt.activeDispatch) {
            if (flow.current_stage !== rt.activeDispatch.stage) {
              clearActiveDispatch(normWt, rt);
            } else if (isAiRunning) {
              rt.activeDispatch.sawRunning = true;
            } else if (rt.activeDispatch.sawRunning) {
              clearActiveDispatch(normWt, rt);
            }
          }

          if (flow.autopilot?.status === "paused" && flow.autopilot.auto_resumable && isAiRunning) {
            void resumeFlowIfAutoResumable(normWt, wt.path);
            continue;
          }

          const isEditingDoc = Boolean(
            activeWs?.editingDoc && normalizePath(activeWs.worktreePath) === normWt
          );
          if (!isFlowAutopilotRunning(flow) || isAiRunning || isEditingDoc || isFlowPaneDispatchActive()) {
            cancelCountdown(normWt, wt.path, rt);
            clearSessionLostTimer(rt);
            if (rt.permissionTimer !== null) {
              clearTimeout(rt.permissionTimer);
              rt.permissionTimer = null;
            }
            continue;
          }

          const hasPermissionPending =
            curBucket === "needs_you" ||
            wtAiSessions.some(
              (s) => s.terminal.state === "live" && isPermissionApprovalPending(s.terminal)
            );
          if (hasPermissionPending) {
            cancelCountdown(normWt, wt.path, rt);
            if (rt.permissionTimer === null) {
              const wtPathCopy = wt.path;
              rt.permissionTimer = setTimeout(() => {
                rt.permissionTimer = null;
                if (disposed) return;
                const latestFlow = useFlowStore.getState().flowsByWorktree[normWt];
                if (!latestFlow || !isFlowAutopilotRunning(latestFlow)) return;
                const liveAiNow = useAppStore
                  .getState()
                  .computed.allSessions.filter(
                    (s) =>
                      normalizePath(s.worktreePath) === normWt &&
                      !isPlainShellTerminal(s.terminal) &&
                      s.terminal.state === "live"
                  );
                const stillNeedsPerm =
                  computeWorktreeTopBucket(liveAiNow) === "needs_you" ||
                  liveAiNow.some((s) => isPermissionApprovalPending(s.terminal));
                if (stillNeedsPerm) {
                  void pauseFlow(
                    normWt,
                    wtPathCopy,
                    "permission_pending",
                    "AI가 명령/편집 권한 승인을 기다리고 있습니다. 승인하면 자동으로 이어집니다.",
                    true
                  );
                }
              }, AUTOPILOT_PERMISSION_GRACE_MS);
            }
            continue;
          } else if (rt.permissionTimer !== null) {
            clearTimeout(rt.permissionTimer);
            rt.permissionTimer = null;
          }

          if (
            (rt.activeDispatch && !rt.activeDispatch.sawRunning) ||
            isFlowAutopilotDispatchBarrierActive(normWt)
          ) {
            continue;
          }

          if (
            flow.current_stage === "self_review" &&
            flow.stages?.self_review?.status === "active" &&
            (flow.stages.self_review.doc_revision ?? 0) > 0 &&
            prevBucket === "running" &&
            (curBucket === "ready" || curBucket === "idle")
          ) {
            scheduleSelfReviewMissingDocRecovery(normWt, wt.path, proj.id, wt.branch, flow);
            continue;
          }

          if (rt.inFlight) continue;

          const meta = app.worktreeMeta[normWt];
          const manualPr = normalizePrNumber(meta?.pr_number);
          const matchedOpenPr = selectWorktreeMatchedOpenPr(
            wt.is_main,
            proj.id,
            wt.branch,
            meta,
            app.myOpenPrs,
            app.myOpenPrByProjectBranch
          );
          const exactPr =
            manualPr ?? normalizePrNumber(matchedOpenPr?.pr_number) ?? flow.pr_number ?? null;
          const authoredReview = selectCanonicalWorktreeAuthoredReview(app, {
            isMain: wt.is_main,
            isAutoReview: false,
            project: proj,
            branch: wt.branch,
            prNumber: exactPr,
            prUrl: meta?.pr_url ?? matchedOpenPr?.pr_url ?? flow.pr_url ?? null,
            expectedRepoUrl: matchedOpenPr?.repo_url ?? null,
            prBadgeHidden: meta?.pr_badge_hidden,
            hasManualPr: manualPr !== null,
            exactPrNumber: exactPr,
          });
          const assignmentsCount = authoredReview?.assignments.length ?? 0;

          const baseStep = resolveAutopilotStageStep({
            flow,
            hasLiveAiSession,
            isAiRunning,
            isEditingDoc,
            selfReviewNeedsFix: false,
            assignmentsCount,
            teamEnabled,
            trackOutgoing,
          });

          if (baseStep.type === "wait") continue;
          if (baseStep.type === "pause") {
            if (baseStep.reason === "session_interrupted") {
              if (!app.health.connected) {
                clearSessionLostTimer(rt);
                continue;
              }
              if (rt.sessionLostTimer === null) {
                const wtPathCopy = wt.path;
                const pauseDetail = baseStep.detail;
                rt.sessionLostTimer = setTimeout(() => {
                  rt.sessionLostTimer = null;
                  if (disposed) return;
                  const latestApp = useAppStore.getState();
                  if (!latestApp.health.connected) return;
                  const latestFlow = useFlowStore.getState().flowsByWorktree[normWt];
                  if (!latestFlow || !isFlowAutopilotRunning(latestFlow)) return;
                  const liveMaskNow = selectWorktreeAiLivenessMask(
                    latestApp.terminals,
                    null,
                    normWt
                  );
                  const hasLiveInComputed = latestApp.computed.allSessions.some(
                    (s) =>
                      normalizePath(s.worktreePath) === normWt &&
                      !isPlainShellTerminal(s.terminal) &&
                      s.terminal.state === "live"
                  );
                  if (
                    liveMaskNow > 0 ||
                    hasLiveInComputed ||
                    Boolean(findLiveAiSessionForWorktree(wtPathCopy))
                  ) {
                    return;
                  }
                  void pauseFlow(
                    normWt,
                    wtPathCopy,
                    "session_interrupted",
                    pauseDetail,
                    false
                  );
                }, AUTOPILOT_SESSION_LOST_GRACE_MS);
              }
              continue;
            }
            void pauseFlow(normWt, wt.path, baseStep.reason, baseStep.detail, baseStep.autoResumable);
            continue;
          }
          if (baseStep.type === "complete") {
            if (!rt.inFlight) {
              rt.inFlight = true;
              const wtPathCopy = wt.path;
              void flowUpdateAutopilot({
                worktree_path: wtPathCopy,
                action: "complete",
                pr_number: baseStep.prNumber,
              })
                .then((updated) => {
                  if (!disposed) {
                    useFlowStore.getState().upsertFlow(wtPathCopy, updated);
                    acknowledgeWorktreeFlowSessions(wtPathCopy, { includeNonPermNeedsYou: true });
                  }
                })
                .catch(() => {})
                .finally(() => {
                  rt.inFlight = false;
                });
            }
            continue;
          }
          if (baseStep.type === "detect_pr") {
            runBackgroundPrDetectShot(
              normWt,
              wt.path,
              proj.id,
              wt.branch,
              flow.id,
              flow.stages?.pr?.started_ms ?? flow.updated_ms
            );
            continue;
          }
          if (baseStep.type === "request_favorite_reviewers") {
            const reqKey = `${flow.id}::${flow.pr_number ?? ""}`;
            if (!rt.inFlight && rt.reviewRequestAttemptKey !== reqKey) {
              rt.inFlight = true;
              rt.reviewRequestAttemptKey = reqKey;
              void executeAutopilotFavoriteReviewRequest({
                normWt,
                wtPath: wt.path,
                projectId: proj.id,
                flow,
                isDisposed,
                onPause: pauseFlow,
              })
                .then((res) => {
                  if (res === "retryable_error") {
                    rt.reviewRequestAttemptKey = null;
                  } else {
                    acknowledgeWorktreeFlowSessions(wt.path, { includeNonPermNeedsYou: true });
                  }
                })
                .finally(() => {
                  rt.inFlight = false;
                });
            }
            continue;
          }

          if (rt.inFlight || rt.countdownKey !== null) continue;
          const wtPathCopy = wt.path;
          const projIdCopy = proj.id;
          const branchCopy = wt.branch;
          const flowSnapshot = flow;
          const expectedStageStatus = flowSnapshot.stages?.[flowSnapshot.current_stage]?.status;
          const liveTurnNow = liveAiAddrNow ? app.terminals[liveAiAddrNow]?.turn ?? 0 : 0;
          const snapKey = buildAutopilotResumeSnapshotKey(flowSnapshot, liveTurnNow);
          const skipHumanDecisionCheck = rt.manualResumeBypassKey === snapKey;
          rt.inFlight = true;
          void resolveVerifiedAutopilotStep({
            normWt,
            wtPath: wtPathCopy,
            flow: flowSnapshot,
            baseStep,
            assignmentsCount,
            teamEnabled,
            trackOutgoing,
            skipHumanDecisionCheck,
            isDisposed,
            onPause: pauseFlow,
          })
            .then((resolvedStep) => {
              if (
                !resolvedStep ||
                disposed ||
                !isAutopilotFlowStillEligibleForStage(
                  normWt,
                  flowSnapshot.current_stage,
                  expectedStageStatus
                )
              ) {
                return;
              }
              if (skipHumanDecisionCheck) rt.manualResumeBypassKey = null;
              scheduleCountdownAndRun({
                normWt,
                wtPath: wtPathCopy,
                projectId: projIdCopy,
                branch: branchCopy,
                flow: flowSnapshot,
                step: resolvedStep,
              });
            })
            .finally(() => {
              rt.inFlight = false;
            });
        }
      }

      for (const [normWt, rt] of Array.from(runtimeByWt.entries())) {
        if (!liveEnabledWts.has(normWt)) {
          clearWorktreeAutopilotRuntimeTimers(normWt, normWt, rt);
          runtimeByWt.delete(normWt);
        }
      }
    };

    evaluateAutopilotFlows();

    const unsubApp = useAppStore.subscribe((state, prev) => {
      if (
        state.hydrated !== prev.hydrated ||
        state.health.connected !== prev.health.connected ||
        state.computedStructureToken !== prev.computedStructureToken ||
        state.terminals !== prev.terminals ||
        state.authoredReviews !== prev.authoredReviews ||
        state.worktreesByProject !== prev.worktreesByProject ||
        state.settings.team !== prev.settings.team
      ) {
        evaluateAutopilotFlows();
      }
    });

    const unsubFlow = useFlowStore.subscribe((state, prev) => {
      if (
        state.flowsByWorktree !== prev.flowsByWorktree ||
        state.activeFlowWorkspace?.editingDoc !== prev.activeFlowWorkspace?.editingDoc
      ) {
        evaluateAutopilotFlows();
      }
    });

    return () => {
      disposed = true;
      for (const [normWt, rt] of runtimeByWt.entries()) {
        clearWorktreeAutopilotRuntimeTimers(normWt, normWt, rt);
      }
      runtimeByWt.clear();
      bootCheckedWts.clear();
      lastConsumedResumeSeqByWt.clear();
      unsubApp();
      unsubFlow();
    };
  }, []);
}
