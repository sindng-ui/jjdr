import type { LiveActivityStage } from "../utils/liveDigest";
import type { WorktreeRootMode } from "./worktreeStorage";
import type { FlowCustomStageSpec, FlowSkillChainMode } from "./flow";

export interface StatusInfo {
  state: "idle" | "working" | "done" | "blocked" | "error" | string;
  app?: string | null;
  kind?: "permission" | "question" | "auth" | string | null;
  msg?: string | null;
  progress?: number | null;
  title?: string | null;
}

export interface ForegroundInfo {
  pid: number;
  name: string;
  argv: string[];
  cwd: string;
}

export interface TerminalInfo {
  address: string;
  name?: string | null;
  labels: Record<string, string>;
  argv: string[];
  cwd: string;
  state: "live" | "finished" | string;
  created_ms: number;
  finished_ms?: number | null;
  exit_code?: number | null;
  signal?: number | null;
  screen: string;
  cols: number;
  rows: number;
  status?: StatusInfo | null;
  status_ms?: number | null;
  turn: number;
  title: string;
  template?: string | null;
  keep: boolean;
  pid?: number | null;
  parent?: string | null;
  reason?: string | null;
  foreground?: ForegroundInfo | null;
}

export interface TerminalPreview {
  address: string;
  lines: string[];
  updated_ms: number;
}

export interface RuntimePerfStats {
  terminal_count: number;
  preview_count: number;
  attached_streams: number;
  file_index_projects: number;
  file_index_files: number;
  symbol_index_projects: number;
  symbol_index_ram_bytes: number;
  auto_review_jobs: number;
}

export interface HerdrHealth {
  connected: boolean;
  hc_found: boolean;
  version?: string | null;
  core_name?: string | null;
  error?: string | null;
  hint?: string | null;
}

export interface StateBatchPayload {
  full_sync: boolean;
  terminals: TerminalInfo[];
  removed_addresses: string[];
  previews: TerminalPreview[];
  health: HerdrHealth;
  seq: number;
}

export interface TemplateInfo {
  name: string;
  description: string;
}

export interface BootstrapConfig {
  copy_files: string[];
  setup_command?: string | null;
}

export interface ProjectConfig {
  id: string;
  name: string;
  repo_path: string;
  color: string;
  default_branch: string;
  default_agent: string;
  verify_command?: string | null;
  build_policy?: "local" | "ci_only" | null;
  flow_context_docs?: string[];
  flow_plan_skill?: string | null;
  flow_review_skill?: string | null;
  flow_pipeline?: string[];
  flow_custom_stages?: FlowCustomStageSpec[];
  flow_stage_skills?: Record<string, string>;
  flow_skill_chain_mode?: FlowSkillChainMode | null;
  bootstrap: BootstrapConfig;
  group: string;
  worktree_root_mode?: WorktreeRootMode | null;
  worktree_root_override?: string | null;
}

export interface WorktreeInfo {
  path: string;
  head: string;
  branch: string;
  is_main: boolean;
  is_bare: boolean;
  is_detached: boolean;
  is_merged: boolean;
  dirty_count: number;
  added_lines: number;
  deleted_lines: number;
  changed_files: string[];
  overlap_files: string[];
  rebase_branch?: string | null;
}

export interface DiffDetail {
  worktree_path: string;
  branch: string;
  stat_summary: string;
  diff_text: string;
  changed_files: string[];
}

export interface RepoInspectInfo {
  canonical_path: string;
  suggested_name: string;
  current_branch: string;
  default_branch: string;
  branches: string[];
  detected_env_files: string[];
  suggested_verify_commands: string[];
  suggested_setup_commands: string[];
}

export type ThemeId =
  | "aurora"
  | "lounge"
  | "nordic"
  | "botanical"
  | "velvet_plum"
  | "espresso_noir"
  | "kyoto_paper";
export type AppMode = "full" | "review_only";
export type RepolessCheckoutMode = "shallow_clone" | "gh_only";

export interface RepolessCacheStats {
  repo_count: number;
  worktree_count: number;
  total_bytes: number;
}
export type RadarDensity = "comfortable" | "balanced" | "compact";
export type RootCardMode = "header_chip" | "card" | "hidden";
export type BgOverlayPosition = "top_center" | "bottom_center" | "bottom_right";

export type ReviewModelTier = "high" | "medium" | "low";

export interface ReviewModelTierConfig {
  /** Optional AI CLI override (empty = inherit project default_agent). */
  agent: string;
  /** Optional model ID override (empty = CLI default model). */
  model: string;
  /**
   * Optional user-editable CLI option strings (e.g. `["--permission-mode auto"]`).
   * `undefined`/`null` uses built-in default flags for the resolved AI CLI.
   */
  cli_options?: string[] | null;
}

