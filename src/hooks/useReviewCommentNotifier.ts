import { useEffect, useRef } from "react";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import { useAppStore } from "../store/useAppStore";
import { useUiStore, type ReviewCommentAlert } from "../store/useUiStore";
import {
  isMainVisibleOnScreen,
  isTauriRuntime,
  showBgOverlay,
} from "../services/tauriBridge";
import {
  normalizeBgOverlayDurationSecs,
  normalizeBgOverlayPosition,
} from "../utils/bgOverlay";
import type {
  BgOverlayPayload,
  ReviewAssignmentStatus,
  ReviewRequestWithAssignments,
} from "../types/domain";

export type NotifiableReviewStatus =
  | "commented"
  | "approved"
  | "changes_requested";

const NOTIFIABLE_STATUSES = new Set<ReviewAssignmentStatus>([
  "commented",
  "approved",
  "changes_requested",
]);

export interface SeenVerdict {
  status: ReviewAssignmentStatus;
  updatedMs: number;
}

export interface NotifiedVerdictHighWater {
  status: NotifiableReviewStatus;
  notifiedMs: number;
}

const NOTIFIED_VERDICTS_STORAGE_KEY = "jjdr.notified_review_verdicts.v1";
export const MAX_SEEN_VERDICTS = 400;

export function makeAssignmentKey(
  repoUrl: string,
  prNumber: number,
  reviewerId: string
): string {
  return `${repoUrl.toLowerCase()}#${prNumber}:${reviewerId.toLowerCase()}`;
}

function isFormalVerdict(status: ReviewAssignmentStatus): boolean {
  return status === "approved" || status === "changes_requested";
}

function shouldAllowNotifiedHighWater(
  high: NotifiedVerdictHighWater | undefined,
  nextStatus: NotifiableReviewStatus,
  nextUpdatedMs: number
): boolean {
  if (!high) return true;
  if (nextUpdatedMs < high.notifiedMs) return false;
  if (nextUpdatedMs === high.notifiedMs) {
    if (nextStatus === high.status) return false;
    if (isFormalVerdict(high.status) && nextStatus === "commented") {
      return false;
    }
    return isFormalVerdict(nextStatus);
  }
  return true;
}

export function readPersistedNotifiedVerdicts(): Map<
  string,
  NotifiedVerdictHighWater
> {
  const out = new Map<string, NotifiedVerdictHighWater>();
  try {
    if (typeof window === "undefined" || !window.localStorage) return out;
    const raw = window.localStorage.getItem(NOTIFIED_VERDICTS_STORAGE_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return out;
    for (const [k, v] of Object.entries(
      parsed as Record<string, Partial<NotifiedVerdictHighWater>>
    )) {
      if (
        v &&
        (v.status === "commented" ||
          v.status === "approved" ||
          v.status === "changes_requested") &&
        typeof v.notifiedMs === "number" &&
        Number.isFinite(v.notifiedMs)
      ) {
        out.set(k, { status: v.status, notifiedMs: v.notifiedMs });
      }
    }
    while (out.size > MAX_SEEN_VERDICTS) {
      const oldest = out.keys().next().value;
      if (oldest === undefined) break;
      out.delete(oldest);
    }
  } catch {
    // ignore storage read failures
  }
  return out;
}

export function writePersistedNotifiedVerdicts(
  map: Map<string, NotifiedVerdictHighWater>
): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    while (map.size > MAX_SEEN_VERDICTS) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
    const obj: Record<string, NotifiedVerdictHighWater> = {};
    for (const [k, v] of map.entries()) {
      obj[k] = v;
    }
    window.localStorage.setItem(
      NOTIFIED_VERDICTS_STORAGE_KEY,
      JSON.stringify(obj)
    );
  } catch {
    // ignore storage write failures
  }
}

