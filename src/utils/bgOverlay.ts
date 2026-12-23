import type {
  AutoReviewJob,
  BgOverlayPayload,
  BgOverlayPosition,
  EnrichedSession,
  PillMiniReview,
  PillMiniSession,
  PromptPreset,
  ReviewRequestWithAssignments,
  ThemeId,
  WorktreeCardMeta,
} from "../types/domain";
import type { AutoReviewTimeoutAlert } from "./autoReviewTimeout";
import { isPermissionApprovalPending, normalizePath } from "../workers/dashboardLogic";
import { cardKeyForSession } from "./worktreeSessions";
import { extractLiveActivityDigest } from "./liveDigest";
import { extractSmartReplyChips } from "./smartReplyChips";
import { formatCompactElapsed, formatElapsed } from "./format";
import {
  resolvePrDisplayActivityMs,
  summarizeOutgoingPrStatus,
} from "./teamReviews";

export interface BgOverlayPositionPreset {
  id: BgOverlayPosition;
  label: string;
  desc: string;
}

export const BG_OVERLAY_POSITION_PRESETS: BgOverlayPositionPreset[] = [
  {
    id: "top_center",
    label: "중앙 상단 (기본)",
    desc: "시선이 가장 먼저 닿는 화면 위쪽 중앙",
  },
  {
    id: "bottom_center",
    label: "중앙 하단",
    desc: "작업 표시줄 위쪽 중앙에 깔끔하게 표시",
  },
  {
    id: "bottom_right",
    label: "우하단",
    desc: "기존 알림처럼 오른쪽 하단 구석에 표시",
  },
];

export const DEFAULT_BG_OVERLAY_DURATION_SECS = 10;
export const MIN_BG_OVERLAY_DURATION_SECS = 5;
export const MAX_BG_OVERLAY_DURATION_SECS = 3600;

export const BG_OVERLAY_DURATION_QUICK_PRESETS: Array<{ secs: number; label: string }> = [
  { secs: 5, label: "5초" },
  { secs: 10, label: "10초" },
  { secs: 30, label: "30초" },
  { secs: 60, label: "1분" },
  { secs: 300, label: "5분" },
  { secs: 3600, label: "1시간" },
];

export function normalizeBgOverlayDurationSecs(raw?: number | null): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_BG_OVERLAY_DURATION_SECS;
  }
  return Math.round(
    Math.min(MAX_BG_OVERLAY_DURATION_SECS, Math.max(MIN_BG_OVERLAY_DURATION_SECS, raw))
  );
}

export function normalizeBgOverlayPosition(pos?: string | null): BgOverlayPosition {
  if (pos === "bottom_center" || pos === "bottom_right") return pos;
  return "top_center";
}

export interface TopBgOverlaySelection {
  top: EnrichedSession | null;
  pendingCount: number;
}

/**
 * Selects the single highest-priority actionable card across ALL live sessions
 * (unfiltered by sidebar search/group so urgent alerts from other projects are never missed).
 * Priority: `needs_you` strictly above `ready`, then `priorityScore` descending,
 * deduplicated per worktree card.
 */
export function selectTopBgOverlayCandidate(
  allSessions: EnrichedSession[],
  autoApproveEnabled = false
): TopBgOverlaySelection {
  const actionable = allSessions.filter(
    (s) =>
      s.terminal.state === "live" &&
      s.terminal.status?.state !== "working" &&
      !s.isStuck &&
      !(autoApproveEnabled && isPermissionApprovalPending(s.terminal)) &&
      (s.bucket === "needs_you" || s.bucket === "ready")
  );
  if (actionable.length === 0) {
    return { top: null, pendingCount: 0 };
  }

  const sorted = [...actionable].sort((a, b) => {
    const bucketDiff = (a.bucket === "needs_you" ? 0 : 1) - (b.bucket === "needs_you" ? 0 : 1);
    if (bucketDiff !== 0) return bucketDiff;
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    return a.address.localeCompare(b.address);
  });

  const seenCards = new Set<string>();
  const uniqueCards: EnrichedSession[] = [];
  for (const s of sorted) {
    const key = cardKeyForSession(s);
    if (!seenCards.has(key)) {
      seenCards.add(key);
      uniqueCards.push(s);
    }
  }

  return {
    top: uniqueCards[0] ?? null,
    pendingCount: uniqueCards.length,
  };
}

