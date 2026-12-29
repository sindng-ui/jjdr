import type {
  EnrichedSession,
  MatrixProjectLane,
  ProjectConfig,
  ReviewAssignmentStatus,
  ReviewAssignmentView,
  ReviewRequestWithAssignments,
} from "../types/domain";
import type { QuickDispatchTarget } from "../store/uiStoreTypes";
import type { ReviewFixRerequestCandidate } from "./autoRerequest";
import { cardKeyForSession, isPlainShellSession } from "./worktreeSessions";
import { normalizePath } from "../workers/dashboardLogic";
import { DEFAULT_REVIEW_COMMENT_FIX_PROMPT } from "./teamSettings";
import { normalizeRepoKey } from "./teamReviews";
import { formatSkillDirectSlashToken } from "./flowPipelineConfig";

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
 * Returns all reviewers who left actionable feedback (`changes_requested`
 * prioritized over `commented`, most recently updated first).
 */
export function findActionableCommentReviewers(
  assignments: readonly ReviewAssignmentView[]
): ReviewAssignmentView[] {
  return assignments
    .filter((a) => a.status === "changes_requested" || a.status === "commented")
    .sort((a, b) => {
      const prioA = a.status === "changes_requested" ? 0 : 1;
      const prioB = b.status === "changes_requested" ? 0 : 1;
      if (prioA !== prioB) return prioA - prioB;
      return (b.updated_ms ?? 0) - (a.updated_ms ?? 0);
    });
}

/**
 * Picks the most actionable reviewer who left feedback (`changes_requested`
 * prioritized over `commented`, most recently updated first).
 */
export function findLatestActionableCommentReviewer(
  assignments: readonly ReviewAssignmentView[]
): ReviewAssignmentView | null {
  return findActionableCommentReviewers(assignments)[0] ?? null;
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
  reviewerIdOrIds: string | readonly string[],
  options?: ReviewCommentFixPromptOptions
): string {
  const rawTemplate = options?.template?.trim();
  const template = rawTemplate ? rawTemplate : DEFAULT_REVIEW_COMMENT_FIX_PROMPT;
  const rawList = Array.isArray(reviewerIdOrIds)
    ? reviewerIdOrIds
    : [reviewerIdOrIds];
  const cleanReviewers = Array.from(
    new Set(
      rawList
        .map((r) => r.trim().replace(/^@/, ""))
        .filter((r) => r.length > 0)
    )
  );
  const plainList = cleanReviewers.join(", ");
  const atList = cleanReviewers.map((r) => `@${r}`).join(", ");
  return template
    .replace(/\{\{pr_number\}\}/g, String(prNumber))
    .replace(/\{\{pr_url\}\}/g, prUrl)
    .replace(/@\{\{reviewer\}\}/g, atList)
    .replace(/\{\{reviewer\}\}/g, plainList)
    .replace(/\{\{pr_title\}\}/g, options?.prTitle ?? "")
    .replace(/\{\{head_branch\}\}/g, options?.headBranch ?? "")
    .replace(/\{\{base_branch\}\}/g, options?.baseBranch ?? "")
    .replace(/\{\{repo_name\}\}/g, options?.repoName ?? "");
}

const CANDIDATE_STATUS_ORDER: Record<ReviewAssignmentStatus, number> = {
  changes_requested: 0,
  commented: 1,
  requested: 2,
  approved: 3,
  dismissed: 4,
};

function findProjectForPr(
  repoUrl: string,
  projects: readonly ProjectConfig[]
): ProjectConfig | null {
  const normRepo = normalizeRepoKey(repoUrl);
  const repoLeaf = normRepo.split("/").pop() ?? "";
  if (!repoLeaf) return null;
  return (
    projects.find(
      (p) =>
        p.name.toLowerCase() === repoLeaf ||
        p.repo_path.toLowerCase().endsWith(`/${repoLeaf}`) ||
        p.repo_path.toLowerCase().endsWith(`\\${repoLeaf}`)
    ) ?? null
  );
}

export interface BuildReviewFixDispatchInput {
  repoUrl: string;
  prNumber: number;
  prUrl: string;
  prTitle: string;
  headBranch: string;
  baseBranch?: string;
  headSha: string;
  assignments: readonly ReviewAssignmentView[];
  primaryReviewerId?: string;
  projects: readonly ProjectConfig[];
  matrixLanes: MatrixProjectLane[];
  allSessions: EnrichedSession[];
  commentFixTemplate?: string | null;
}

/**
 * Shared builder for `[AI 코멘트 반영]` Quick Dispatch targets across Reviews,
 * Zen top strip, Companion Rail, and ReviewCommentAlertModal.
 * Includes ALL actionable reviewers in the prompt and ALL PR assignments as
 * multi-select auto-rerequest candidates.
 */
