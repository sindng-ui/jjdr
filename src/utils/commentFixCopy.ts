import type { ReviewRequestWithAssignments } from "../types/domain";
import type { ReviewCommentAlert } from "../store/uiStoreTypes";
import {
  buildReviewCommentFixPrompt,
  findActionableCommentReviewers,
} from "./prWorktreeActions";

/**
 * Build a clipboard-ready review comment fix prompt for Review-Only Mode users
 * (who do not use jjdr's work dispatch features and paste prompts into their own IDE/AI tool).
 */
export function buildCommentFixCopyPrompt(
  item: ReviewRequestWithAssignments,
  template?: string
): string {
  const actionable = findActionableCommentReviewers(item.assignments);
  const reviewerIds =
    actionable.length > 0
      ? actionable.map((a) => a.reviewer_id)
      : item.assignments.map((a) => a.reviewer_id);
  const repoShort =
    item.request.repo_url.split("/").slice(-2).join("/") || item.request.repo_url;
  return buildReviewCommentFixPrompt(
    item.request.pr_number,
    item.request.pr_url,
    reviewerIds.length > 0 ? reviewerIds : ["reviewer"],
    {
      template,
      prTitle: item.request.pr_title,
      headBranch: item.request.head_branch,
      baseBranch: item.request.base_branch,
      repoName: repoShort,
    }
  );
}

/**
 * Build a clipboard-ready fix prompt from an incoming `ReviewCommentAlert` popup.
 */
export function buildCommentFixCopyPromptFromAlert(
  alert: ReviewCommentAlert,
  template?: string
): string {
  const repoShort =
    alert.repoUrl.split("/").slice(-2).join("/") || alert.repoUrl;
  return buildReviewCommentFixPrompt(
    alert.prNumber,
    alert.prUrl,
    [alert.reviewerId],
    {
      template,
      prTitle: alert.prTitle,
      headBranch: alert.headBranch,
      baseBranch: "",
      repoName: repoShort,
    }
  );
}
