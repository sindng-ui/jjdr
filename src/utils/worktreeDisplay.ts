import type { AutoReviewJob, WorktreeInfo } from "../types/domain";
import { extractAutoReviewPrNumberFromPath } from "./radarAutoReview";

const NULL_OID_RE = /^0+$/;
const HEX_SHA_RE = /^[0-9a-f]{7,}$/i;
const AUTO_REVIEW_SESSION_BRANCH_RE = /^pr-\d+$/i;

/**
 * Returns the first 7 lowercase hex characters of a valid non-null Git commit SHA,
 * or `""` when empty / null OID (`0000...`).
 */
export function shortCommitSha(head?: string | null): string {
  const trimmed = head?.trim() ?? "";
  if (!trimmed || NULL_OID_RE.test(trimmed) || !HEX_SHA_RE.test(trimmed)) {
    return "";
  }
  return trimmed.slice(0, 7).toLowerCase();
}

/**
 * Extracts a human-friendly slug from a worktree path:
 * - `K:/repo/jjdr-wt-feat-login` -> `feat-login`
 * - `K:/repo/my-branch` -> `my-branch`
 */
export function extractWorktreeFolderSlug(worktreePath: string): string {
  const cleaned = worktreePath.replace(/[\\/]+$/, "");
  const idx = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  const base = idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
  const wtIdx = base.indexOf("-wt-");
  if (wtIdx >= 0 && wtIdx + 4 < base.length) {
    return base.slice(wtIdx + 4);
  }
  return base;
}

function isUsableSessionBranchHint(hint?: string | null): string | null {
  const trimmed = hint?.trim() ?? "";
  if (
    !trimmed ||
    trimmed === "(external)" ||
    trimmed === "(detached)" ||
    trimmed === "HEAD" ||
    AUTO_REVIEW_SESSION_BRANCH_RE.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function sanitizeSuggestedBranch(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^a-zA-Z0-9._/-]+/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/\/{2,}/g, "/")
    .replace(/^[-./]+|[-./]+$/g, "");
  return cleaned;
}

/**
 * Suggests a safe default branch name when recovering an unexpectedly detached user worktree.
 */
export function suggestRecoveryBranchName(
  worktreePath: string,
  sessionBranchHint?: string | null,
  head?: string | null
): string {
  const usableHint = isUsableSessionBranchHint(sessionBranchHint);
  if (usableHint) {
    const clean = sanitizeSuggestedBranch(usableHint);
    if (clean) return clean;
  }
  const slug = sanitizeSuggestedBranch(extractWorktreeFolderSlug(worktreePath));
  if (slug) {
    return slug;
  }
  const shortSha = shortCommitSha(head);
  if (shortSha) {
    return `recover/${shortSha}`;
  }
  return "recover/detached";
}

/**
 * True when a non-bare, non-auto-review user worktree is unexpectedly detached
 * (and NOT merely mid-`git rebase`).
 */
export function isUnexpectedDetachedWorktree(
  worktree: Pick<WorktreeInfo, "is_bare" | "is_detached" | "rebase_branch">,
  isAutoReview: boolean
): boolean {
  return (
    !isAutoReview &&
    !worktree.is_bare &&
    worktree.is_detached &&
    !worktree.rebase_branch
  );
}

export interface ResolveWorktreeDisplayInput {
  worktree: Pick<
    WorktreeInfo,
    "path" | "head" | "branch" | "is_bare" | "is_detached" | "rebase_branch"
  >;
  displayName?: string | null;
  isAutoReview: boolean;
  autoReviewJob?: AutoReviewJob | null;
  sessionBranchHint?: string | null;
}

export interface ResolvedWorktreeDisplay {
  titleText: string;
  branchSubtitle: string;
  tooltipText: string;
  sessionNameBranch: string;
  isRebasing: boolean;
  isUnexpectedDetached: boolean;
  shortSha: string;
}

