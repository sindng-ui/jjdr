import type {
  AutoMissionInfo,
  AutoReviewJob,
  MyAuthoredOpenPr,
  ProjectConfig,
  ReviewAssignmentStatus,
  ReviewRequestWithAssignments,
  WorktreeCardMeta,
} from "../types/domain";
import { normalizePrNumber, normalizePrUrl } from "./missionDetector";
import { isAutoReviewWorktreePath } from "./radarAutoReview";
import { normalizeRepoKey } from "./teamReviews";
import { resolveWorktreePrBadge } from "./worktreePrBadge";

export type WorktreeReviewStatusKind =
  | "changes_requested"
  | "waiting"
  | "dismissed"
  | "commented"
  | "approved";

export type WorktreeReviewTone = "action" | "run" | "warn" | "ready";

export interface WorktreeReviewTonePalette {
  bg: string;
  border: string;
  fg: string;
}

/** Shared CSS-variable palette for outgoing PR review tones across Radar, Terminal, and Popover. */
export function getWorktreeReviewTonePalette(
  tone: WorktreeReviewTone
): WorktreeReviewTonePalette {
  if (tone === "action") {
    return {
      bg: "var(--action-soft)",
      border: "var(--action-border)",
      fg: "var(--action-fg)",
    };
  }
  if (tone === "run") {
    return {
      bg: "var(--run-soft)",
      border: "var(--run-border)",
      fg: "var(--run-fg)",
    };
  }
  if (tone === "warn") {
    return {
      bg: "var(--warn-soft)",
      border: "var(--warn-border)",
      fg: "var(--warn-fg)",
    };
  }
  return {
    bg: "var(--ready-soft)",
    border: "var(--ready-border)",
    fg: "var(--ready-fg)",
  };
}

export interface WorktreeOutgoingReviewSummary {
  kind: WorktreeReviewStatusKind;
  shortLabel: string;
  compactChipLabel: string;
  tone: WorktreeReviewTone;
  tooltip: string;
  pendingCount: number;
  totalCount: number;
  prNumber: number;
  prUrl: string | null;
}

export interface SelectWorktreeAuthoredReviewState {
  settings: { team?: { enabled?: boolean; track_outgoing_prs?: boolean } | null };
  authoredReviewsByPr: Record<number, ReviewRequestWithAssignments[]>;
  authoredReviewsByBranch: Record<string, ReviewRequestWithAssignments[]>;
}

export interface SelectWorktreeAuthoredReviewOptions {
  isMain: boolean;
  isAutoReview?: boolean;
  project?: Pick<ProjectConfig, "name" | "repo_path"> | null;
  branch?: string | null;
  prNumber?: number | null;
  prUrl?: string | null;
  expectedRepoUrl?: string | null;
}

function extractRepoKey(raw?: string | null): string {
  const norm = normalizeRepoKey(raw);
  if (!norm) return "";
  return norm.replace(/\/pull\/\d+.*$/, "").replace(/\/+$/, "");
}

function reviewMatchesProjectOrUrl(
  item: ReviewRequestWithAssignments,
  project?: Pick<ProjectConfig, "name" | "repo_path"> | null,
  expectedRepoUrl?: string | null,
  prUrl?: string | null
): boolean {
  const candRepo = extractRepoKey(item.request.repo_url);
  const expRepo = extractRepoKey(expectedRepoUrl) || extractRepoKey(prUrl);
  if (expRepo && candRepo) {
    return candRepo === expRepo;
  }
  if (!project) return true;
  const leaf = candRepo.split("/").pop() ?? "";
  if (!leaf) return true;
  const lowerPath = project.repo_path.toLowerCase();
  return (
    project.name.toLowerCase() === leaf ||
    lowerPath.endsWith(`/${leaf}`) ||
    lowerPath.endsWith(`\\${leaf}`)
  );
}

