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

/**
 * Zero-rerender imperative background Living Pill synchronizer.
 * Mounted inside `AppSyncControllers` and replaces the legacy overlay effect
 * previously hosted inside `useHerdrSync`.
 */
export function useLivingPillSync(): void {
  const dismissedAlertStampRef = useRef<string | null>(null);
  const sessionHiddenRef = useRef(false);
  const lastSigRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let active = true;
    const unlisteners: Array<() => void> = [];

    const syncNow = () => {
      const app = useAppStore.getState();
      const ui = useUiStore.getState();
      const enabled = app.settings.bg_overlay_enabled ?? false;

      if (!enabled) {
        dismissedAlertStampRef.current = null;
        sessionHiddenRef.current = false;
        lastSigRef.current = null;
        void hideBgOverlay(true).catch(() => {});
        return;
      }

      if (!ui.mainInBackground) {
        sessionHiddenRef.current = false;
        lastSigRef.current = null;
        return;
      }

      if (sessionHiddenRef.current) {
        return;
      }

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
      });

      const sig = [
        payload.mode,
        payload.stamp,
        payload.position,
        payload.theme,
        payload.running_count,
        payload.needs_you_count,
        payload.ready_count,
        payload.outgoing_pr_count,
        payload.incoming_review_count,
        payload.review_attention ? "1" : "0",
      ].join("|");

      if (lastSigRef.current === sig) return;
      lastSigRef.current = sig;

      void showBgOverlay(payload, false)
        .then((shown) => {
          if (!shown && lastSigRef.current === sig) {
            lastSigRef.current = null;
          }
        })
        .catch(() => {
          if (lastSigRef.current === sig) {
            lastSigRef.current = null;
          }
        });
    };

    void Promise.all([
      listenOverlayDismissed((stamp) => {
        if (!active) return;
        dismissedAlertStampRef.current = stamp;
        lastSigRef.current = null;
        syncNow();
      }),
      listenLivingPillHidden(() => {
        if (!active) return;
        sessionHiddenRef.current = true;
        lastSigRef.current = null;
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

    let prevApp = {
      allSessions: useAppStore.getState().computed.allSessions,
      worktreeMeta: useAppStore.getState().worktreeMeta,
      authoredReviews: useAppStore.getState().authoredReviews,
      autoReviewJobs: useAppStore.getState().autoReviewJobs,
      enabled: useAppStore.getState().settings.bg_overlay_enabled ?? false,
      pos: useAppStore.getState().settings.bg_overlay_position,
      dur: useAppStore.getState().settings.bg_overlay_duration_secs,
      theme: useAppStore.getState().settings.theme,
    };
    let prevBg = useUiStore.getState().mainInBackground;
    let prevTimeouts = useUiStore.getState().autoReviewTimeoutAlerts;

    syncNow();

    const unsubApp = useAppStore.subscribe((state) => {
      const enabled = state.settings.bg_overlay_enabled ?? false;
      const changed =
        prevApp.allSessions !== state.computed.allSessions ||
        prevApp.worktreeMeta !== state.worktreeMeta ||
        prevApp.authoredReviews !== state.authoredReviews ||
        prevApp.autoReviewJobs !== state.autoReviewJobs ||
        prevApp.enabled !== enabled ||
        prevApp.pos !== state.settings.bg_overlay_position ||
        prevApp.dur !== state.settings.bg_overlay_duration_secs ||
        prevApp.theme !== state.settings.theme;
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
      };
      syncNow();
    });

    const unsubUi = useUiStore.subscribe((ui) => {
      if (
        ui.mainInBackground === prevBg &&
        ui.autoReviewTimeoutAlerts === prevTimeouts
      ) {
        return;
      }
      prevBg = ui.mainInBackground;
      prevTimeouts = ui.autoReviewTimeoutAlerts;
      syncNow();
    });

    return () => {
      active = false;
      unsubApp();
      unsubUi();
      unlisteners.forEach((fn) => fn());
    };
  }, []);
}