/**
 * Single source of truth for displaying worktree titles, subtitles, tooltips, and
 * session naming across Radar rows, Glance Stage, Context Menu, and Modals.
 * Eliminates raw `(detached)` noise for ephemeral auto-review worktrees and clearly
 * distinguishes in-progress `git rebase` from genuinely detached user worktrees.
 */
export function resolveWorktreeDisplay(
  input: ResolveWorktreeDisplayInput
): ResolvedWorktreeDisplay {
  const { worktree, displayName, isAutoReview, autoReviewJob, sessionBranchHint } =
    input;
  const cleanDisplayName = displayName?.trim() || "";
  const shortSha = shortCommitSha(worktree.head);
  const isRebasing = Boolean(!isAutoReview && worktree.rebase_branch);
  const isUnexpectedDetached = isUnexpectedDetachedWorktree(
    worktree,
    isAutoReview
  );

  if (isAutoReview) {
    const prNum =
      autoReviewJob?.pr_number ?? extractAutoReviewPrNumberFromPath(worktree.path);
    const fallbackTitle = autoReviewJob
      ? `PR #${autoReviewJob.pr_number}${
          autoReviewJob.pr_title ? ` · ${autoReviewJob.pr_title}` : ""
        }`
      : prNum
      ? `PR #${prNum} (임시 리뷰)`
      : shortSha
      ? `임시 리뷰 (@${shortSha})`
      : "임시 리뷰";
    const titleText = cleanDisplayName || fallbackTitle;
    const branchSubtitle = prNum
      ? shortSha
        ? `PR #${prNum} · @${shortSha}`
        : `PR #${prNum} · 임시 리뷰`
      : shortSha
      ? `@${shortSha} · 임시 리뷰`
      : "임시 리뷰";
    const tooltipText =
      cleanDisplayName && cleanDisplayName !== branchSubtitle
        ? `${cleanDisplayName} (${branchSubtitle})`
        : titleText;
    return {
      titleText,
      branchSubtitle,
      tooltipText,
      sessionNameBranch: prNum ? `pr-${prNum}` : shortSha || "review",
      isRebasing: false,
      isUnexpectedDetached: false,
      shortSha,
    };
  }

  if (isRebasing) {
    const br = worktree.branch || worktree.rebase_branch || "";
    const titleText = cleanDisplayName || br || "rebase";
    const branchSubtitle = br ? `${br} (rebase 중)` : "rebase 중";
    const tooltipText =
      cleanDisplayName && cleanDisplayName !== branchSubtitle
        ? `${cleanDisplayName} (${branchSubtitle})`
        : branchSubtitle;
    return {
      titleText,
      branchSubtitle,
      tooltipText,
      sessionNameBranch: br || "rebase",
      isRebasing: true,
      isUnexpectedDetached: false,
      shortSha,
    };
  }

  if (isUnexpectedDetached) {
    const fallbackLabel =
      isUsableSessionBranchHint(sessionBranchHint) ||
      extractWorktreeFolderSlug(worktree.path) ||
      (shortSha ? `@${shortSha}` : "(detached)");
    const titleText = cleanDisplayName || fallbackLabel;
    const branchSubtitle = shortSha ? `HEAD 분리 (@${shortSha})` : "HEAD 분리";
    const tooltipText =
      titleText && titleText !== branchSubtitle
        ? `${titleText} (${branchSubtitle})`
        : branchSubtitle;
    return {
      titleText,
      branchSubtitle,
      tooltipText,
      sessionNameBranch: fallbackLabel,
      isRebasing: false,
      isUnexpectedDetached: true,
      shortSha,
    };
  }

  const br = worktree.branch || "(detached)";
  const titleText = cleanDisplayName || br;
  const branchSubtitle = br;
  const tooltipText =
    cleanDisplayName && cleanDisplayName !== branchSubtitle
      ? `${cleanDisplayName} (${branchSubtitle})`
      : branchSubtitle;
  return {
    titleText,
    branchSubtitle,
    tooltipText,
    sessionNameBranch: worktree.branch || "main",
    isRebasing: false,
    isUnexpectedDetached: false,
    shortSha,
  };
}