function pickBestCandidate(
  candidates: readonly ReviewRequestWithAssignments[] | undefined,
  opts: SelectWorktreeAuthoredReviewOptions
): ReviewRequestWithAssignments | null {
  if (!candidates || candidates.length === 0) return null;
  const repoMatched = candidates.filter((item) =>
    reviewMatchesProjectOrUrl(item, opts.project, opts.expectedRepoUrl, opts.prUrl)
  );
  if (repoMatched.length === 0) return null;
  const normBranch = (opts.branch ?? "").trim().toLowerCase();
  const branchExact = normBranch
    ? repoMatched.filter(
        (item) => item.request.head_branch.trim().toLowerCase() === normBranch
      )
    : [];
  const pool = branchExact.length > 0 ? branchExact : repoMatched;
  if (pool.length === 1) return pool[0];
  let best = pool[0];
  for (let i = 1; i < pool.length; i++) {
    const cur = pool[i];
    const curTs = cur.request.updated_ms ?? cur.request.created_ms ?? 0;
    const bestTs = best.request.updated_ms ?? best.request.created_ms ?? 0;
    if (curTs > bestTs) best = cur;
  }
  return best;
}

/**
 * O(1) narrow Zustand selector helper returning the single outgoing
 * `ReviewRequestWithAssignments` associated with a worktree card or terminal header.
 * Returns `null` at 0-cost when team mode is disabled, or for ROOT / auto-review worktrees.
 */
export function selectWorktreeAuthoredReview(
  state: SelectWorktreeAuthoredReviewState,
  opts: SelectWorktreeAuthoredReviewOptions
): ReviewRequestWithAssignments | null {
  if (
    !state.settings.team?.enabled ||
    state.settings.team?.track_outgoing_prs === false ||
    opts.isMain ||
    opts.isAutoReview
  ) {
    return null;
  }

  const prNum = normalizePrNumber(opts.prNumber);
  if (prNum !== null) {
    const byPr = pickBestCandidate(state.authoredReviewsByPr[prNum], opts);
    if (byPr) return byPr;
  }

  const branch = (opts.branch ?? "").trim();
  if (branch) {
    const byBranch = pickBestCandidate(state.authoredReviewsByBranch[branch], opts);
    if (byBranch) return byBranch;
  }

  return null;
}

export interface SelectCanonicalWorktreeAuthoredReviewOptions
  extends SelectWorktreeAuthoredReviewOptions {
  prBadgeHidden?: boolean | null;
  hasManualPr?: boolean;
  exactPrNumber?: number | null;
}

/**
 * O(1) narrow Zustand selector helper wrapping `selectWorktreeAuthoredReview` with Radar's
 * canonical hide-badge and exact-PR guards so stale reviews on the same branch never override
 * a resolved manual or open PR number.
 */
export function selectCanonicalWorktreeAuthoredReview(
  state: SelectWorktreeAuthoredReviewState,
  opts: SelectCanonicalWorktreeAuthoredReviewOptions
): ReviewRequestWithAssignments | null {
  if (
    !state.settings.team?.enabled ||
    state.settings.team?.track_outgoing_prs === false ||
    opts.isMain ||
    opts.isAutoReview
  ) {
    return null;
  }
  if (opts.prBadgeHidden && !opts.hasManualPr) {
    return null;
  }
  const exactPr = normalizePrNumber(opts.exactPrNumber);
  const res = selectWorktreeAuthoredReview(state, opts);
  if (exactPr !== null && res && res.request.pr_number !== exactPr) {
    return null;
  }
  return res;
}

export interface ResolveCanonicalWorktreePrInput {
  isMain: boolean;
  worktreePath: string;
  projectId: string | null | undefined;
  project?: Pick<ProjectConfig, "name" | "repo_path"> | null;
  branch: string | null | undefined;
  cardMeta?: WorktreeCardMeta;
  autoReviewJob?: AutoReviewJob | null;
  matchedOpenPr?: MyAuthoredOpenPr;
  authoredState?: SelectWorktreeAuthoredReviewState | null;
}

