import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AutoReviewJob,
  GithubReviewerCandidate,
  GithubTestResult,
  MyAuthoredOpenPr,
  MyOpenPrItem,
  PrReviewCandidate,
  RerequestTeamReviewResult,
  ReviewModelTier,
  ReviewRequestWithAssignments,
  SubmitTeamReviewInput,
  SubmitTeamReviewResult,
  TeamDiagnosticEvent,
  TeamStatusSnapshot,
  WorktreeCardMeta,
  WorktreePushStatus,
} from "../types/domain";

const isTauriRuntime = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface TeamWorktreeRemovedEvent {
  project_id: string;
  worktree_path: string;
}

export interface TeamWorktreeMetaUpdatedEvent {
  worktree_path: string;
  meta: WorktreeCardMeta | null;
}

/**
 * Subscribes to immediate single-worktree removal events emitted when an ephemeral
 * auto-review worktree finishes deleting (bypasses the 5s bulk dirty refresh cooldown).
 */
export async function listenTeamWorktreeRemoved(
  cb: (ev: TeamWorktreeRemovedEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<TeamWorktreeRemovedEvent>("jjdr:team-worktree-removed", (e) =>
    cb(e.payload)
  );
}

/**
 * Subscribes to zero-git immediate worktree_meta updates emitted by backend auto-review
 * creation/cleanup so Radar never lags behind or shows `(detached)` while launching.
 */
export async function listenTeamWorktreeMetaUpdated(
  cb: (ev: TeamWorktreeMetaUpdatedEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<TeamWorktreeMetaUpdatedEvent>(
    "jjdr:team-worktree-meta-updated",
    (e) => cb(e.payload)
  );
}

/**
 * Atomic batch author re-request for multiple reviewers on the same PR.
 * Performs a single PR body marker update and single GitHub reviewer assignment call.
 */
export async function rerequestAuthoredTeamReviews(
  repoUrl: string,
  prNumber: number,
  reviewerIds: string[],
  reviewerTiers?: Record<string, ReviewModelTier> | null,
  force?: boolean
): Promise<RerequestTeamReviewResult> {
  return invoke<RerequestTeamReviewResult>("rerequest_authored_team_reviews", {
    repoUrl,
    prNumber,
    reviewerIds,
    reviewerTiers: reviewerTiers ?? null,
    force: force ?? false,
  });
}

/**
 * Immediately launches a backoff-deferred incoming auto-review job without waiting
 * for its scheduled exponential backoff timer to expire.
 */
export async function retryAutoReviewNow(requestId: string): Promise<void> {
  return invoke<void>("retry_auto_review_now", { requestId });
}

/** Pure in-memory read of persisted `worktree_meta` (zero disk I/O, zero `herdr` RPC, zero poller wakeup). */
export async function getWorktreeMeta(): Promise<
  Record<string, WorktreeCardMeta>
> {
  if (!isTauriRuntime()) return {};
  return invoke<Record<string, WorktreeCardMeta>>("get_worktree_meta");
}

export async function getTeamStatus(): Promise<TeamStatusSnapshot> {
  return invoke<TeamStatusSnapshot>("get_team_status");
}

export async function getTeamDiagnostics(): Promise<TeamDiagnosticEvent[]> {
  return invoke<TeamDiagnosticEvent[]>("get_team_diagnostics");
}

export async function clearTeamDiagnostics(): Promise<void> {
  return invoke<void>("clear_team_diagnostics");
}

export async function testGithubAutoReviewConnection(
  hostOverride?: string
): Promise<GithubTestResult> {
  return invoke<GithubTestResult>("test_github_auto_review_connection", {
    hostOverride: hostOverride?.trim() || null,
  });
}

export async function detectTeamGithubId(
  hostOverride?: string
): Promise<string> {
  return invoke<string>("detect_team_github_id", {
    hostOverride: hostOverride?.trim() || null,
  });
}

export async function pollGithubReviewsNow(
  clearEtags = false
): Promise<TeamStatusSnapshot> {
  return invoke<TeamStatusSnapshot>("poll_github_reviews_now", {
    clearEtags,
  });
}

export async function listRepoReviewers(
  repoUrl: string,
  alreadyRequested: string[] = [],
  forceRefresh = false,
  prAuthorId?: string | null
): Promise<GithubReviewerCandidate[]> {
  return invoke<GithubReviewerCandidate[]>("list_repo_reviewers", {
    repoUrl,
    alreadyRequested,
    forceRefresh,
    prAuthorId: prAuthorId?.trim() || null,
  });
}

export async function searchGithubReviewers(
  repoUrl: string,
  query: string,
  alreadyRequested: string[] = [],
  prAuthorId?: string | null
): Promise<GithubReviewerCandidate[]> {
  return invoke<GithubReviewerCandidate[]>("search_github_reviewers", {
    repoUrl,
    query,
    alreadyRequested,
    prAuthorId: prAuthorId?.trim() || null,
  });
}

export async function listenTeamStateChanged(
  cb: (payload: TeamStatusSnapshot) => void
): Promise<UnlistenFn> {
  return listen<TeamStatusSnapshot>("jjdr:team-state-changed", (e) =>
    cb(e.payload)
  );
}

export async function listAutoReviewJobs(): Promise<AutoReviewJob[]> {
  return invoke<AutoReviewJob[]>("list_auto_review_jobs");
}

export async function ackAutoReviewJob(requestId: string): Promise<void> {
  return invoke<void>("ack_auto_review_job", { requestId });
}

export async function cancelAutoReviewJob(requestId: string): Promise<void> {
  return invoke<void>("cancel_auto_review_job", { requestId });
}

export async function rerunAutoReviewAsRereview(
  requestId: string
): Promise<AutoReviewJob> {
  return invoke<AutoReviewJob>("rerun_auto_review_as_rereview", { requestId });
}

export async function listenAutoReviewJobsChanged(
  cb: (payload: AutoReviewJob[]) => void
): Promise<UnlistenFn> {
  return listen<AutoReviewJob[]>("jjdr:auto-review-jobs-changed", (e) =>
    cb(e.payload)
  );
}

export async function listenTeamWorktreesDirty(
  cb: () => void
): Promise<UnlistenFn> {
  return listen<boolean>("jjdr:team-worktrees-dirty", () => cb());
}

export async function inspectPrForReviewRequest(params: {
  projectId: string;
  worktreePath: string;
  prNumber: number;
  prUrlHint?: string | null;
  manual?: boolean;
}): Promise<PrReviewCandidate> {
  return invoke<PrReviewCandidate>("inspect_pr_for_review_request", {
    projectId: params.projectId,
    worktreePath: params.worktreePath,
    prNumber: params.prNumber,
    prUrlHint: params.prUrlHint ?? null,
    manual: Boolean(params.manual),
  });
}

export async function submitTeamReviewRequest(
  input: SubmitTeamReviewInput
): Promise<SubmitTeamReviewResult> {
  return invoke<SubmitTeamReviewResult>("submit_team_review_request", {
    input,
  });
}

export async function dismissPrReviewPrompt(
  repoUrl: string,
  prNumber: number,
  headSha: string
): Promise<void> {
  return invoke<void>("dismiss_pr_review_prompt", {
    repoUrl,
    prNumber,
    headSha,
  });
}

export async function listMyOpenPrs(
  projectId: string,
  forceRefresh = false
): Promise<MyOpenPrItem[]> {
  return invoke<MyOpenPrItem[]>("list_my_open_prs", {
    projectId,
    forceRefresh,
  });
}

export async function listAuthoredTeamReviews(): Promise<
  ReviewRequestWithAssignments[]
> {
  return invoke<ReviewRequestWithAssignments[]>("list_authored_team_reviews");
}

export async function cancelAuthoredTeamReview(
  repoUrl: string,
  prNumber: number,
  reviewerId: string
): Promise<void> {
  return invoke<void>("cancel_authored_team_review", {
    repoUrl,
    prNumber,
    reviewerId,
  });
}

export async function rerequestAuthoredTeamReview(
  repoUrl: string,
  prNumber: number,
  reviewerId: string,
  modelTier?: "high" | "medium" | "low" | null,
  force?: boolean
): Promise<RerequestTeamReviewResult> {
  return invoke<RerequestTeamReviewResult>("rerequest_authored_team_review", {
    repoUrl,
    prNumber,
    reviewerId,
    modelTier: modelTier ?? null,
    force: force ?? false,
  });
}

export async function inspectWorktreePushStatus(params: {
  worktreePath?: string | null;
  repoUrl: string;
  prNumber: number;
  baseHeadSha: string;
}): Promise<WorktreePushStatus> {
  return invoke<WorktreePushStatus>("inspect_worktree_push_status", {
    worktreePath: params.worktreePath ?? null,
    repoUrl: params.repoUrl,
    prNumber: params.prNumber,
    baseHeadSha: params.baseHeadSha,
  });
}

export async function listenTeamAuthoredChanged(
  cb: (payload: ReviewRequestWithAssignments[]) => void
): Promise<UnlistenFn> {
  return listen<ReviewRequestWithAssignments[]>("jjdr:team-authored-changed", (e) =>
    cb(e.payload)
  );
}

export const listMyAuthoredOpenPrs = (): Promise<MyAuthoredOpenPr[]> =>
  invoke("list_my_authored_open_prs");

export const listenTeamMyOpenPrsChanged = (
  cb: (p: MyAuthoredOpenPr[]) => void
): Promise<UnlistenFn> =>
  listen<MyAuthoredOpenPr[]>("jjdr:team-my-open-prs-changed", (e) =>
    cb(e.payload)
  );