export function diffAuthoredReviewAlerts(
  prevMap: Map<string, SeenVerdict>,
  list: ReviewRequestWithAssignments[],
  highWaterMap?: Map<string, NotifiedVerdictHighWater>
): ReviewCommentAlert[] {
  const alerts: ReviewCommentAlert[] = [];

  for (const item of list) {
    const req = item.request;
    for (const a of item.assignments) {
      if (!NOTIFIABLE_STATUSES.has(a.status)) continue;
      const status = a.status as NotifiableReviewStatus;
      const key = makeAssignmentKey(req.repo_url, req.pr_number, a.reviewer_id);
      const prev = prevMap.get(key);
      const isFreshTransition =
        !prev || prev.status !== status || a.updated_ms > prev.updatedMs;
      if (!isFreshTransition) continue;

      const high = highWaterMap?.get(key);
      if (!shouldAllowNotifiedHighWater(high, status, a.updated_ms)) {
        continue;
      }

      alerts.push({
        id: `${key}@${status}@${a.updated_ms}`,
        repoUrl: req.repo_url,
        prNumber: req.pr_number,
        prUrl: req.pr_url,
        prTitle: req.pr_title,
        headBranch: req.head_branch,
        reviewerId: a.reviewer_id,
        status,
        detail: a.detail ?? null,
        updatedMs: a.updated_ms,
      });
    }
  }
  return alerts;
}

function recordBaseline(
  target: Map<string, SeenVerdict>,
  list: ReviewRequestWithAssignments[]
): void {
  for (const item of list) {
    const req = item.request;
    for (const a of item.assignments) {
      const key = makeAssignmentKey(req.repo_url, req.pr_number, a.reviewer_id);
      const prev = target.get(key);
      if (!prev || a.updated_ms >= prev.updatedMs || prev.status !== a.status) {
        target.set(key, { status: a.status, updatedMs: a.updated_ms });
      }
    }
  }
  while (target.size > MAX_SEEN_VERDICTS) {
    const oldest = target.keys().next().value;
    if (oldest === undefined) break;
    target.delete(oldest);
  }
}

export function recordNotifiedHighWater(
  highWaterMap: Map<string, NotifiedVerdictHighWater>,
  list: ReviewRequestWithAssignments[]
): boolean {
  let changed = false;
  for (const item of list) {
    const req = item.request;
    for (const a of item.assignments) {
      if (!NOTIFIABLE_STATUSES.has(a.status)) continue;
      const status = a.status as NotifiableReviewStatus;
      const key = makeAssignmentKey(req.repo_url, req.pr_number, a.reviewer_id);
      const prev = highWaterMap.get(key);
      if (
        !prev ||
        a.updated_ms > prev.notifiedMs ||
        (a.updated_ms === prev.notifiedMs &&
          status !== prev.status &&
          isFormalVerdict(status))
      ) {
        // Refresh insertion order for bounded LRU eviction
        highWaterMap.delete(key);
        highWaterMap.set(key, {
          status,
          notifiedMs: Math.max(prev?.notifiedMs ?? 0, a.updated_ms),
        });
        changed = true;
      }
    }
  }
  while (highWaterMap.size > MAX_SEEN_VERDICTS) {
    const oldest = highWaterMap.keys().next().value;
    if (oldest === undefined) break;
    highWaterMap.delete(oldest);
    changed = true;
  }
  return changed;
}

export function formatReviewAlertNotification(
  alert: Pick<ReviewCommentAlert, "reviewerId" | "prNumber" | "status" | "detail">
): {
  label: string;
  headline: string;
  hudMessage: string;
} {
  const suffix = alert.detail ? ` — ${alert.detail}` : "";
  if (alert.status === "approved") {
    const headline = `@${alert.reviewerId}님이 PR #${alert.prNumber} 리뷰를 승인했습니다`;
    return {
      label: "리뷰 승인",
      headline,
      hudMessage: `${headline}.${suffix}`,
    };
  }
  if (alert.status === "changes_requested") {
    const headline = `@${alert.reviewerId}님이 PR #${alert.prNumber}에 수정을 요청했습니다`;
    return {
      label: "수정 요청",
      headline,
      hudMessage: `${headline}.${suffix}`,
    };
  }
  const headline = `@${alert.reviewerId}님이 PR #${alert.prNumber}에 리뷰 코멘트를 남겼습니다`;
  return {
    label: "리뷰 코멘트",
    headline,
    hudMessage: `${headline}.${suffix}`,
  };
}

