import { useEffect } from "react";
import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import {
  flowCheckStageDoc,
  flowRecordReviewEvent,
  flowScanWorktrees,
  flowSyncPrStatus,
} from "../services/tauriFlowBridge";
import { isPlainShellTerminal, normalizePath } from "../workers/dashboardLogic";
import { selectWorktreeMatchedOpenPr } from "../utils/worktreePrBadge";
import { selectCanonicalWorktreeAuthoredReview } from "../utils/worktreeReviewStatus";
import { normalizePrNumber } from "../utils/missionDetector";
import { buildFlowDocAbsPath, getFlowStageDocFile } from "../utils/flowMachine";
import {
  extractPrUrlFromPreviewLines,
  isEligibleForPassiveFlowMerge,
  resolvePassiveFlowReviewSignals,
} from "../utils/flowViewState";
import {
  cleanupFlowWorkspaceOnDocSplitExit,
  completeZenFlowAndReturnToInbox,
  findLiveAiSessionForWorktree,
  isFlowPaneDispatchActive,
} from "../utils/flowWorkspace";
import { hasBlockingModalOpen } from "../utils/modalGuard";
import type { EnrichedSession } from "../types/domain";
import type { FlowStageId } from "../types/flow";

const MAX_TRACKED_BUCKETS = 400;

function setLruEntry<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  limit: number
): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  if (map.size <= limit) return;
  const drop = map.size - limit;
  let i = 0;
  for (const k of map.keys()) {
    map.delete(k);
    i += 1;
    if (i >= drop) break;
  }
}

const BUCKET_PRIORITY: Record<string, number> = {
  needs_you: 3,
  ready: 2,
  running: 1,
  idle: 0,
};