export interface TeamOrchestrationSettings {
  enabled: boolean;
  github_host_override: string;
  github_id_override: string;
  auto_review_paused: boolean;
  /** Whether this PC tracks outgoing authored PRs and shows review-comment popups (default true). */
  track_outgoing_prs?: boolean;
  poll_interval_secs: number;
  enabled_since_ms?: number | null;
  model_tier_high: ReviewModelTierConfig;
  model_tier_medium: ReviewModelTierConfig;
  model_tier_low: ReviewModelTierConfig;
  /** Legacy fields kept optional only for smooth one-way JSON migration in `normalizeTeamSettings`. */
  primary_agent?: string;
  primary_model?: string;
  fallback_agent?: string;
  fallback_model?: string;
  global_max_auto_review_workers: number;
  per_project_max_workers: number;
  ack_teardown_mode: "on_ack" | "immediate" | "manual" | string;
  review_prompt_template: string;
  rereview_prompt_template: string;
  comment_fix_prompt_template?: string;
  reject_excluded_labels: string[];
  reject_excluded_branches: string[];
  reject_disabled_project_ids: string[];
  reject_allowed_authors: string[];
  reject_blocked_authors: string[];
  reject_max_queue_size: number;
  watched_repo_urls?: string[];
  allow_repoless_auto_review?: boolean;
  repoless_checkout_mode?: RepolessCheckoutMode;
  auto_sparse_skip_large_dirs?: boolean;
  worktree_sparse_exclude_paths?: string[];
}

export type TeamReviewRole = "both" | "outgoing_only" | "receiving_only";

export interface GithubReviewerCandidate {
  login: string;
  name?: string | null;
  avatar_url?: string | null;
  source: "collaborator" | "assignee" | "search" | string;
  already_requested: boolean;
}

export interface TeamStatusSnapshot {
  enabled: boolean;
  state: "disabled" | "active" | "paused" | "error" | string;
  github_id?: string | null;
  watched_repos: string[];
  poll_interval_secs: number;
  last_poll_ms?: number | null;
  etag_hit_count: number;
  total_poll_requests: number;
  rate_limit_remaining?: number | null;
  rate_limit_reset_ms?: number | null;
  last_error?: string | null;
}

export interface TeamDiagnosticEvent {
  ts_ms: number;
  source:
    | "poller"
    | "orchestrator"
    | "monitor"
    | "launcher"
    | "author"
    | "auto_approve"
    | "system"
    | string;
  kind:
    | "skipped"
    | "rerequested"
    | "cancelled"
    | "completed"
    | "failed"
    | "fallback"
    | "zombie_recovered"
    | "authored_recovered"
    | "retry_scheduled"
    | "stalled"
    | "system"
    | "warn"
    | string;
  repo_url: string;
  pr_number: number;
  reason: string;
  detail?: string | null;
}

export interface CliPreflightCheck {
  tier: "high" | "medium" | "low" | string;
  agent: string;
  available: boolean;
  detail?: string | null;
}

export interface GithubTestResult {
  ok: boolean;
  latency_ms: number;
  github_id?: string | null;
  api_host?: string | null;
  watched_repos_count: number;
  rate_limit_remaining?: number | null;
  error?: string | null;
  server_clock_skew_secs?: number | null;
  cli_checks?: CliPreflightCheck[];
  repoless_cache_origin_issues?: number;
  authenticated_hosts?: string[];
}

export type AutoReviewJobPhase =
  | "queued"
  | "creating_wt"
  | "reviewing"
  | "ready_for_ack"
  | "acked"
  | "cleaning_up"
  | "failed";

export interface AutoReviewJob {
  request_id: string;
  repo_url: string;
  project_id: string;
  project_name: string;
  repo_path: string;
  pr_number: number;
  pr_url: string;
  pr_title: string;
  base_branch: string;
  head_branch: string;
  head_sha: string;
  author_id: string;
  worktree_path?: string | null;
  report_path?: string | null;
  terminal_address?: string | null;
  agent_id: string;
  model: string;
  phase: AutoReviewJobPhase;
  fallback_used: boolean;
  resume_attempts: number;
  last_error?: string | null;
  created_ms: number;
  updated_ms: number;
  is_rereview?: boolean;
  review_round?: number;
  previous_reviewed_sha?: string | null;
  requested_at_ms?: number;
  review_verified?: boolean | null;
  completion_evidence?: "gh_and_md" | "gh_only" | "md_only" | string | null;
  requested_tier?: ReviewModelTier;
  actual_tier?: ReviewModelTier;
  review_started_ms?: number | null;
  review_duration_ms?: number | null;
  cleanup_stage?:
    | "stopping_session"
    | "deleting_worktree"
    | "retrying_delete"
    | "delete_failed"
    | string
    | null;
  cleanup_worktree_path?: string | null;
  retry_count?: number;
  next_retry_ms?: number | null;
  ready_for_ack_since_ms?: number | null;
}

