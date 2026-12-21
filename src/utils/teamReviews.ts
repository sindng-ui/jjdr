import type {
  AutoReviewJob,
  GithubReviewerCandidate,
  ReviewAssignmentStatus,
  ReviewAssignmentView,
  ReviewModelTier,
  ReviewRequestWithAssignments,
} from "../types/domain";

export const REVIEW_MODEL_TIER_ORDER: readonly ReviewModelTier[] = [
  "high",
  "medium",
  "low",
] as const;

export const REVIEW_MODEL_TIER_META: Record<
  ReviewModelTier,
  {
    label: string;
    shortLabel: string;
    enLabel: string;
    desc: string;
    bg: string;
    border: string;
    fg: string;
  }
> = {
  high: {
    label: "고급",
    shortLabel: "고급",
    enLabel: "High",
    desc: "핵심/고난도 PR 정밀 리뷰용 최상위 모델",
    bg: "var(--accent-soft)",
    border: "var(--accent-border)",
    fg: "var(--accent)",
  },
  medium: {
    label: "중급",
    shortLabel: "중급",
    enLabel: "Mid",
    desc: "일반 PR 기본 권장 균형 모델 (Default)",
    bg: "var(--run-soft)",
    border: "var(--run-border)",
    fg: "var(--run-fg)",
  },
  low: {
    label: "하급",
    shortLabel: "하급",
    enLabel: "Low",
    desc: "경량 리뷰 및 고급/중급 Quota 초과 시 자동 Fallback 모델",
    bg: "var(--warn-soft)",
    border: "var(--warn-border)",
    fg: "var(--warn-fg)",
  },
};

export function normalizeReviewModelTier(
  raw?: string | null
): ReviewModelTier {
  if (raw === "high" || raw === "medium" || raw === "low") return raw;
  return "medium";
}

export interface PrCreateSignal {
  prNumber: number;
  prUrl: string | null;
}

export interface AssignmentChipInfo {
  reviewerId: string;
  status: ReviewAssignmentStatus;
  requestedTier: ReviewModelTier | null;
  label: string;
  shortLabel: string;
  tone: "run" | "ready" | "warn" | "action" | "muted";
  tooltip: string;
  canReplace: boolean;
  canCancel: boolean;
  canRerequest: boolean;
}

export interface CompletionEvidenceBadge {
  label: string;
  tone: "ready" | "warn" | "action";
  tooltip: string;
}

/** Format verified completion evidence badge (`GH Posted` vs `Local MD` vs `GH 미등록`) for Incoming Review cards. */
export function formatCompletionEvidenceBadge(
  evidence?: string | null
): CompletionEvidenceBadge | null {
  switch (evidence) {
    case "gh_and_md":
      return {
        label: "GH Posted",
        tone: "ready",
        tooltip: "GitHub PR 리뷰/코멘트 등록 및 로컬 마크다운 리포트가 모두 확인되었습니다",
      };
    case "gh_only":
      return {
        label: "GH Posted",
        tone: "ready",
        tooltip: "GitHub PR에 리뷰/코멘트가 정상 등록되었습니다",
      };
    case "md_only":
      return {
        label: "Local MD",
        tone: "warn",
        tooltip: "로컬 마크다운 리포트는 생성되었으나 GitHub 리뷰 제출이 아직 확인되지 않았습니다",
      };
    case "gh_missing":
      return {
        label: "GH 미등록",
        tone: "action",
        tooltip:
          "GitHub PR 코멘트가 등록되지 않아 완료 처리되지 않았으며 Worktree가 보존되었습니다",
      };
    default:
      return null;
  }
}