function summarizeSessionMessage(session: EnrichedSession): string {
  const statusMsg = session.terminal.status?.msg?.trim();
  if (statusMsg) return statusMsg;

  const lines = session.previewLines
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length > 0) {
    return lines[lines.length - 1];
  }

  if (session.bucket === "needs_you") {
    if (session.isStuck) {
      return `${session.stuckMinutes}분 이상 응답 대기 중 — 터미널을 확인해 주세요.`;
    }
    if (session.terminal.status?.state === "error") {
      return "오류가 발생했습니다. 터미널에서 원인을 확인해 주세요.";
    }
    return "승인 또는 입력을 기다리고 있습니다.";
  }

  return "작업이 완료되었습니다. 결과를 확인하고 다음 지시를 내려주세요.";
}

function resolveBadgeLabel(session: EnrichedSession): {
  badge: string;
  isApproval: boolean;
} {
  const st = session.terminal.status?.state;
  const kind = session.terminal.status?.kind;

  if (session.bucket === "needs_you") {
    if (st === "blocked" && kind === "permission") {
      return { badge: "APPROVAL", isApproval: true };
    }
    if (st === "blocked") {
      return { badge: "NEEDS INPUT", isApproval: true };
    }
    if (st === "error") {
      return { badge: "ERROR", isApproval: false };
    }
    if (session.isStuck) {
      return { badge: `STUCK ${session.stuckMinutes}m`, isApproval: false };
    }
    return { badge: "ACTION", isApproval: true };
  }

  return { badge: "READY", isApproval: false };
}

export function buildBgOverlayPayload(
  session: EnrichedSession,
  pendingCount: number,
  position: BgOverlayPosition,
  theme: ThemeId,
  isPreview = false,
  worktreeMeta?: Record<string, WorktreeCardMeta>,
  durationSecs?: number
): BgOverlayPayload {
  const cardKey = cardKeyForSession(session);
  const message = summarizeSessionMessage(session).slice(0, 180);
  const { badge, isApproval } = resolveBadgeLabel(session);
  const displayName =
    worktreeMeta?.[normalizePath(session.worktreePath)]?.display_name?.trim() ||
    "";
  const branchText = session.branch || session.terminal.name || session.address;
  const titleLabel = displayName ? `${displayName} (${branchText})` : branchText;
  // Exclude volatile preview tail from stamp so 280ms spinner ticks never bypass the 1.5s
  // Living Pill throttle or resurrect already-dismissed alerts.
  const statusMsgKey = (session.terminal.status?.msg ?? "").trim().slice(0, 64);
  const stamp = `${cardKey}|${session.address}|${session.bucket}|${badge}|${session.terminal.turn}|${session.terminal.status_ms ?? 0}|${titleLabel}|${statusMsgKey}`;
  const clampedDuration = normalizeBgOverlayDurationSecs(durationSecs);

  return {
    card_key: cardKey,
    address: session.address,
    bucket: session.bucket,
    badge,
    project_name: session.projectName,
    project_color: session.projectColor,
    branch: titleLabel,
    agent_label: session.agentLabel || "AI",
    message,
    pending_count: Math.max(1, pendingCount),
    is_approval: isApproval,
    position,
    theme,
    stamp,
    is_preview: isPreview,
    duration_secs: clampedDuration,
  };
}

export function buildAutoReviewTimeoutBgOverlayPayload(
  alert: AutoReviewTimeoutAlert,
  pendingCount: number,
  position: BgOverlayPosition,
  theme: ThemeId,
  durationSecs?: number,
  nowMs = Date.now()
): BgOverlayPayload {
  const liveElapsedMs =
    alert.startedMs > 0 ? Math.max(alert.elapsedMs, nowMs - alert.startedMs) : alert.elapsedMs;
  const mins = Math.max(60, Math.floor(liveElapsedMs / 60_000));
  const clampedDuration = normalizeBgOverlayDurationSecs(durationSecs);

  return {
    card_key: `__auto_review_timeout__:${alert.prNumber}`,
    address: alert.terminalAddress ?? "",
    bucket: "needs_you",
    badge: "REVIEW 1H+",
    project_name: `PR #${alert.prNumber}`,
    project_color: "#f59e0b",
    branch: alert.prTitle || `PR #${alert.prNumber}`,
    agent_label: `@${alert.authorId}`,
    message: `자동 리뷰가 ${mins}분째 코멘트 등록을 완료하지 못했습니다. 터미널을 확인해 주세요.`,
    pending_count: Math.max(1, pendingCount),
    is_approval: true,
    position,
    theme,
    stamp: `auto-review-timeout|${alert.id}`,
    is_preview: false,
    duration_secs: clampedDuration,
  };
}

