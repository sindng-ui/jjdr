import { invoke } from "@tauri-apps/api/core";
import { normalizePath } from "../workers/dashboardLogic";
import type { ProjectConfig } from "../types/domain";
import type {
  FlowArchiveSummary,
  FlowBuildSummary,
  FlowCandidateDoc,
  FlowCleanupBundleResult,
  FlowCleanupCompleteResult,
  FlowCustomStageSpec,
  FlowDetectedPr,
  FlowInitOutput,
  FlowPreparedPrompt,
  FlowPresetId,
  FlowPromptKind,
  FlowReviewEventKind,
  FlowSaveDocOutput,
  FlowSessionMode,
  FlowSkillChainMode,
  FlowStageDocCheck,
  FlowStageId,
  FlowStageStatus,
  FlowState,
  RepoSkillInfo,
} from "../types/flow";

export function flowInitWorktree(input: {
  project_id: string;
  worktree_path: string;
  branch: string;
  goal: string;
  preset?: FlowPresetId;
  autopilot?: boolean;
}): Promise<FlowInitOutput> {
  return invoke<FlowInitOutput>("flow_init_worktree", { input });
}

export function flowStartPlan(input: {
  project_id: string;
  worktree_path: string;
  goal: string;
  preset?: FlowPresetId;
  autopilot?: boolean;
}): Promise<FlowPreparedPrompt> {
  return invoke<FlowPreparedPrompt>("flow_start_plan", { input });
}

export function flowScanWorktrees(
  worktreePaths: string[]
): Promise<Record<string, FlowState>> {
  return invoke<Record<string, FlowState>>("flow_scan_worktrees", {
    worktreePaths,
  });
}

export function flowGetState(worktreePath: string): Promise<FlowState | null> {
  return invoke<FlowState | null>("flow_get_state", { worktreePath });
}

const inFlightDocChecks = new Map<string, Promise<FlowStageDocCheck>>();

export interface FlowCheckStageDocOptions {
  markWaitingIfMissing?: boolean;
  aiRunning?: boolean;
  actionGateWaitingReason?: string | null;
}

export function flowCheckStageDoc(
  worktreePath: string,
  stage: FlowStageId,
  opts?: FlowCheckStageDocOptions
): Promise<FlowStageDocCheck> {
  const markWaiting = Boolean(opts?.markWaitingIfMissing);
  const aiRunning = Boolean(opts?.aiRunning);
  const actionGateWaitingReason = opts?.actionGateWaitingReason?.trim() || null;
  const key = `${normalizePath(worktreePath)}::${stage}::${markWaiting ? 1 : 0}:${
    aiRunning ? 1 : 0
  }:${actionGateWaitingReason ?? ""}`;
  const existing = inFlightDocChecks.get(key);
  if (existing) return existing;
  const req = invoke<FlowStageDocCheck>("flow_check_stage_doc", {
    worktreePath,
    stage,
    markWaitingIfMissing: markWaiting,
    aiRunning,
    actionGateWaitingReason,
  }).finally(() => {
    if (inFlightDocChecks.get(key) === req) {
      inFlightDocChecks.delete(key);
    }
  });
  inFlightDocChecks.set(key, req);
  return req;
}

export function flowPrepareStagePrompt(input: {
  project_id: string;
  worktree_path: string;
  kind: FlowPromptKind;
  target_stage?: FlowStageId;
  mark_current?: FlowStageStatus;
  session_mode?: FlowSessionMode;
  feedback?: string;
  is_draft_pr?: boolean;
  reviewers?: string[];
}): Promise<FlowPreparedPrompt> {
  return invoke<FlowPreparedPrompt>("flow_prepare_stage_prompt", { input });
}

export function flowTransitionStage(
  worktreePath: string,
  target: FlowStageId,
  markCurrent: FlowStageStatus,
  sessionMode?: FlowSessionMode | null
): Promise<FlowState> {
  return invoke<FlowState>("flow_transition_stage", {
    worktreePath,
    target,
    markCurrent,
    sessionMode: sessionMode ?? null,
  });
}

