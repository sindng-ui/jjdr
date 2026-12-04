import { useCallback, useEffect, useRef } from "react";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import {
  getInitialState,
  getTeamStatus,
  hideBgOverlay,
  isMainVisibleOnScreen,
  isTauriRuntime,
  listAllWorktrees,
  listAuthoredTeamReviews,
  listAutoReviewJobs,
  listTemplates,
  listenAutoReviewJobsChanged,
  listenMainBgChanged,
  listenOverlayDismissed,
  listenOverlayOpenCard,
  listenStateBatch,
  listenTeamAuthoredChanged,
  listenTeamStateChanged,
  listenTeamWorktreesDirty,
  listenWorktreeTeardownResult,
  loadPersistedBundle,
  showBgOverlay,
  updateTraySummary,
} from "../services/tauriBridge";
import { listenWorktreeBatchTeardownResult } from "../services/tauriMaintenanceBridge";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import type { StateBatchPayload } from "../types/domain";
import { normalizePath } from "../workers/dashboardLogic";
import { getWorktreeLiveSessions } from "../utils/worktreeSessions";
import {
  buildAutoReviewTimeoutBgOverlayPayload,
  buildBgOverlayPayload,
  normalizeBgOverlayDurationSecs,
  normalizeBgOverlayPosition,
  selectTopBgOverlayCandidate,
} from "../utils/bgOverlay";
import { hasBlockingModalOpen } from "../utils/modalGuard";
import { useDashboardWorkerSync } from "./useDashboardWorkerSync";

const WORKTREE_REFRESH_COOLDOWN_MS = 12_000;