const PR_URL_RE =
  /https?:\/\/[^\s<>"'`)\]]+\/(?:pull|pulls)\/(\d{1,7})(?:[/#?][^\s<>"'`)\]]*)?/i;

const PR_CREATE_CONTEXT_RE =
  /\bgh\s+pr\s+create\b|creating\s+pull\s+request|opened\s+(?:a\s+)?(?:new\s+)?pull\s+request|pull\s+request\s+(?:#\d+\s+)?created|created\s+pr\s+#?\d+|pull\s+request\s*생성|pr을\s*생성|pr\s*생성\s*(?:완료|내역)|pr\s*링크/i;

const PR_READONLY_CMD_RE =
  /\bgh\s+pr\s+(?:view|diff|checkout|review|comment|checks|list)\b/i;

export function normalizeGithubHandle(raw?: string | null): string {
  return (raw ?? "").trim().replace(/^@/, "").toLowerCase();
}

export function normalizeRepoKey(raw?: string | null): string {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) return "";
  return s
    .replace(/^https?:\/\//, "")
    .replace(/^ssh:\/\//, "")
    .replace(/^git@([^:]+):/, "$1/")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
}

/**
 * Detect whether terminal output/status indicates a newly created PR (Track B first-stage filter).
 * Avoids false positives on read-only `gh pr view` / `gh pr diff` commands.
 */
export function detectPrCreatedSignal(
  lines: string[],
  statusMsg?: string | null
): PrCreateSignal | null {
  const recent = lines.slice(-24);
  const combined = [statusMsg ?? "", ...recent].filter(Boolean).join("\n");
  if (!combined.trim()) return null;

  const urlMatch = combined.match(PR_URL_RE);
  if (!urlMatch) return null;

  const prNumber = Number.parseInt(urlMatch[1], 10);
  if (!Number.isInteger(prNumber) || prNumber <= 0) return null;
  const prUrl = urlMatch[0].replace(/[),.;:!?]+$/, "");

  if (PR_CREATE_CONTEXT_RE.test(combined)) {
    return { prNumber, prUrl };
  }
  if (PR_READONLY_CMD_RE.test(combined)) {
    return null;
  }

  const hasBarePrUrlLine = recent.some((line) => {
    const trimmed = line.trim().replace(/[),.;:!?]+$/, "");
    return /^https?:\/\/[^\s]+\/pull\/\d{1,7}$/i.test(trimmed);
  });
  if (hasBarePrUrlLine) {
    return { prNumber, prUrl };
  }

  return null;
}

const RECENT_REVIEWERS_STORAGE_KEY = "jjdr.recent_github_reviewers.v1";
const FAVORITE_REVIEWERS_STORAGE_KEY = "jjdr.favorite_github_reviewers.v1";

/** Read pinned favorite GitHub reviewer handles for a given normalized repo URL. */
export function readFavoriteReviewers(repoUrl: string): string[] {
  try {
    const key = normalizeRepoKey(repoUrl);
    if (!key) return [];
    const raw = window.localStorage.getItem(FAVORITE_REVIEWERS_STORAGE_KEY);
    if (!raw) return [];
    const map = JSON.parse(raw) as Record<string, string[]>;
    const list = map?.[key];
    return Array.isArray(list) ? list.map(normalizeGithubHandle).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/** Toggle a verified GitHub reviewer handle in per-repo favorites (up to 8 per repo). */
export function toggleFavoriteReviewer(repoUrl: string, handle: string): string[] {
  const norm = normalizeGithubHandle(handle);
  const key = normalizeRepoKey(repoUrl);
  if (!key || !norm) return readFavoriteReviewers(repoUrl);
  try {
    const raw = window.localStorage.getItem(FAVORITE_REVIEWERS_STORAGE_KEY);
    const map: Record<string, string[]> = raw
      ? (JSON.parse(raw) as Record<string, string[]>)
      : {};
    const prev = Array.isArray(map[key])
      ? map[key].map(normalizeGithubHandle).filter(Boolean)
      : [];
    let next: string[];
    if (prev.includes(norm)) {
      next = prev.filter((id) => id !== norm);
    } else {
      next = [...prev, norm].slice(0, 8);
    }
    map[key] = next;
    window.localStorage.setItem(FAVORITE_REVIEWERS_STORAGE_KEY, JSON.stringify(map));
    return next;
  } catch {
    return readFavoriteReviewers(repoUrl);
  }
}

/** Read recently selected GitHub reviewer handles for a given normalized repo URL. */
export function readRecentReviewers(repoUrl: string): string[] {
  try {
    const key = normalizeRepoKey(repoUrl);
    if (!key) return [];
    const raw = window.localStorage.getItem(RECENT_REVIEWERS_STORAGE_KEY);
    if (!raw) return [];
    const map = JSON.parse(raw) as Record<string, string[]>;
    const list = map?.[key];
    return Array.isArray(list) ? list.map(normalizeGithubHandle).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/** Persist recently selected reviewer handles (up to 8 per repo) so frequent teammates stay pinned at top. */
export function recordRecentReviewers(repoUrl: string, handles: string[]): void {
  try {
    const key = normalizeRepoKey(repoUrl);
    if (!key || handles.length === 0) return;
    const raw = window.localStorage.getItem(RECENT_REVIEWERS_STORAGE_KEY);
    const map: Record<string, string[]> = raw ? (JSON.parse(raw) as Record<string, string[]>) : {};
    const prev = Array.isArray(map[key]) ? map[key] : [];
    const next: string[] = [];
    for (const h of [...handles, ...prev]) {
      const norm = normalizeGithubHandle(h);
      if (!norm || next.includes(norm)) continue;
      next.push(norm);
      if (next.length >= 8) break;
    }
    map[key] = next;
    window.localStorage.setItem(RECENT_REVIEWERS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

/**
 * Merge and sort verified GitHub reviewer candidates:
 * 1) Pinned Favorites (★) for this repo
 * 2) Recently picked for this repo
 * 3) Repo collaborators / assignees
 * 4) Live GitHub search matches
 * Always excludes `myGithubId` and deduplicates by lowercase handle.
 */
export function mergeAndSortReviewerCandidates(
  repoCandidates: readonly GithubReviewerCandidate[],
  searchCandidates: readonly GithubReviewerCandidate[],
  recentHandles: readonly string[],
  myGithubId?: string | null,
  favoriteHandles: readonly string[] = []
): Array<GithubReviewerCandidate & { isRecent: boolean; isFavorite: boolean }> {
  const me = normalizeGithubHandle(myGithubId);
  const favOrder = new Map<string, number>();
  favoriteHandles.forEach((h, idx) => {
    const norm = normalizeGithubHandle(h);
    if (norm && norm !== me && !favOrder.has(norm)) favOrder.set(norm, idx);
  });
  const recentOrder = new Map<string, number>();
  recentHandles.forEach((h, idx) => {
    const norm = normalizeGithubHandle(h);
    if (norm && !recentOrder.has(norm)) recentOrder.set(norm, idx);
  });

  const byLogin = new Map<
    string,
    GithubReviewerCandidate & { isRecent: boolean; isFavorite: boolean }
  >();
  for (const item of [...repoCandidates, ...searchCandidates]) {
    const login = normalizeGithubHandle(item.login);
    if (!login || login === me) continue;
    if (byLogin.has(login)) continue;
    byLogin.set(login, {
      ...item,
      login,
      isRecent: recentOrder.has(login),
      isFavorite: favOrder.has(login),
    });
  }

  return Array.from(byLogin.values()).sort((a, b) => {
    const fa = favOrder.get(a.login);
    const fb = favOrder.get(b.login);
    if (fa !== undefined && fb !== undefined) return fa - fb;
    if (fa !== undefined) return -1;
    if (fb !== undefined) return 1;

    const ra = recentOrder.get(a.login);
    const rb = recentOrder.get(b.login);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;

    const sa = a.source === "search" ? 1 : 0;
    const sb = b.source === "search" ? 1 : 0;
    if (sa !== sb) return sa - sb;
    return a.login.localeCompare(b.login);
  });
}

/**
 * Find the most recent authored PR review entry matching a worktree card.
 */
export function findAuthoredReviewForCard(
  authoredReviews: ReviewRequestWithAssignments[],
  options: {
    prNumber?: number | null;
    branch?: string | null;
    prUrl?: string | null;
  }
): ReviewRequestWithAssignments | null {
  if (authoredReviews.length === 0) return null;

  const targetPr = options.prNumber ?? null;
  const targetBranch = (options.branch ?? "").trim();
  const targetUrl = (options.prUrl ?? "").trim().toLowerCase();

  let best: ReviewRequestWithAssignments | null = null;
  for (const item of authoredReviews) {
    let matched = false;
    if (targetPr !== null && item.request.pr_number === targetPr) {
      if (targetUrl) {
        matched =
          item.request.pr_url.toLowerCase() === targetUrl ||
          targetUrl.includes(`/pull/${targetPr}`);
      } else if (targetBranch) {
        matched =
          !item.request.head_branch || item.request.head_branch === targetBranch;
      } else {
        matched = true;
      }
    } else if (
      targetPr === null &&
      targetBranch &&
      item.request.head_branch === targetBranch
    ) {
      matched = true;
    }

    if (matched) {
      if (!best || item.request.created_ms > best.request.created_ms) {
        best = item;
      }
    }
  }
  return best;
}

/** Format a GitHub-authoritative reviewer slot chip for cards and Zen Reviews Outgoing column. */
export function formatAssignmentChip(a: ReviewAssignmentView): AssignmentChipInfo {
  const requestedTier =
    a.requested_tier === "high" ||
    a.requested_tier === "medium" ||
    a.requested_tier === "low"
      ? a.requested_tier
      : null;
  const tierSuffix = requestedTier
    ? ` · 모델 등급: ${REVIEW_MODEL_TIER_META[requestedTier].label}`
    : "";

  switch (a.status) {
    case "requested":
      return {
        reviewerId: a.reviewer_id,
        status: a.status,
        requestedTier,
        label: "Requested",
        shortLabel: "Requested",
        tone: "run",
        tooltip: `@${a.reviewer_id} is currently requested via jjdr on GitHub${
          a.detail ? ` (${a.detail})` : ""
        }${tierSuffix}`,
        canReplace: true,
        canCancel: true,
        canRerequest: true,
      };
    case "approved":
      return {
        reviewerId: a.reviewer_id,
        status: a.status,
        requestedTier,
        label: "Approved",
        shortLabel: "Approved",
        tone: "ready",
        tooltip: `@${a.reviewer_id} approved this PR${a.detail ? ` (${a.detail})` : ""}${tierSuffix}`,
        canReplace: false,
        canCancel: false,
        canRerequest: true,
      };
    case "changes_requested":
      return {
        reviewerId: a.reviewer_id,
        status: a.status,
        requestedTier,
        label: "Changes Req",
        shortLabel: "Changes",
        tone: "action",
        tooltip: `@${a.reviewer_id} requested changes${a.detail ? ` (${a.detail})` : ""}${tierSuffix}`,
        canReplace: false,
        canCancel: false,
        canRerequest: true,
      };
    case "commented":
      return {
        reviewerId: a.reviewer_id,
        status: a.status,
        requestedTier,
        label: "Commented",
        shortLabel: "Commented",
        tone: "ready",
        tooltip: `@${a.reviewer_id} posted review comments${a.detail ? ` (${a.detail})` : ""}${tierSuffix}`,
        canReplace: false,
        canCancel: false,
        canRerequest: true,
      };
    case "dismissed":
    default:
      return {
        reviewerId: a.reviewer_id,
        status: a.status,
        requestedTier,
        label: "Dismissed",
        shortLabel: "Dismissed",
        tone: "muted",
        tooltip: `@${a.reviewer_id}'s previous review was dismissed${tierSuffix}`,
        canReplace: true,
        canCancel: false,
        canRerequest: true,
      };
  }
}

/**
 * Resolves the final per-reviewer tier map sent to the backend.
 * Reviewers without an explicit per-row override inherit `defaultTier`.
 */
export function resolveReviewerTiersPayload(
  selectedIds: string[],
  tierOverrides: Record<string, ReviewModelTier>,
  defaultTier: ReviewModelTier
): Record<string, ReviewModelTier> {
  const payload: Record<string, ReviewModelTier> = {};
  for (const id of selectedIds) {
    payload[id] = tierOverrides[id] ?? defaultTier;
  }
  return payload;
}

/** Threshold (1 hour) after which an unanswered Outgoing `Requested` reviewer shows a gentle delay hint. */
export const REQUESTED_STALE_WARN_MS = 60 * 60 * 1000;

/**
 * Returns true when an Outgoing reviewer assignment has remained in `requested` state
 * for at least `REQUESTED_STALE_WARN_MS`, signalling possible reviewer PC lock/offline/transient error.
 */
export function isRequestedAssignmentStale(
  a: ReviewAssignmentView,
  nowMs: number,
  fallbackMs?: number
): boolean {
  if (a.status !== "requested") return false;
  const reqMs = resolveAssignmentRequestedMs(a, fallbackMs);
  if (reqMs <= 0) return false;
  return nowMs - reqMs >= REQUESTED_STALE_WARN_MS;
}

/**
 * Formats the remaining wait time until a backoff-deferred auto-review job retries automatically.
 */
export function formatRetryCountdown(
  nextRetryMs: number,
  nowMs: number
): string {
  const remainingMs = nextRetryMs - nowMs;
  if (remainingMs <= 15_000) return "곧 자동 재시도";
  const mins = Math.ceil(remainingMs / 60_000);
  if (mins <= 1) return "약 1분 후 자동 재시도";
  return `약 ${mins}분 후 자동 재시도`;
}

/** Resolve when a specific reviewer was last requested via jjdr (epoch ms). */
export function resolveAssignmentRequestedMs(
  a: ReviewAssignmentView,
  fallbackMs?: number
): number {
  if (a.requested_at_ms && a.requested_at_ms > 0) return a.requested_at_ms;
  if (a.updated_ms > 0) return a.updated_ms;
  return fallbackMs ?? 0;
}

/** Resolve the latest jjdr review request timestamp (epoch ms) for an authored PR. */
export function resolvePrLatestRequestedMs(
  item: ReviewRequestWithAssignments
): number {
  if (item.request.requested_at_ms && item.request.requested_at_ms > 0) {
    return item.request.requested_at_ms;
  }
  let maxAssignmentReq = 0;
  for (const a of item.assignments) {
    if (a.requested_at_ms && a.requested_at_ms > maxAssignmentReq) {
      maxAssignmentReq = a.requested_at_ms;
    }
  }
  if (maxAssignmentReq > 0) return maxAssignmentReq;
  return item.request.updated_ms ?? item.request.created_ms;
}

export interface OutgoingPrStatusSummary {
  shortLabel: string;
  tone: "action" | "run" | "ready" | "muted";
  pendingCount: number;
  totalCount: number;
  hasChangesRequested: boolean;
  hasActionableComment: boolean;
}

/**
 * Computes a single traffic-light status summary for an authored open PR
 * used consistently across Companion Rail and Living Pill.
 */
export function summarizeOutgoingPrStatus(
  assignments: readonly ReviewAssignmentView[]
): OutgoingPrStatusSummary {
  const totalCount = assignments.length;
  let pendingCount = 0;
  let changesCount = 0;
  let approvedCount = 0;
  let commentedCount = 0;

  for (const a of assignments) {
    if (a.status === "requested") pendingCount += 1;
    else if (a.status === "changes_requested") changesCount += 1;
    else if (a.status === "approved") approvedCount += 1;
    else if (a.status === "commented") commentedCount += 1;
  }

  const hasChangesRequested = changesCount > 0;
  const hasActionableComment = changesCount > 0 || commentedCount > 0;

  if (hasChangesRequested) {
    return {
      shortLabel: "수정요청",
      tone: "action",
      pendingCount,
      totalCount,
      hasChangesRequested,
      hasActionableComment,
    };
  }
  if (pendingCount > 0) {
    return {
      shortLabel: totalCount > 1 ? `대기 ${pendingCount}/${totalCount}` : "대기중",
      tone: "run",
      pendingCount,
      totalCount,
      hasChangesRequested,
      hasActionableComment,
    };
  }
  if (totalCount > 0 && approvedCount === totalCount) {
    return {
      shortLabel: "승인",
      tone: "ready",
      pendingCount,
      totalCount,
      hasChangesRequested,
      hasActionableComment,
    };
  }
  if (totalCount > 0 && (commentedCount > 0 || approvedCount > 0)) {
    return {
      shortLabel: "완료",
      tone: "ready",
      pendingCount,
      totalCount,
      hasChangesRequested,
      hasActionableComment,
    };
  }
  return {
    shortLabel: "미지정",
    tone: "muted",
    pendingCount,
    totalCount,
    hasChangesRequested,
    hasActionableComment,
  };
}

export interface ReviewRequestOutcomeToast {
  message: string;
  tone: "success" | "info" | "error";
  durationMs: number;
}

/**
 * Formats user-facing feedback for review request / re-request results, distinguishing
 * between newly sent requests, partial skips, and full duplicate same-SHA skips.
 */
export function formatReviewRequestOutcomeToast(
  prNumber: number,
  sentIds: string[],
  skippedIds: string[] = [],
  options?: {
    headShaShort?: string;
    isRerequest?: boolean;
    tierByReviewer?: Record<string, ReviewModelTier>;
    fallbackTier?: ReviewModelTier;
    failedIds?: string[];
    warning?: string | null;
    canForceHint?: boolean;
  }
): ReviewRequestOutcomeToast {
  const formatHandle = (id: string) => {
    const tier = options?.tierByReviewer?.[id] ?? options?.fallbackTier;
    if (tier && options?.tierByReviewer) {
      return `@${id}(${REVIEW_MODEL_TIER_META[tier].label})`;
    }
    return `@${id}`;
  };
  const sentText = sentIds.map(formatHandle).join(", ");
  const skippedText = skippedIds.map((id) => `@${id}`).join(", ");
  const failedIds = options?.failedIds ?? [];
  const failedText = failedIds.map((id) => `@${id}`).join(", ");
  const warningText = options?.warning?.trim() || "";
  const shaHint = options?.headShaShort ? ` (${options.headShaShort})` : "";
  const verb = options?.isRerequest ? "리뷰 재요청" : "리뷰 요청";

  if (sentIds.length === 0 && skippedIds.length > 0) {
    const tail = options?.canForceHint
      ? "새 커밋 push·등급 변경 또는 [강제 재요청]으로 재실행 가능"
      : "새 커밋 push 또는 모델 등급 변경 시 재요청 가능";
    return {
      message: `PR #${prNumber}${shaHint} · ${skippedText} 이미 현재 커밋 리뷰 완료 — ${tail}`,
      tone: "info",
      durationMs: 4600,
    };
  }
  const extras: string[] = [];
  if (skippedIds.length > 0) {
    extras.push(`${skippedText} 현재 커밋 이미 완료로 스킵`);
  }
  if (failedIds.length > 0 && !warningText) {
    extras.push(`${failedText} 지정 실패`);
  }
  const extraPart = extras.length > 0 ? ` (${extras.join(" · ")})` : "";
  if (warningText) {
    return {
      message: `PR #${prNumber} · ${sentText} ${verb} 처리됨${extraPart} — 주의: ${warningText}`,
      tone: "info",
      durationMs: 5200,
    };
  }
  if (skippedIds.length > 0 || failedIds.length > 0) {
    return {
      message: `PR #${prNumber} · ${sentText} ${verb} 완료${extraPart}`,
      tone: "success",
      durationMs: 3800,
    };
  }
  return {
    message: `PR #${prNumber} · ${sentText} ${verb} 완료`,
    tone: "success",
    durationMs: 2200,
  };
}

/**
 * Returns a stable sorted comma-joined key of lowercase reviewer handles that have already
 * completed a review on the exact current commit SHA (excluding `"Reviewed older commit"`
 * assignments whose verdict belonged to a prior commit before a new push).
 */
export function collectCompletedCurrentShaReviewers(
  authoredReviews: readonly ReviewRequestWithAssignments[],
  repoUrl: string,
  prNumber: number,
  headSha: string
): string {
  const candRepo = normalizeRepoKey(repoUrl);
  const candSha = headSha.trim().toLowerCase();
  const matched = authoredReviews.find(
    (r) =>
      r.request.pr_number === prNumber &&
      normalizeRepoKey(r.request.repo_url) === candRepo
  );
  if (!matched) return "";
  const reqSha = matched.request.head_sha.trim().toLowerCase();
  if (candSha && reqSha && candSha !== reqSha) return "";
  const ids: string[] = [];
  for (const a of matched.assignments) {
    if (a.detail === "Reviewed older commit") continue;
    if (
      a.status === "commented" ||
      a.status === "approved" ||
      a.status === "changes_requested"
    ) {
      ids.push(a.reviewer_id.toLowerCase());
    }
  }
  if (ids.length === 0) return "";
  ids.sort();
  return ids.join(",");
}

/**
 * Extract a full PR URL hint from manual PR input, normalizing protocol-less GHE/GitHub URLs
 * such as `github.corp.com/org/repo/pull/42` into `https://github.corp.com/org/repo/pull/42`.
 */
export function extractPrUrlHintFromInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\/[^/\s]+\/[^/\s]+\/pull(?:s)?\/\d+/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return null;
}

/** 10-minute grace window before verified `ready_for_ack` auto-reviews are automatically acked & cleaned up. */
export const READY_FOR_ACK_AUTO_ACK_DELAY_MS = 10 * 60 * 1000;

/**
 * Returns true when an auto-review job is eligible for 10-minute automatic ack & cleanup
 * (mirrors Rust `team::auto_ack::is_auto_ack_eligible`).
 */
export function isAutoAckCandidate(
  job: Pick<
    AutoReviewJob,
    "phase" | "review_verified" | "completion_evidence" | "cleanup_stage"
  >
): boolean {
  return (
    job.phase === "ready_for_ack" &&
    job.review_verified === true &&
    (job.completion_evidence === "gh_and_md" ||
      job.completion_evidence === "gh_only") &&
    !job.cleanup_stage
  );
}

/** Format remaining time until automatic ack & cleanup for a verified `ready_for_ack` card. */
export function formatAutoAckCountdown(
  readySinceMs: number,
  nowMs: number = Date.now()
): string {
  const remainingMs = readySinceMs + READY_FOR_ACK_AUTO_ACK_DELAY_MS - nowMs;
  if (remainingMs <= 0) {
    return "곧 자동 확인";
  }
  if (remainingMs < 60_000) {
    return "1분 이내 자동 확인";
  }
  const mins = Math.ceil(remainingMs / 60_000);
  return `약 ${mins}분 후 자동 확인`;
}
