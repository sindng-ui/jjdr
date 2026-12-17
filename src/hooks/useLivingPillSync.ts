import { useEffect, useRef } from "react";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import {
  hideBgOverlay,
  isTauriRuntime,
  listenOverlayDismissed,
  showBgOverlay,
} from "../services/tauriBridge";
import {
  listenLivingPillHidden,
  listenOverlayActionSent,
} from "../services/tauriCompanionBridge";
import {
  buildLivingPillPayload,
  normalizeBgOverlayDurationSecs,
  normalizeBgOverlayPosition,
} from "../utils/bgOverlay";

const PILL_UPDATE_THROTTLE_MS = 1_500;
const SUPPRESSED_BY_VISIBLE_MAIN_BACKOFF_MS = 2_500;

/**
 * Lightweight pre-signature computed before `buildLivingPillPayload` so high-frequency
 * 280ms preview streams skip full filter/sort/regex payload construction when nothing
 * visible in the Living Pill capsule or top alert changed.
 */
function buildLivingPillPreSig(
  app: ReturnType<typeof useAppStore.getState>,
  ui: ReturnType<typeof useUiStore.getState>,
  dismissedAlertStamp: string | null
): string {
  const counts = app.computed.globalCounts;
  const topNeeds = app.computed.byBucket.needs_you[0];
  const topReady = app.computed.byBucket.ready[0];
  const topCand = topNeeds ?? topReady;
  const topKey = topCand
    ? `${topCand.address}:${topCand.bucket}:${topCand.terminal.turn}:${topCand.terminal.status?.state ?? ""}:${topCand.terminal.status_ms ?? 0}:${topCand.terminal.status?.msg ?? ""}`
    : "";
  let activeIncomingCount = 0;
  let readyReviewCount = 0;
  for (const j of app.autoReviewJobs) {
    if (j.phase !== "acked" && j.phase !== "cleaning_up") {
      activeIncomingCount += 1;
      if (j.phase === "ready_for_ack") readyReviewCount += 1;
    }
  }
  return [
    counts.running,
    counts.needsYou,
    counts.ready,
    topKey,
    app.authoredReviews.length,
    activeIncomingCount,
    readyReviewCount,
    ui.autoReviewTimeoutAlerts[0]?.id ?? "",
    dismissedAlertStamp ?? "",
    app.settings.bg_overlay_position ?? "top_center",
    app.settings.theme,
    app.settings.bg_overlay_duration_secs ?? 10,
    app.settings.low_power_animations ? "1" : "0",
    ui.autoApproveEnabled ? "1" : "0",
  ].join("|");
}

/**
 * Zero-rerender imperative background Living Pill synchronizer.
 * Mounted inside `AppSyncControllers` and replaces the legacy overlay effect
 * previously hosted inside `useHerdrSync`.
 */