export function useHerdrSync() {
  const notifiedBlockedRef = useRef<Set<string>>(new Set());
  const rehydratedAttachRef = useRef(false);
  const worktreesLoadedRef = useRef(false);
  const startupZenRoutedRef = useRef(false);
  const dismissedOverlayStampRef = useRef<string | null>(null);
  const lastOverlaySignatureRef = useRef<string | null>(null);
  const isMainInBackgroundRef = useRef<boolean>(false);
  const lastWorktreesJsonRef = useRef<string>("");
  const lastWorktreesRefreshAtRef = useRef<number>(0);
  const worktreeRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const worktreeRefreshInFlightRef = useRef<boolean>(false);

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
      let shouldRefreshWorktrees = false;
      for (const t of batch.terminals) {
        const st = t.status?.state;
        const prevSt = prevTerminals[t.address]?.status?.state;
        if ((st === "done" || t.state === "finished") && prevSt === "working") {
          shouldRefreshWorktrees = true;
        }
        if (st === "blocked" || st === "error") {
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

    const scheduleWorktreesRefresh = () => {
      if (worktreeRefreshTimerRef.current) {
        return;
      }
      const sinceLast = Date.now() - lastWorktreesRefreshAtRef.current;
      const delay = Math.max(1500, WORKTREE_REFRESH_COOLDOWN_MS - sinceLast);
      worktreeRefreshTimerRef.current = setTimeout(() => {
        worktreeRefreshTimerRef.current = null;
        if (!active || worktreeRefreshInFlightRef.current) return;
        worktreeRefreshInFlightRef.current = true;
        lastWorktreesRefreshAtRef.current = Date.now();
        void listAllWorktrees()
          .then((map) => {
            if (!active) return;
            const sig = JSON.stringify(map);
            if (sig === lastWorktreesJsonRef.current) return;
            lastWorktreesJsonRef.current = sig;
            useAppStore.getState().setWorktreesByProject(map);
          })
          .catch(() => {})
          .finally(() => {
            worktreeRefreshInFlightRef.current = false;
          });
      }, delay);
    };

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

        const [wts, templates, teamSnap, reviewJobs, authoredList] = await Promise.all([
          listAllWorktrees().catch(() => ({})),
          listTemplates().catch(() => []),
          getTeamStatus().catch(() => null),
          listAutoReviewJobs().catch(() => []),
          listAuthoredTeamReviews().catch(() => []),
        ]);
        if (!active) return;
        worktreesLoadedRef.current = true;
        lastWorktreesRefreshAtRef.current = Date.now();
        lastWorktreesJsonRef.current = JSON.stringify(wts);
        useAppStore.getState().setWorktreesByProject(wts);
        useAppStore.getState().setTemplates(templates);
        if (teamSnap) {
          useAppStore.getState().setTeamSnapshot(teamSnap);
        }
        useAppStore.getState().setAutoReviewJobs(reviewJobs);
        useAppStore.getState().setAuthoredReviews(authoredList);
      } catch (err) {
        console.error("Failed to bootstrap jjdr state:", err);
      }
    };

    void bootstrap();

    // Periodic lightweight Git worktree refresh (45s) in Rust background worker;
    // skips Zustand state updates when nothing changed to avoid unnecessary re-renders.
    const gitTimer = setInterval(() => {
      if (
        !active ||
        document.hidden ||
        isMainInBackgroundRef.current ||
        worktreeRefreshInFlightRef.current
      ) {
        return;
      }
      worktreeRefreshInFlightRef.current = true;
      lastWorktreesRefreshAtRef.current = Date.now();
      void listAllWorktrees()
        .then((map) => {
          if (!active) return;
          const sig = JSON.stringify(map);
          if (sig === lastWorktreesJsonRef.current) return;
          lastWorktreesJsonRef.current = sig;
          useAppStore.getState().setWorktreesByProject(map);
        })
        .catch(() => {})
        .finally(() => {
          worktreeRefreshInFlightRef.current = false;
        });
    }, 45_000);

    return () => {
      active = false;
      clearTimeout(splashFallbackTimer);
      clearInterval(gitTimer);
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
    let unlistenJobs: (() => void) | null = null;
    let unlistenDirty: (() => void) | null = null;

    void listenTeamStateChanged((snapshot) => {
      if (!active) return;
      useAppStore.getState().setTeamSnapshot(snapshot);
    }).then((fn) => {
      if (active) unlistenTeam = fn;
      else fn();
    });

    void listenTeamAuthoredChanged((list) => {
      if (!active) return;
      useAppStore.getState().setAuthoredReviews(list);
    }).then((fn) => {
      if (active) unlistenAuthored = fn;
      else fn();
    });

    void listenAutoReviewJobsChanged((jobs) => {
      if (!active) return;
      useAppStore.getState().setAutoReviewJobs(jobs);
    }).then((fn) => {
      if (active) unlistenJobs = fn;
      else fn();
    });

    void listenTeamWorktreesDirty(() => {
      if (!active) return;
      void Promise.all([
        listAllWorktrees().catch(() => null),
        loadPersistedBundle().catch(() => null),
      ]).then(([wts, bundle]) => {
        if (!active) return;
        const app = useAppStore.getState();
        if (wts) {
          lastWorktreesJsonRef.current = JSON.stringify(wts);
          app.setWorktreesByProject(wts);
        }
        if (bundle?.ui_state?.worktree_meta) {
          app.mergeWorktreeMeta(bundle.ui_state.worktree_meta);
        }
      });
    }).then((fn) => {
      if (active) unlistenDirty = fn;
      else fn();
    });

    return () => {
      active = false;
      if (unlistenTeam) unlistenTeam();
      if (unlistenAuthored) unlistenAuthored();
      if (unlistenJobs) unlistenJobs();
      if (unlistenDirty) unlistenDirty();
    };
  }, []);

  // 4. Keep system tray summary in sync with global (unfiltered) counts via imperative subscribe (0 re-renders)
  useEffect(() => {
    let prev = useAppStore.getState().computed.globalCounts;
    const syncTray = (counts: typeof prev) => {
      void updateTraySummary(counts.needsYou, counts.ready, counts.running).catch(() => {});
    };
    syncTray(prev);
    return useAppStore.subscribe((state) => {
      const next = state.computed.globalCounts;
      if (
        next.needsYou !== prev.needsYou ||
        next.ready !== prev.ready ||
        next.running !== prev.running
      ) {
        prev = next;
        syncTray(next);
      }
    });
  }, []);

  // 4b. Track foreground/background state & overlay interaction events
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unlisteners: Array<() => void> = [];

    let bgDebounceTimer: ReturnType<typeof setTimeout> | null = null;

    const markBg = (inBg: boolean) => {
      if (!active) return;
      if (bgDebounceTimer) {
        clearTimeout(bgDebounceTimer);
        bgDebounceTimer = null;
      }
      if (!inBg) {
        isMainInBackgroundRef.current = false;
        lastOverlaySignatureRef.current = null;
        useUiStore.getState().setMainInBackground(false);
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
      listenMainBgChanged((inBg) => markBg(inBg)),
      listenOverlayDismissed((stamp) => {
        dismissedOverlayStampRef.current = stamp;
        lastOverlaySignatureRef.current = null;
      }),
      listenOverlayOpenCard(({ card_key, address }) => {
        const ui = useUiStore.getState();
        if (card_key?.startsWith("__auto_review_timeout__:")) {
          if (ui.autoReviewTimeoutAlerts.length === 0) {
            if (address) {
              ui.setViewMode("radar");
              ui.setSelectedAddress(address);
              ui.setAttachedAddress(address);
              ui.requestTerminalFocus();
            } else {
              ui.openZenReviews();
            }
          }
          return;
        }
        if (card_key?.startsWith("__review_comment__:")) {
          if (ui.reviewCommentAlerts.length === 0) {
            ui.openZenReviews();
          }
          return;
        }
        if (card_key && card_key !== "__preview__") {
          ui.setSelectedCardKey(card_key);
        }
        if (address) {
          ui.setSelectedAddress(address);
          ui.setAttachedAddress(address);
          ui.requestTerminalFocus();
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

  // 4c. Background Top-Priority Card HUD Notification sync via imperative subscribe (0 re-renders)
  useEffect(() => {
    if (!isTauriRuntime()) return;

    const syncBgOverlay = () => {
      const app = useAppStore.getState();
      const ui = useUiStore.getState();
      const bgOverlayEnabled = app.settings.bg_overlay_enabled ?? false;

      if (!bgOverlayEnabled) {
        dismissedOverlayStampRef.current = null;
        lastOverlaySignatureRef.current = null;
        // Destroy overlay webview when disabled so it consumes 0 MB RAM / 0 GPU
        void hideBgOverlay(true).catch(() => {});
        return;
      }

      if (!ui.mainInBackground) {
        // Foreground hides real alerts (Rust Focused(true) already hides immediately,
        // and leaving settings preview untouched if SettingsModal triggered one)
        lastOverlaySignatureRef.current = null;
        return;
      }

      const timeoutAlerts = ui.autoReviewTimeoutAlerts;
      const topTimeoutAlert = timeoutAlerts[0] ?? null;
      const { top, pendingCount: sessionPendingCount } =
        selectTopBgOverlayCandidate(app.computed.allSessions);
      if (!topTimeoutAlert && !top) {
        lastOverlaySignatureRef.current = null;
        void hideBgOverlay().catch(() => {});
        return;
      }

      const bgOverlayPosition = normalizeBgOverlayPosition(
        app.settings.bg_overlay_position
      );
      const bgOverlayDurationSecs = normalizeBgOverlayDurationSecs(
        app.settings.bg_overlay_duration_secs
      );
      const payload = topTimeoutAlert
        ? buildAutoReviewTimeoutBgOverlayPayload(
            topTimeoutAlert,
            timeoutAlerts.length + sessionPendingCount,
            bgOverlayPosition,
            app.settings.theme,
            bgOverlayDurationSecs
          )
        : buildBgOverlayPayload(
            top!,
            sessionPendingCount,
            bgOverlayPosition,
            app.settings.theme,
            false,
            app.worktreeMeta,
            bgOverlayDurationSecs
          );

      if (dismissedOverlayStampRef.current === payload.stamp) {
        return;
      }

      const sig = `${payload.stamp}|${payload.position}|${payload.theme}|${payload.pending_count}|${payload.duration_secs}`;
      if (lastOverlaySignatureRef.current === sig) {
        return;
      }
      lastOverlaySignatureRef.current = sig;

      void showBgOverlay(payload, false)
        .then((shown) => {
          if (shown) {
            // Remember the shown stamp across fg/bg transitions so clicking HUD -> minimizing
            // does not re-trigger the exact same HUD until a new turn/card stamp arrives.
            dismissedOverlayStampRef.current = payload.stamp;
          } else if (lastOverlaySignatureRef.current === sig) {
            // If suppressed because main window is visible on screen (e.g. dual monitor / split-screen),
            // clear signature so hiding/minimizing main later can still display this alert cleanly.
            lastOverlaySignatureRef.current = null;
          }
        })
        .catch(() => {
          if (lastOverlaySignatureRef.current === sig) {
            lastOverlaySignatureRef.current = null;
          }
        });
    };

    let prevApp = {
      allSessions: useAppStore.getState().computed.allSessions,
      worktreeMeta: useAppStore.getState().worktreeMeta,
      bgOverlayEnabled: useAppStore.getState().settings.bg_overlay_enabled ?? false,
      bgOverlayPosition: useAppStore.getState().settings.bg_overlay_position,
      bgOverlayDurationSecs: useAppStore.getState().settings.bg_overlay_duration_secs,
      theme: useAppStore.getState().settings.theme,
    };
    let prevMainBg = useUiStore.getState().mainInBackground;
    let prevTimeoutAlerts = useUiStore.getState().autoReviewTimeoutAlerts;

    syncBgOverlay();

    const unsubApp = useAppStore.subscribe((state) => {
      const enabled = state.settings.bg_overlay_enabled ?? false;
      const changed =
        prevApp.allSessions !== state.computed.allSessions ||
        prevApp.worktreeMeta !== state.worktreeMeta ||
        prevApp.bgOverlayEnabled !== enabled ||
        prevApp.bgOverlayPosition !== state.settings.bg_overlay_position ||
        prevApp.bgOverlayDurationSecs !== state.settings.bg_overlay_duration_secs ||
        prevApp.theme !== state.settings.theme;
      if (!changed) return;
      prevApp = {
        allSessions: state.computed.allSessions,
        worktreeMeta: state.worktreeMeta,
        bgOverlayEnabled: enabled,
        bgOverlayPosition: state.settings.bg_overlay_position,
        bgOverlayDurationSecs: state.settings.bg_overlay_duration_secs,
        theme: state.settings.theme,
      };
      syncBgOverlay();
    });

    const unsubUi = useUiStore.subscribe((ui) => {
      if (
        ui.mainInBackground === prevMainBg &&
        ui.autoReviewTimeoutAlerts === prevTimeoutAlerts
      ) {
        return;
      }
      prevMainBg = ui.mainInBackground;
      prevTimeoutAlerts = ui.autoReviewTimeoutAlerts;
      syncBgOverlay();
    });

    return () => {
      unsubApp();
      unsubUi();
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
