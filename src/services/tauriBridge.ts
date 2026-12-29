import { Channel, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { WorktreeRootMode } from "../types/worktreeStorage";
import type { FlowCustomStageSpec, FlowSkillChainMode } from "../types/flow";
import type {
  AppSettings,
  AttachResult,
  AutoApproveStatus,
  BgOverlayPayload,
  BootstrapConfig,
  DiffDetail,
  DownloadOutcome,
  GeminiBridgeStatus,
  HerdrHealth,
  IncludeResolveResult,
  OutlineSymbol,
  OverlayOpenCardEvent,
  PersistedBundle,
  PersistedUiState,
  ProjectConfig,
  RepoInspectInfo,
  StateBatchPayload,
  SymbolCacheStats,
  SymbolIndexStatus,
  SymbolMatch,
  TemplateInfo,
  TermClosedEvent,
  UpdateChannel,
  UpdateCheckResult,
  UpdateProgressEvent,
  WorkspaceTextSearchResult,
  WorktreeInfo,
} from "../types/domain";

export const isTauriRuntime = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function getInitialState(): Promise<StateBatchPayload> {
  return invoke<StateBatchPayload>("get_initial_state");
}

export async function getHerdrHealth(): Promise<HerdrHealth> {
  return invoke<HerdrHealth>("get_herdr_health");
}

export async function reconnectHerdr(): Promise<HerdrHealth> {
  return invoke<HerdrHealth>("reconnect_herdr");
}

export async function listTemplates(): Promise<TemplateInfo[]> {
  return invoke<TemplateInfo[]>("list_templates");
}

export async function loadPersistedBundle(): Promise<PersistedBundle> {
  return invoke<PersistedBundle>("load_persisted_bundle");
}

export async function saveUiState(uiState: PersistedUiState): Promise<void> {
  return invoke<void>("save_ui_state", { uiState });
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  return invoke<AppSettings>("save_settings", { settings });
}

export async function updateTraySummary(
  needsYou: number,
  ready: number,
  running: number
): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("update_tray_summary", { needsYou, ready, running });
}

export async function requestPreviewRefresh(address: string): Promise<void> {
  return invoke<void>("request_preview_refresh", { address });
}

export async function readTerminalScreenTail(
  address: string,
  lines = 28
): Promise<string[]> {
  return invoke<string[]>("read_terminal_screen_tail", { address, lines });
}

export async function windowMinimize(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("window_minimize");
}

export async function windowToggleMaximize(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("window_toggle_maximize");
}

export async function windowClose(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("window_close");
}

export async function windowStartDragging(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("window_start_dragging");
}

export async function openInExplorer(path: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("open_in_explorer", { path });
}

export interface TextFileContent {
  path: string;
  content: string;
  size_bytes: number;
  truncated: boolean;
  is_binary?: boolean;
}

export interface FileMatchItem {
  path: string;
  score: number;
}

export interface FileSearchResult {
  root_path: string;
  total_indexed: number;
  matches: FileMatchItem[];
  from_cache: boolean;
  match_mode?: "fuzzy" | "glob" | "regex" | string;
  regex_error?: string | null;
}

export async function warmProjectFileIndex(
  projectId: string,
  worktreePath?: string | null
): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("warm_project_file_index", {
    projectId,
    worktreePath: worktreePath ?? null,
  });
}

export async function searchProjectFiles(
  projectId: string,
  worktreePath: string | null,
  query: string,
  limit = 80,
  useRegex = false
): Promise<FileSearchResult> {
  return invoke<FileSearchResult>("search_project_files", {
    projectId,
    worktreePath,
    query,
    limit,
    useRegex,
  });
}

export async function readTextFile(path: string): Promise<TextFileContent> {
  return invoke<TextFileContent>("read_text_file", { path });
}

export async function readLocalImageDataUrl(
  baseFilePath: string,
  src: string,
  rootPath?: string | null
): Promise<string> {
  if (!isTauriRuntime()) return "";
  return invoke<string>("read_local_image_data_url", {
    baseFilePath,
    src,
    rootPath: rootPath ?? null,
  });
}

export async function openWithDefaultApp(path: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("open_with_default_app", { path });
}

