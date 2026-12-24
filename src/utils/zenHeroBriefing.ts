import type {
  AutoReviewJob,
  EnrichedSession,
  WorktreeCardMeta,
} from "../types/domain";
import type { EffectiveMission } from "./missionDetector";
import { isPermissionApprovalPending } from "../workers/dashboardLogic";
import { isAutoReviewWorktreePath } from "./radarAutoReview";
import { resolveWorktreeDisplay } from "./worktreeDisplay";

export type ZenHeroTone =
  | "approval"
  | "needs_input"
  | "auto_review"
  | "merged"
  | "ready";

export interface ZenHeroBriefingInput {
  session: EnrichedSession;
  cardMeta?: WorktreeCardMeta;
  mission?: EffectiveMission | null;
  autoReviewJob?: AutoReviewJob;
  resolvedPr?: { prNumber: number | null; prUrl: string | null } | null;
}

export interface ZenHeroBriefing {
  tone: ZenHeroTone;
  stateLabel: string;
  stampWord: "APPROVED" | "CLEARED";
  title: string;
  subline: string | null;
  summaryText: string;
  isCommandStyle: boolean;
  prNumber: number | null;
  prUrl: string | null;
  autoReviewAuthor: string | null;
  autoReviewVerified: boolean;
  canDismissMerged: boolean;
  hasDiff: boolean;
  diffAdded: number;
  diffDeleted: number;
  diffFiles: number;
}

const DECORATIVE_SEPARATOR_RE = /^[\s─━═\-_*•·.=~│┃]+$/;

function pickCleanTailLines(lines: string[], maxLines = 3): string {
  const cleaned: string[] = [];
  for (let i = lines.length - 1; i >= 0 && cleaned.length < maxLines; i--) {
    const trimmed = lines[i].trim();
    if (!trimmed || DECORATIVE_SEPARATOR_RE.test(trimmed)) continue;
    cleaned.push(trimmed);
  }
  cleaned.reverse();
  return cleaned.join("\n");
}

function resolveStateLabel(
  session: EnrichedSession,
  tone: ZenHeroTone
): string {
  if (tone === "approval") return "APPROVAL";
  if (tone === "auto_review") return "AUTO-REVIEW";
  if (tone === "merged") return "MERGED";
  if (tone === "ready") return "READY";

  if (session.isStuck) return `STUCK ${session.stuckMinutes}m`;
  const status = session.terminal.status;
  if (status?.state === "error") return "ERROR";
  if (status?.state === "blocked") {
    if (status.kind === "question") return "QUESTION";
    if (status.kind === "auth") return "AUTH";
    if (status.kind) return status.kind.toUpperCase();
  }
  return "NEEDS YOU";
}

function resolveFallbackSummary(tone: ZenHeroTone): string {
  switch (tone) {
    case "approval":
      return "Permission approval required in the right terminal.";
    case "needs_input":
      return "Waiting for your input in the right terminal.";
    case "auto_review":
      return "AI auto-review complete. Open Review MD or inspect the right terminal.";
    case "merged":
      return "Branch is merged. Stamp to clear or clean up this worktree.";
    case "ready":
    default:
      return "Task complete and awaiting your confirmation.";
  }
}

/**
 * Pure, zero-regex-duplication presenter for the Z1 Zen Pebble Slip card.
 * Filters out raw filesystem paths, duplicated branch names, and noisy box-drawing
 * lines so the user can make a confident clear/approve decision within 0.5s.
 */