export interface CanonicalWorktreePr {
  prNumber: number | null;
  prUrl: string | null;
  prTitle: string | null;
  source: "auto_review" | "manual" | "open_pr" | "authored_review" | null;
  authoredReview: ReviewRequestWithAssignments | null;
  isAutoReview: boolean;
}

/**
 * Single source of truth for resolving a worktree's PR number, URL, and outgoing review
 * identically to Radar (`RadarWorktreeRow` + `worktreePrBadge.ts` + `selectWorktreeAuthoredReview`).
 * Never falls back to noisy prompt or terminal-output regex (`missionDetector`).
 */
export function resolveCanonicalWorktreePr(
  input: ResolveCanonicalWorktreePrInput
): CanonicalWorktreePr {
  const {
    isMain,
    worktreePath,
    project,
    branch,
    cardMeta,
    autoReviewJob,
    matchedOpenPr,
    authoredState,
  } = input;

  if (autoReviewJob && autoReviewJob.pr_number > 0) {
    return {
      prNumber: autoReviewJob.pr_number,
      prUrl: normalizePrUrl(autoReviewJob.pr_url),
      prTitle: autoReviewJob.pr_title?.trim() || null,
      source: "auto_review",
      authoredReview: null,
      isAutoReview: true,
    };
  }

  const isAutoPath = isAutoReviewWorktreePath(worktreePath);
  if (isMain || isAutoPath) {
    return {
      prNumber: null,
      prUrl: null,
      prTitle: null,
      source: null,
      authoredReview: null,
      isAutoReview: isAutoPath,
    };
  }

  const manualPr = normalizePrNumber(cardMeta?.pr_number);
  const hideAutoPr = Boolean(cardMeta?.pr_badge_hidden && manualPr === null);
  if (hideAutoPr) {
    return {
      prNumber: null,
      prUrl: null,
      prTitle: null,
      source: null,
      authoredReview: null,
      isAutoReview: false,
    };
  }

  const resolvedBadge = resolveWorktreePrBadge({
    isMain: false,
    worktreePath,
    titleText: "",
    cardMeta,
    matchedOpenPr,
  });

  let authoredReview: ReviewRequestWithAssignments | null = null;
  if (authoredState) {
    if (resolvedBadge !== null) {
      authoredReview = selectCanonicalWorktreeAuthoredReview(authoredState, {
        isMain: false,
        isAutoReview: false,
        project,
        branch,
        prNumber: resolvedBadge.prNumber,
        prUrl: resolvedBadge.prUrl,
        expectedRepoUrl: matchedOpenPr?.repo_url ?? null,
        prBadgeHidden: cardMeta?.pr_badge_hidden,
        hasManualPr: manualPr !== null,
        exactPrNumber: resolvedBadge.prNumber,
      });
    } else if (branch?.trim()) {
      authoredReview = selectCanonicalWorktreeAuthoredReview(authoredState, {
        isMain: false,
        isAutoReview: false,
        project,
        branch,
        prNumber: null,
        prUrl: null,
        expectedRepoUrl: null,
        prBadgeHidden: cardMeta?.pr_badge_hidden,
        hasManualPr: false,
        exactPrNumber: null,
      });
    }
  }

  if (resolvedBadge !== null) {
    return {
      prNumber: resolvedBadge.prNumber,
      prUrl:
        resolvedBadge.prUrl ?? normalizePrUrl(authoredReview?.request.pr_url),
      prTitle:
        resolvedBadge.prTitle ??
        (authoredReview?.request.pr_title?.trim() || null),
      source: resolvedBadge.source === "manual" ? "manual" : "open_pr",
      authoredReview,
      isAutoReview: false,
    };
  }

  if (authoredReview !== null) {
    const prNum = normalizePrNumber(authoredReview.request.pr_number);
    return {
      prNumber: prNum,
      prUrl: normalizePrUrl(authoredReview.request.pr_url),
      prTitle: authoredReview.request.pr_title?.trim() || null,
      source: prNum !== null ? "authored_review" : null,
      authoredReview,
      isAutoReview: false,
    };
  }

  return {
    prNumber: null,
    prUrl: null,
    prTitle: null,
    source: null,
    authoredReview: null,
    isAutoReview: false,
  };
}