export async function openInVsCode(path: string, line?: number): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("open_in_vscode", { path, line: line ?? null });
}

export async function searchWorkspaceText(params: {
  rootPath: string;
  query: string;
  useRegex?: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  maxResults?: number;
}): Promise<WorkspaceTextSearchResult> {
  return invoke<WorkspaceTextSearchResult>("search_workspace_text", {
    rootPath: params.rootPath,
    query: params.query,
    useRegex: Boolean(params.useRegex),
    caseSensitive: Boolean(params.caseSensitive),
    wholeWord: Boolean(params.wholeWord),
    maxResults: params.maxResults ?? 400,
  });
}

export async function warmProjectSymbolIndex(
  projectId: string,
  worktreePath?: string | null
): Promise<SymbolIndexStatus | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SymbolIndexStatus>("warm_project_symbol_index", {
    projectId,
    worktreePath: worktreePath ?? null,
  });
}

export async function getSymbolIndexStatus(
  projectId: string
): Promise<SymbolIndexStatus | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SymbolIndexStatus>("get_symbol_index_status", { projectId });
}

export async function getSymbolCacheStats(): Promise<SymbolCacheStats | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SymbolCacheStats>("get_symbol_cache_stats");
}

export async function lookupSymbolDefinitions(params: {
  projectId: string;
  worktreePath?: string | null;
  currentRelPath: string;
  currentLine: number;
  symbolName: string;
  qualifier?: string | null;
  limit?: number;
}): Promise<SymbolMatch[]> {
  if (!isTauriRuntime()) return [];
  return invoke<SymbolMatch[]>("lookup_symbol_definitions", {
    projectId: params.projectId,
    worktreePath: params.worktreePath ?? null,
    currentRelPath: params.currentRelPath,
    currentLine: params.currentLine,
    symbolName: params.symbolName,
    qualifier: params.qualifier ?? null,
    limit: params.limit ?? 25,
  });
}

export async function getFileSymbolOutline(
  absPath: string,
  relPath: string
): Promise<OutlineSymbol[]> {
  if (!isTauriRuntime()) return [];
  return invoke<OutlineSymbol[]>("get_file_symbol_outline", {
    absPath,
    relPath,
  });
}

export async function resolveIncludePath(
  rootPath: string,
  currentRelPath: string,
  includeTarget: string
): Promise<IncludeResolveResult | null> {
  if (!isTauriRuntime()) return null;
  return invoke<IncludeResolveResult | null>("resolve_include_path", {
    rootPath,
    currentRelPath,
    includeTarget,
  });
}

export async function setUiZoom(factor: number): Promise<number> {
  if (!isTauriRuntime()) return factor;
  return invoke<number>("set_ui_zoom", { factor });
}

export async function clearSymbolIndexCache(
  clearDisk = false
): Promise<SymbolCacheStats | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SymbolCacheStats>("clear_symbol_index_cache", { clearDisk });
}

export async function listenSymbolIndexProgress(
  cb: (payload: SymbolIndexStatus) => void
): Promise<UnlistenFn> {
  return listen<SymbolIndexStatus>("jjdr:symbol-index-progress", (e) =>
    cb(e.payload)
  );
}

export interface UpsertProjectPayload {
  id?: string;
  name: string;
  repo_path: string;
  color: string;
  default_branch?: string;
  default_agent?: string;
  verify_command?: string;
  build_policy?: "local" | "ci_only";
  flow_context_docs?: string[];
  flow_plan_skill?: string;
  flow_review_skill?: string;
  flow_pipeline?: string[];
  flow_custom_stages?: FlowCustomStageSpec[];
  flow_stage_skills?: Record<string, string>;
  flow_skill_chain_mode?: FlowSkillChainMode;
  bootstrap?: BootstrapConfig;
  group?: string;
  worktree_root_mode?: WorktreeRootMode;
  worktree_root_override?: string | null;
}

export async function inspectGitRepo(
  repoPath: string
): Promise<RepoInspectInfo> {
  return invoke<RepoInspectInfo>("inspect_git_repo", { repoPath });
}

export async function upsertProject(
  input: UpsertProjectPayload
): Promise<ProjectConfig[]> {
  return invoke<ProjectConfig[]>("upsert_project", { input });
}