export function buildZenHeroBriefing({
  session,
  cardMeta,
  mission,
  autoReviewJob,
  resolvedPr,
}: ZenHeroBriefingInput): ZenHeroBriefing {
  const { terminal, worktree, bucket } = session;
  const isApproval = isPermissionApprovalPending(terminal);
  const canDismissMerged = Boolean(
    worktree && !worktree.is_main && worktree.is_merged
  );

  let tone: ZenHeroTone = "ready";
  if (isApproval) {
    tone = "approval";
  } else if (bucket === "needs_you") {
    tone = "needs_input";
  } else if (autoReviewJob) {
    tone = "auto_review";
  } else if (canDismissMerged) {
    tone = "merged";
  }

  const stateLabel = resolveStateLabel(session, tone);
  const stampWord: "APPROVED" | "CLEARED" = isApproval ? "APPROVED" : "CLEARED";

  const prNumber =
    autoReviewJob?.pr_number ??
    (resolvedPr !== undefined
      ? resolvedPr?.prNumber ?? null
      : mission?.prNumber ?? null);
  const prUrl =
    autoReviewJob?.pr_url ??
    (resolvedPr !== undefined
      ? resolvedPr?.prUrl ?? null
      : mission?.prUrl ?? null);

  const displayName = cardMeta?.display_name?.trim() || "";
  const autoReviewTitle = autoReviewJob?.pr_title?.trim() || "";
  const rawSessionBranch = session.branch?.trim() || "";
  const isAutoReview =
    Boolean(autoReviewJob) || isAutoReviewWorktreePath(session.worktreePath);
  const display = resolveWorktreeDisplay({
    worktree: worktree ?? {
      path: session.worktreePath,
      head: autoReviewJob?.head_sha ?? "",
      branch: rawSessionBranch,
      is_bare: false,
      is_detached: !rawSessionBranch,
      rebase_branch: null,
    },
    displayName: cardMeta?.display_name,
    isAutoReview,
    autoReviewJob,
    sessionBranchHint: terminal.labels["jjdr.branch"] ?? null,
  });

  let title: string;
  let branchText: string;
  if (worktree?.rebase_branch) {
    title = displayName || display.titleText;
    branchText = display.branchSubtitle;
  } else if (isAutoReview) {
    title = displayName || autoReviewTitle || display.titleText;
    branchText = rawSessionBranch || (display.shortSha ? `@${display.shortSha}` : "");
  } else if (display.isUnexpectedDetached) {
    title = displayName || display.titleText;
    branchText = display.branchSubtitle;
  } else {
    branchText = rawSessionBranch || "(detached)";
    title = displayName || autoReviewTitle || branchText;
  }

  const customNote = cardMeta?.note?.trim() || "";
  const subParts: string[] = [];
  if (worktree?.is_main) {
    subParts.push("ROOT");
  }
  if (branchText && branchText !== title) {
    subParts.push(branchText);
  }
  if (customNote) {
    subParts.push(customNote);
  }
  const subline = subParts.length > 0 ? subParts.join(" · ") : null;

  // Priority: explicit status.msg -> Worker pre-computed liveDigest (!== undefined) -> clean tail lines -> fallback
  const statusMsg = terminal.status?.msg?.trim() || "";
  let summaryText = statusMsg;
  if (!summaryText && session.liveDigest !== undefined) {
    const workerDigest = session.liveDigest ? session.liveDigest.trim() : "";
    if (workerDigest) {
      summaryText = workerDigest;
    }
  }
  if (!summaryText && session.previewLines.length > 0) {
    summaryText = pickCleanTailLines(session.previewLines, 3);
  }
  if (!summaryText) {
    summaryText = resolveFallbackSummary(tone);
  }

  const diffAdded = worktree?.added_lines ?? 0;
  const diffDeleted = worktree?.deleted_lines ?? 0;
  const diffFiles =
    worktree?.changed_files?.length || worktree?.dirty_count || 0;
  const hasDiff = Boolean(
    worktree && (diffAdded > 0 || diffDeleted > 0 || worktree.dirty_count > 0)
  );

  return {
    tone,
    stateLabel,
    stampWord,
    title,
    subline,
    summaryText,
    isCommandStyle: isApproval,
    prNumber,
    prUrl,
    autoReviewAuthor: autoReviewJob?.author_id?.trim() || null,
    autoReviewVerified: Boolean(autoReviewJob?.review_verified),
    canDismissMerged,
    hasDiff,
    diffAdded,
    diffDeleted,
    diffFiles,
  };
}