async function sendBackgroundNotifications(
  alert: ReviewCommentAlert
): Promise<void> {
  if (!isTauriRuntime()) return;
  const settings = useAppStore.getState().settings;
  const wantHud = Boolean(settings.bg_overlay_enabled);
  const wantOsNoti = Boolean(settings.notify_on_blocked);
  if (!wantHud && !wantOsNoti) return;

  // User-confirmed policy: when jjdr is visible/foreground, only show the top-most popup;
  // when in background, also fire HUD overlay and/or OS notification if enabled.
  if (!document.hidden && document.hasFocus()) {
    return;
  }
  const visible = await isMainVisibleOnScreen().catch(() => false);
  if (visible) {
    return;
  }

  const formatted = formatReviewAlertNotification(alert);
  if (wantHud) {
    const app = useAppStore.getState();
    const activeIncomingCount = app.autoReviewJobs.filter(
      (j) => j.phase !== "acked" && j.phase !== "cleaning_up"
    ).length;
    const payload: BgOverlayPayload = {
      mode: "alert",
      card_key: `__review_comment__:${alert.prNumber}`,
      address: "",
      bucket: alert.status === "changes_requested" ? "needs_you" : "ready",
      badge: alert.status === "approved" ? "PR APPROVED" : "PR REVIEW",
      project_name: `PR #${alert.prNumber}`,
      project_color: alert.status === "approved" ? "#34d399" : "#38bdf8",
      branch: alert.prTitle || alert.headBranch || `PR #${alert.prNumber}`,
      agent_label: `@${alert.reviewerId}`,
      message: formatted.hudMessage,
      pending_count: Math.max(
        1,
        useUiStore.getState().reviewCommentAlerts.length
      ),
      is_approval: alert.status === "changes_requested",
      position: normalizeBgOverlayPosition(settings.bg_overlay_position),
      theme: settings.theme,
      stamp: `review-comment|${alert.id}`,
      is_preview: false,
      duration_secs: normalizeBgOverlayDurationSecs(
        settings.bg_overlay_duration_secs
      ),
      running_count: app.computed.globalCounts.running,
      needs_you_count: app.computed.globalCounts.needsYou,
      ready_count: app.computed.globalCounts.ready,
      outgoing_pr_count: app.authoredReviews.length,
      incoming_review_count: activeIncomingCount,
      review_attention: true,
      smart_chips: [],
      can_quick_reply: false,
      running_items: [],
      review_items: [],
      low_power_animations: settings.low_power_animations ?? false,
    };
    void showBgOverlay(payload, false).catch(() => {});
  }

  if (wantOsNoti) {
    try {
      let granted = await isPermissionGranted();
      if (!granted) {
        const perm = await requestPermission();
        granted = perm === "granted";
      }
      if (granted) {
        sendNotification({
          title: `PR #${alert.prNumber} · ${formatted.label} (@${alert.reviewerId})`,
          body: alert.prTitle || alert.headBranch,
        });
      }
    } catch {
      // ignore OS notification failures
    }
  }
}

/**
 * Returns true when a re-enabled Outgoing watcher (`receiving_only -> both/outgoing_only`)
 * has received its first post-resume snapshot (non-empty list or a newer `last_poll_ms`)
 * and can safely record a silent baseline without firing stale popups.
 */
export function shouldCompleteResumeRebaseline(
  authoredReviewsLength: number,
  lastPollMs: number,
  resumePollMs: number
): boolean {
  return authoredReviewsLength > 0 || (lastPollMs > 0 && lastPollMs > resumePollMs);
}

/**
 * Imperative zero-rerender monitor watching outgoing (`authoredReviews`) PR assignments
 * and alerting the author immediately whenever a reviewer posts a new review comment / verdict.
 * Zero-cost immediate skip when `track_outgoing_prs === false` (Receiving-Only mode).
 */