export function buildPreviewBgOverlayPayload(
  allSessions: EnrichedSession[],
  position: BgOverlayPosition,
  theme: ThemeId,
  worktreeMeta?: Record<string, WorktreeCardMeta>,
  durationSecs?: number
): BgOverlayPayload {
  const clampedDuration = normalizeBgOverlayDurationSecs(durationSecs);
  const { top, pendingCount } = selectTopBgOverlayCandidate(allSessions);
  if (top) {
    return buildBgOverlayPayload(
      top,
      pendingCount,
      position,
      theme,
      true,
      worktreeMeta,
      clampedDuration
    );
  }

  return {
    mode: "alert",
    card_key: "__preview__",
    address: "",
    bucket: "needs_you",
    badge: "APPROVAL",
    project_name: "jjdr",
    project_color: "#818cf8",
    branch: "feat/living-pill-hud",
    agent_label: "claude",
    message: "Living Pill 백그라운드 알림 미리보기입니다. 버튼으로 바로 승인하거나 클릭해 앱으로 이동합니다.",
    pending_count: 3,
    is_approval: true,
    position,
    theme,
    stamp: `preview|${position}|${Date.now()}`,
    is_preview: true,
    duration_secs: clampedDuration,
    running_count: 3,
    needs_you_count: 1,
    ready_count: 2,
    outgoing_pr_count: 1,
    incoming_review_count: 1,
    review_attention: true,
    smart_chips: [
      { id: "preview-approve", label: "✓ 승인", text: "y", tone: "action" },
      { id: "preview-pr", label: "PR 올려줘", text: "gh pr create", tone: "ready" },
    ],
    can_quick_reply: false,
    running_items: [],
    review_items: [],
  };
}

export interface LivingPillContext {
  allSessions: EnrichedSession[];
  runningSessions: EnrichedSession[];
  needsYouCount: number;
  readyCount: number;
  authoredReviews: ReviewRequestWithAssignments[];
  autoReviewJobs: AutoReviewJob[];
  timeoutAlerts: AutoReviewTimeoutAlert[];
  dismissedAlertStamp: string | null;
  worktreeMeta?: Record<string, WorktreeCardMeta>;
  presets?: PromptPreset[];
  position: BgOverlayPosition;
  theme: ThemeId;
  durationSecs?: number;
  lowPowerAnimations?: boolean;
  autoApproveEnabled?: boolean;
}

/**
 * Builds the unified Living Pill payload:
 * - `"alert"` when an undismissed actionable session or 1h timeout alert exists
 * - `"pill"` otherwise (persistent compact status capsule while in background)
 */
