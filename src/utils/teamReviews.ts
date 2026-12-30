import type {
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
export const MAX_REVIEWER_PREF_REPOS = 100;

/**
 * Caps a per-repo reviewer handle map at `maxRepos` entries (LRU by insertion order,
 * refreshing `touchKey` to the tail and pruning empty lists).
 */
export function capRepoReviewerMap(
  map: Record<string, string[]>,
  touchKey?: string,
  maxRepos = MAX_REVIEWER_PREF_REPOS
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const entries = Object.entries(map).filter(
    ([k, list]) => Boolean(k) && Array.isArray(list) && list.length > 0
  );
  if (touchKey) {
    const idx = entries.findIndex(([k]) => k === touchKey);
    if (idx >= 0) {
      const [item] = entries.splice(idx, 1);
      entries.push(item);
    }
  }
  const start = Math.max(0, entries.length - Math.max(0, maxRepos));
  for (let i = start; i < entries.length; i += 1) {
    out[entries[i][0]] = entries[i][1];
  }
  return out;
}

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
    if (next.length > 0) {
      map[key] = next;
    } else {
      delete map[key];
    }
    const capped = capRepoReviewerMap(map, next.length > 0 ? key : undefined);
    window.localStorage.setItem(FAVORITE_REVIEWERS_STORAGE_KEY, JSON.stringify(capped));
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
    const capped = capRepoReviewerMap(map, key);
    window.localStorage.setItem(RECENT_REVIEWERS_STORAGE_KEY, JSON.stringify(capped));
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

export {
  formatAssignmentElapsedTooltip,
  formatAutoAckCountdown,
  formatRetryCountdown,
  isAutoAckCandidate,
  isRequestedAssignmentStale,
  READY_FOR_ACK_AUTO_ACK_DELAY_MS,
  REQUESTED_STALE_WARN_MS,
  resolveAssignmentDisplayMs,
  resolveAssignmentRequestedMs,
  resolvePrDisplayActivityMs,
  resolvePrLatestActivityMs,
  resolvePrLatestRequestedMs,
  summarizeOutgoingPrStatus,
  type OutgoingPrStatusSummary,
  type ReviewAssignmentTimingFields,
} from "./teamReviewStatus";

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
  if (!candRepo || authoredReviews.length === 0) return "";
  const candSha = headSha.trim().toLowerCase();
  let matched: ReviewRequestWithAssignments | null = null;
  for (const r of authoredReviews) {
    if (
      r.request.pr_number === prNumber &&
      normalizeRepoKey(r.request.repo_url) === candRepo
    ) {
      if (!matched || r.request.created_ms > matched.request.created_ms) {
        matched = r;
      }
    }
  }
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
      const norm = normalizeGithubHandle(a.reviewer_id);
      if (norm && !ids.includes(norm)) {
        ids.push(norm);
      }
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

export interface QuickSuggestReviewer {
  handle: string;
  source: "favorite" | "recent" | "history";
}

/**
 * Extracts the base repository URL (`https://host/owner/repo`) from a PR URL
 * (`https://host/owner/repo/pull/42`), returning `""` when not a PR URL.
 */
export function extractRepoUrlFromPrUrl(prUrl?: string | null): string {
  const trimmed = (prUrl ?? "").trim();
  if (!trimmed) return "";
  const match = trimmed.match(
    /^(https?:\/\/[^/?#]+\/[^/?#\s]+(?:\/[^/?#\s]+)+)\/(?:pull|pulls)\/\d+/i
  );
  return match ? match[1] : "";
}

/**
 * Returns a stable comma-joined key of up to `limit` unique reviewer handles previously
 * requested on the same repository (newest PR first, excluding `myGithubId`).
 * Designed for O(1) Zustand primitive equality (`Object.is`) without array churn.
 */
export function collectRepoHistoryReviewerHandlesKey(
  authoredReviews: readonly ReviewRequestWithAssignments[],
  repoUrl: string,
  myGithubId?: string | null,
  limit = 6
): string {
  const targetRepo = normalizeRepoKey(repoUrl);
  if (!targetRepo || authoredReviews.length === 0 || limit <= 0) return "";
  const me = normalizeGithubHandle(myGithubId);
  const matching = authoredReviews.filter(
    (item) => normalizeRepoKey(item.request.repo_url) === targetRepo
  );
  if (matching.length === 0) return "";
  matching.sort(
    (a, b) => (b.request.created_ms ?? 0) - (a.request.created_ms ?? 0)
  );

  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of matching) {
    for (const a of item.assignments) {
      const h = normalizeGithubHandle(a.reviewer_id);
      if (!h || h === me || seen.has(h)) continue;
      seen.add(h);
      out.push(h);
      if (out.length >= limit) return out.join(",");
    }
  }
  return out.join(",");
}

/**
 * Builds up to `maxCount` 1-click quick-suggest reviewers for a newly created PR:
 * 1) Pinned Favorites (★) for this repo
 * 2) Recently requested teammates for this repo
 * 3) Past authored PR history fallback for this repo
 * Strictly excludes `myGithubId`, `prAuthorId`, and `alreadyAssignedIds`.
 */
export function collectQuickSuggestReviewers(opts: {
  favoriteHandles: readonly string[];
  recentHandles: readonly string[];
  historyHandles?: readonly string[];
  myGithubId?: string | null;
  prAuthorId?: string | null;
  alreadyAssignedIds?: readonly string[];
  maxCount?: number;
}): QuickSuggestReviewer[] {
  const maxCount = opts.maxCount ?? 4;
  if (maxCount <= 0) return [];

  const excluded = new Set<string>();
  const me = normalizeGithubHandle(opts.myGithubId);
  const author = normalizeGithubHandle(opts.prAuthorId);
  if (me) excluded.add(me);
  if (author) excluded.add(author);
  for (const id of opts.alreadyAssignedIds ?? []) {
    const norm = normalizeGithubHandle(id);
    if (norm) excluded.add(norm);
  }

  const out: QuickSuggestReviewer[] = [];
  const pushFrom = (
    list: readonly string[] | undefined,
    source: QuickSuggestReviewer["source"]
  ) => {
    if (!list) return;
    for (const raw of list) {
      if (out.length >= maxCount) return;
      const handle = normalizeGithubHandle(raw);
      if (!handle || excluded.has(handle)) continue;
      excluded.add(handle);
      out.push({ handle, source });
    }
  };

  pushFrom(opts.favoriteHandles, "favorite");
  pushFrom(opts.recentHandles, "recent");
  pushFrom(opts.historyHandles, "history");
  return out;
}
