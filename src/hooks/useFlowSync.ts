import { useEffect } from "react";
import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import {
  flowCheckStageDoc,
  flowPrepareStagePrompt,
  flowRecordReviewEvent,
  flowScanWorktrees,
  flowSyncPrStatus,
} from "../services/tauriFlowBridge";
import { requestPreviewRefresh } from "../services/tauriBridge";
import { isPlainShellTerminal, normalizePath } from "../workers/dashboardLogic";
import { selectWorktreeMatchedOpenPr } from "../utils/worktreePrBadge";
import { selectCanonicalWorktreeAuthoredReview } from "../utils/worktreeReviewStatus";
import { normalizePrNumber } from "../utils/missionDetector";
import { buildFlowDocAbsPath, getFlowStageDocFile } from "../utils/flowMachine";
import { selectWorktreeAiLivenessMask } from "../utils/flowLiveness";
import { getFlowStageDescriptor } from "../utils/flowRegistry";
import {
  extractPrUrlFromPreviewLines,
  isEligibleForPassiveFlowMerge,
  resolvePassiveFlowReviewSignals,
} from "../utils/flowViewState";
import { shouldAutoNudgeMissingStageDoc } from "../utils/flowArtifactRecovery";
import { isFlowAutopilotDispatchBarrierActive } from "../utils/flowAutopilot";
import { resolveActionGateWaitingReason } from "../utils/flowBuildCompletion";
import {
  collectPendingReviewEvents,
  computeActionGateConfirmDelayMs,
  computeWorktreeTopBucket,
  isEnteringFlowGoal,
  MAX_TRACKED_BUCKETS,
  setLruEntry,
  shouldCheckFlowStageDoc,
  shouldMarkWaitingForAnswerOnEdge,
  shouldSyncRunningFlowStage,
} from "../utils/flowSyncHelpers";
import {
  cleanupFlowWorkspaceOnDocSplitExit,
  completeZenFlowAndReturnToInbox,
  dismissTrustFolderPromptIfNeeded,
  findLiveAiSessionForWorktree,
  isFlowPaneDispatchActive,
  withFlowPaneDispatchGuard,
} from "../utils/flowWorkspace";
import { dispatchQuickReply } from "../utils/quickReply";
import { hasBlockingModalOpen } from "../utils/modalGuard";
import type { EnrichedSession } from "../types/domain";

/**
 * 0-rerender imperative Flow synchronizer mounted in `AppSyncControllers`.
 * - Scans `.jjdr-flow/flow.json` ONLY when the worktree path signature changes.
 * - Checks stage doc ONLY on `running -> ready/idle` edge transitions (0 polling timers).
 * - Passively syncs PR / Review / Merged states from existing trackers for Flow worktrees only.
 */
