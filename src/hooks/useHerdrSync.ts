import { useCallback, useEffect, useRef } from "react";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import {
  getAutoApproveStatus,
  getInitialState,
  getTeamStatus,
  isMainVisibleOnScreen,
  isTauriRuntime,
  listAllWorktrees,
  listAuthoredTeamReviews,
  listAutoReviewJobs,
  listMyAuthoredOpenPrs,
  listTemplates,
  listenAutoApproveStatus,
  listenAutoReviewJobsChanged,
  listenMainBgChanged,
  listenOverlayOpenCard,
  listenStateBatch,
  listenTeamAuthoredChanged,
  listenTeamMyOpenPrsChanged,
  listenTeamStateChanged,
  listenTeamWorktreesDirty,
  listenWorktreeTeardownResult,
  loadPersistedBundle,
  updateTraySummary,
} from "../services/tauriBridge";
import { listenWorktreeBatchTeardownResult } from "../services/tauriMaintenanceBridge";
import {
  getWorktreeMeta,
  listenTeamWorktreeMetaUpdated,
  listenTeamWorktreeRemoved,
} from "../services/tauriTeamBridge";
import { toggleCompanionWindowMode } from "../services/tauriCompanionBridge";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import { useReviewOnlyUiStore } from "../store/reviewOnlyUiStore";
import type { StateBatchPayload } from "../types/domain";
import {
  isPermissionApprovalPendingForScope,
  normalizePath,
} from "../workers/dashboardLogic";
import { getWorktreeLiveSessions } from "../utils/worktreeSessions";
import { hasBlockingModalOpen } from "../utils/modalGuard";
import { recordWorktreeScanDuration } from "../utils/perfMetrics";
import {
  computeNextPeriodicWorktreePollMs,
  computePostScanCooldownMs,
  computeWorktreesMapSignature,
  filterRecentlyRemovedWorktreesMap,
} from "../utils/worktreeRefreshScheduler";
import { useDashboardWorkerSync } from "./useDashboardWorkerSync";

const WORKTREE_REFRESH_COOLDOWN_MS = 12_000;