export function useLivingPillSync(): void {
  const dismissedAlertStampRef = useRef<string | null>(null);
  const sessionHiddenRef = useRef(false);
  const lastSigRef = useRef<string | null>(null);
  const lastPreSigRef = useRef<string | null>(null);
  const wasEnabledRef = useRef<boolean>(false);
  const suppressedByVisibleMainUntilRef = useRef<number>(0);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let active = true;
    const unlisteners: Array<() => void> = [];
    let pillThrottleTimer: ReturnType<typeof setTimeout> | null = null;
    let lastPillSentAt = 0;

    const clearThrottle = () => {
      if (pillThrottleTimer !== null) {
        clearTimeout(pillThrottleTimer);
        pillThrottleTimer = null;
      }
    };

    const syncNow = (skipIfUnchangedPreSig = true) => {
      const app = useAppStore.getState();
      const ui = useUiStore.getState();
      const enabled =
        (app.settings.bg_overlay_enabled ?? false) &&
        app.settings.app_mode !== "review_only";

      if (!enabled) {
        clearThrottle();
        dismissedAlertStampRef.current = null;
        sessionHiddenRef.current = false;
        lastSigRef.current = null;
        lastPreSigRef.current = null;
        // Fire destroy IPC ONLY on an actual `true -> false` transition (never on 280ms preview ticks)
        if (wasEnabledRef.current) {
          wasEnabledRef.current = false;
          void hideBgOverlay(true).catch(() => {});
        }
        return;
      }
      wasEnabledRef.current = true;

      if (!ui.mainInBackground) {
        clearThrottle();
        sessionHiddenRef.current = false;
        lastSigRef.current = null;
        lastPreSigRef.current = null;
        suppressedByVisibleMainUntilRef.current = 0;
        return;
      }

      if (ui.companionMode && ui.alwaysOnTop) {
        clearThrottle();
        const wasShown = lastSigRef.current !== null;
        lastSigRef.current = null;
        lastPreSigRef.current = null;
        suppressedByVisibleMainUntilRef.current = 0;
        if (wasShown) {
          void hideBgOverlay(false).catch(() => {});
        }
        return;
      }

      if (sessionHiddenRef.current) {
        return;
      }

      if (Date.now() < suppressedByVisibleMainUntilRef.current) {
        return;
      }

      const preSig = buildLivingPillPreSig(app, ui, dismissedAlertStampRef.current);
      if (skipIfUnchangedPreSig && lastPreSigRef.current === preSig) {
        return;
      }
      lastPreSigRef.current = preSig;

      const payload = buildLivingPillPayload({
        allSessions: app.computed.allSessions,
        runningSessions: app.computed.byBucket.running,
        needsYouCount: app.computed.globalCounts.needsYou,
        readyCount: app.computed.globalCounts.ready,
        authoredReviews: app.authoredReviews,
        autoReviewJobs: app.autoReviewJobs,
        timeoutAlerts: ui.autoReviewTimeoutAlerts,
        dismissedAlertStamp: dismissedAlertStampRef.current,
        worktreeMeta: app.worktreeMeta,
        presets: app.settings.prompt_presets,
        position: normalizeBgOverlayPosition(app.settings.bg_overlay_position),
        theme: app.settings.theme,
        durationSecs: normalizeBgOverlayDurationSecs(
          app.settings.bg_overlay_duration_secs
        ),
        lowPowerAnimations: app.settings.low_power_animations ?? false,
        autoApproveEnabled: ui.autoApproveEnabled,
      });

      const sig = [
        payload.mode,
        payload.stamp,
        payload.position,
        payload.theme,
        payload.low_power_animations ? "1" : "0",
        payload.running_count,
        payload.needs_you_count,
        payload.ready_count,
        payload.outgoing_pr_count,
        payload.incoming_review_count,
        payload.review_attention ? "1" : "0",
      ].join("|");

      if (lastSigRef.current === sig) return;

      const sendPayload = () => {
        clearThrottle();
        lastSigRef.current = sig;
        if (payload.mode === "pill") {
          lastPillSentAt = Date.now();
        }
        void showBgOverlay(payload, false)
          .then((shown) => {
            if (!shown && lastSigRef.current === sig) {
              suppressedByVisibleMainUntilRef.current =
                Date.now() + SUPPRESSED_BY_VISIBLE_MAIN_BACKOFF_MS;
              lastSigRef.current = null;
              lastPreSigRef.current = null;
            }
          })
          .catch(() => {
            if (lastSigRef.current === sig) {
              suppressedByVisibleMainUntilRef.current =
                Date.now() + SUPPRESSED_BY_VISIBLE_MAIN_BACKOFF_MS;
              lastSigRef.current = null;
              lastPreSigRef.current = null;
            }
          });
      };

      // Surface alerts and initial pill immediately; throttle steady-state pill count churn
      if (payload.mode === "alert" || lastSigRef.current === null) {
        sendPayload();
        return;
      }

      const elapsed = Date.now() - lastPillSentAt;
      if (elapsed >= PILL_UPDATE_THROTTLE_MS) {
        sendPayload();
      } else if (pillThrottleTimer === null) {
        pillThrottleTimer = setTimeout(() => {
          pillThrottleTimer = null;
          if (active) syncNow(false);
        }, PILL_UPDATE_THROTTLE_MS - elapsed);
      }
    };

    void Promise.all([
      listenOverlayDismissed((stamp) => {
        if (!active) return;
        dismissedAlertStampRef.current = stamp;
        lastPreSigRef.current = null;
        // Rust already collapsed the overlay in-place to `pill`; only re-sync if a new alert or count differs
        syncNow(false);
      }),
      listenLivingPillHidden(() => {
        if (!active) return;
        clearThrottle();
        sessionHiddenRef.current = true;
        lastSigRef.current = null;
        lastPreSigRef.current = null;
      }),
      listenOverlayActionSent((ev) => {
        if (!active) return;
        useUiStore.getState().recordTerminalSubmit(ev.address);
        if (ev.text) {
          useAppStore.getState().recordTerminalPromptMission(ev.address, ev.text);
        }
        const term = useAppStore.getState().terminals[ev.address];
        if (term) {
          useAppStore.getState().acknowledgeTurn(ev.address, term.turn);
        }
      }),
    ]).then((fns) => {
      if (!active) fns.forEach((fn) => fn());
      else unlisteners.push(...fns);
    });

    const initApp = useAppStore.getState();
    wasEnabledRef.current = initApp.settings.bg_overlay_enabled ?? false;

    let prevApp = {
      allSessions: initApp.computed.allSessions,
      worktreeMeta: initApp.worktreeMeta,
      authoredReviews: initApp.authoredReviews,
      autoReviewJobs: initApp.autoReviewJobs,
      enabled: initApp.settings.bg_overlay_enabled ?? false,
      pos: initApp.settings.bg_overlay_position,
      dur: initApp.settings.bg_overlay_duration_secs,
      theme: initApp.settings.theme,
      lowPower: initApp.settings.low_power_animations ?? false,
    };
    const initUi = useUiStore.getState();
    let prevBg = initUi.mainInBackground;
    let prevTimeouts = initUi.autoReviewTimeoutAlerts;
    let prevCompanion = initUi.companionMode;
    let prevAlwaysOnTop = initUi.alwaysOnTop;
    let prevAutoApprove = initUi.autoApproveEnabled;

    syncNow(false);

    const unsubApp = useAppStore.subscribe((state) => {
      const enabled = state.settings.bg_overlay_enabled ?? false;
      // 0-cost fast path when overlay stays disabled (prevents any work on 280ms preview ticks)
      if (!enabled && !prevApp.enabled) return;

      const lowPower = state.settings.low_power_animations ?? false;
      const changed =
        prevApp.enabled !== enabled ||
        prevApp.allSessions !== state.computed.allSessions ||
        prevApp.worktreeMeta !== state.worktreeMeta ||
        prevApp.authoredReviews !== state.authoredReviews ||
        prevApp.autoReviewJobs !== state.autoReviewJobs ||
        prevApp.pos !== state.settings.bg_overlay_position ||
        prevApp.dur !== state.settings.bg_overlay_duration_secs ||
        prevApp.theme !== state.settings.theme ||
        prevApp.lowPower !== lowPower;
      if (!changed) return;
      prevApp = {
        allSessions: state.computed.allSessions,
        worktreeMeta: state.worktreeMeta,
        authoredReviews: state.authoredReviews,
        autoReviewJobs: state.autoReviewJobs,
        enabled,
        pos: state.settings.bg_overlay_position,
        dur: state.settings.bg_overlay_duration_secs,
        theme: state.settings.theme,
        lowPower,
      };
      syncNow(true);
    });

    const unsubUi = useUiStore.subscribe((ui) => {
      if (
        ui.mainInBackground === prevBg &&
        ui.autoReviewTimeoutAlerts === prevTimeouts &&
        ui.companionMode === prevCompanion &&
        ui.alwaysOnTop === prevAlwaysOnTop &&
        ui.autoApproveEnabled === prevAutoApprove
      ) {
        return;
      }
      if (ui.mainInBackground !== prevBg) {
        suppressedByVisibleMainUntilRef.current = 0;
      }
      prevBg = ui.mainInBackground;
      prevTimeouts = ui.autoReviewTimeoutAlerts;
      prevCompanion = ui.companionMode;
      prevAlwaysOnTop = ui.alwaysOnTop;
      prevAutoApprove = ui.autoApproveEnabled;
      if (!(useAppStore.getState().settings.bg_overlay_enabled ?? false)) {
        return;
      }
      syncNow(false);
    });

    return () => {
      active = false;
      clearThrottle();
      unsubApp();
      unsubUi();
      unlisteners.forEach((fn) => fn());
    };
  }, []);
}