export async function deleteProject(
  projectId: string
): Promise<ProjectConfig[]> {
  return invoke<ProjectConfig[]>("delete_project", { projectId });
}

export async function reorderProjects(
  orderedIds: string[]
): Promise<ProjectConfig[]> {
  return invoke<ProjectConfig[]>("reorder_projects", { orderedIds });
}

export async function listAllWorktrees(): Promise<
  Record<string, WorktreeInfo[]>
> {
  return invoke<Record<string, WorktreeInfo[]>>("list_all_worktrees");
}

export async function listProjectWorktrees(
  projectId: string
): Promise<WorktreeInfo[]> {
  return invoke<WorktreeInfo[]>("list_project_worktrees", { projectId });
}

export interface CreateWorktreePayload {
  project_id: string;
  branch_name: string;
  base_branch?: string;
  custom_dir?: string;
  launch_argv?: string[];
  initial_prompt?: string;
  session_name?: string;
  autonomous?: boolean;
  request_id?: string;
  flow_enabled?: boolean;
  flow_goal?: string;
  allow_low_space?: boolean;
}

export interface CreateWorktreeOutput {
  worktree_path: string;
  branch_name: string;
  bootstrap: {
    copied: string[];
    command_output?: string | null;
    warnings: string[];
  };
  terminal_address?: string | null;
}

export async function createWorktreeAndLaunch(
  input: CreateWorktreePayload
): Promise<CreateWorktreeOutput> {
  return invoke<CreateWorktreeOutput>("create_worktree_and_launch", { input });
}

export interface RemoveWorktreePayload {
  project_id: string;
  worktree_path: string;
  branch_name?: string;
  force: boolean;
  delete_branch: boolean;
  terminal_addresses: string[];
}

export async function teardownWorktree(
  input: RemoveWorktreePayload
): Promise<void> {
  return invoke<void>("teardown_worktree", { input });
}

export interface RenameBranchPayload {
  project_id: string;
  old_branch: string;
  new_branch: string;
}

export async function renameWorktreeBranch(
  input: RenameBranchPayload
): Promise<void> {
  return invoke<void>("rename_worktree_branch", { input });
}

export interface AttachWorktreeBranchPayload {
  project_id: string;
  worktree_path: string;
  branch_name: string;
  create_new: boolean;
}

export async function attachWorktreeBranch(
  input: AttachWorktreeBranchPayload
): Promise<string> {
  return invoke<string>("attach_worktree_branch", { input });
}

export async function fetchWorktreeDiff(
  projectId: string,
  worktreePath: string
): Promise<DiffDetail> {
  return invoke<DiffDetail>("fetch_worktree_diff", { projectId, worktreePath });
}

export interface LaunchSessionPayload {
  project_id?: string;
  cwd: string;
  branch?: string;
  argv: string[];
  initial_prompt?: string;
  name?: string;
  autonomous?: boolean;
  standalone?: boolean;
}

export async function launchSession(
  input: LaunchSessionPayload
): Promise<string> {
  return invoke<string>("launch_session", { input });
}

export async function sendTerminalText(
  address: string,
  text: string,
  force = false
): Promise<void> {
  return invoke<void>("send_terminal_text", { address, text, force });
}

export async function sendTerminalKeys(
  address: string,
  keys: string[]
): Promise<void> {
  return invoke<void>("send_terminal_keys", { address, keys });
}

export async function submitAiTerminalEnter(
  address: string,
  flushPasteBurst = false
): Promise<void> {
  return invoke<void>("submit_ai_terminal_enter", {
    address,
    flushPasteBurst,
  });
}

export async function approveTerminal(address: string): Promise<string[]> {
  return invoke<string[]>("approve_terminal", { address });
}

export const getAutoApproveStatus = (): Promise<AutoApproveStatus> =>
  invoke<AutoApproveStatus>("get_auto_approve_status");
export const setAutoApproveMode = (enabled: boolean): Promise<AutoApproveStatus> =>
  invoke<AutoApproveStatus>("set_auto_approve_mode", { enabled });