export interface PromptPreset {
  id: string;
  label: string;
  prompt: string;
}

export interface ShellFavoritePath {
  id: string;
  label: string;
  path: string;
}

export type AutoApproveScope = "auto_review_only" | "all";

export interface AutoApproveStatus {
  enabled: boolean;
  approved_count: number;
  keep_awake?: boolean;
  revision?: number;
  codex_daybreak_auto_continue?: boolean;
  scope?: AutoApproveScope;
}

export type UpdateChannel = "stable" | "beta";
export type CodexYoloMode = "bypass" | "workspace_write";

export interface AppSettings {
  theme: ThemeId;
  app_mode?: AppMode;
  radar_density: RadarDensity;
  root_card_mode?: RootCardMode;
  stuck_minutes: number;
  notify_on_blocked: boolean;
  notify_on_done: boolean;
  show_merge_overlap: boolean;
  bg_overlay_enabled?: boolean;
  bg_overlay_position?: BgOverlayPosition;
  bg_overlay_duration_secs?: number;
  prompt_presets?: PromptPreset[];
  skipped_update_version?: string | null;
  update_channel?: UpdateChannel;
  codex_yolo_mode?: CodexYoloMode;
  symbol_index_enabled?: boolean;
  terminal_scrollback_lines?: number;
  terminal_attach_history_lines?: number;
  bg_power_save_enabled?: boolean;
  low_power_animations?: boolean;
  shell_favorites?: ShellFavoritePath[];
  worktree_root_dir?: string | null;
  worktree_root_apply_to_auto_review?: boolean;
  hdd_low_io_mode?: boolean;
  team?: TeamOrchestrationSettings;
}

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_name: string;
  release_notes: string;
  release_url: string;
  published_at?: string | null;
  asset_name?: string | null;
  asset_download_url?: string | null;
  asset_size_bytes?: number | null;
  is_prerelease?: boolean;
  channel?: UpdateChannel;
  is_rollback?: boolean;
}

export interface UpdateProgressEvent {
  stage: "downloading" | "launching" | "done" | "error" | string;
  downloaded_bytes: number;
  total_bytes?: number | null;
  percent?: number | null;
  message?: string | null;
}

export interface DownloadOutcome {
  file_path: string;
  bytes_written: number;
  dry_run: boolean;
}

export interface GeminiTransitionEntry {
  ts_ms: number;
  source: string;
  event: string;
  from_state: string;
  to_state: string;
  turn: number;
  note?: string;
}

export interface GeminiSessionDiagnostic {
  address: string;
  mode: "hook" | "screen" | "untracked" | string;
  state: string;
  turn: number;
  last_event_name: string;
  last_event_ms?: number | null;
  acked_locked: boolean;
  title_signal?: "working" | "action_required" | "ready" | "unknown" | string;
  pending_done_verify?: boolean;
  recent_transitions?: GeminiTransitionEntry[];
}

export interface GeminiBridgeStatus {
  running: boolean;
  port: number;
  hooks_installed: boolean;
  settings_path: string;
  endpoint_path: string;
  events_received: number;
  last_event_ms?: number | null;
  last_event_name?: string | null;
  last_matched_terminal?: string | null;
  active_gemini_terminals: number;
  sessions?: GeminiSessionDiagnostic[];
}

export type LivingPillMode = "pill" | "alert" | "expanded";

export interface PillSmartChip {
  id: string;
  label: string;
  text?: string | null;
  keys?: string[] | null;
  tone: string;
}

export interface PillMiniSession {
  card_key: string;
  address: string;
  title: string;
  project_color: string;
  digest: string;
  elapsed_label: string;
}

export interface PillMiniReview {
  pr_number: number;
  title: string;
  direction: "outgoing" | "incoming" | string;
  status_label: string;
  elapsed_label?: string;
  url: string;
  worktree_path?: string | null;
  tone: string;
}

export interface OverlayActionSentEvent {
  address: string;
  text?: string | null;
  keys?: string[] | null;
}

