export type BuiltinFlowStageId =
  | "plan"
  | "build"
  | "self_review"
  | "pr"
  | "code_review"
  | "cleanup";

export type FlowStageId = BuiltinFlowStageId | (string & {});

export type CustomStageMode = "doc_gate" | "action_gate";

export type FlowSkillChainMode = "prompt" | "direct_slash";

export interface FlowCustomStageSpec {
  id: string;
  label: string;
  short_label?: string | null;
  mode: CustomStageMode;
  doc_file?: string | null;
  skill?: string | null;
  prompt_hint?: string | null;
  allow_code_edits: boolean;
  skip_in_hotfix: boolean;
}

export interface RepoSkillInfo {
  name: string;
  invoke_token: string;
  source: string;
  description: string;
}

export interface FlowPipelineConfigTarget {
  projectId: string;
  worktreePath?: string | null;
}

export type FlowStageStatus =
  | "pending"
  | "active"
  | "awaiting_approval"
  | "done"
  | "skipped";

export type FlowSessionMode = "same_session" | "new_session";

export type FlowPresetId = "full" | "hotfix" | "refactor_docs";

export type BuildPolicy = "local" | "ci_only";

export type FlowStageKind =
  | "doc_gate"
  | "action_gate"
  | "external_action"
  | "workspace";

export type FlowDocRole =
  | "gate"
  | "optional_draft"
  | "append_log"
  | "summary"
  | "none";

export type FlowStageNote =
  | "creating_pr"
  | "drafting_pr"
  | "waiting_question"
  | "no_changes";

export const FLOW_STAGE_NOTE_CREATING_PR: FlowStageNote = "creating_pr";
export const FLOW_STAGE_NOTE_DRAFTING_PR: FlowStageNote = "drafting_pr";
export const FLOW_STAGE_NOTE_WAITING_QUESTION: FlowStageNote = "waiting_question";
export const FLOW_STAGE_NOTE_NO_CHANGES: FlowStageNote = "no_changes";

export type FlowBuildFileStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "untracked";

export interface FlowBuildFileStat {
  path: string;
  status: FlowBuildFileStatus;
  added_lines: number;
  deleted_lines: number;
  is_binary: boolean;
  untracked: boolean;
}

export interface FlowBuildSummary {
  base_branch: string;
  commit_count: number;
  dirty_count: number;
  total_files: number;
  total_added: number;
  total_deleted: number;
  truncated: boolean;
  files: FlowBuildFileStat[];
}

export interface FlowDetectedPr {
  pr_number: number;
  pr_url: string;
  is_draft: boolean;
}

export interface FlowStageDocInspection {
  needsFix: boolean;
  badge?: string;
  warningCount?: number;
}

export type FlowPromptKind =
  | "plan"
  | "plan_revise"
  | "build"
  | "self_review"
  | "self_review_fix"
  | "pr_draft"
  | "pr_create"
  | "code_review_fix"
  | "pr_summary"
  | "custom_stage"
  | "custom_stage_revise"
  | "sync_stage_doc";

export interface FlowCandidateDoc {
  relative_path: string;
  abs_path: string;
  updated_ms: number;
  size_bytes: number;
  title_preview?: string | null;
}

export type FlowReviewEventKind =
  | "requested"
  | "feedback_received"
  | "fix_dispatched"
  | "approved"
  | "merged";

export interface FlowReviewEvent {
  id: string;
  kind: FlowReviewEventKind;
  round: number;
  ts_ms: number;
  reviewers: string[];
  summary: string;
}

export interface FlowReviewTracker {
  current_round: number;
  request_count: number;
  feedback_count: number;
  fix_count: number;
  events: FlowReviewEvent[];
}

export interface FlowCleanupBundleResult {
  target_dir: string;
  exported_files: string[];
  readme_created: boolean;
}

export interface FlowCleanupCompleteResult {
  archive_dir?: string | null;
  bundle?: FlowCleanupBundleResult | null;
  flow_dir_removed: boolean;
}

export type FlowAutopilotStatus = "off" | "running" | "paused" | "completed";

export type FlowAutopilotPauseReason =
  | "human_decision"
  | "permission_pending"
  | "security_warning"
  | "no_changes"
  | "missing_doc"
  | "self_review_max_fixes"
  | "pr_not_detected"
  | "pr_is_draft"
  | "no_favorite_reviewers"
  | "team_review_disabled"
  | "review_request_failed"
  | "session_interrupted"
  | "dispatch_no_response"
  | "terminal_error"
  | "user_manual_jump"
  | "app_restarted"
  | "user_paused"
  | (string & {});

export interface FlowAutopilotState {
  enabled: boolean;
  status: FlowAutopilotStatus;
  pause_reason?: FlowAutopilotPauseReason | null;
  pause_detail?: string | null;
  auto_resumable: boolean;
  self_review_fix_attempts: number;
  review_requested_pr?: number | null;
  last_transition_ms?: number | null;
}

export interface FlowAutopilotCountdown {
  targetStage: FlowStageId;
  targetLabel: string;
  deadlineMs: number;
  actionKind: string;
}

export interface FlowStageRecord {
  status: FlowStageStatus;
  started_ms?: number | null;
  completed_ms?: number | null;
  doc_file?: string | null;
  doc_updated_ms?: number | null;
  doc_revision: number;
  session_mode?: FlowSessionMode | null;
  note?: string | null;
}

export interface FlowState {
  version: number;
  id: string;
  project_id: string;
  branch: string;
  goal: string;
  preset?: FlowPresetId;
  pipeline?: FlowStageId[] | null;
  custom_stages?: FlowCustomStageSpec[] | null;
  current_stage: FlowStageId;
  stages: Record<string, FlowStageRecord>;
  waiting_for_answer: boolean;
  pr_number?: number | null;
  pr_url?: string | null;
  review_tracker?: FlowReviewTracker;
  autopilot?: FlowAutopilotState;
  created_ms: number;
  updated_ms: number;
}

export interface FlowStageDocCheck {
  exists: boolean;
  non_empty: boolean;
  updated_ms?: number | null;
  abs_path?: string | null;
  state: FlowState;
}

export interface FlowInitOutput {
  state: FlowState;
  prompt_instruction: string;
  doc_path?: string | null;
}

export interface FlowPreparedPrompt {
  state: FlowState;
  prompt_instruction: string;
  doc_path?: string | null;
}

export interface FlowSaveDocOutput {
  abs_path: string;
  updated_ms: number;
  state: FlowState;
}

export interface FlowArchiveSummary {
  archive_id: string;
  project_id: string;
  project_name: string;
  branch: string;
  goal: string;
  pr_number?: number | null;
  pr_url?: string | null;
  pipeline?: FlowStageId[] | null;
  custom_stages?: FlowCustomStageSpec[] | null;
  created_ms: number;
  archived_ms: number;
  archive_dir: string;
  doc_files: string[];
  stages: Record<string, FlowStageRecord>;
}

export interface ActiveFlowWorkspace {
  worktreePath: string;
  projectId: string;
  projectName: string;
  branch: string;
  viewingStage: FlowStageId;
  browseAllFiles: boolean;
  editingDoc: boolean;
  docVersionTick: number;
  returnToZenInbox?: boolean;
  openedAtMs?: number;
}

export interface FlowPromoteTarget {
  projectId: string;
  projectName: string;
  worktreePath: string;
  branch: string;
  address: string | null;
}