export function useFlowSync(): void {
  useEffect(() => {
    let disposed = false;
    let scanGen = 0;
    let lastWorktreeSig = "";
    let lastHandledSubmitAtMs = 0;
    let zenTrackedOpenedAtMs = 0;
    let zenSawNonWorking = false;
    const lastBucketByWt = new Map<string, string>();
    const lastPrSyncSigByWt = new Map<string, string>();
    const recordedReviewEventKeys = new Map<string, true>();
    const autoNudgedKeys = new Map<string, true>();
    const pendingDocRecheckTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const checkInFlight = new Set<string>();
    const clearingWaitingInFlight = new Set<string>();
    const prSyncInFlight = new Set<string>();
    const prSyncDirty = new Set<string>();
    const pendingPrWts = new Set<string>();

    const cancelPendingDocRecheck = (normWt: string) => {
      const timer = pendingDocRecheckTimers.get(normWt);
      if (timer !== undefined) {
        clearTimeout(timer);
        pendingDocRecheckTimers.delete(normWt);
      }
    };

    const syncLeftDocViewerIfMatched = (
      normWt: string,
      wtPath: string,
      projName: string,
      stage: string,
      check: {
        exists: boolean;
        non_empty: boolean;
        abs_path?: string | null;
        state: import("../types/flow").FlowState;
      }
    ) => {
      if (!check.exists || !check.non_empty) return;
      const latestWs = useFlowStore.getState().activeFlowWorkspace;
      const latestUi = useUiStore.getState();
      const uiSplitOpen = latestUi.docTerminalSplitMode;
      if (
        latestWs?.editingDoc ||
        latestWs?.browseAllFiles ||
        latestUi.codeViewerTarget
      ) {
        return;
      }
      const matchesActiveWs =
        latestWs &&
        normalizePath(latestWs.worktreePath) === normWt &&
        latestWs.viewingStage === stage;
      if (!matchesActiveWs) return;

      useFlowStore.getState().bumpFlowDocVersion(wtPath);
      const fname = getFlowStageDocFile(stage, check.state);
      if (fname && uiSplitOpen) {
        const nextAbs = check.abs_path ?? buildFlowDocAbsPath(wtPath, fname);
        const nextRel = `.jjdr-flow/${fname}`;
        const curTarget = latestUi.markdownViewerTarget;
        if (
          !curTarget ||
          curTarget.absolutePath !== nextAbs ||
          curTarget.relativePath !== nextRel ||
          curTarget.rootPath !== wtPath
        ) {
          latestUi.setMarkdownViewerTarget({
            absolutePath: nextAbs,
            relativePath: nextRel,
            projectName: projName,
            rootPath: wtPath,
          });
        }
      }
    };

    const rebuildPendingPrWts = () => {
      pendingPrWts.clear();
      const flows = useFlowStore.getState().flowsByWorktree;
      for (const normWt in flows) {
        const flow = flows[normWt];
        if (flow && flow.pr_number == null && flow.current_stage === "pr") {
          pendingPrWts.add(normWt);
        }
      }
    };

    const canAutoReturnFromZenFlow = () => {
      const ui = useUiStore.getState();
      const ws = useFlowStore.getState().activeFlowWorkspace;
      if (
        !ui.docTerminalSplitMode ||
        !ws?.returnToZenInbox ||
        ws.editingDoc ||
        ws.browseAllFiles ||
        ui.codeViewerTarget
      ) {
        return false;
      }
      return !hasBlockingModalOpen(ui);
    };

    const checkZenTerminalReturnTriggers = () => {
      if (isFlowPaneDispatchActive() || !canAutoReturnFromZenFlow()) return;
      const ui = useUiStore.getState();
      const app = useAppStore.getState();
      const ws = useFlowStore.getState().activeFlowWorkspace;
      if (!ws?.returnToZenInbox) return;

      const openedAt = ws.openedAtMs ?? 0;
      const normWsWt = normalizePath(ws.worktreePath);
      if (zenTrackedOpenedAtMs !== openedAt) {
        zenTrackedOpenedAtMs = openedAt;
        zenSawNonWorking = false;
      }

      const belongsToFlowWorktreeAi = (addr: string): boolean => {
        const t = app.terminals[addr];
        if (!t || t.state !== "live" || isPlainShellTerminal(t)) return false;
        const labelWt = t.labels?.["jjdr.worktree"]
          ? normalizePath(t.labels["jjdr.worktree"])
          : "";
        const cwdWt = t.cwd ? normalizePath(t.cwd) : "";
        return labelWt === normWsWt || cwdWt === normWsWt;
      };

      // Trigger 1: Explicit prompt submission in the right AI terminal (XTerm / PresetBar)
      const sub = ui.lastTerminalSubmit;
      if (
        sub &&
        sub.atMs > openedAt &&
        sub.atMs !== lastHandledSubmitAtMs &&
        belongsToFlowWorktreeAi(sub.address)
      ) {
        lastHandledSubmitAtMs = sub.atMs;
        completeZenFlowAndReturnToInbox({
          worktreePath: ws.worktreePath,
          address: sub.address,
          toastMessage: "AI에게 지시를 전달했습니다 · Zen Inbox로 복귀",
        });
        return;
      }

      // Trigger 2: Non-working -> working/running edge on right AI terminal
      const flow = useFlowStore.getState().flowsByWorktree[normWsWt] ?? null;
      if (isEnteringFlowGoal(flow)) return;

      const aiAddr =
        (ui.attachedAddress && belongsToFlowWorktreeAi(ui.attachedAddress)
          ? ui.attachedAddress
          : null) ?? findLiveAiSessionForWorktree(ws.worktreePath);
      if (!aiAddr) return;
      const aiTerm = app.terminals[aiAddr];
      if (!aiTerm || aiTerm.state !== "live" || isPlainShellTerminal(aiTerm)) return;
      const st = (aiTerm.status?.state ?? "").toLowerCase();
      const isRunningNow = st === "working" || st === "running";
      if (!isRunningNow) {
        zenSawNonWorking = true;
      } else if (zenSawNonWorking && Date.now() - openedAt >= 350) {
        zenSawNonWorking = false;
        completeZenFlowAndReturnToInbox({
          worktreePath: ws.worktreePath,
          address: aiAddr,
          toastMessage: "AI 작업이 재개되었습니다 · Zen Inbox로 복귀",
        });
      }
    };

    const scanAllWorktrees = () => {
      const app = useAppStore.getState();
      if ((app.settings.app_mode ?? "full") === "review_only") return;
      const paths: string[] = [];
      const validNorm = new Set<string>();
      for (const wts of Object.values(app.worktreesByProject)) {
        for (const wt of wts) {
          paths.push(wt.path);
          validNorm.add(normalizePath(wt.path));
        }
      }
      const sig = Array.from(validNorm).sort().join("|");
      if (sig === lastWorktreeSig) return;
      lastWorktreeSig = sig;
      const myGen = ++scanGen;
      if (paths.length === 0) {
        useFlowStore.getState().mergeScannedFlows({}, validNorm);
        lastBucketByWt.clear();
        lastPrSyncSigByWt.clear();
        for (const timer of pendingDocRecheckTimers.values()) {
          clearTimeout(timer);
        }
        pendingDocRecheckTimers.clear();
        return;
      }
      void flowScanWorktrees(paths)
        .then((scanned) => {
          if (disposed || myGen !== scanGen) return;
          useFlowStore.getState().mergeScannedFlows(scanned, validNorm);
          for (const key of Array.from(lastBucketByWt.keys())) {
            if (!validNorm.has(key)) lastBucketByWt.delete(key);
          }
          for (const key of Array.from(lastPrSyncSigByWt.keys())) {
            if (!validNorm.has(key)) lastPrSyncSigByWt.delete(key);
          }
          for (const key of Array.from(pendingDocRecheckTimers.keys())) {
            if (!validNorm.has(key)) cancelPendingDocRecheck(key);
          }
          inspectTransitionsAndPrSync();
        })
        .catch(() => {
          if (!disposed && myGen === scanGen) {
            lastWorktreeSig = "";
          }
        });
    };

    const inspectTransitionsAndPrSync = () => {
      const app = useAppStore.getState();
      if ((app.settings.app_mode ?? "full") === "review_only") return;

      // Auto-attach safety net: if Alt+W Flow workspace is open with an empty right pane
      const uiNow = useUiStore.getState();
      const activeWs = useFlowStore.getState().activeFlowWorkspace;
      if (uiNow.docTerminalSplitMode && !uiNow.attachedAddress && activeWs) {
        const liveAddr = findLiveAiSessionForWorktree(activeWs.worktreePath);
        if (liveAddr) {
          const cardKey = `wt::${activeWs.projectId}::${normalizePath(
            activeWs.worktreePath
          )}`;
          uiNow.selectCardAndAttach({
            cardKey,
            address: liveAddr,
            attach: true,
            remember: true,
          });
        }
      }

      const flows = useFlowStore.getState().flowsByWorktree;
      if (Object.keys(flows).length === 0) return;

      const sessionsByFlowWt = new Map<string, EnrichedSession[]>();
      for (const sess of app.computed.allSessions) {
        const normSessWt = normalizePath(sess.worktreePath);
        if (!flows[normSessWt]) continue;
        const arr = sessionsByFlowWt.get(normSessWt);
        if (arr) {
          arr.push(sess);
        } else {
          sessionsByFlowWt.set(normSessWt, [sess]);
        }
      }

      for (const proj of app.projects) {
        const worktrees = app.worktreesByProject[proj.id] ?? [];
        for (const wt of worktrees) {
          const normWt = normalizePath(wt.path);
          const flow = flows[normWt];
          if (!flow) continue;

          const wtSessions = sessionsByFlowWt.get(normWt) ?? [];
          const wtAiSessions = wtSessions.filter(
            (s) => !isPlainShellTerminal(s.terminal)
          );
          const hasLiveAiInWt = wtAiSessions.some(
            (s) => s.terminal.state === "live"
          );

          // 1. Detect `running -> ready/idle` completion edge for active Flow stages
          const prevBucket = lastBucketByWt.get(normWt);
          const curBucket = computeWorktreeTopBucket(wtAiSessions);
          setLruEntry(lastBucketByWt, normWt, curBucket, MAX_TRACKED_BUCKETS);

          const stage = flow.current_stage;

          // Cancel any armed idle/grace recheck whenever AI is running OR asking for permission/input
          if (curBucket === "running" || curBucket === "needs_you") {
            cancelPendingDocRecheck(normWt);
          }

          // Heal stale `waiting_for_answer` or ActionGate `awaiting_approval` immediately when AI is actively running again
          if (curBucket === "running") {
            if (
              shouldSyncRunningFlowStage(flow, curBucket) &&
              !clearingWaitingInFlight.has(normWt)
            ) {
              clearingWaitingInFlight.add(normWt);
              const wtPath = wt.path;
              void flowCheckStageDoc(wtPath, stage, {
                markWaitingIfMissing: false,
                aiRunning: true,
              })
                .then((check) => {
                  if (!disposed) {
                    useFlowStore.getState().upsertFlow(wtPath, check.state);
                  }
                })
                .catch(() => {})
                .finally(() => {
                  clearingWaitingInFlight.delete(normWt);
                });
            }
          }

          if (stage === "pr" && flow.pr_number == null && flow.stages?.pr?.note === "creating_pr" && prevBucket === "running" && (curBucket === "ready" || curBucket === "idle")) {
            const liveAiForPr = wtAiSessions.find((s) => s.terminal.state === "live");
            if (liveAiForPr) void requestPreviewRefresh(liveAiForPr.address).catch(() => {});
          }
          const shouldCheckDoc = shouldCheckFlowStageDoc({ flow, prevBucket, curBucket, hasLiveAiInWt });
          const canMarkWaitingOnEdge = shouldMarkWaitingForAnswerOnEdge({ flow, prevBucket, curBucket, hasLiveAiInWt });
          const currentStageDesc = shouldCheckDoc
            ? getFlowStageDescriptor(stage, flow)
            : null;

          if (
            shouldCheckDoc &&
            currentStageDesc?.kind === "action_gate" &&
            !checkInFlight.has(normWt) &&
            !isFlowPaneDispatchActive() &&
            !isFlowAutopilotDispatchBarrierActive(normWt)
          ) {
            const wtPath = wt.path;
            const expectedFlowId = flow.id;
            const confirmDelayMs = computeActionGateConfirmDelayMs(
              curBucket,
              flow.stages?.[stage]?.started_ms ?? 0,
              Date.now()
            );
            const attachedNow = useUiStore.getState().attachedAddress;
            const primaryLiveAi = wtAiSessions.find((s) => s.address === attachedNow && s.terminal.state === "live") ?? wtAiSessions.find((s) => s.terminal.state === "live");
            if (primaryLiveAi) void requestPreviewRefresh(primaryLiveAi.address).catch(() => {});
            cancelPendingDocRecheck(normWt);
            const timer = setTimeout(() => {
              pendingDocRecheckTimers.delete(normWt);
              if (
                disposed ||
                isFlowPaneDispatchActive() ||
                isFlowAutopilotDispatchBarrierActive(normWt) ||
                checkInFlight.has(normWt)
              ) {
                return;
              }
              const liveFlow = useFlowStore.getState().flowsByWorktree[normWt];
              if (
                !liveFlow ||
                liveFlow.id !== expectedFlowId ||
                liveFlow.current_stage !== stage ||
                liveFlow.stages?.[stage]?.status !== "active"
              ) {
                return;
              }
              const appNow = useAppStore.getState();
              // Real-time terminals check eliminates the 80ms/1000ms Dashboard Worker lag window
              if (selectWorktreeAiLivenessMask(appNow.terminals, null, normWt) === 2) {
                return;
              }
              const liveAiSessionsNow = appNow.computed.allSessions.filter(
                (s) =>
                  normalizePath(s.worktreePath) === normWt &&
                  !isPlainShellTerminal(s.terminal) &&
                  s.terminal.state === "live"
              );
              if (liveAiSessionsNow.length === 0) return;
              const liveBucketNow = computeWorktreeTopBucket(liveAiSessionsNow);
              if (liveBucketNow !== "ready" && liveBucketNow !== "idle") return;

              const actionGateWaitingReason = resolveActionGateWaitingReason({
                liveAiSessions: liveAiSessionsNow,
                attachedAddress: useUiStore.getState().attachedAddress,
                previews: appNow.previews,
                terminals: appNow.terminals,
              });

              checkInFlight.add(normWt);
              void flowCheckStageDoc(wtPath, stage, {
                markWaitingIfMissing: true,
                aiRunning: false,
                actionGateWaitingReason,
              })
                .then((check) => {
                  if (disposed) return;
                  useFlowStore.getState().upsertFlow(wtPath, check.state);
                  useFlowStore.getState().bumpFlowDocVersion(wtPath);
                })
                .catch(() => {})
                .finally(() => {
                  checkInFlight.delete(normWt);
                });
            }, confirmDelayMs);
            pendingDocRecheckTimers.set(normWt, timer);
          } else if (
            shouldCheckDoc &&
            !checkInFlight.has(normWt) &&
            !isFlowPaneDispatchActive()
          ) {
            checkInFlight.add(normWt);
            const wtPath = wt.path;
            const projId = proj.id;
            const projName = proj.name;
            void flowCheckStageDoc(wtPath, stage, {
              markWaitingIfMissing: false,
              aiRunning: false,
            })
              .then((check) => {
                checkInFlight.delete(normWt);
                if (disposed) return;
                useFlowStore.getState().upsertFlow(wtPath, check.state);
                if (check.exists && check.non_empty) {
                  cancelPendingDocRecheck(normWt);
                  syncLeftDocViewerIfMatched(
                    normWt,
                    wtPath,
                    projName,
                    stage,
                    check
                  );
                  return;
                }

                // 800ms NTFS flush-grace recheck on confirmed `running -> ready|idle` doc_gate edge
                const checkDesc = getFlowStageDescriptor(stage, check.state);
                if (
                  canMarkWaitingOnEdge &&
                  checkDesc.kind === "doc_gate" &&
                  check.state.stages?.[stage]?.status === "active"
                ) {
                  cancelPendingDocRecheck(normWt);
                  const expectedFlowId = check.state.id;
                  const timer = setTimeout(() => {
                    pendingDocRecheckTimers.delete(normWt);
                    if (disposed) return;
                    const liveFlow = useFlowStore.getState().flowsByWorktree[normWt];
                    if (
                      !liveFlow ||
                      liveFlow.id !== expectedFlowId ||
                      liveFlow.current_stage !== stage ||
                      liveFlow.stages?.[stage]?.status !== "active"
                    ) {
                      return;
                    }
                    const appNow = useAppStore.getState();
                    const liveSessionsNow = appNow.computed.allSessions.filter(
                      (s) =>
                        normalizePath(s.worktreePath) === normWt &&
                        !isPlainShellTerminal(s.terminal)
                    );
                    const liveBucketNow = computeWorktreeTopBucket(liveSessionsNow);
                    if (liveBucketNow === "running") return;

                    void flowCheckStageDoc(wtPath, stage, {
                      markWaitingIfMissing: true,
                      aiRunning: false,
                    })
                      .then(async (recheck) => {
                        if (disposed) return;
                        useFlowStore.getState().upsertFlow(wtPath, recheck.state);
                        if (recheck.exists && recheck.non_empty) {
                          syncLeftDocViewerIfMatched(
                            normWt,
                            wtPath,
                            projName,
                            stage,
                            recheck
                          );
                          return;
                        }

                        // Idea C: Conservative 1-shot Auto-Nudge if AI wrote a plan in chat without questions
                        const liveAi = liveSessionsNow.find(
                          (s) => s.terminal.state === "live"
                        );
                        const startedMs =
                          recheck.state.stages?.[stage]?.started_ms ?? 0;
                        const nudgeKey = `${normWt}::${recheck.state.id}::${stage}::${startedMs}`;
                        const latestApp = useAppStore.getState();
                        const latestWt = (
                          latestApp.worktreesByProject[projId] ?? []
                        ).find((w) => normalizePath(w.path) === normWt);
                        const previewLines = liveAi
                          ? latestApp.previews[liveAi.address]?.lines ??
                            liveAi.previewLines
                          : [];

                        const activeWs = useFlowStore.getState().activeFlowWorkspace;
                        const isEditingThisWtDoc = Boolean(
                          activeWs?.editingDoc &&
                            normalizePath(activeWs.worktreePath) === normWt
                        );

                        if (
                          liveAi &&
                          !isFlowPaneDispatchActive() &&
                          !isEditingThisWtDoc &&
                          shouldAutoNudgeMissingStageDoc({
                            flow: recheck.state,
                            stage,
                            previewLines,
                            terminalStatus: liveAi.terminal.status ?? null,
                            hasLiveAiSession: true,
                            isAiRunning: false,
                            dirtyCount: latestWt?.dirty_count ?? 0,
                            nowMs: Date.now(),
                            alreadyNudgedKey: autoNudgedKeys.has(nudgeKey),
                          })
                        ) {
                          setLruEntry(
                            autoNudgedKeys,
                            nudgeKey,
                            true,
                            MAX_TRACKED_BUCKETS
                          );
                          try {
                            const prepared = await flowPrepareStagePrompt({
                              project_id: projId,
                              worktree_path: wtPath,
                              kind: "sync_stage_doc",
                              session_mode: "same_session",
                            });
                            if (disposed) return;
                            useFlowStore
                              .getState()
                              .upsertFlow(wtPath, prepared.state);

                            const liveTermAfter =
                              useAppStore.getState().terminals[liveAi.address];
                            const termStateAfter = (
                              liveTermAfter?.status?.state ?? ""
                            ).toLowerCase();
                            const latestWsAfter =
                              useFlowStore.getState().activeFlowWorkspace;
                            if (
                              !liveTermAfter ||
                              liveTermAfter.state !== "live" ||
                              isPlainShellTerminal(liveTermAfter) ||
                              termStateAfter === "working" ||
                              termStateAfter === "running" ||
                              (latestWsAfter?.editingDoc &&
                                normalizePath(latestWsAfter.worktreePath) ===
                                  normWt)
                            ) {
                              return;
                            }

                            let sentSilentNudge = false;
                            await withFlowPaneDispatchGuard(async () => {
                              await dismissTrustFolderPromptIfNeeded(
                                liveAi.address
                              );
                              if (disposed) return;
                              const stillLive =
                                useAppStore.getState().terminals[liveAi.address];
                              if (!stillLive || stillLive.state !== "live") {
                                return;
                              }
                              await dispatchQuickReply(
                                liveAi.address,
                                prepared.prompt_instruction
                              );
                              sentSilentNudge = true;
                              const latestSub =
                                useUiStore.getState().lastTerminalSubmit;
                              if (
                                latestSub &&
                                latestSub.address === liveAi.address
                              ) {
                                lastHandledSubmitAtMs = latestSub.atMs;
                              }
                            });
                            if (!sentSilentNudge || disposed) return;

                            const wsAfterNudge =
                              useFlowStore.getState().activeFlowWorkspace;
                            if (
                              wsAfterNudge?.returnToZenInbox &&
                              normalizePath(wsAfterNudge.worktreePath) === normWt
                            ) {
                              zenSawNonWorking = false;
                            }

                            const docName =
                              getFlowStageDocFile(stage, prepared.state) ??
                              "01-plan.md";
                            useUiStore
                              .getState()
                              .showToast(
                                `문서(${docName}) 저장이 누락되어 AI에게 자동 저장을 1회 요청했습니다.`,
                                "info",
                                3600
                              );
                          } catch {
                            // Non-fatal: manual 1-click recovery stays available in FlowDecisionHeroCard
                          }
                        }
                      })
                      .catch(() => {});
                  }, 800);
                  pendingDocRecheckTimers.set(normWt, timer);
                }
              })
              .catch(() => {})
              .finally(() => {
                checkInFlight.delete(normWt);
              });
          }

          // 2. Passive read-only PR / Review / Merged sync (0 overhead when unchanged)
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
          const exactPr = manualPr ?? normalizePrNumber(matchedOpenPr?.pr_number);
          const authoredReview = selectCanonicalWorktreeAuthoredReview(app, {
            isMain: wt.is_main,
            isAutoReview: false,
            project: proj,
            branch: wt.branch,
            prNumber: exactPr,
            prUrl: meta?.pr_url ?? matchedOpenPr?.pr_url ?? null,
            expectedRepoUrl: matchedOpenPr?.repo_url ?? null,
            prBadgeHidden: meta?.pr_badge_hidden,
            hasManualPr: manualPr !== null,
            exactPrNumber: exactPr,
          });

          let prNumber =
            authoredReview?.request.pr_number ??
            matchedOpenPr?.pr_number ??
            manualPr ??
            flow.pr_number ??
            null;
          let prUrl =
            authoredReview?.request.pr_url ??
            matchedOpenPr?.pr_url ??
            meta?.pr_url ??
            flow.pr_url ??
            null;

          if (prNumber === null && flow.current_stage === "pr") {
            for (const sess of wtSessions) {
              const liveLines =
                app.previews[sess.address]?.lines ?? sess.previewLines;
              const found = extractPrUrlFromPreviewLines(liveLines);
              if (found) {
                prNumber = found.prNumber;
                prUrl = found.prUrl;
                break;
              }
            }
          }

          const assignments = authoredReview?.assignments ?? [];
          const pendingEvents = collectPendingReviewEvents({
            normWt,
            flow,
            assignments,
            requestUpdatedMs: authoredReview?.request.updated_ms,
            requestCreatedMs: authoredReview?.request.created_ms,
            recordedKeys: recordedReviewEventKeys,
          });
          for (const ev of pendingEvents) {
            setLruEntry(
              recordedReviewEventKeys,
              ev.cacheKey,
              true,
              MAX_TRACKED_BUCKETS
            );
            const wtPathForEvent = wt.path;
            void flowRecordReviewEvent({
              worktreePath: wtPathForEvent,
              kind: ev.kind,
              reviewers: ev.reviewers,
              summary: ev.summary,
              dedupeKey: ev.dedupeKey,
            })
              .then((updated) => {
                if (!disposed && updated) {
                  useFlowStore.getState().upsertFlow(wtPathForEvent, updated);
                }
              })
              .catch(() => {});
          }

          const { hasChangesRequested, allApproved } =
            resolvePassiveFlowReviewSignals(
              flow,
              assignments,
              authoredReview?.request.updated_ms
            );
          const isMerged = isEligibleForPassiveFlowMerge(
            flow,
            prNumber,
            wt.dirty_count,
            Boolean(wt.is_merged),
            { hasOpenPrSignal: Boolean(matchedOpenPr) }
          );

          const prSig = `${flow.id}|${flow.current_stage}|${prNumber ?? ""}|${
            prUrl ?? ""
          }|${hasChangesRequested ? 1 : 0}|${allApproved ? 1 : 0}|${
            isMerged ? 1 : 0
          }`;
          if (lastPrSyncSigByWt.get(normWt) !== prSig) {
            if (prSyncInFlight.has(normWt)) {
              prSyncDirty.add(normWt);
            } else {
              setLruEntry(lastPrSyncSigByWt, normWt, prSig, MAX_TRACKED_BUCKETS);
              if (prNumber !== null || isMerged) {
                prSyncInFlight.add(normWt);
                const wtPath = wt.path;
                void flowSyncPrStatus({
                  worktreePath: wtPath,
                  prNumber,
                  prUrl,
                  hasChangesRequested,
                  allApproved,
                  isMerged,
                })
                  .then((updated) => {
                    prSyncInFlight.delete(normWt);
                    if (!disposed && updated) {
                      useFlowStore.getState().upsertFlow(wtPath, updated);
                    }
                  })
                  .catch(() => {
                    prSyncInFlight.delete(normWt);
                    if (!disposed && lastPrSyncSigByWt.get(normWt) === prSig) {
                      lastPrSyncSigByWt.delete(normWt);
                    }
                  })
                  .finally(() => {
                    prSyncInFlight.delete(normWt);
                    if (!disposed && prSyncDirty.delete(normWt)) {
                      inspectTransitionsAndPrSync();
                    }
                  });
              }
            }
          }
        }
      }
    };

    const checkPreviewPrUrlFastPath = (
      state: ReturnType<typeof useAppStore.getState>,
      prev: ReturnType<typeof useAppStore.getState>
    ) => {
      if (pendingPrWts.size === 0) return;
      if ((state.settings.app_mode ?? "full") === "review_only") return;

      for (const addr in state.previews) {
        const preview = state.previews[addr];
        if (!preview || preview === prev.previews[addr]) continue;
        const term = state.terminals[addr];
        if (!term || term.state !== "live") continue;
        const labelWt = term.labels?.["jjdr.worktree"]
          ? normalizePath(term.labels["jjdr.worktree"])
          : "";
        const cwdWt = term.cwd ? normalizePath(term.cwd) : "";
        if (!pendingPrWts.has(labelWt) && !pendingPrWts.has(cwdWt)) continue;
        if (extractPrUrlFromPreviewLines(preview.lines)) {
          inspectTransitionsAndPrSync();
          return;
        }
      }
    };

    rebuildPendingPrWts();
    scanAllWorktrees();
    inspectTransitionsAndPrSync();

    const unsubApp = useAppStore.subscribe((state, prev) => {
      if (
        prev.settings.app_mode === "review_only" &&
        (state.settings.app_mode ?? "full") !== "review_only"
      ) {
        lastWorktreeSig = "";
        scanAllWorktrees();
      }
      if (state.worktreesByProject !== prev.worktreesByProject) {
        scanAllWorktrees();
      }
      if (
        state.worktreesByProject !== prev.worktreesByProject ||
        state.computedStructureToken !== prev.computedStructureToken ||
        state.authoredReviews !== prev.authoredReviews ||
        state.myOpenPrByProjectBranch !== prev.myOpenPrByProjectBranch ||
        state.worktreeMeta !== prev.worktreeMeta
      ) {
        inspectTransitionsAndPrSync();
      }
      if (state.previews !== prev.previews) {
        checkPreviewPrUrlFastPath(state, prev);
      }
      if (state.terminals !== prev.terminals) {
        checkZenTerminalReturnTriggers();
      }
    });

    const unsubFlow = useFlowStore.subscribe((state, prev) => {
      if (state.flowsByWorktree !== prev.flowsByWorktree) {
        rebuildPendingPrWts();
        inspectTransitionsAndPrSync();
      }
    });

    const unsubUi = useUiStore.subscribe((state, prev) => {
      if (prev.docTerminalSplitMode && !state.docTerminalSplitMode) {
        cleanupFlowWorkspaceOnDocSplitExit(state.viewMode, state.zenModeTab);
      }
      if (
        state.lastTerminalSubmit !== prev.lastTerminalSubmit ||
        state.docTerminalSplitMode !== prev.docTerminalSplitMode ||
        state.attachedAddress !== prev.attachedAddress
      ) {
        checkZenTerminalReturnTriggers();
      }
    });

    return () => {
      disposed = true;
      for (const timer of pendingDocRecheckTimers.values()) {
        clearTimeout(timer);
      }
      pendingDocRecheckTimers.clear();
      unsubApp();
      unsubFlow();
      unsubUi();
    };
  }, []);
}