export const setCodexDaybreakAutoContinue = (enabled: boolean): Promise<AutoApproveStatus> =>
  invoke<AutoApproveStatus>("set_codex_daybreak_auto_continue", { enabled });
export const listenAutoApproveStatus = (cb: (payload: AutoApproveStatus) => void): Promise<UnlistenFn> =>
  listen<AutoApproveStatus>("jjdr:auto-approve-status", (e) => cb(e.payload));

export async function interruptTerminal(address: string): Promise<void> {
  return invoke<void>("interrupt_terminal", { address });
}

export async function killTerminal(
  address: string,
  remove = true
): Promise<void> {
  return invoke<void>("kill_terminal", { address, remove });
}

export async function attachTerminal(
  address: string,
  cols: number,
  rows: number,
  keepExisting = false,
  onBytes?: (bytes: Uint8Array) => void,
  resetStream = false
): Promise<AttachResult> {
  const onData = new Channel<ArrayBuffer>();
  onData.onmessage = (buf) => {
    if (!onBytes) return;
    if (buf instanceof ArrayBuffer) {
      onBytes(new Uint8Array(buf));
    } else if (ArrayBuffer.isView(buf)) {
      const view = buf as ArrayBufferView;
      onBytes(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    }
  };
  return invoke<AttachResult>("attach_terminal", {
    address,
    cols,
    rows,
    keepExisting,
    resetStream,
    onData,
  });
}

export async function ackTerminalBytes(
  channel: number,
  bytes: number
): Promise<void> {
  if (bytes <= 0) return;
  return invoke<void>("ack_terminal_bytes", { channel, bytes });
}

export async function detachTerminal(channel: number): Promise<void> {
  return invoke<void>("detach_terminal", { channel });
}

export async function writeTerminalInput(
  channel: number,
  data: string
): Promise<void> {
  return invoke<void>("write_terminal_input", { channel, data });
}

export async function resizeTerminal(
  channel: number,
  cols: number,
  rows: number
): Promise<void> {
  return invoke<void>("resize_terminal", { channel, cols, rows });
}

export async function focusTerminal(
  channel: number,
  focused: boolean
): Promise<void> {
  return invoke<void>("focus_terminal", { channel, focused });
}

export async function popoutExternalTerminal(address: string): Promise<void> {
  return invoke<void>("popout_external_terminal", { address });
}

export async function listenStateBatch(
  cb: (payload: StateBatchPayload) => void
): Promise<UnlistenFn> {
  return listen<StateBatchPayload>("jjdr:state-batch", (e) => cb(e.payload));
}

export async function listenTermClosed(
  cb: (payload: TermClosedEvent) => void
): Promise<UnlistenFn> {
  return listen<TermClosedEvent>("jjdr:term-closed", (e) => cb(e.payload));
}

export async function showBgOverlay(
  payload: BgOverlayPayload,
  forcePreview = false
): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("show_bg_overlay", { payload, forcePreview });
}

export async function hideBgOverlay(destroy = false): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("hide_bg_overlay", { destroy });
}

export async function dismissBgOverlay(
  stamp: string,
  collapseOnly = false
): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("dismiss_bg_overlay", { stamp, collapseOnly });
}

export async function getBgOverlayPayload(): Promise<BgOverlayPayload | null> {
  if (!isTauriRuntime()) return null;
  return invoke<BgOverlayPayload | null>("get_bg_overlay_payload");
}

export async function focusMainFromOverlay(
  cardKey: string,
  address: string
): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("focus_main_from_overlay", { cardKey, address });
}

export async function isMainVisibleOnScreen(): Promise<boolean> {
  if (!isTauriRuntime()) return !document.hidden && document.hasFocus();
  return invoke<boolean>("is_main_visible_on_screen").catch(
    () => !document.hidden && document.hasFocus()
  );
}

export async function listenBgOverlayUpdate(
  cb: (payload: BgOverlayPayload) => void
): Promise<UnlistenFn> {
  return listen<BgOverlayPayload>("jjdr:bg-overlay-update", (e) =>
    cb(e.payload)
  );
}

export async function listenBgOverlayClear(
  cb: () => void
): Promise<UnlistenFn> {
  return listen<void>("jjdr:bg-overlay-clear", () => cb());
}