export function useHerdrSync() {
  const notifiedBlockedRef = useRef<Set<string>>(new Set());
  const rehydratedAttachRef = useRef(false);
  const worktreesLoadedRef = useRef(false);
  const startupZenRoutedRef = useRef(false);
  const isMainInBackgroundRef = useRef<boolean>(false);
  const lastWorktreesJsonRef = useRef<string>("");
  const lastWorktreesRefreshAtRef = useRef<number>(0);
  const lastWorktreeScanDurationMsRef = useRef<number>(0);
  const worktreeRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const worktreeRefreshInFlightRef = useRef<boolean>(false);
  const worktreesDirtyWhileBgRef = useRef<boolean>(false);
  const pendingWorktreeRefreshRef = useRef<{ needed: boolean; pruneAcking: boolean }>({ needed: false, pruneAcking: false });
  const scheduleWorktreesRefreshRef = useRef<(() => void) | null>(null);
  const refreshWorktreesAndMetaRef = useRef<((pruneAcking: boolean) => void) | null>(null);
  const liveTeamSnapReceivedRef = useRef<boolean>(false);
  const liveJobsReceivedRef = useRef<boolean>(false);
  const liveAuthoredReceivedRef = useRef<boolean>(false);
  const liveMyOpenPrsReceivedRef = useRef<boolean>(false);
  // Bounded 5s protection map preventing in-flight `listAllWorktrees()` responses from
  // resurrecting an ephemeral auto-review worktree that was just removed.
  const recentlyRemovedTeamWtRef = useRef<Map<string, number>>(new Map());

  const filterRecentlyRemovedWorktrees = useCallback(
    <T extends { path: string }>(map: Record<string, T[]>): Record<string, T[]> =>
      filterRecentlyRemovedWorktreesMap(map, recentlyRemovedTeamWtRef.current),
    []
  );

  const handleWorkerComputed = useCallback(() => {
    const app = useAppStore.getState();
    // One-time startup Zen routing after initial hydration + worktrees + herdr-core snapshot:
    // Always land on Zen Inbox on startup (Dispatch is opened explicitly by the user).
    if (
      !startupZenRoutedRef.current &&
      app.hydrated &&
      app.health.connected &&
      worktreesLoadedRef.current
    ) {
      startupZenRoutedRef.current = true;
      useUiStore.getState().completeStartupRouting("inbox");
    }
  }, []);

  // 1. Web Worker incremental sync + deduplicated UI state persistence
  useDashboardWorkerSync(handleWorkerComputed);

  // 2. Initial hydration & live Tauri event subscription
  useEffect(() => {
    if (!isTauriRuntime()) {
      startupZenRoutedRef.current = true;
      useUiStore.getState().completeStartupRouting("inbox");
      return;
    }
    let active = true;
    let unlisten: (() => void) | null = null;

    // Safety fallback: never stay on splash > 1.8s even if herdr-core daemon is offline
    const splashFallbackTimer = setTimeout(() => {
      if (!active || startupZenRoutedRef.current) return;
      startupZenRoutedRef.current = true;
      useUiStore.getState().completeStartupRouting("inbox");
    }, 1800);

    const pendingAttachedRef = { current: null as string | null };

    const tryRehydrateAttach = (terminalsList: StateBatchPayload["terminals"]) => {
      if (rehydratedAttachRef.current || !pendingAttachedRef.current) return;
      const target = pendingAttachedRef.current;
      const match = terminalsList.find((t) => t.address === target);
      if (match) {
        rehydratedAttachRef.current = true;
        const ui = useUiStore.getState();
        // In Zen Mode, let Zen Inbox / Dispatch own terminal attach so Dispatch starts clean
        if (ui.viewMode === "zen") {
          return;
        }
        if (match.state === "live") {
          ui.setAttachedAddress(target);
        } else {
          ui.setAttachedAddress(null);
        }
      }
    };

    const handleBatch = (batch: StateBatchPayload) => {
      if (!active) return;
      const store = useAppStore.getState();
      const prevTerminals = store.terminals;
      store.applyBatch(batch);

      // Prune persisted split-pane entries for removed terminals (both primary & companion shell) in one batch
      if (batch.removed_addresses.length > 0) {
        useUiStore.getState().pruneTabSplits(batch.removed_addresses);
      }

      // Only restore attached terminal if it is verified live (prevents "tX has finished" errors)
      if (batch.health.connected) {
        tryRehydrateAttach(batch.terminals);
        // If connected full sync arrived and saved attached terminal is no longer live, clear it
        if (batch.full_sync && pendingAttachedRef.current && !rehydratedAttachRef.current) {
          rehydratedAttachRef.current = true;
          useUiStore.getState().setAttachedAddress(null);
        }
      }

      // If currently attached terminal just finished or was removed (e.g. `exit` or worktree teardown),
      // switch gracefully to another live tab in the same worktree unless that worktree is being removed.
      const curAttached = useUiStore.getState().attachedAddress;
      if (curAttached) {
        const updated = batch.terminals.find((t) => t.address === curAttached);
        const wasRemoved = batch.removed_addresses.includes(curAttached);
        if (wasRemoved || (updated && updated.state !== "live")) {
          const appState = useAppStore.getState();
          const allSessions = appState.computed.allSessions;
          const current =
            allSessions.find((s) => s.address === curAttached) ?? null;
          const normWt = current ? normalizePath(current.worktreePath) : "";
          const isRemovingWorktree = Boolean(
            normWt && appState.removingWorktreePaths[normWt]
          );
          if (isRemovingWorktree) {
            useUiStore.getState().closeTerminalDrawer();
          } else {
            const siblings = getWorktreeLiveSessions(allSessions, current).filter(
              (s) => s.address !== curAttached
            );
            if (siblings.length > 0) {
              useUiStore.getState().setSelectedAddress(siblings[0].address);
              useUiStore.getState().setAttachedAddress(siblings[0].address);
            } else {
              useUiStore.getState().setAttachedAddress(null);
            }
          }
        }
      }

      // Calm notifications: notify once on newly blocked/error terminals
      const { settings } = useAppStore.getState();
      const { autoApproveEnabled: autoApproveOn, autoApproveScope } = useUiStore.getState();
      let shouldRefreshWorktrees = false;
      for (const t of batch.terminals) {
        const st = t.status?.state;
        const prevSt = prevTerminals[t.address]?.status?.state;
        if ((st === "done" || t.state === "finished") && prevSt === "working") {
          shouldRefreshWorktrees = true;
        }
        if (st === "blocked" || st === "error") {
          // Suppress OS notifications only for permission prompts handled by active Auto-Approve scope
          if (autoApproveOn && isPermissionApprovalPendingForScope(t, autoApproveScope)) {
            continue;
          }
          const key = `${t.address}:${t.status_ms ?? t.turn}`;
          // Only send OS notification when app is in background (never interrupt active foreground use)
          if (
            isMainInBackgroundRef.current &&
            !notifiedBlockedRef.current.has(key) &&
            settings.notify_on_blocked
          ) {
            if (notifiedBlockedRef.current.size >= 300) {
              // Evict oldest half to keep set bounded across multi-day sessions
              let drop = 150;
              for (const k of notifiedBlockedRef.current) {
                notifiedBlockedRef.current.delete(k);
                if (--drop <= 0) break;
              }
            }
            notifiedBlockedRef.current.add(key);
            void triggerCalmNotification(
              `jjdr: ${t.name || t.address} needs attention`,
              t.status?.msg || t.status?.kind || st
            );
          }
        }
      }

      if (shouldRefreshWorktrees) {
        scheduleWorktreesRefresh();
      }
    };

    const drainPendingWorktreeRefresh = () => {
      worktreeRefreshInFlightRef.current = false;
      const pending = pendingWorktreeRefreshRef.current;
      if (!active || !pending.needed || worktreeRefreshTimerRef.current) return;
      const nextPrune = pending.pruneAcking;
      pending.needed = false;
      pending.pruneAcking = false;
      const cooldownMs = computePostScanCooldownMs(
        lastWorktreeScanDurationMsRef.current,
        WORKTREE_REFRESH_COOLDOWN_MS
      );
      worktreeRefreshTimerRef.current = setTimeout(() => {
        worktreeRefreshTimerRef.current = null;
        refreshWorktreesAndMeta(nextPrune);
      }, cooldownMs);
    };

    const refreshWorktreesAndMeta = (pruneAcking: boolean) => {
      if (!active) return;
      if (document.hidden || isMainInBackgroundRef.current) {
        worktreesDirtyWhileBgRef.current = true;
        if (pruneAcking) pendingWorktreeRefreshRef.current.pruneAcking = true;
        return;
      }
      if (worktreeRefreshInFlightRef.current) {
        pendingWorktreeRefreshRef.current.needed = true;
        if (pruneAcking) pendingWorktreeRefreshRef.current.pruneAcking = true;
        return;
      }
      const shouldPruneAcking = pruneAcking || pendingWorktreeRefreshRef.current.pruneAcking;
      pendingWorktreeRefreshRef.current.needed = false;
      pendingWorktreeRefreshRef.current.pruneAcking = false;
      worktreeRefreshInFlightRef.current = true;
      lastWorktreesRefreshAtRef.current = Date.now();
      const scanStartedAt = performance.now();
      void Promise.all([listAllWorktrees().catch(() => null), getWorktreeMeta().catch(() => null)])
        .then(([rawMap, meta]) => {
          if (!active) return;
          const app = useAppStore.getState();
          if (rawMap) {
            const map = filterRecentlyRemovedWorktrees(rawMap);
            const sig = computeWorktreesMapSignature(map);
            if (sig !== lastWorktreesJsonRef.current) {
              lastWorktreesJsonRef.current = sig;
              app.setWorktreesByProject(map);
            }
            if (shouldPruneAcking) {
              const livePaths = new Set<string>();
              for (const list of Object.values(map)) for (const wt of list) livePaths.add(normalizePath(wt.path));
              for (const ackPath of Object.keys(app.ackingAutoReviewPaths)) if (!livePaths.has(ackPath)) app.clearAutoReviewAcking(ackPath);
            }
          }
          if (meta) app.mergeWorktreeMeta(meta);
        })
        .finally(() => {
          const durationMs = Math.max(0, performance.now() - scanStartedAt);
          lastWorktreeScanDurationMsRef.current = durationMs;
          lastWorktreesRefreshAtRef.current = Date.now();
          recordWorktreeScanDuration(durationMs);
          drainPendingWorktreeRefresh();
        });
    };

    const scheduleWorktreesRefresh = () => {
      if (document.hidden || isMainInBackgroundRef.current) {
        worktreesDirtyWhileBgRef.current = true;
        return;
      }
      if (worktreeRefreshTimerRef.current) return;
      const cooldownMs = computePostScanCooldownMs(lastWorktreeScanDurationMsRef.current, WORKTREE_REFRESH_COOLDOWN_MS);
      const delay = Math.max(1500, cooldownMs - (Date.now() - lastWorktreesRefreshAtRef.current));
      worktreeRefreshTimerRef.current = setTimeout(() => { worktreeRefreshTimerRef.current = null; refreshWorktreesAndMeta(false); }, delay);
    };
    scheduleWorktreesRefreshRef.current = scheduleWorktreesRefresh;
    refreshWorktreesAndMetaRef.current = refreshWorktreesAndMeta;

    const bootstrap = async () => {
      try {
        let hydrated = false;
        const bufferedBatches: StateBatchPayload[] = [];
        const onIncomingBatch = (batch: StateBatchPayload) => {
          if (!hydrated) {
            bufferedBatches.push(batch);
            return;
          }
          handleBatch(batch);
        };

        // Subscribe to state batches FIRST so we never miss the supervisor's initial connect event,
        // but buffer until persisted ackTurns/ackedSnapshots are hydrated to avoid false startup stamps.
        unlisten = await listenStateBatch(onIncomingBatch);
        if (!active) {
          unlisten();
          return;
        }

        const [initialBatch, bundle] = await Promise.all([
          getInitialState(),
          loadPersistedBundle(),
        ]);
        if (!active) return;

        useAppStore.getState().setHydratedData({
          projects: bundle.projects,
          settings: bundle.settings,
          ackTurns: bundle.ui_state.ack_turns ?? {},
          ackedSnapshots: bundle.ui_state.acked_snapshots ?? {},
          queuedPrompts: bundle.ui_state.queued_prompts ?? {},
          lastAgentByWorktree: bundle.ui_state.last_agent_by_worktree ?? {},
          worktreeMeta: bundle.ui_state.worktree_meta ?? {},
          worktreeOrderByProject: bundle.ui_state.worktree_order_by_project ?? {},
        });
        hydrated = true;

        // In Review-Only Mode, bypass waiting for worktree scans so the compact review UI renders immediately
        if (
          bundle.settings.app_mode === "review_only" &&
          !startupZenRoutedRef.current
        ) {
          startupZenRoutedRef.current = true;
          useUiStore.getState().completeStartupRouting("inbox");
        }

        const ui = useUiStore.getState();
        // Keep Splash visible until the first connected snapshot computes and routes to Dispatch or Inbox.
        if (bundle.ui_state.active_group) {
          ui.setActiveGroup(bundle.ui_state.active_group);
        }
        if (bundle.ui_state.selected_terminal) {
          ui.setSelectedAddress(bundle.ui_state.selected_terminal);
        }
        if (
          typeof bundle.ui_state.terminal_width_px === "number" &&
          bundle.ui_state.terminal_width_px >= 320
        ) {
          ui.setTerminalWidthPx(bundle.ui_state.terminal_width_px);
        }
        // Defer restoring attached_terminal until verified `live` in snapshot
        if (bundle.ui_state.attached_terminal) {
          pendingAttachedRef.current = bundle.ui_state.attached_terminal;
        }

        useAppStore.getState().syncIdleBaselineAckTurns(initialBatch.terminals);
        handleBatch(initialBatch);
        for (const buffered of bufferedBatches) {
          useAppStore.getState().syncIdleBaselineAckTurns(buffered.terminals);
          handleBatch(buffered);
        }
        bufferedBatches.length = 0;

        // If supervisor was still handshaking during initial call, re-pull snapshot once after 800ms
        if (!initialBatch.health.connected) {
          setTimeout(() => {
            if (!active) return;
            void getInitialState()
              .then((snap) => {
                if (active) handleBatch(snap);
              })
              .catch(() => {});
          }, 800);
        }

        // Sync Auto-Approve status immediately in its own fast path so slow Git worktree scans
        // can never overwrite a user's early header toggle click with a stale boot snapshot.
        void getAutoApproveStatus()
          .then((st) => {
            if (active && st) {
              useUiStore.getState().setAutoApproveStatus(st);
            }
          })
          .catch(() => {});

        // Sync Team Auto-Review snapshots on their own independent fast path, guarded by live
        // event refs so a slow `listAllWorktrees()` scan or stale initial `[]` invoke can never
        // clobber live `jjdr:team-authored-changed` / `jjdr:auto-review-jobs-changed` events.
        void Promise.all([
          getTeamStatus().catch(() => null),
          listAutoReviewJobs().catch(() => null),
          listAuthoredTeamReviews().catch(() => null),
          listMyAuthoredOpenPrs().catch(() => null),
        ]).then(([teamSnap, reviewJobs, authoredList, myOpenPrList]) => {
          if (!active) return;
          const app = useAppStore.getState();
          if (teamSnap && !liveTeamSnapReceivedRef.current) {
            app.setTeamSnapshot(teamSnap);
          }
          if (reviewJobs && !liveJobsReceivedRef.current) {
            app.setAutoReviewJobs(reviewJobs);
          }
          if (authoredList && !liveAuthoredReceivedRef.current) {
            app.setAuthoredReviews(authoredList);
          }
          if (myOpenPrList && !liveMyOpenPrsReceivedRef.current) {
            app.setMyOpenPrs(myOpenPrList);
          }
        });

        const bootScanStart = performance.now();
        const [wts, templates] = await Promise.all([
          listAllWorktrees().catch(() => ({})),
          listTemplates().catch(() => []),
        ]);
        const bootScanMs = Math.max(0, performance.now() - bootScanStart);
        lastWorktreeScanDurationMsRef.current = bootScanMs;
        recordWorktreeScanDuration(bootScanMs);
        if (!active) return;
        const filteredWts = filterRecentlyRemovedWorktrees(wts);
        worktreesLoadedRef.current = true;
        lastWorktreesRefreshAtRef.current = Date.now();
        lastWorktreesJsonRef.current = computeWorktreesMapSignature(filteredWts);
        useAppStore.getState().setWorktreesByProject(filteredWts);
        useAppStore.getState().setTemplates(templates);
      } catch (err) {
        console.error("Failed to bootstrap jjdr state:", err);
      }
    };

    void bootstrap();

    // Adaptive periodic Git worktree poll (45s normal -> 90s/120s under slow I/O).
    let gitTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNextGitPoll = () => {
      if (!active) return;
      const delayMs = computeNextPeriodicWorktreePollMs(lastWorktreeScanDurationMsRef.current);
      gitTimer = setTimeout(() => {
        gitTimer = null;
        if (active && !document.hidden && !isMainInBackgroundRef.current && !worktreeRefreshInFlightRef.current) {
          refreshWorktreesAndMeta(false);
        }
        scheduleNextGitPoll();
      }, delayMs);
    };
    scheduleNextGitPoll();

    return () => {
      active = false;
      clearTimeout(splashFallbackTimer);
      if (gitTimer) clearTimeout(gitTimer);
      if (worktreeRefreshTimerRef.current) {
        clearTimeout(worktreeRefreshTimerRef.current);
        worktreeRefreshTimerRef.current = null;
      }
      if (unlisten) unlisten();
    };
  }, []);

  // 2.5 Subscribe to live GitHub Auto-Review poller state, authored PRs, and auto-review job snapshots
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    let unlistenTeam: (() => void) | null = null;
    let unlistenAuthored: (() => void) | null = null;
    let unlistenMyOpenPrs: (() => void) | null = null;
    let unlistenJobs: (() => void) | null = null;
    let unlistenDirty: (() => void) | null = null;
    let unlistenWtRemoved: (() => void) | null = null;
    let unlistenWtMeta: (() => void) | null = null;
    const removalTimers = new Set<ReturnType<typeof setTimeout>>();

    void listenTeamStateChanged((snapshot) => {
      if (!active) return;
      liveTeamSnapReceivedRef.current = true;
      useAppStore.getState().setTeamSnapshot(snapshot);
    }).then((fn) => {
      if (active) unlistenTeam = fn;
      else fn();
    });

    void listenTeamAuthoredChanged((list) => {
      if (!active) return;
      liveAuthoredReceivedRef.current = true;
      useAppStore.getState().setAuthoredReviews(list);
    }).then((fn) => {
      if (active) unlistenAuthored = fn;
      else fn();
    });

    void listenTeamMyOpenPrsChanged((list) => {
      if (!active) return;
      liveMyOpenPrsReceivedRef.current = true;
      useAppStore.getState().setMyOpenPrs(list);
    }).then((fn) => {
      if (active) unlistenMyOpenPrs = fn;
      else fn();
    });

    void listenAutoReviewJobsChanged((jobs) => {
      if (!active) return;
      liveJobsReceivedRef.current = true;
      useAppStore.getState().setAutoReviewJobs(jobs);
    }).then((fn) => {
      if (active) unlistenJobs = fn;
      else fn();
    });

    let lastTeamDirtyMs = 0;
    let teamDirtyTimer: ReturnType<typeof setTimeout> | null = null;
    const TEAM_DIRTY_COOLDOWN_MS = 5_000;

    const runTeamDirtyRefresh = () => {
      if (!active) return;
      lastTeamDirtyMs = Date.now();
      refreshWorktreesAndMetaRef.current?.(true);
    };

    void listenTeamWorktreesDirty(() => {
      if (!active) return;
      const elapsed = Date.now() - lastTeamDirtyMs;
      if (elapsed >= TEAM_DIRTY_COOLDOWN_MS) {
        if (teamDirtyTimer !== null) {
          clearTimeout(teamDirtyTimer);
          teamDirtyTimer = null;
        }
        runTeamDirtyRefresh();
      } else if (teamDirtyTimer === null) {
        teamDirtyTimer = setTimeout(() => {
          teamDirtyTimer = null;
          runTeamDirtyRefresh();
        }, TEAM_DIRTY_COOLDOWN_MS - elapsed);
      }
    }).then((fn) => {
      if (active) unlistenDirty = fn;
      else fn();
    });

    // Immediate exit-animation + store removal when backend finishes deleting an auto-review worktree
    void listenTeamWorktreeRemoved((ev) => {
      if (!active || !ev?.worktree_path) return;
      const normWt = normalizePath(ev.worktree_path);
      const removedMap = recentlyRemovedTeamWtRef.current;
      if (removedMap.size >= 64 && !removedMap.has(normWt)) {
        const oldest = removedMap.keys().next().value;
        if (oldest !== undefined) removedMap.delete(oldest);
      }
      removedMap.set(normWt, Date.now() + 5_000);
      useUiStore.getState().markWorktreesExiting([normWt]);
      const timer = setTimeout(() => {
        removalTimers.delete(timer);
        if (!active) return;
        useUiStore.getState().clearWorktreesExiting([normWt]);
        useAppStore.getState().removeWorktreeByPath(ev.project_id, normWt);
      }, 220);
      removalTimers.add(timer);
    }).then((fn) => {
      if (active) unlistenWtRemoved = fn;
      else fn();
    });

    // Zero-git immediate worktree_meta sync when backend creates/cleans auto-review metadata
    void listenTeamWorktreeMetaUpdated((ev) => {
      if (!active || !ev?.worktree_path) return;
      const app = useAppStore.getState();
      if (ev.meta) app.mergeWorktreeMeta({ [ev.worktree_path]: ev.meta });
      else app.setWorktreeMeta(ev.worktree_path, null);
    }).then((fn) => {
      if (active) unlistenWtMeta = fn;
      else fn();
    });

    return () => {
      active = false;
      if (teamDirtyTimer !== null) clearTimeout(teamDirtyTimer);
      for (const timer of removalTimers) clearTimeout(timer);
      removalTimers.clear();
      if (unlistenTeam) unlistenTeam();
      if (unlistenAuthored) unlistenAuthored();
      if (unlistenMyOpenPrs) unlistenMyOpenPrs();
      if (unlistenJobs) unlistenJobs();
      if (unlistenDirty) unlistenDirty();
      if (unlistenWtRemoved) unlistenWtRemoved();
      if (unlistenWtMeta) unlistenWtMeta();
    };
  }, []);

  // 4. Keep system tray summary in sync with global (unfiltered) counts via throttled imperative subscribe (0 re-renders)
  useEffect(() => {
    const TRAY_THROTTLE_MS = 500;
    let prev = useAppStore.getState().computed.globalCounts;
    let lastSentAt = 0;
    let trayTimer: ReturnType<typeof setTimeout> | null = null;
    const flushTray = () => {
      if (trayTimer !== null) {
        clearTimeout(trayTimer);
        trayTimer = null;
      }
      lastSentAt = Date.now();
      const latest = useAppStore.getState().computed.globalCounts;
      prev = latest;
      void updateTraySummary(
        latest.needsYou,
        latest.ready,
        latest.running
      ).catch(() => {});
    };
    flushTray();
    const unsub = useAppStore.subscribe((state) => {
      const next = state.computed.globalCounts;
      if (
        next.needsYou !== prev.needsYou ||
        next.ready !== prev.ready ||
        next.running !== prev.running
      ) {
        prev = next;
        const elapsed = Date.now() - lastSentAt;
        if (elapsed >= TRAY_THROTTLE_MS) {
          flushTray();
        } else if (trayTimer === null) {
          trayTimer = setTimeout(flushTray, TRAY_THROTTLE_MS - elapsed);
        }
      }
    });
    return () => {
      if (trayTimer !== null) clearTimeout(trayTimer);
      unsub();
    };
  }, []);

  // 4b. Track foreground/background state & overlay interaction events
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unlisteners: Array<() => void> = [];

    let bgDebounceTimer: ReturnType<typeof setTimeout> | null = null;

    const markBg = (inBg: boolean, forceFromNative = false) => {
      if (!active) return;
      if (bgDebounceTimer) {
        clearTimeout(bgDebounceTimer);
        bgDebounceTimer = null;
      }
      if (!inBg) {
        isMainInBackgroundRef.current = false;
        useUiStore.getState().setMainInBackground(false);
        if (worktreesDirtyWhileBgRef.current) {
          worktreesDirtyWhileBgRef.current = false;
          scheduleWorktreesRefreshRef.current?.();
        }
        return;
      }
      // Authoritative OS events (Display OFF / Session Lock / native focus-loss)
      // must bypass `document.hasFocus()` which remains true while the monitor is off.
      if (forceFromNative) {
        isMainInBackgroundRef.current = true;
        useUiStore.getState().setMainInBackground(true);
        return;
      }
      // Small debounce prevents false notifications during brief internal focus flickers
      bgDebounceTimer = setTimeout(() => {
        bgDebounceTimer = null;
        if (!active) return;
        // Re-verify live focus so transient WebView2 blur glitches never flip us to background
        if (!document.hidden && document.hasFocus()) {
          return;
        }
        isMainInBackgroundRef.current = true;
        useUiStore.getState().setMainInBackground(true);
      }, 300);
    };

    const onWindowBlur = () => markBg(true);
    const onWindowFocus = () => {
      markBg(false);
      // Restore keyboard focus to the open right terminal pane when returning to the app via mouse click
      requestAnimationFrame(() => {
        if (!active) return;
        const ui = useUiStore.getState();
        if (!ui.terminalDrawerOpen || !ui.attachedAddress) return;
        if (hasBlockingModalOpen(ui)) {
          return;
        }
        const activeEl = document.activeElement as HTMLElement | null;
        if (
          activeEl &&
          (activeEl.tagName === "INPUT" ||
            activeEl.tagName === "SELECT" ||
            activeEl.isContentEditable ||
            (activeEl.tagName === "TEXTAREA" &&
              !activeEl.classList.contains("xterm-helper-textarea")))
        ) {
          return;
        }
        ui.requestTerminalFocus();
      });
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        markBg(true);
      } else if (document.hasFocus()) {
        markBg(false);
      }
    };
    const onUserActivityInMain = () => {
      if (isMainInBackgroundRef.current) {
        markBg(false);
      }
    };

    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("focus", onWindowFocus);
    window.addEventListener("pointerdown", onUserActivityInMain, true);
    window.addEventListener("keydown", onUserActivityInMain, true);
    document.addEventListener("visibilitychange", onVisibilityChange);

    void Promise.all([
      listenMainBgChanged((inBg) => markBg(inBg, true)),
      listenAutoApproveStatus((st) => {
        useUiStore.getState().setAutoApproveStatus(st);
      }),
      listenOverlayOpenCard(({ card_key, address }) => {
        const ui = useUiStore.getState();
        const expandIfCompanion = () => {
          if (ui.companionMode) {
            void toggleCompanionWindowMode(false).catch(() => {});
          }
        };
        if (card_key?.startsWith("__auto_review_timeout__:")) {
          const isReviewOnly =
            useAppStore.getState().settings.app_mode === "review_only";
          if (ui.autoReviewTimeoutAlerts.length === 0) {
            if (isReviewOnly) {
              const roUi = useReviewOnlyUiStore.getState();
              roUi.setReviewOnlySettingsOpen(false);
              if (address) {
                const reqId =
                  useAppStore
                    .getState()
                    .autoReviewJobs.find((j) => j.terminal_address === address)
                    ?.request_id ??
                  card_key.slice("__auto_review_timeout__:".length);
                roUi.openReviewTerminal(reqId, address);
              }
            } else if (address) {
              if (ui.viewMode !== "radar") ui.setViewMode("radar");
              ui.setSelectedAddress(address);
              ui.setAttachedAddress(address);
              ui.setTerminalDrawerOpen(true);
              ui.requestTerminalFocus();
            } else {
              ui.openZenReviews();
            }
          }
          expandIfCompanion();
          return;
        }
        if (card_key?.startsWith("__review_comment__:")) {
          if (ui.reviewCommentAlerts.length === 0) {
            if (useAppStore.getState().settings.app_mode === "review_only") {
              useReviewOnlyUiStore.getState().setReviewOnlySettingsOpen(false);
            } else {
              ui.openZenReviews();
            }
            expandIfCompanion();
          }
          return;
        }
        if (address) {
          if (ui.viewMode === "reviews" || ui.companionMode) {
            if (ui.viewMode !== "radar") ui.setViewMode("radar");
          }
          if (card_key && card_key !== "__preview__") {
            ui.setSelectedCardKey(card_key);
          }
          ui.setSelectedAddress(address);
          ui.setAttachedAddress(address);
          ui.setTerminalDrawerOpen(true);
          ui.requestTerminalFocus();
          expandIfCompanion();
          return;
        }
        if (card_key && card_key !== "__preview__") {
          if (ui.viewMode === "reviews") {
            ui.setViewMode("radar");
          }
          ui.setSelectedCardKey(card_key);
          expandIfCompanion();
        }
      }),
      listenWorktreeTeardownResult((ev) => {
        const normWt = normalizePath(ev.worktree_path);
        useAppStore
          .getState()
          .finishWorktreeRemoving(ev.project_id, normWt, ev.worktrees ?? null);
        if (ev.ok) {
          useUiStore
            .getState()
            .showToast(`Worktree '${ev.branch_name}' 삭제 완료`, "success");
        } else {
          useUiStore
            .getState()
            .showToast(
              `Worktree '${ev.branch_name}' 삭제 실패: ${ev.error ?? "알 수 없는 오류"}`,
              "error",
              6000
            );
        }
      }),
      listenWorktreeBatchTeardownResult((ev) => {
        const normPaths = ev.items.map((it) => normalizePath(it.worktree_path));
        useAppStore
          .getState()
          .finishWorktreesRemovingBatch(normPaths, ev.worktrees_by_project ?? {});
        const okCount = ev.items.filter((it) => it.ok).length;
        const failItems = ev.items.filter((it) => !it.ok);
        if (failItems.length === 0) {
          useUiStore
            .getState()
            .showToast(`${okCount}개 Worktree 일괄 삭제 완료`, "success", 3200);
        } else {
          useUiStore
            .getState()
            .showToast(
              `일괄 삭제 완료: 성공 ${okCount}개 · 실패 ${failItems.length}개 (${failItems[0]?.error ?? "오류"})`,
              "error",
              6000
            );
        }
      }),
    ])
      .then((fns) => {
        if (!active) {
          fns.forEach((fn) => fn());
        } else {
          unlisteners.push(...fns);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      if (bgDebounceTimer) clearTimeout(bgDebounceTimer);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("focus", onWindowFocus);
      window.removeEventListener("pointerdown", onUserActivityInMain, true);
      window.removeEventListener("keydown", onUserActivityInMain, true);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      unlisteners.forEach((fn) => fn());
    };
  }, []);
}

async function triggerCalmNotification(title: string, body: string) {
  try {
    // Double-check live OS visibility (including dual monitor / split-screen Z-order)
    // so notifications never fire while jjdr is visibly open on screen.
    if (!document.hidden && document.hasFocus()) return;
    if (await isMainVisibleOnScreen()) return;

    let granted = await isPermissionGranted();
    if (!granted) {
      const perm = await requestPermission();
      granted = perm === "granted";
    }
    if (granted) {
      sendNotification({ title, body });
    }
  } catch {
    // Notification plugin optional on desktop
  }
}