export function useReviewCommentNotifier() {
  const initializedRef = useRef(false);
  const rebaselineAfterResumeRef = useRef(false);
  const resumePollMsRef = useRef(0);
  const seenRef = useRef<Map<string, SeenVerdict>>(new Map());
  const highWaterRef = useRef<Map<string, NotifiedVerdictHighWater> | null>(
    null
  );

  useEffect(() => {
    if (!highWaterRef.current) {
      highWaterRef.current = readPersistedNotifiedVerdicts();
    }
    const highWaterMap = highWaterRef.current;

    const processReviews = (
      hydrated: boolean,
      authoredReviewsLoaded: boolean,
      authoredReviews: ReviewRequestWithAssignments[],
      trackOutgoing: boolean,
      lastPollMs: number
    ) => {
      // Wait until both persisted store and initial authoredReviews snapshot are loaded
      // so startup never treats pre-existing comments as brand new events.
      if (!hydrated || !authoredReviewsLoaded) return;

      if (!trackOutgoing) {
        rebaselineAfterResumeRef.current = true;
        initializedRef.current = false;
        return;
      }

      if (rebaselineAfterResumeRef.current) {
        if (
          !shouldCompleteResumeRebaseline(
            authoredReviews.length,
            lastPollMs,
            resumePollMsRef.current
          )
        ) {
          return;
        }
        recordBaseline(seenRef.current, authoredReviews);
        if (recordNotifiedHighWater(highWaterMap, authoredReviews)) {
          writePersistedNotifiedVerdicts(highWaterMap);
        }
        rebaselineAfterResumeRef.current = false;
        initializedRef.current = true;
        return;
      }

      if (!initializedRef.current) {
        recordBaseline(seenRef.current, authoredReviews);
        if (recordNotifiedHighWater(highWaterMap, authoredReviews)) {
          writePersistedNotifiedVerdicts(highWaterMap);
        }
        initializedRef.current = true;
        return;
      }

      const freshAlerts = diffAuthoredReviewAlerts(
        seenRef.current,
        authoredReviews,
        highWaterMap
      );
      recordBaseline(seenRef.current, authoredReviews);
      if (recordNotifiedHighWater(highWaterMap, authoredReviews)) {
        writePersistedNotifiedVerdicts(highWaterMap);
      }

      if (freshAlerts.length > 0) {
        const ui = useUiStore.getState();
        for (const alert of freshAlerts) {
          ui.undismissAuthoredReviewByPr(alert.repoUrl, alert.prNumber);
        }
        ui.enqueueReviewCommentAlerts(freshAlerts);
        void sendBackgroundNotifications(freshAlerts[freshAlerts.length - 1]);
      }
    };

    const init = useAppStore.getState();
    let prevHydrated = init.hydrated;
    let prevLoaded = init.authoredReviewsLoaded;
    let prevAuthored = init.authoredReviews;
    let prevTrackOutgoing = init.settings.team?.track_outgoing_prs !== false;
    let prevLastPollMs = init.teamSnapshot?.last_poll_ms ?? 0;
    if (!prevTrackOutgoing) {
      rebaselineAfterResumeRef.current = true;
    }
    processReviews(
      prevHydrated,
      prevLoaded,
      prevAuthored,
      prevTrackOutgoing,
      prevLastPollMs
    );

    return useAppStore.subscribe((state) => {
      const trackOutgoing = state.settings.team?.track_outgoing_prs !== false;
      const lastPollMs = state.teamSnapshot?.last_poll_ms ?? 0;

      // 0-cost early skip while Outgoing tracking remains disabled
      if (!trackOutgoing && !prevTrackOutgoing) {
        return;
      }

      const trackChanged = trackOutgoing !== prevTrackOutgoing;
      const pollChangedWhileRebaselining =
        rebaselineAfterResumeRef.current && lastPollMs !== prevLastPollMs;

      if (
        !trackChanged &&
        !pollChangedWhileRebaselining &&
        state.hydrated === prevHydrated &&
        state.authoredReviewsLoaded === prevLoaded &&
        state.authoredReviews === prevAuthored
      ) {
        return;
      }

      if (prevTrackOutgoing && !trackOutgoing) {
        useUiStore.getState().clearReviewCommentAlerts();
        seenRef.current.clear();
        initializedRef.current = false;
        rebaselineAfterResumeRef.current = true;
      } else if (!prevTrackOutgoing && trackOutgoing) {
        rebaselineAfterResumeRef.current = true;
        initializedRef.current = false;
        resumePollMsRef.current = lastPollMs;
      }

      prevHydrated = state.hydrated;
      prevLoaded = state.authoredReviewsLoaded;
      prevAuthored = state.authoredReviews;
      prevTrackOutgoing = trackOutgoing;
      prevLastPollMs = lastPollMs;
      processReviews(
        prevHydrated,
        prevLoaded,
        prevAuthored,
        prevTrackOutgoing,
        prevLastPollMs
      );
    });
  }, []);
}