export async function listenOverlayOpenCard(
  cb: (payload: OverlayOpenCardEvent) => void
): Promise<UnlistenFn> {
  return listen<OverlayOpenCardEvent>("jjdr:overlay-open-card", (e) =>
    cb(e.payload)
  );
}

export async function listenOverlayDismissed(
  cb: (stamp: string) => void
): Promise<UnlistenFn> {
  return listen<string>("jjdr:overlay-dismissed", (e) => cb(e.payload));
}

export interface WorktreeTeardownResultEvent {
  project_id: string;
  worktree_path: string;
  branch_name: string;
  ok: boolean;
  error?: string | null;
  worktrees?: WorktreeInfo[] | null;
}

export async function listenMainBgChanged(
  cb: (isBackground: boolean) => void
): Promise<UnlistenFn> {
  return listen<boolean>("jjdr:main-bg-changed", (e) => cb(e.payload));
}

export async function listenWorktreeTeardownResult(
  cb: (payload: WorktreeTeardownResultEvent) => void
): Promise<UnlistenFn> {
  return listen<WorktreeTeardownResultEvent>(
    "jjdr:worktree-teardown-result",
    (e) => cb(e.payload)
  );
}

export async function getAppVersion(): Promise<string> {
  if (!isTauriRuntime()) return "0.4.5";
  return invoke<string>("get_app_version");
}

export async function checkForUpdate(
  channel?: UpdateChannel
): Promise<UpdateCheckResult> {
  return invoke<UpdateCheckResult>("check_for_update", {
    channel: channel ?? "stable",
  });
}

export async function checkStableRollback(): Promise<UpdateCheckResult> {
  return invoke<UpdateCheckResult>("check_stable_rollback");
}

export async function downloadAndInstallUpdate(
  downloadUrl: string,
  assetName: string
): Promise<DownloadOutcome> {
  return invoke<DownloadOutcome>("download_and_install_update", {
    downloadUrl,
    assetName,
  });
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  return invoke<void>("open_external_url", { url });
}

export async function listenUpdateProgress(
  cb: (payload: UpdateProgressEvent) => void
): Promise<UnlistenFn> {
  return listen<UpdateProgressEvent>("jjdr:update-progress", (e) =>
    cb(e.payload)
  );
}

export async function getGeminiBridgeStatus(): Promise<GeminiBridgeStatus> {
  return invoke<GeminiBridgeStatus>("get_gemini_bridge_status");
}

export async function installGeminiBridgeHooks(): Promise<GeminiBridgeStatus> {
  return invoke<GeminiBridgeStatus>("install_gemini_bridge_hooks");
}

export async function uninstallGeminiBridgeHooks(): Promise<GeminiBridgeStatus> {
  return invoke<GeminiBridgeStatus>("uninstall_gemini_bridge_hooks");
}

export async function testGeminiBridgeEvent(
  eventName?: string
): Promise<GeminiBridgeStatus> {
  return invoke<GeminiBridgeStatus>("test_gemini_bridge_event", {
    eventName: eventName ?? null,
  });
}

export async function acknowledgeGeminiSession(address: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("acknowledge_gemini_session", { address });
}

export {
  ackAutoReviewJob,
  cancelAuthoredTeamReview,
  cancelAutoReviewJob,
  clearTeamDiagnostics,
  detectTeamGithubId,
  dismissPrReviewPrompt,
  getTeamDiagnostics,
  getTeamStatus,
  inspectPrForReviewRequest,
  inspectWorktreePushStatus,
  listAuthoredTeamReviews,
  listAutoReviewJobs,
  listMyAuthoredOpenPrs,
  listMyOpenPrs,
  listRepoReviewers,
  listenAutoReviewJobsChanged,
  listenTeamAuthoredChanged,
  listenTeamMyOpenPrsChanged,
  listenTeamStateChanged,
  listenTeamWorktreesDirty,
  pollGithubReviewsNow,
  rerequestAuthoredTeamReview,
  rerunAutoReviewAsRereview,
  searchGithubReviewers,
  submitTeamReviewRequest,
  testGithubAutoReviewConnection,
} from "./tauriTeamBridge";
