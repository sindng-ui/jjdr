import type {
  EnrichedSession,
  MyAuthoredOpenPr,
  WorktreeCardMeta,
} from "../types/domain";
import { normalizePrNumber, normalizePrUrl } from "./missionDetector";
import { isAutoReviewWorktreePath } from "./radarAutoReview";

/**
 * Resolves the canonical branch name for a session using the exact same source as Radar:
 * when a Git `worktree` is attached, always trust `worktree.branch` (empty when detached)
 * rather than stale terminal launch labels; otherwise ignore the synthetic `"(external)"` label.
 */
export function getCanonicalWorktreeBranch(
  session: Pick<EnrichedSession, "worktree" | "branch">
): string {
  if (session.worktree) {
    return session.worktree.branch;
  }
  return session.branch === "(external)" ? "" : session.branch;
}

/**
 * Returns true when a `#PR` prefix badge should be shown visually alongside `titleText`.
 * Matches Radar (`resolveWorktreePrBadge`): manual overrides and auto-review jobs always show
 * the prefix, while auto-detected PRs skip it if `titleText` already begins with `#N` or `PR #N`.
 */
export function shouldShowWorktreePrPrefix(
  prNumber: number | null,
  titleText: string,
  options?: { isManual?: boolean; isAutoReview?: boolean }
): boolean {
  if (prNumber === null) return false;
  if (options?.isManual || options?.isAutoReview) return true;
  return !(
    titleText.startsWith(`#${prNumber}`) || /^PR\s*#?\d+/i.test(titleText)
  );
}

export type WorktreePrBadgeMode = "auto" | "manual" | "hidden";

export interface ResolvedWorktreePrBadge {
  prNumber: number;
  source: "manual" | "auto";
  prTitle: string | null;
  prUrl: string | null;
  tooltip: string;
}

export interface ResolveWorktreePrBadgeInput {
  isMain: boolean;
  worktreePath: string;
  titleText: string;
  cardMeta?: WorktreeCardMeta;
  matchedOpenPr?: MyAuthoredOpenPr;
  showProjectBadge?: boolean;
}

/**
 * Resolves the left `#xxx` PR prefix badge for Radar Worktree rows and Attention Queue cards.
 * Priority:
 * 1. Explicit manual override (`cardMeta.pr_number`) — always shown so users can see & edit it.
 * 2. Explicit hide (`cardMeta.pr_badge_hidden === true`) — suppresses auto-detected PR prefix.
 * 3. Auto-detected authored open PR (`matchedOpenPr`) — shown unless title already begins with `#N` or `PR #N`.
 */
export function resolveWorktreePrBadge({
  isMain,
  worktreePath,
  titleText,
  cardMeta,
  matchedOpenPr,
  showProjectBadge = false,
}: ResolveWorktreePrBadgeInput): ResolvedWorktreePrBadge | null {
  if (isMain || showProjectBadge || isAutoReviewWorktreePath(worktreePath)) {
    return null;
  }

  const manualPr = normalizePrNumber(cardMeta?.pr_number);
  if (manualPr !== null) {
    const matched =
      matchedOpenPr && matchedOpenPr.pr_number === manualPr
        ? matchedOpenPr
        : undefined;
    const prTitle = matched?.pr_title?.trim() || null;
    const prUrl =
      normalizePrUrl(cardMeta?.pr_url) ??
      normalizePrUrl(matched?.pr_url) ??
      null;
    return {
      prNumber: manualPr,
      source: "manual",
      prTitle,
      prUrl,
      tooltip: `수동 PR #${manualPr}${prTitle ? ` · ${prTitle}` : ""} (클릭하여 변경)`,
    };
  }

  if (cardMeta?.pr_badge_hidden) {
    return null;
  }

  if (!matchedOpenPr) {
    return null;
  }

  const autoPr = normalizePrNumber(matchedOpenPr.pr_number);
  if (autoPr === null) {
    return null;
  }

  if (!shouldShowWorktreePrPrefix(autoPr, titleText)) {
    return null;
  }

  const prTitle = matchedOpenPr.pr_title?.trim() || null;
  const prUrl = normalizePrUrl(matchedOpenPr.pr_url);
  return {
    prNumber: autoPr,
    source: "auto",
    prTitle,
    prUrl,
    tooltip: `내 PR #${autoPr}${prTitle ? ` · ${prTitle}` : ""} (클릭하여 변경)`,
  };
}

export function getWorktreePrBadgeMode(
  cardMeta?: WorktreeCardMeta
): WorktreePrBadgeMode {
  if (normalizePrNumber(cardMeta?.pr_number) !== null) {
    return "manual";
  }
  if (cardMeta?.pr_badge_hidden) {
    return "hidden";
  }
  return "auto";
}

/**
 * Builds the next `WorktreeCardMeta` patch for PR badge override changes while preserving
 * unrelated user metadata (`display_name`, `note`, `mission_kind`).
 */
export function buildWorktreeMetaWithPrOverride(
  prev: WorktreeCardMeta | undefined,
  mode: WorktreePrBadgeMode,
  prNumber?: number | string | null,
  prUrl?: string | null
): WorktreeCardMeta {
  const base: WorktreeCardMeta = {
    display_name: prev?.display_name ?? null,
    note: prev?.note ?? null,
    mission_kind: prev?.mission_kind ?? null,
    pr_number: null,
    pr_url: null,
    pr_badge_hidden: null,
  };

  if (mode === "hidden") {
    return { ...base, pr_badge_hidden: true };
  }

  if (mode === "manual") {
    const normalizedPr = normalizePrNumber(prNumber);
    if (normalizedPr !== null) {
      const normalizedUrl =
        normalizePrUrl(prUrl) ??
        (prev?.pr_number === normalizedPr ? normalizePrUrl(prev?.pr_url) : null);
      return {
        ...base,
        pr_number: normalizedPr,
        pr_url: normalizedUrl,
      };
    }
  }

  return base;
}

/**
 * Selects the single `MyAuthoredOpenPr` relevant to a worktree card without subscribing
 * to the entire `myOpenPrs` array reference.
 */
export function selectWorktreeMatchedOpenPr(
  isMain: boolean,
  projectId: string | null | undefined,
  branch: string | null | undefined,
  cardMeta: WorktreeCardMeta | undefined,
  myOpenPrs: readonly MyAuthoredOpenPr[],
  myOpenPrByProjectBranch: Record<string, MyAuthoredOpenPr>
): MyAuthoredOpenPr | undefined {
  if (isMain || !projectId) return undefined;
  const manualPr = normalizePrNumber(cardMeta?.pr_number);
  if (manualPr !== null) {
    return myOpenPrs.find(
      (p) => p.pr_number === manualPr && p.project_ids.includes(projectId)
    );
  }
  if (cardMeta?.pr_badge_hidden || !branch) return undefined;
  return myOpenPrByProjectBranch[`${projectId}::${branch}`];
}