function computeWorktreeTopBucket(sessions: readonly EnrichedSession[]): string {
  let best = "idle";
  let bestRank = 0;
  for (const sess of sessions) {
    const rank = BUCKET_PRIORITY[sess.bucket] ?? 0;
    if (rank > bestRank) {
      bestRank = rank;
      best = sess.bucket;
      if (bestRank === 3) break;
    }
  }
  return best;
}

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
    const checkInFlight = new Set<string>();
    const prSyncInFlight = new Set<string>();
    const prSyncDirty = new Set<string>();
    const pendingPrWts = new Set<string>();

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
      if (hasBlockingModalOpen(ui)) {
        return false;
      }
      return true;
    };

    const checkZenTerminalReturnTriggers = () => {
      if (isFlowPaneDispatchActive()) return;
      if (!canAutoReturnFromZenFlow()) return;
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
      // (catches short replies like "1" / "y" / menu selections filtered by isRealPromptSubmission).
      // Guard: never auto-return while user is still entering a Plan goal on FlowPlanGoalCard.
      const flow = useFlowStore.getState().flowsByWorktree[normWsWt] ?? null;
      const isEnteringPlanGoal =
        flow !== null &&
        flow.current_stage === "plan" &&
        (!flow.goal.trim() || flow.stages.plan?.status === "pending");
      if (isEnteringPlanGoal) return;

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
      // and a live AI session for that Flow worktree exists, attach it immediately.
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
      const flowKeys = Object.keys(flows);
      if (flowKeys.length === 0) return;

      // Single-pass session index restricted strictly to active Flow worktrees
      // (unfiltered by Radar search/project filter so hidden Flow worktrees still sync).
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
          //    (strictly AI sessions so plain split shells never mask or fake AI completion).
          const prevBucket = lastBucketByWt.get(normWt);
          const curBucket = computeWorktreeTopBucket(wtAiSessions);
          setLruEntry(lastBucketByWt, normWt, curBucket, MAX_TRACKED_BUCKETS);

          const stage: FlowStageId = flow.current_stage;
          const finishedRunning =
            ((prevBucket === "running" || prevBucket === "needs_you") &&
              (curBucket === "ready" || curBucket === "idle")) ||
            (prevBucket !== undefined &&
              prevBucket !== "ready" &&
              curBucket === "ready") ||
            (prevBucket === undefined &&
              stage !== "build" &&
              curBucket === "ready");

          const stageRec = flow.stages[stage];
          const hasPlanGoal = stage !== "plan" || flow.goal.trim().length > 0;
          // For `build`, require at least one live AI session so killing/crashing
          // an active Build AI terminal triggers `isFlowStageInterrupted` recovery
          // instead of falsely marking Build as completed.
          const buildLivenessOk = stage !== "build" || hasLiveAiInWt;
          const prWantsDocCheck =
            stage === "pr" &&
            flow.pr_number == null &&
            stageRec?.note === "drafting_pr";
          const shouldCheckDoc =
            finishedRunning &&
            hasPlanGoal &&
            buildLivenessOk &&
            (stage === "plan" ||
              stage === "build" ||
              stage === "self_review" ||
              prWantsDocCheck) &&
            (stageRec?.status === "active" ||
              stageRec?.status === "awaiting_approval");

          if (shouldCheckDoc && !checkInFlight.has(normWt)) {
            checkInFlight.add(normWt);
            const wtPath = wt.path;
            void flowCheckStageDoc(wtPath, stage)
              .then((check) => {
                checkInFlight.delete(normWt);
                if (disposed) return;
                useFlowStore.getState().upsertFlow(wtPath, check.state);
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
                const matchesAttachedInSplit =
                  !latestWs &&
                  uiSplitOpen &&
                  wtSessions.some((s) => s.address === latestUi.attachedAddress);
                if (
                  (matchesActiveWs || matchesAttachedInSplit) &&
                  check.exists &&
                  check.non_empty
                ) {
                  useFlowStore.getState().bumpFlowDocVersion(wtPath);
                  const fname = getFlowStageDocFile(stage, check.state);
                  if (fname && uiSplitOpen) {
                    const nextAbs =
                      check.abs_path ?? buildFlowDocAbsPath(wtPath, fname);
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
                        projectName: proj.name,
                        rootPath: wtPath,
                      });
                    }
                  }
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

          // Instant 0-API fallback: parse `gh pr create` URL printed in terminal preview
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
          if (
            (flow.current_stage === "code_review" || flow.pr_number != null) &&
            assignments.length > 0
          ) {
            const tracker = flow.review_tracker;
            const existingIds = new Set((tracker?.events ?? []).map((e) => e.id));
            let lastReqTs = 0;
            for (const ev of tracker?.events ?? []) {
              if (ev.kind === "requested" && ev.ts_ms > lastReqTs) {
                lastReqTs = ev.ts_ms;
              }
            }
            const wtPathForEvent = wt.path;
            for (const a of assignments) {
              const reviewer = a.reviewer_id;
              if (a.status === "changes_requested" || a.status === "commented") {
                const ts = a.updated_ms || authoredReview?.request.updated_ms || 0;
                const dedupeKey = `fb:${reviewer.toLowerCase()}:${ts}`;
                const cacheKey = `${normWt}::${dedupeKey}`;
                if (
                  ts > 0 &&
                  !existingIds.has(dedupeKey) &&
                  !recordedReviewEventKeys.has(cacheKey)
                ) {
                  setLruEntry(recordedReviewEventKeys, cacheKey, true, MAX_TRACKED_BUCKETS);
                  const label =
                    a.status === "changes_requested"
                      ? `@${reviewer} 수정 요청`
                      : `@${reviewer} 코멘트 등록`;
                  void flowRecordReviewEvent({
                    worktreePath: wtPathForEvent,
                    kind: "feedback_received",
                    reviewers: [reviewer],
                    summary: label,
                    dedupeKey,
                  })
                    .then((updated) => {
                      if (!disposed && updated) {
                        useFlowStore.getState().upsertFlow(wtPathForEvent, updated);
                      }
                    })
                    .catch(() => {});
                }
              } else if (a.status === "approved") {
                const ts = a.updated_ms || authoredReview?.request.updated_ms || 0;
                const dedupeKey = `app:${reviewer.toLowerCase()}:${ts}`;
                const cacheKey = `${normWt}::${dedupeKey}`;
                if (
                  ts > 0 &&
                  !existingIds.has(dedupeKey) &&
                  !recordedReviewEventKeys.has(cacheKey)
                ) {
                  setLruEntry(recordedReviewEventKeys, cacheKey, true, MAX_TRACKED_BUCKETS);
                  void flowRecordReviewEvent({
                    worktreePath: wtPathForEvent,
                    kind: "approved",
                    reviewers: [reviewer],
                    summary: `@${reviewer} 리뷰 승인`,
                    dedupeKey,
                  })
                    .then((updated) => {
                      if (!disposed && updated) {
                        useFlowStore.getState().upsertFlow(wtPathForEvent, updated);
                      }
                    })
                    .catch(() => {});
                }
              } else if (a.status === "requested") {
                const reqTs = a.requested_at_ms || authoredReview?.request.created_ms || 0;
                const dedupeKey = `req_ext:${Math.floor(reqTs / 10_000)}`;
                const cacheKey = `${normWt}::${dedupeKey}`;
                const withinRecentLocalBatch =
                  lastReqTs > 0 && Math.abs(reqTs - lastReqTs) <= 15_000;
                if (
                  reqTs > 0 &&
                  !withinRecentLocalBatch &&
                  !existingIds.has(dedupeKey) &&
                  !recordedReviewEventKeys.has(cacheKey)
                ) {
                  setLruEntry(recordedReviewEventKeys, cacheKey, true, MAX_TRACKED_BUCKETS);
                  const batchReviewers = assignments
                    .filter((x) => x.status === "requested")
                    .map((x) => x.reviewer_id);
                  const text = batchReviewers.map((r) => `@${r}`).join(", ");
                  void flowRecordReviewEvent({
                    worktreePath: wtPathForEvent,
                    kind: "requested",
                    reviewers: batchReviewers,
                    summary: `${text} 리뷰 요청`,
                    dedupeKey,
                  })
                    .then((updated) => {
                      if (!disposed && updated) {
                        useFlowStore.getState().upsertFlow(wtPathForEvent, updated);
                      }
                    })
                    .catch(() => {});
                }
              }
            }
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
            Boolean(wt.is_merged)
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
      unsubApp();
      unsubFlow();
      unsubUi();
    };
  }, []);
}