export interface BgOverlayPayload {
  mode?: LivingPillMode;
  card_key: string;
  address: string;
  bucket: string;
  badge: string;
  project_name: string;
  project_color: string;
  branch: string;
  agent_label: string;
  message: string;
  pending_count: number;
  is_approval: boolean;
  position: BgOverlayPosition;
  theme: ThemeId;
  stamp: string;
  is_preview?: boolean;
  duration_secs?: number;
  running_count?: number;
  needs_you_count?: number;
  ready_count?: number;
  outgoing_pr_count?: number;
  incoming_review_count?: number;
  review_attention?: boolean;
  smart_chips?: PillSmartChip[];
  can_quick_reply?: boolean;
  running_items?: PillMiniSession[];
  review_items?: PillMiniReview[];
  low_power_animations?: boolean;
}

export interface OverlayOpenCardEvent {
  card_key: string;
  address: string;
}

export type MissionKind = "dev" | "review" | "fix" | "refactor";

export interface WorktreeCardMeta {
  display_name?: string | null;
  note?: string | null;
  mission_kind?: MissionKind | null;
  pr_number?: number | null;
  pr_url?: string | null;
  /** When true, suppresses auto-detected PR `#xxx` prefix badge on this worktree card. */
  pr_badge_hidden?: boolean | null;
}

export interface AutoMissionInfo {
  kind?: MissionKind | null;
  prNumber?: number | null;
  prUrl?: string | null;
  source: "prompt" | "preview" | "branch";
  updatedAt: number;
}

export interface AckedSessionSnapshot {
  turn: number;
  digest: string;
}

export interface PersistedUiState {
  view_mode: "attention" | "matrix" | string;
  selected_terminal?: string | null;
  attached_terminal?: string | null;
  active_group: string;
  ack_turns: Record<string, number>;
  acked_snapshots?: Record<string, AckedSessionSnapshot>;
  queued_prompts: Record<string, string[]>;
  last_agent_by_worktree: Record<string, string[]>;
  terminal_width_px?: number | null;
  worktree_meta?: Record<string, WorktreeCardMeta>;
  worktree_order_by_project?: Record<string, string[]>;
}

export interface PersistedBundle {
  projects: ProjectConfig[];
  ui_state: PersistedUiState;
  settings: AppSettings;
}

export interface AttachResult {
  channel: number;
  terminal: TerminalInfo;
  resize_notifications: boolean;
}

export interface TermDataEvent {
  channel: number;
  address: string;
  data_b64: string;
}

export interface TermClosedEvent {
  channel: number;
  address: string;
}

export type AttentionBucket = "needs_you" | "ready" | "running" | "idle";

export interface EnrichedSession {
  address: string;
  terminal: TerminalInfo;
  bucket: AttentionBucket;
  priorityScore: number;
  isStuck: boolean;
  stuckMinutes: number;
  unackedDone: boolean;
  projectId: string | null;
  projectName: string;
  projectColor: string;
  projectGroup: string;
  worktreePath: string;
  branch: string;
  worktree: WorktreeInfo | null;
  previewLines: string[];
  /** Pre-computed single-line live activity digest extracted in Web Worker (zero UI-thread regex work) */
  liveDigest?: string | null;
  /** Pre-computed tool/activity stage micro-label paired with `liveDigest` */
  liveDigestStage?: LiveActivityStage | null;
  queuedCount: number;
  agentLabel: string;
  elapsedMs: number;
  /** Number of live sessions sharing this worktree card (used by Queue mode) */
  worktreeSessionCount?: number;
}

export interface MatrixWorktreeCell {
  worktree: WorktreeInfo;
  sessions: EnrichedSession[];
  topBucket: AttentionBucket;
}

export interface MatrixProjectLane {
  project: ProjectConfig;
  cells: MatrixWorktreeCell[];
}

export interface DashboardCounts {
  needsYou: number;
  ready: number;
  running: number;
  idle: number;
  total: number;
}

export interface DashboardWorkerResult {
  allSessions: EnrichedSession[];
  sessions: EnrichedSession[];
  byBucket: Record<AttentionBucket, EnrichedSession[]>;
  /** Unfiltered global running cards matching `globalCounts.running` 1:1 (for TopBar Run popover). */
  globalRunning: EnrichedSession[];
  matrixLanes: MatrixProjectLane[];
  unassignedSessions: EnrichedSession[];
  counts: DashboardCounts;
  globalCounts: DashboardCounts;
  groups: string[];
}

export type ReviewAssignmentStatus =
  | "requested"
  | "approved"
  | "changes_requested"
  | "commented"
  | "dismissed";

