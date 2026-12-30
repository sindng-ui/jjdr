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
  computeWorktreeTopBucket,
  MAX_TRACKED_BUCKETS,
  setLruEntry,
} from "../utils/flowSyncHelpers";
import { selectCanonicalWorktreeAuthoredReview } from "../utils/worktreeReviewStatus";
import { selectWorktreeMatchedOpenPr } from "../utils/worktreePrBadge";
import { normalizePrNumber } from "../utils/missionDetector";
import {
  AUTOPILOT_NO_RESPONSE_TIMEOUT_MS,
  AUTOPILOT_PERMISSION_GRACE_MS,
  AUTOPILOT_SESSION_LOST_GRACE_MS,
  AUTOPILOT_STAGE_HANDOFF_DELAY_MS,
  clearFlowAutopilotDispatchBarrier,
  isFlowAutopilotRunning,
  registerAutopilotImmediateAdvance,
  resolveAutopilotStageStep,
  unregisterAutopilotImmediateAdvance,
  type AutopilotNextStep,
} from "../utils/flowAutopilot";
import {
  checkFlowHumanDecisionForWorktree,
  clearWorktreeAutopilotRuntimeTimers,
  createWorktreeAutopilotRuntime,
  dispatchAutopilotStagePrompt,
  executeAutopilotFavoriteReviewRequest,
  probeAutopilotBranchPrOnce,
  resolveVerifiedAutopilotStep,
  runAutopilotSelfReviewDocNudge,
  type ActiveDispatchTracker,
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
    let initialSnapshotChecked = false;
    const runtimeByWt = new Map<string, WorktreeAutopilotRuntime>();
    const bootHoldUpdatedMsByWt = new Map<string, number>();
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
      bootHoldUpdatedMsByWt.delete(normWt);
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
        const { liveAddr, prevTurn, state: nextState } = dispatched;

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
            if (disposed || rt.activeDispatch !== tracker) return;
            tracker.watchdogTimer = null;
            const flowNow = useFlowStore.getState().flowsByWorktree[normWt];
            if (!flowNow || !isFlowAutopilotRunning(flowNow)) {
              clearActiveDispatch(normWt, rt);
              return;
            }
            const appNow = useAppStore.getState();
            const isRunningNow =
              selectWorktreeAiLivenessMask(appNow.terminals, null, normWt) === 2;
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
              const decision = await checkFlowHumanDecisionForWorktree(
                wtPath,
                flowNow,
                false
              );
              if (decision.kind !== "none" && decision.reason) {
                await pauseFlow(
                  normWt,
                  wtPath,
                  decision.reason,
                  decision.detail ?? "AI가 확인을 기다리고 있습니다.",
                  decision.autoResumable
                );
              } else {
                await pauseFlow(
                  normWt,
                  wtPath,
                  "dispatch_no_response",
                  `'${step.targetLabel}' 지시 전송 후 AI 응답이 시작되지 않아 정지했습니다.`,
                  true
                );
              }
            })();
          }, AUTOPILOT_NO_RESPONSE_TIMEOUT_MS),
        };
        rt.activeDispatch = tracker;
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
        if (disposed) return;
        const latestFlow = useFlowStore.getState().flowsByWorktree[normWt];
        if (!latestFlow || !isFlowAutopilotRunning(latestFlow)) return;
        if (step.type === "transition_stage") {
          rt.inFlight = true;
          void flowTransitionStage(wtPath, step.targetStage, step.markCurrent, null)
            .then((updated) => {
              if (disposed) return;
              useFlowStore.getState().upsertFlow(wtPath, updated);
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
      const rec = flow.stages?.self_review;
      const nudgeKey = `${flow.id}::self_review::${rec?.started_ms ?? 0}`;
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
            if (res === "nudged") rt.selfReviewNudgedKey = nudgeKey;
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
      if ((app.settings.app_mode ?? "full") === "review_only") return;
      const flows = useFlowStore.getState().flowsByWorktree;
      const flowEntries = Object.entries(flows);

      let anyAutopilotEnabled = false;
      for (const [, f] of flowEntries) {
        if (f?.autopilot?.enabled) {
          anyAutopilotEnabled = true;
          break;
        }
      }
      if (!anyAutopilotEnabled) {
        for (const [normWt, rt] of runtimeByWt.entries()) {
          clearWorktreeAutopilotRuntimeTimers(normWt, normWt, rt);
        }
        runtimeByWt.clear();
        bootHoldUpdatedMsByWt.clear();
        if (flowEntries.length > 0) initialSnapshotChecked = true;
        return;
      }

      const activeWs = useFlowStore.getState().activeFlowWorkspace;
      const teamEnabled = app.settings.team?.enabled ?? false;
      const trackOutgoing = app.settings.team?.track_outgoing_prs !== false;

      const sessionsByFlowWt = new Map<string, EnrichedSession[]>();
      for (const sess of app.computed.allSessions) {
        const normSessWt = normalizePath(sess.worktreePath);
        if (!flows[normSessWt]?.autopilot?.enabled) continue;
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
          if (!flow?.autopilot?.enabled) continue;
          liveEnabledWts.add(normWt);

          const rt = getRuntime(normWt);
          const wtAiSessions = (sessionsByFlowWt.get(normWt) ?? []).filter(
            (s) => !isPlainShellTerminal(s.terminal)
          );
          const livenessMask = selectWorktreeAiLivenessMask(app.terminals, null, normWt);
          const isAiRunning = livenessMask === 2;
          const hasLiveAiSession =
            livenessMask > 0 ||
            wtAiSessions.some((s) => s.terminal.state === "live") ||
            Boolean(findLiveAiSessionForWorktree(wt.path));
          if (hasLiveAiSession) {
            clearSessionLostTimer(rt);
          }
          const prevBucket = lastBucketByWt.get(normWt);
          const curBucket = computeWorktreeTopBucket(wtAiSessions);
          setLruEntry(lastBucketByWt, normWt, curBucket, MAX_TRACKED_BUCKETS);

          if (!initialSnapshotChecked) {
            const curStatus = flow.stages?.[flow.current_stage]?.status;
            if (
              isFlowAutopilotRunning(flow) &&
              !isAiRunning &&
              (curStatus === "awaiting_approval" ||
                (curStatus === "pending" && flow.current_stage !== "plan"))
            ) {
              bootHoldUpdatedMsByWt.set(normWt, flow.updated_ms);
            }
          }
          const bootHoldMs = bootHoldUpdatedMsByWt.get(normWt);
          if (bootHoldMs !== undefined && (isAiRunning || flow.updated_ms !== bootHoldMs)) {
            bootHoldUpdatedMsByWt.delete(normWt);
          }

          if (rt.activeDispatch) {
            if (isAiRunning || flow.current_stage !== rt.activeDispatch.stage) {
              rt.activeDispatch.sawRunning = true;
            }
            if (rt.activeDispatch.sawRunning && !isAiRunning && flow.current_stage === rt.activeDispatch.stage) {
              clearActiveDispatch(normWt, rt);
            }
          }

          if (flow.autopilot.status === "paused" && flow.autopilot.auto_resumable && isAiRunning) {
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

          if (bootHoldUpdatedMsByWt.has(normWt)) continue;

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
                  if (!disposed) useFlowStore.getState().upsertFlow(wtPathCopy, updated);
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
                  if (res === "retryable_error") rt.reviewRequestAttemptKey = null;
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
          rt.inFlight = true;
          void resolveVerifiedAutopilotStep({
            normWt,
            wtPath: wtPathCopy,
            flow: flowSnapshot,
            baseStep,
            assignmentsCount,
            teamEnabled,
            trackOutgoing,
            isDisposed,
            onPause: pauseFlow,
          })
            .then((resolvedStep) => {
              if (!resolvedStep || disposed) return;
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
          bootHoldUpdatedMsByWt.delete(normWt);
        }
      }
      initialSnapshotChecked = true;
    };

    evaluateAutopilotFlows();

    const unsubApp = useAppStore.subscribe((state, prev) => {
      if (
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
      bootHoldUpdatedMsByWt.clear();
      unsubApp();
      unsubFlow();
    };
  }, []);
}