export function flowSkipToStage(
  worktreePath: string,
  target: FlowStageId,
  markIntermediate?: FlowStageStatus
): Promise<FlowState> {
  return invoke<FlowState>("flow_skip_to_stage", {
    worktreePath,
    target,
    markIntermediate: markIntermediate ?? null,
  });
}

export function flowFindCandidateDocs(
  worktreePath: string,
  stage: FlowStageId,
  sinceMs?: number
): Promise<FlowCandidateDoc[]> {
  return invoke<FlowCandidateDoc[]>("flow_find_candidate_docs", {
    worktreePath,
    stage,
    sinceMs: sinceMs ?? null,
  });
}

export function flowImportStageDoc(
  worktreePath: string,
  stage: FlowStageId,
  sourceRelativePath: string
): Promise<FlowSaveDocOutput> {
  return invoke<FlowSaveDocOutput>("flow_import_stage_doc", {
    worktreePath,
    stage,
    sourceRelativePath,
  });
}

export function flowSyncPrStatus(params: {
  worktreePath: string;
  prNumber: number | null;
  prUrl: string | null;
  hasChangesRequested: boolean;
  allApproved: boolean;
  isMerged: boolean;
}): Promise<FlowState | null> {
  return invoke<FlowState | null>("flow_sync_pr_status", {
    worktreePath: params.worktreePath,
    prNumber: params.prNumber,
    prUrl: params.prUrl,
    hasChangesRequested: params.hasChangesRequested,
    allApproved: params.allApproved,
    isMerged: params.isMerged,
  });
}

export function flowSaveDoc(
  worktreePath: string,
  stage: FlowStageId,
  content: string
): Promise<FlowSaveDocOutput> {
  return invoke<FlowSaveDocOutput>("flow_save_doc", {
    worktreePath,
    stage,
    content,
  });
}

export function flowExportDoc(
  worktreePath: string,
  stage: FlowStageId
): Promise<string> {
  return invoke<string>("flow_export_doc", { worktreePath, stage });
}

export function flowAppendPrLog(
  worktreePath: string,
  entry: string
): Promise<FlowState | null> {
  return invoke<FlowState | null>("flow_append_pr_log", {
    worktreePath,
    entry,
  });
}

export function flowRecordReviewEvent(params: {
  worktreePath: string;
  kind: FlowReviewEventKind;
  reviewers: string[];
  summary: string;
  dedupeKey?: string | null;
}): Promise<FlowState | null> {
  return invoke<FlowState | null>("flow_record_review_event", {
    worktreePath: params.worktreePath,
    kind: params.kind,
    reviewers: params.reviewers,
    summary: params.summary,
    dedupeKey: params.dedupeKey ?? null,
  });
}

export function flowExportPrBundle(input: {
  project_id: string;
  worktree_path: string;
  folder_name: string;
  include_files: string[];
  include_readme?: boolean;
}): Promise<FlowCleanupBundleResult> {
  return invoke<FlowCleanupBundleResult>("flow_export_pr_bundle", { input });
}

export function flowCompleteCleanup(input: {
  project_id: string;
  project_name: string;
  worktree_path: string;
  save_archive: boolean;
  export_bundle: boolean;
  bundle_folder_name: string;
  bundle_include_files: string[];
  bundle_include_readme: boolean;
  remove_flow_dir: boolean;
}): Promise<FlowCleanupCompleteResult> {
  return invoke<FlowCleanupCompleteResult>("flow_complete_cleanup", { input });
}

export function flowListArchives(
  projectId?: string | null
): Promise<FlowArchiveSummary[]> {
  return invoke<FlowArchiveSummary[]>("flow_list_archives", {
    projectId: projectId ?? null,
  });
}

export function flowReadArchiveDoc(
  archiveDir: string,
  filename: string
): Promise<string> {
  return invoke<string>("flow_read_archive_doc", { archiveDir, filename });
}