function assignmentStatusKo(status: ReviewAssignmentStatus): string {
  switch (status) {
    case "changes_requested":
      return "수정요청";
    case "requested":
      return "대기중";
    case "commented":
      return "코멘트";
    case "approved":
      return "승인";
    case "dismissed":
    default:
      return "해제";
  }
}

/**
 * Resolves a compact 1-token review status summary & rich Korean reviewer tooltip
 * for Radar worktree rows, PR badge popover, and Terminal Drawer headers.
 */
export function resolveWorktreeOutgoingReviewStatus(
  review: ReviewRequestWithAssignments | null | undefined
): WorktreeOutgoingReviewSummary | null {
  if (!review || review.assignments.length === 0) return null;

  const assignments = review.assignments;
  const totalCount = assignments.length;
  let pendingCount = 0;
  let changesCount = 0;
  let dismissedCount = 0;
  let commentedCount = 0;
  let approvedCount = 0;

  for (const a of assignments) {
    if (a.status === "requested") pendingCount += 1;
    else if (a.status === "changes_requested") changesCount += 1;
    else if (a.status === "dismissed") dismissedCount += 1;
    else if (a.status === "commented") commentedCount += 1;
    else if (a.status === "approved") approvedCount += 1;
  }

  const detailLine = assignments
    .map((a) => `@${a.reviewer_id} ${assignmentStatusKo(a.status)}`)
    .join(" · ");
  const prNumber = review.request.pr_number;
  const prUrl = normalizePrUrl(review.request.pr_url);

  if (pendingCount > 0) {
    const ratio = `${pendingCount}/${totalCount}`;
    return {
      kind: "waiting",
      shortLabel: totalCount > 1 ? `대기 ${ratio}` : "리뷰중",
      compactChipLabel: totalCount > 1 ? ratio : "리뷰중",
      tone: "run",
      tooltip: `리뷰 받는 중 (${detailLine})`,
      pendingCount,
      totalCount,
      prNumber,
      prUrl,
    };
  }

  if (changesCount > 0) {
    return {
      kind: "changes_requested",
      shortLabel: "수정",
      compactChipLabel: "수정",
      tone: "action",
      tooltip: `리뷰 수정요청 (${detailLine})`,
      pendingCount,
      totalCount,
      prNumber,
      prUrl,
    };
  }

  if (dismissedCount > 0) {
    return {
      kind: "dismissed",
      shortLabel: "해제",
      compactChipLabel: "해제",
      tone: "warn",
      tooltip: `리뷰 해제됨 — 재요청 필요 (${detailLine})`,
      pendingCount,
      totalCount,
      prNumber,
      prUrl,
    };
  }

  if (commentedCount > 0) {
    return {
      kind: "commented",
      shortLabel: "코멘트",
      compactChipLabel: "코멘트",
      tone: "ready",
      tooltip: `리뷰 코멘트 도착 (${detailLine})`,
      pendingCount,
      totalCount,
      prNumber,
      prUrl,
    };
  }

  if (approvedCount === totalCount) {
    return {
      kind: "approved",
      shortLabel: "승인",
      compactChipLabel: "✓",
      tone: "ready",
      tooltip: `모든 리뷰어 승인 완료 (${detailLine})`,
      pendingCount,
      totalCount,
      prNumber,
      prUrl,
    };
  }

  return null;
}

export interface TerminalHeaderPrBadge {
  prNumber: number;
  prUrl: string | null;
  prTitle: string | null;
  isAutoReview: boolean;
  canEdit: boolean;
  reviewStatus: WorktreeOutgoingReviewSummary | null;
  tooltip: string;
}

