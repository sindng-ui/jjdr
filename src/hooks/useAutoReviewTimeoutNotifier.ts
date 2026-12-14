import { useEffect, useRef } from "react";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import {
  isMainVisibleOnScreen,
  isTauriRuntime,
} from "../services/tauriBridge";
import {
  AUTO_REVIEW_TIMEOUT_MS,
  computeNextTimeoutCheckDelayMs,
  findTimedOutAutoReviewJobs,
  makeAutoReviewTimeoutKey,
  type AutoReviewTimeoutAlert,
} from "../utils/autoReviewTimeout";

const MAX_NOTIFIED_KEYS = 200;

async function sendBackgroundTimeoutOsNotification(
  alert: AutoReviewTimeoutAlert
): Promise<void> {
  if (!isTauriRuntime()) return;
  const settings = useAppStore.getState().settings;
  if (!settings.notify_on_blocked) return;

  if (!document.hidden && document.hasFocus()) {
    return;
  }
  const visible = await isMainVisibleOnScreen().catch(() => false);
  if (visible) {
    return;
  }

  try {
    let granted = await isPermissionGranted();
    if (!granted) {
      const perm = await requestPermission();
      granted = perm === "granted";
    }
    if (granted) {
      sendNotification({
        title: `PR #${alert.prNumber} 자동 리뷰 1시간 초과 미완료`,
        body: `${alert.prTitle || `PR #${alert.prNumber}`} (@${alert.authorId}) — 터미널/보안 경고를 확인해 주세요.`,
      });
    }
  } catch {
    // ignore OS notification failures
  }
}

/**
 * Imperative zero-re-render monitor for incoming auto-review jobs.
 * Runs 0 timers when no active pending-comment auto-reviews exist; when one or more
 * exceed 1 hour without completing GitHub commenting, surfaces the top-most alert modal.
 */
export function useAutoReviewTimeoutNotifier(): void {
  const notifiedKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const evaluate = () => {
      clearTimer();
      const jobs = useAppStore.getState().autoReviewJobs;
      const nowMs = Date.now();
      const notified = notifiedKeysRef.current;

      const timedOut = findTimedOutAutoReviewJobs(
        jobs,
        notified,
        nowMs,
        AUTO_REVIEW_TIMEOUT_MS
      );
      if (timedOut.length > 0) {
        for (const alert of timedOut) {
          const key = `${alert.requestId}:${alert.startedMs}`;
          notified.add(key);
          if (notified.size > MAX_NOTIFIED_KEYS) {
            const oldest = notified.values().next().value;
            if (oldest) notified.delete(oldest);
          }
          void sendBackgroundTimeoutOsNotification(alert);
        }
        useUiStore.setState((s) => {
          const existingIds = new Set(
            s.autoReviewTimeoutAlerts.map((a) => a.id)
          );
          const additions = timedOut.filter((a) => !existingIds.has(a.id));
          if (additions.length === 0) return s;
          return {
            autoReviewTimeoutAlerts: [
              ...s.autoReviewTimeoutAlerts,
              ...additions,
            ].slice(-12),
          };
        });
      }

      // Prune notified keys for jobs that no longer exist
      if (notified.size > 0) {
        const liveKeys = new Set(jobs.map(makeAutoReviewTimeoutKey));
        for (const k of Array.from(notified)) {
          if (!liveKeys.has(k)) notified.delete(k);
        }
      }

      const nextDelay = computeNextTimeoutCheckDelayMs(
        jobs,
        notified,
        nowMs,
        AUTO_REVIEW_TIMEOUT_MS
      );
      if (nextDelay !== null) {
        timer = setTimeout(evaluate, nextDelay);
      }
    };

    let prevJobs = useAppStore.getState().autoReviewJobs;
    evaluate();

    const unsub = useAppStore.subscribe((state) => {
      if (state.autoReviewJobs !== prevJobs) {
        prevJobs = state.autoReviewJobs;
        evaluate();
      }
    });

    return () => {
      clearTimer();
      unsub();
    };
  }, []);
}