export function flowDiscoverRepoSkills(
  projectId: string
): Promise<RepoSkillInfo[]> {
  return invoke<RepoSkillInfo[]>("flow_discover_repo_skills", { projectId });
}

export interface FlowSaveProjectConfigOutput {
  projects: ProjectConfig[];
  updated_flow?: FlowState | null;
}

export function flowSaveProjectConfig(input: {
  project_id: string;
  flow_pipeline: string[];
  flow_custom_stages: FlowCustomStageSpec[];
  flow_stage_skills: Record<string, string>;
  flow_skill_chain_mode?: FlowSkillChainMode | null;
  apply_to_worktree_path?: string | null;
}): Promise<FlowSaveProjectConfigOutput> {
  return invoke<FlowSaveProjectConfigOutput>("flow_save_project_config", {
    input,
  });
}

const inFlightBuildSummaries = new Map<string, Promise<FlowBuildSummary>>();

export function flowGetBuildSummary(
  projectId: string,
  worktreePath: string
): Promise<FlowBuildSummary> {
  const key = `${projectId}::${normalizePath(worktreePath)}`;
  const existing = inFlightBuildSummaries.get(key);
  if (existing) return existing;
  const req = invoke<FlowBuildSummary>("flow_get_build_summary", {
    projectId,
    worktreePath,
  }).finally(() => {
    if (inFlightBuildSummaries.get(key) === req) {
      inFlightBuildSummaries.delete(key);
    }
  });
  inFlightBuildSummaries.set(key, req);
  return req;
}

const inFlightBranchPrDetects = new Map<string, Promise<FlowDetectedPr | null>>();

export function flowDetectBranchPr(
  projectId: string,
  worktreePath: string,
  branch: string
): Promise<FlowDetectedPr | null> {
  const cleanBranch = branch.trim();
  if (!cleanBranch) return Promise.resolve(null);
  const key = `${projectId}::${normalizePath(worktreePath)}::${cleanBranch}`;
  const existing = inFlightBranchPrDetects.get(key);
  if (existing) return existing;
  const req = invoke<FlowDetectedPr | null>("flow_detect_branch_pr", {
    projectId,
    worktreePath,
    branch: cleanBranch,
  }).finally(() => {
    if (inFlightBranchPrDetects.get(key) === req) {
      inFlightBranchPrDetects.delete(key);
    }
  });
  inFlightBranchPrDetects.set(key, req);
  return req;
}

export type FlowAutopilotUpdateAction =
  | "pause"
  | "resume"
  | "complete"
  | "record_self_review_fix";

export function flowSetAutopilot(
  worktreePath: string,
  enabled: boolean
): Promise<FlowState> {
  return invoke<FlowState>("flow_set_autopilot", { worktreePath, enabled });
}

export function flowUpdateAutopilot(input: {
  worktree_path: string;
  action: FlowAutopilotUpdateAction;
  reason?: string | null;
  detail?: string | null;
  auto_resumable?: boolean;
  pr_number?: number | null;
  reset_fix_attempts?: boolean;
}): Promise<FlowState> {
  return invoke<FlowState>("flow_update_autopilot", { input });
}

const projectRepoUrlCache = new Map<string, Promise<string | null>>();

export function flowResolveProjectRepoUrl(
  projectId: string
): Promise<string | null> {
  const key = projectId.trim();
  if (!key) return Promise.resolve(null);
  const cached = projectRepoUrlCache.get(key);
  if (cached) return cached;
  const req = invoke<string | null>("flow_resolve_project_repo_url", {
    projectId: key,
  }).catch(() => {
    projectRepoUrlCache.delete(key);
    return null;
  });
  if (projectRepoUrlCache.size >= 100) {
    const oldest = projectRepoUrlCache.keys().next().value;
    if (oldest !== undefined) projectRepoUrlCache.delete(oldest);
  }
  projectRepoUrlCache.set(key, req);
  return req;
}