export interface ResolveTerminalHeaderPrBadgeInput {
  isMain: boolean;
  projectId: string | null | undefined;
  worktreePath: string | null | undefined;
  cardMeta?: WorktreeCardMeta;
  matchedOpenPr?: MyAuthoredOpenPr;
  autoReviewJob?: AutoReviewJob | null;
  autoMission?: AutoMissionInfo;
  authoredReview?: ReviewRequestWithAssignments | null;
}

/**
 * Resolves the prominent `#PR` pill displayed in `TerminalDrawerHeader`.
 * Always surfaces the tagged PR number (even when worktree title starts with `#N`).
 */
export function resolveTerminalHeaderPrBadge(
  input: ResolveTerminalHeaderPrBadgeInput
): TerminalHeaderPrBadge | null {
  const {
    isMain,
    projectId,
    worktreePath,
    cardMeta,
    matchedOpenPr,
    autoReviewJob,
    autoMission,
    authoredReview,
  } = input;

  if (autoReviewJob && autoReviewJob.pr_number > 0) {
    const prTitle = autoReviewJob.pr_title?.trim() || null;
    const prUrl = normalizePrUrl(autoReviewJob.pr_url);
    return {
      prNumber: autoReviewJob.pr_number,
      prUrl,
      prTitle,
      isAutoReview: true,
      canEdit: false,
      reviewStatus: null,
      tooltip: `자동 리뷰 PR #${autoReviewJob.pr_number}${
        prTitle ? ` · ${prTitle}` : ""
      } (클릭하여 GitHub 열기)`,
    };
  }

  if (isMain || isAutoReviewWorktreePath(worktreePath)) {
    return null;
  }

  const canEdit = Boolean(projectId && worktreePath);
  const reviewStatus = resolveWorktreeOutgoingReviewStatus(authoredReview);

  const manualPr = normalizePrNumber(cardMeta?.pr_number);
  if (manualPr !== null) {
    const matched =
      matchedOpenPr && matchedOpenPr.pr_number === manualPr
        ? matchedOpenPr
        : undefined;
    const prTitle =
      matched?.pr_title?.trim() ||
      (authoredReview?.request.pr_number === manualPr
        ? authoredReview.request.pr_title?.trim() || null
        : null);
    const prUrl =
      normalizePrUrl(cardMeta?.pr_url) ??
      normalizePrUrl(matched?.pr_url) ??
      (authoredReview?.request.pr_number === manualPr
        ? normalizePrUrl(authoredReview.request.pr_url)
        : null);
    return {
      prNumber: manualPr,
      prUrl,
      prTitle,
      isAutoReview: false,
      canEdit,
      reviewStatus,
      tooltip: [
        `PR #${manualPr}${prTitle ? ` · ${prTitle}` : ""}`,
        reviewStatus?.tooltip,
        canEdit ? "클릭하여 PR 변경 · GitHub 열기" : null,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  if (cardMeta?.pr_badge_hidden) {
    return null;
  }

  const autoPr =
    normalizePrNumber(matchedOpenPr?.pr_number) ??
    normalizePrNumber(authoredReview?.request.pr_number) ??
    normalizePrNumber(autoMission?.prNumber);
  if (autoPr === null) {
    return null;
  }

  const prTitle =
    matchedOpenPr?.pr_title?.trim() ||
    authoredReview?.request.pr_title?.trim() ||
    null;
  const prUrl =
    normalizePrUrl(matchedOpenPr?.pr_url) ??
    normalizePrUrl(authoredReview?.request.pr_url) ??
    normalizePrUrl(autoMission?.prUrl);

  return {
    prNumber: autoPr,
    prUrl,
    prTitle,
    isAutoReview: false,
    canEdit,
    reviewStatus,
    tooltip: [
      `PR #${autoPr}${prTitle ? ` · ${prTitle}` : ""}`,
      reviewStatus?.tooltip,
      canEdit ? "클릭하여 PR 변경 · GitHub 열기" : null,
    ]
      .filter(Boolean)
      .join("\n"),
  };
}
