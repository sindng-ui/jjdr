import type {
  EnrichedSession,
  MatrixProjectLane,
  ReviewAssignmentView,
} from "../types/domain";
import { cardKeyForSession, isPlainShellSession } from "./worktreeSessions";
import { normalizePath } from "../workers/dashboardLogic";
import { DEFAULT_REVIEW_COMMENT_FIX_PROMPT } from "./teamSettings";

export interface PrWorktreeMatch {
  projectId: string | null;
  worktreePath: string;
  cardKey: string;
  session: EnrichedSession | null;
}

/**
 * Matches an authored PR (repo URL + head branch) to a local worktree and
 * preferred live AI session if one is currently running.
 */
export function findWorktreeMatchForPr(
  repoUrl: string,
  headBranch: string,
  matrixLanes: MatrixProjectLane[],
  allSessions: EnrichedSession[]
): PrWorktreeMatch | null {
  const normBranch = headBranch.trim().toLowerCase();
  if (!normBranch) return null;
  const repoLeaf =
    repoUrl
      .trim()
      .replace(/\.git$/i, "")
      .split("/")
      .pop()
      ?.toLowerCase() ?? "";

  // 1. Prefer live AI session on the exact head branch (and matching repo name if multiple)
  const branchMatches = allSessions.filter(
    (s) =>
      s.terminal.state === "live" &&
      s.branch.trim().toLowerCase() === normBranch
  );
  const scoredSession =
    branchMatches.find(
      (s) =>
        !isPlainShellSession(s) &&
        repoLeaf &&
        s.projectName.toLowerCase().includes(repoLeaf)
    ) ??
    branchMatches.find((s) => !isPlainShellSession(s)) ??
    branchMatches[0] ??
    null;

  if (scoredSession) {
    return {
      projectId: scoredSession.projectId,
      worktreePath: scoredSession.worktreePath,
      cardKey: cardKeyForSession(scoredSession),
      session: scoredSession,
    };
  }

  // 2. Fallback: find matching worktree cell even if no live AI session is running
  let fallback: PrWorktreeMatch | null = null;
  for (const lane of matrixLanes) {
    const repoMatched =
      Boolean(repoLeaf) &&
      (lane.project.name.toLowerCase() === repoLeaf ||
        lane.project.repo_path.toLowerCase().endsWith(`/${repoLeaf}`) ||
        lane.project.repo_path.toLowerCase().endsWith(`\\${repoLeaf}`));
    for (const cell of lane.cells) {
      if (cell.worktree.branch.trim().toLowerCase() === normBranch) {
        const match: PrWorktreeMatch = {
          projectId: lane.project.id,
          worktreePath: cell.worktree.path,
          cardKey: `wt::${lane.project.id}::${normalizePath(cell.worktree.path)}`,
          session: null,
        };
        if (repoMatched) return match;
        if (!fallback) fallback = match;
      }
    }
  }
  return fallback;
}

/**
 * Picks the most actionable reviewer who left feedback (`changes_requested`
 * prioritized over `commented`, most recently updated first).
 */
export function findLatestActionableCommentReviewer(
  assignments: ReviewAssignmentView[]
): ReviewAssignmentView | null {
  const actionable = assignments.filter(
    (a) => a.status === "changes_requested" || a.status === "commented"
  );
  if (actionable.length === 0) return null;
  return [...actionable].sort((a, b) => {
    const prioA = a.status === "changes_requested" ? 0 : 1;
    const prioB = b.status === "changes_requested" ? 0 : 1;
    if (prioA !== prioB) return prioA - prioB;
    return (b.updated_ms ?? 0) - (a.updated_ms ?? 0);
  })[0];
}

export interface ReviewCommentFixPromptOptions {
  template?: string | null;
  prTitle?: string;
  headBranch?: string;
  baseBranch?: string;
  repoName?: string;
}

/** Builds a ready-to-send prompt asking an AI worker to address PR review comments. */
export function buildReviewCommentFixPrompt(
  prNumber: number,
  prUrl: string,
  reviewerId: string,
  options?: ReviewCommentFixPromptOptions
): string {
  const rawTemplate = options?.template?.trim();
  const template = rawTemplate ? rawTemplate : DEFAULT_REVIEW_COMMENT_FIX_PROMPT;
  const cleanReviewer = reviewerId.trim().replace(/^@/, "");
  return template
    .replace(/\{\{pr_number\}\}/g, String(prNumber))
    .replace(/\{\{pr_url\}\}/g, prUrl)
    .replace(/\{\{reviewer\}\}/g, cleanReviewer)
    .replace(/\{\{pr_title\}\}/g, options?.prTitle ?? "")
    .replace(/\{\{head_branch\}\}/g, options?.headBranch ?? "")
    .replace(/\{\{base_branch\}\}/g, options?.baseBranch ?? "")
    .replace(/\{\{repo_name\}\}/g, options?.repoName ?? "");
}