export function buildLivingPillPayload(ctx: LivingPillContext): BgOverlayPayload {
  const clampedDuration = normalizeBgOverlayDurationSecs(ctx.durationSecs);
  const activeIncoming = ctx.autoReviewJobs.filter(
    (j) => j.phase !== "acked" && j.phase !== "cleaning_up"
  );
  const reviewAttention =
    activeIncoming.some((j) => j.phase === "ready_for_ack") ||
    ctx.authoredReviews.some((r) =>
      r.assignments.some(
        (a) => a.status === "changes_requested" || a.status === "commented"
      )
    );

  const runningItems: PillMiniSession[] = ctx.runningSessions
    .slice(0, 5)
    .map((s) => {
      const norm = normalizePath(s.worktreePath);
      const customName = ctx.worktreeMeta?.[norm]?.display_name?.trim();
      return {
        card_key: cardKeyForSession(s),
        address: s.address,
        title: customName || s.branch || s.projectName,
        project_color: s.projectColor,
        digest:
          (s.liveDigest !== undefined
            ? s.liveDigest
            : extractLiveActivityDigest(s.previewLines, s.terminal.status?.msg)) ??
          "Working...",
        elapsed_label: formatElapsed(s.elapsedMs),
      };
    });

  const nowMs = Date.now();
  const reviewItems: PillMiniReview[] = [
    ...ctx.authoredReviews.slice(0, 2).map((r) => {
      const statusSummary = summarizeOutgoingPrStatus(r.assignments);
      const activityMs = resolvePrDisplayActivityMs(r);
      return {
        pr_number: r.request.pr_number,
        title: r.request.pr_title,
        direction: "outgoing" as const,
        status_label: statusSummary.shortLabel,
        elapsed_label: activityMs > 0 ? formatCompactElapsed(nowMs - activityMs) : "",
        url: r.request.pr_url,
        worktree_path: null,
        tone: statusSummary.tone,
      };
    }),
    ...activeIncoming.slice(0, 2).map((j) => {
      const reqMs =
        j.requested_at_ms && j.requested_at_ms > 0
          ? j.requested_at_ms
          : j.created_ms;
      return {
        pr_number: j.pr_number,
        title: j.pr_title,
        direction: "incoming" as const,
        status_label: j.phase,
        elapsed_label: reqMs > 0 ? formatCompactElapsed(nowMs - reqMs) : "",
        url: j.pr_url,
        worktree_path: j.worktree_path ?? null,
        tone: j.phase === "ready_for_ack" ? "ready" : "neutral",
      };
    }),
  ].slice(0, 4);

  const sharedCounts = {
    running_count: ctx.runningSessions.length,
    needs_you_count: ctx.needsYouCount,
    ready_count: ctx.readyCount,
    outgoing_pr_count: ctx.authoredReviews.length,
    incoming_review_count: activeIncoming.length,
    review_attention: reviewAttention,
    running_items: runningItems,
    review_items: reviewItems,
    low_power_animations: Boolean(ctx.lowPowerAnimations),
  };

  const topTimeout = ctx.timeoutAlerts[0] ?? null;
  const { top, pendingCount } = selectTopBgOverlayCandidate(
    ctx.allSessions,
    Boolean(ctx.autoApproveEnabled)
  );

  if (topTimeout) {
    const base = buildAutoReviewTimeoutBgOverlayPayload(
      topTimeout,
      ctx.timeoutAlerts.length + pendingCount,
      ctx.position,
      ctx.theme,
      clampedDuration
    );
    const showAlert = ctx.dismissedAlertStamp !== base.stamp;
    return {
      ...base,
      ...sharedCounts,
      mode: showAlert ? "alert" : "pill",
      smart_chips: [],
      can_quick_reply: false,
    };
  }

  if (top) {
    const base = buildBgOverlayPayload(
      top,
      pendingCount,
      ctx.position,
      ctx.theme,
      false,
      ctx.worktreeMeta,
      clampedDuration
    );
    const showAlert = ctx.dismissedAlertStamp !== base.stamp;
    const chips = extractSmartReplyChips(top, ctx.presets ?? []).map((c) => ({
      id: c.id,
      label: c.label,
      text: c.text ?? null,
      keys: c.keys ?? null,
      tone: c.tone,
    }));
    return {
      ...base,
      ...sharedCounts,
      mode: showAlert ? "alert" : "pill",
      smart_chips: chips,
      can_quick_reply: top.terminal.state === "live",
    };
  }

  return {
    mode: "pill",
    card_key: "",
    address: "",
    bucket: "running",
    badge: "PILL",
    project_name: "jjdr",
    project_color: "#38bdf8",
    branch: "",
    agent_label: "",
    message: "",
    pending_count: 0,
    is_approval: false,
    position: ctx.position,
    theme: ctx.theme,
    stamp: `pill|${sharedCounts.running_count}|${sharedCounts.outgoing_pr_count}|${sharedCounts.incoming_review_count}`,
    is_preview: false,
    duration_secs: clampedDuration,
    smart_chips: [],
    can_quick_reply: false,
    ...sharedCounts,
  };
}
