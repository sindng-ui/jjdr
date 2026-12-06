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

const NOTIFIABLE_STATUSES = new Set<ReviewAssignmentStatus>([
  "commented",
  "approved",
  "changes_requested",
]);

interface SeenVerdict {
  status: ReviewAssignmentStatus;
  updatedMs: number;
}

function makeAssignmentKey(
  repoUrl: string,
  prNumber: number,
  reviewerId: string
): string {
  return `${repoUrl.toLowerCase()}#${prNumber}:${reviewerId.toLowerCase()}`;
}

export function diffAuthoredReviewAlerts(
  prevMap: Map<string, SeenVerdict>,
  list: ReviewRequestWithAssignments[]
): ReviewCommentAlert[] {
  const alerts: ReviewCommentAlert[] = [];

  for (const item of list) {
    const req = item.request;
    for (const a of item.assignments) {
      const key = makeAssignmentKey(req.repo_url, req.pr_number, a.reviewer_id);
      const prev = prevMap.get(key);
      const isNotifiable = NOTIFIABLE_STATUSES.has(a.status);
      if (isNotifiable) {
        const isFreshTransition =
          !prev ||
          prev.status !== a.status ||
          a.updated_ms > prev.updatedMs;
        if (isFreshTransition) {
          alerts.push({
            id: `${key}@${a.status}@${a.updated_ms}`,
            repoUrl: req.repo_url,
            prNumber: req.pr_number,
            prUrl: req.pr_url,
            prTitle: req.pr_title,
            headBranch: req.head_branch,
            reviewerId: a.reviewer_id,
            status: a.status as "commented" | "approved" | "changes_requested",
            detail: a.detail ?? null,
            updatedMs: a.updated_ms,
          });
        }
      }
    }
  }
  return alerts;
}

const MAX_SEEN_VERDICTS = 400;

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

function statusKoreanLabel(status: ReviewCommentAlert["status"]): string {
  if (status === "approved") return "리뷰 승인";
  if (status === "changes_requested") return "수정 요청";
  return "리뷰 코멘트 등록";
}

async function sendBackgroundNotifications(alert: ReviewCommentAlert): Promise<void> {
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

  const label = statusKoreanLabel(alert.status);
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
      badge: "PR REVIEW",
      project_name: `PR #${alert.prNumber}`,
      project_color: "#38bdf8",
      branch: alert.prTitle || alert.headBranch || `PR #${alert.prNumber}`,
      agent_label: `@${alert.reviewerId}`,
      message: `@${alert.reviewerId}님이 ${label}을(를) 등록했습니다.${
        alert.detail ? ` — ${alert.detail}` : ""
      }`,
      pending_count: Math.max(1, useUiStore.getState().reviewCommentAlerts.length),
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
          title: `PR #${alert.prNumber} · ${label} (@${alert.reviewerId})`,
          body: alert.prTitle || alert.headBranch,
        });
      }
    } catch {
      // ignore OS notification failures
    }
  }
}

/**
 * Imperative zero-rerender monitor watching outgoing (`authoredReviews`) PR assignments
 * and alerting the author immediately whenever a reviewer posts a new review comment / verdict.
 */
export function useReviewCommentNotifier() {
  const initializedRef = useRef(false);
  const seenRef = useRef<Map<string, SeenVerdict>>(new Map());

  useEffect(() => {
    const processReviews = (
      hydrated: boolean,
      authoredReviews: ReviewRequestWithAssignments[]
    ) => {
      if (!hydrated) return;

      if (!initializedRef.current) {
        // Seed baseline on first hydrated snapshot so app startup never spams old comments
        recordBaseline(seenRef.current, authoredReviews);
        initializedRef.current = true;
        return;
      }

      const freshAlerts = diffAuthoredReviewAlerts(seenRef.current, authoredReviews);
      recordBaseline(seenRef.current, authoredReviews);

      if (freshAlerts.length > 0) {
        useUiStore.getState().enqueueReviewCommentAlerts(freshAlerts);
        void sendBackgroundNotifications(freshAlerts[freshAlerts.length - 1]);
      }
    };

    const init = useAppStore.getState();
    let prevHydrated = init.hydrated;
    let prevAuthored = init.authoredReviews;
    processReviews(prevHydrated, prevAuthored);

    return useAppStore.subscribe((state) => {
      if (
        state.hydrated === prevHydrated &&
        state.authoredReviews === prevAuthored
      ) {
        return;
      }
      prevHydrated = state.hydrated;
      prevAuthored = state.authoredReviews;
      processReviews(prevHydrated, prevAuthored);
    });
  }, []);
}