export function buildReviewFixQuickDispatchTarget(
  input: BuildReviewFixDispatchInput
): { target: QuickDispatchTarget; match: PrWorktreeMatch | null } {
  const actionable = findActionableCommentReviewers(input.assignments);
  const promptReviewerIds =
    actionable.length > 0
      ? actionable.map((a) => a.reviewer_id)
      : input.primaryReviewerId
      ? [input.primaryReviewerId]
      : input.assignments.map((a) => a.reviewer_id);
  const primaryId =
    promptReviewerIds[0] ?? input.primaryReviewerId ?? "reviewer";

  const match = findWorktreeMatchForPr(
    input.repoUrl,
    input.headBranch,
    input.matrixLanes,
    input.allSessions
  );
  const project = match?.projectId
    ? input.projects.find((p) => p.id === match.projectId) ?? null
    : findProjectForPr(input.repoUrl, input.projects);
  const repoName =
    project?.name ?? (input.repoUrl.split("/").pop() || input.repoUrl);

  const basePrompt = buildReviewCommentFixPrompt(
    input.prNumber,
    input.prUrl,
    promptReviewerIds.length > 0 ? promptReviewerIds : primaryId,
    {
      template: input.commentFixTemplate,
      prTitle: input.prTitle,
      headBranch: input.headBranch,
      baseBranch: input.baseBranch,
      repoName,
    }
  );
  const codeReviewFixSkill = project?.flow_stage_skills?.code_review?.trim() ?? "";
  const prompt = codeReviewFixSkill
    ? project?.flow_skill_chain_mode === "direct_slash"
      ? `${formatSkillDirectSlashToken(codeReviewFixSkill)} ${basePrompt}`
      : `Use project skill ${codeReviewFixSkill} while addressing the PR review comments below. ${basePrompt}`
    : basePrompt;

  const sortedCandidates: ReviewFixRerequestCandidate[] = [...input.assignments]
    .sort((a, b) => {
      const pa = CANDIDATE_STATUS_ORDER[a.status] ?? 9;
      const pb = CANDIDATE_STATUS_ORDER[b.status] ?? 9;
      if (pa !== pb) return pa - pb;
      return a.reviewer_id.localeCompare(b.reviewer_id);
    })
    .map((a) => ({
      reviewerId: a.reviewer_id,
      status: a.status,
      modelTier: a.requested_tier ?? undefined,
    }));

  if (sortedCandidates.length === 0 && input.primaryReviewerId) {
    sortedCandidates.push({
      reviewerId: input.primaryReviewerId,
      status: "commented",
    });
  }

  const primaryAssignment = input.assignments.find(
    (a) => a.reviewer_id.toLowerCase() === primaryId.toLowerCase()
  );
  const headingReviewerLabel =
    promptReviewerIds.length > 1
      ? `@${promptReviewerIds[0]} 외 ${promptReviewerIds.length - 1}명`
      : `@${primaryId}`;

  return {
    match,
    target: {
      projectId: project?.id ?? undefined,
      worktreePath: match?.worktreePath ?? undefined,
      initialPrompt: prompt,
      heading: `PR #${input.prNumber} 리뷰 코멘트 반영 (${headingReviewerLabel})`,
      reviewFixContext: {
        repoUrl: input.repoUrl,
        prNumber: input.prNumber,
        prUrl: input.prUrl,
        headBranch: input.headBranch,
        baseHeadSha: input.headSha,
        reviewerId: primaryId,
        modelTier: primaryAssignment?.requested_tier ?? undefined,
        candidates: sortedCandidates,
      },
    },
  };
}

/** Convenience overload for a `ReviewRequestWithAssignments` entry. */
export function buildReviewFixQuickDispatchTargetFromPr(
  item: ReviewRequestWithAssignments,
  projects: readonly ProjectConfig[],
  matrixLanes: MatrixProjectLane[],
  allSessions: EnrichedSession[],
  commentFixTemplate?: string | null
): { target: QuickDispatchTarget; match: PrWorktreeMatch | null } {
  return buildReviewFixQuickDispatchTarget({
    repoUrl: item.request.repo_url,
    prNumber: item.request.pr_number,
    prUrl: item.request.pr_url,
    prTitle: item.request.pr_title,
    headBranch: item.request.head_branch,
    baseBranch: item.request.base_branch,
    headSha: item.request.head_sha,
    assignments: item.assignments,
    projects,
    matrixLanes,
    allSessions,
    commentFixTemplate,
  });
}