export interface ReviewRequestPayload {
  request_id: string;
  repo_url: string;
  pr_number: number;
  pr_url: string;
  pr_title: string;
  base_branch: string;
  head_branch: string;
  head_sha: string;
  author_id: string;
  created_ms: number;
  updated_ms?: number;
  is_draft?: boolean;
  labels?: string[];
  is_rereview?: boolean;
  review_round?: number;
  previous_reviewed_sha?: string | null;
  requested_at_ms?: number;
  review_verified?: boolean | null;
  completion_evidence?: "gh_and_md" | "gh_only" | "md_only" | string | null;
  requested_tier?: ReviewModelTier;
  has_unrequested_new_commit?: boolean;
}

export interface ReviewAssignmentView {
  request_id: string;
  reviewer_id: string;
  status: ReviewAssignmentStatus;
  detail?: string | null;
  updated_ms: number;
  requested_at_ms?: number;
  requested_tier?: ReviewModelTier | null;
}

export interface WorktreePushStatus {
  dirty_count: number;
  ahead_count: number;
  local_head_sha: string;
  remote_pr_head_sha: string;
  pushed: boolean;
}

export interface MyAuthoredOpenPr {
  repo_url: string;
  project_ids: string[];
  pr_number: number;
  pr_url: string;
  pr_title: string;
  head_branch: string;
  author_id: string;
  updated_ms: number;
}

export interface ReviewRequestWithAssignments {
  request: ReviewRequestPayload;
  assignments: ReviewAssignmentView[];
}

export interface PrReviewCandidate {
  repo_url: string;
  project_id: string;
  project_name: string;
  worktree_path: string;
  pr_number: number;
  pr_url: string;
  pr_title: string;
  base_branch: string;
  head_branch: string;
  head_sha: string;
  author_id: string;
  is_draft: boolean;
  created_at_ms?: number | null;
  already_requested_reviewers: string[];
  eligible_for_auto_prompt: boolean;
  skip_reason?: string | null;
}

export interface SubmitTeamReviewInput {
  project_id: string;
  worktree_path: string;
  repo_url: string;
  pr_number: number;
  pr_url: string;
  pr_title: string;
  base_branch: string;
  head_branch: string;
  head_sha: string;
  reviewer_ids: string[];
  reviewer_tiers?: Record<string, ReviewModelTier>;
}

export interface SubmitTeamReviewResult {
  reviewers_sent: string[];
  skipped_reviewers?: string[];
  failed_reviewers?: string[];
  gh_assigned: boolean;
  gh_error?: string | null;
}

export interface RerequestTeamReviewResult {
  reviewers_sent: string[];
  skipped_reviewers: string[];
  failed_reviewers?: string[];
  warning?: string | null;
  head_sha_short: string;
}

export interface MyOpenPrItem {
  pr_number: number;
  pr_url: string;
  pr_title: string;
  base_branch: string;
  head_branch: string;
  head_sha: string;
  is_draft: boolean;
  updated_at: string;
  already_requested_reviewers: string[];
}

export type SymbolKind =
  | "namespace"
  | "class"
  | "struct"
  | "interface"
  | "record"
  | "enum"
  | "method"
  | "function"
  | "constructor"
  | "property"
  | "delegate"
  | "event"
  | "type_alias"
  | "macro"
  | "trait"
  | "module"
  | "constant"
  | "field"
  | "enum_member";

export interface SymbolMatch {
  name: string;
  scope: string;
  kind: SymbolKind;
  relative_path: string;
  line: number;
  col: number;
  is_definition: boolean;
  is_partial: boolean;
  score: number;
  preview: string;
}

export interface OutlineSymbol {
  name: string;
  scope: string;
  kind: SymbolKind;
  line: number;
  end_line?: number;
  col: number;
  is_definition: boolean;
}

export interface SymbolIndexStatus {
  project_id: string;
  state: "disabled" | "idle" | "loading_cache" | "indexing" | "ready" | "cancelled" | "error" | string;
  indexed_files: number;
  total_files: number;
  symbol_count: number;
  from_cache: boolean;
  estimated_ram_bytes: number;
  elapsed_ms: number;
  error?: string | null;
}

export interface SymbolCacheStats {
  ram_projects: number;
  ram_symbols: number;
  ram_estimated_bytes: number;
  disk_cache_files: number;
  disk_cache_bytes: number;
  active_jobs: number;
}

export interface IncludeResolveResult {
  relative_path: string;
  absolute_path: string;
}

export interface WorkspaceTextMatch {
  relative_path: string;
  line: number;
  col: number;
  line_text: string;
}

export interface WorkspaceTextSearchResult {
  root_path: string;
  matches: WorkspaceTextMatch[];
  truncated: boolean;
  elapsed_ms: number;
  regex_error?: string | null;
}
