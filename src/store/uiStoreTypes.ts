import type {
  AutoApproveScope,
  EnrichedSession,
  PrReviewCandidate,
  ProjectConfig,
  UpdateCheckResult,
  WorktreeInfo,
} from "../types/domain";
import type { TabSplitEntry, TerminalSlot } from "../utils/terminalSplit";
import type { AutoReviewTimeoutAlert } from "../utils/autoReviewTimeout";
import type {
  PendingAutoRerequest,
  ReviewFixDispatchContext,
} from "../utils/autoRerequest";
import type { QuickOpenMode, ShortcutGuideTabId } from "../types/codeIntelligence";

export type ViewMode = "radar" | "queue" | "zen" | "reviews";
export type ZenModeTab = "inbox" | "dispatch";
export type ZenDispatchStep = "pick_project" | "pick_action" | "browse_worker";
export type StandaloneShellModalMode = "pick" | "manage" | null;

export interface QuickDispatchTarget {
  projectId?: string;
  worktreePath?: string;
  initialPrompt?: string;
  heading?: string;
  reviewFixContext?: ReviewFixDispatchContext;
}

export interface ZenHiredSoloState {
  cardKey: string;
  projectId: string;
  worktreePath: string;
  branchName: string;
  address: string | null;
  confirmed: boolean;
}

export interface ZenHiringState {
  projectId: string;
  projectName: string;
  projectColor: string;
  branchName: string;
  startedAt: number;
}

export interface DiffModalTarget {
  projectId: string;
  worktreePath: string;
  branch: string;
}

export interface TeardownModalTarget {
  projectId: string;
  worktreePath: string;
  branch: string;
  isMerged: boolean;
  dirtyCount: number;
  terminalAddresses: string[];
}

export interface LaunchModalTarget {
  projectId?: string;
  cwd: string;
  branch?: string;
  defaultAgent?: string;
}

export interface EditWorktreeTarget {
  projectId: string;
  worktreePath: string;
  branch: string;
  isMain: boolean;
  isDetached?: boolean;
  headSha?: string;
  rebaseBranch?: string | null;
  sessionBranchHint?: string | null;
  focusBranchRecovery?: boolean;
}

export interface WorktreeContextMenuTarget {
  x: number;
  y: number;
  cardKey: string;
  project: ProjectConfig;
  worktree: WorktreeInfo;
  sessions: EnrichedSession[];
}

export interface MarkdownViewerTarget {
  absolutePath: string;
  relativePath: string;
  projectName: string;
  rootPath: string;
}

export interface CodeViewerTarget {
  absolutePath: string;
  relativePath: string;
  projectName: string;
  rootPath: string;
  projectId?: string;
  repoPath?: string;
  initialLine?: number;
  initialCol?: number;
}

export type LastDocTarget =
  | { kind: "code"; target: CodeViewerTarget }
  | { kind: "markdown"; target: MarkdownViewerTarget };

export interface CardGrabState {
  projectId: string;
  sourceKey: string;
  sourceNormPath: string;
  targetKey: string;
  targetNormPath: string;
}

export interface ReviewPickerTarget {
  candidate: PrReviewCandidate;
  replaceRequestId?: string;
  replaceReviewerId?: string;
  maxReviewers?: number;
}

export interface ReviewCommentAlert {
  id: string;
  repoUrl: string;
  prNumber: number;
  prUrl: string;
  prTitle: string;
  headBranch: string;
  reviewerId: string;
  status: "commented" | "approved" | "changes_requested";
  detail?: string | null;
  updatedMs: number;
}

export type SettingsTabId =
  | "appearance"
  | "general"
  | "ai"
  | "bridges"
  | "team"
  | "storage"
  | "performance"
  | "system";

export interface SelectCardAndAttachPatch {
  cardKey?: string | null;
  address?: string | null;
  attach?: boolean;
  detachToEmpty?: boolean;
  closeDrawer?: boolean;
  focusTerminal?: boolean;
  remember?: boolean;
  clearProjectFilter?: boolean;
}

export interface BoardFocusSnapshot {
  selectedCardKey: string | null;
  selectedAddress: string | null;
  attachedAddress: string | null;
  terminalDrawerOpen: boolean;
  radarGlancePinned?: boolean;
}

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface UiStoreState {
  startupReady: boolean;
  mainInBackground: boolean;
  companionMode: boolean;
  alwaysOnTop: boolean;
  uiZoomFactor: number;
  terminalFontSize: number;
  viewMode: ViewMode;
  leftNavRailOpen: boolean;
  quickDispatchTarget: QuickDispatchTarget | null;
  recapModalOpen: boolean;
  radarNavWidthPx: number;
  radarQuietStandby: boolean;
  activeGroup: string;
  selectedProjectId: string | null;
  searchQuery: string;
  selectedCardKey: string | null;
  selectedAddress: string | null;
  hoveredAddress: string | null;
  attachedAddress: string | null;
  terminalDrawerOpen: boolean;
  radarGlancePinned: boolean;
  savedBoardFocus: BoardFocusSnapshot | null;
  terminalWidthPx: number | null;
  terminalFocusNonce: number;
  splitFocusNonce: number;
  focusedTerminalSlot: TerminalSlot;
  splitPaneRatio: number;
  splitHorizontalRatio: number;
  tabSplitsByPrimary: Record<string, TabSplitEntry>;
  lastTerminalSubmit: { address: string; atMs: number } | null;
  zenSkipNonce: number;
  zenPrevNonce: number;
  zenApproveNonce: number;
  zenModeTab: ZenModeTab;
  zenReviewSettingsOpen: boolean;
  zenDispatchStep: ZenDispatchStep;
  zenDispatchProjectId: string | null;
  zenRecentAckedAt: Record<string, number>;
  zenHiredSolo: ZenHiredSoloState | null;
  zenHiringState: ZenHiringState | null;
  zenDismissedStamps: Record<string, string>;
  lastSessionByCardKey: Record<string, string>;
  collapsedProjects: Record<string, boolean>;
  idleCollapsed: boolean;
  commandPaletteOpen: boolean;
  quickFileOpen: boolean;
  quickOpenInitialMode: QuickOpenMode;
  workspaceSearchOpen: boolean;
  shortcutGuideOpen: boolean;
  shortcutGuideTab: ShortcutGuideTabId;
  codeViewerDocked: boolean;
  docTerminalSplitMode: boolean;
  lastDocTarget: LastDocTarget | null;
  markdownViewerTarget: MarkdownViewerTarget | null;
  codeViewerTarget: CodeViewerTarget | null;
  cardGrabState: CardGrabState | null;
  projectModalProject: ProjectConfig | "new" | null;
  createWorktreeProjectId: string | null;
  editWorktreeTarget: EditWorktreeTarget | null;
  contextMenu: WorktreeContextMenuTarget | null;
  diffTarget: DiffModalTarget | null;
  teardownTarget: TeardownModalTarget | null;
  launchTarget: LaunchModalTarget | null;
  settingsOpen: boolean;
  settingsTab: SettingsTabId;
  settingsScrollTarget: string | null;
  pendingPrReviewPrompt: PrReviewCandidate | null;
  reviewPickerTarget: ReviewPickerTarget | null;
  manualReviewModalOpen: boolean;
  standaloneShellModalMode: StandaloneShellModalMode;
  dismissedAuthoredReviewIds: Record<string, true>;
  reviewCommentAlerts: ReviewCommentAlert[];
  appVersion: string | null;
  updateInfo: UpdateCheckResult | null;
  updateModalOpen: boolean;
  updateModalBusy: boolean;
  toast: {
    message: string;
    kind: "info" | "error" | "success";
    action?: ToastAction;
  } | null;

  setUiZoomFactor: (factor: number) => void;
  setTerminalFontSize: (size: number) => void;
  setViewMode: (mode: ViewMode) => void;
  setLeftNavRailOpen: (open: boolean) => void;
  toggleLeftNavRail: () => void;
  openQuickDispatch: (target?: QuickDispatchTarget) => void;
  closeQuickDispatch: () => void;
  setRecapModalOpen: (open: boolean) => void;
  setRadarNavWidthPx: (widthPx: number) => void;
  setRadarQuietStandby: (enabled: boolean) => void;
  toggleRadarQuietStandby: () => void;
  completeStartupRouting: (tab?: ZenModeTab) => void;
  toggleViewMode: () => void;
  setActiveGroup: (group: string) => void;
  setSelectedProjectId: (id: string | null) => void;
  toggleSelectedProjectId: (id: string) => void;
  clearFilters: () => void;
  setSearchQuery: (q: string) => void;
  setSelectedCardKey: (key: string | null) => void;
  setSelectedAddress: (addr: string | null) => void;
  setHoveredAddress: (addr: string | null) => void;
  setAttachedAddress: (addr: string | null) => void;
  selectCardAndAttach: (patch: SelectCardAndAttachPatch) => void;
  setTerminalDrawerOpen: (open: boolean) => void;
  detachToEmptyDrawer: () => void;
  closeTerminalDrawer: (opts?: { pinRadarGlance?: boolean }) => void;
  setTerminalWidthPx: (widthPx: number | null) => void;
  requestTerminalFocus: () => void;
  requestSplitFocus: () => void;
  setFocusedTerminalSlot: (slot: TerminalSlot) => void;
  setSplitPaneRatio: (ratio: number) => void;
  setSplitHorizontalRatio: (ratio: number) => void;
  setTabSplit: (primaryAddress: string, entry: TabSplitEntry) => void;
  clearTabSplit: (primaryAddress: string) => void;
  pruneTabSplits: (removedAddresses: string[]) => void;
  perfHudOpen: boolean;
  setPerfHudOpen: (open: boolean) => void;
  togglePerfHud: () => void;
  recordTerminalSubmit: (address: string) => void;
  requestZenSkip: () => void;
  requestZenPrev: () => void;
  requestZenApprove: () => void;
  setZenModeTab: (tab: ZenModeTab) => void;
  setZenReviewSettingsOpen: (open: boolean) => void;
  openZenDispatch: (projectId?: string | null) => void;
  openZenReviews: () => void;
  openZenReviewSettings: () => void;
  setZenDispatchStep: (step: ZenDispatchStep) => void;
  setZenDispatchProjectId: (projectId: string | null) => void;
  returnToZenInbox: () => void;
  recordZenAcked: (cardKey: string, nowMs?: number) => void;
  landZenHiredWorker: (target: Omit<ZenHiredSoloState, "confirmed">) => void;
  confirmZenHiredSolo: () => void;
  clearZenHiredSolo: () => void;
  setZenHiringState: (state: ZenHiringState | null) => void;
  dismissZenCardStamp: (cardKey: string, stamp: string) => void;
  rememberCardSession: (cardKey: string, addr: string) => void;
  toggleProjectCollapsed: (projectId: string) => void;
  toggleIdleCollapsed: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setQuickFileOpen: (open: boolean) => void;
  openQuickOpen: (mode?: QuickOpenMode) => void;
  setWorkspaceSearchOpen: (open: boolean) => void;
  setShortcutGuideOpen: (open: boolean) => void;
  openShortcutGuide: (tab?: ShortcutGuideTabId) => void;
  setCodeViewerDocked: (docked: boolean) => void;
  toggleCodeViewerDocked: () => void;
  setDocTerminalSplitMode: (open: boolean) => void;
  setMarkdownViewerTarget: (t: MarkdownViewerTarget | null) => void;
  setCodeViewerTarget: (t: CodeViewerTarget | null) => void;
  setCardGrabState: (state: CardGrabState | null) => void;
  setProjectModalProject: (p: ProjectConfig | "new" | null) => void;
  setCreateWorktreeProjectId: (id: string | null) => void;
  setEditWorktreeTarget: (t: EditWorktreeTarget | null) => void;
  setContextMenu: (m: WorktreeContextMenuTarget | null) => void;
  setDiffTarget: (t: DiffModalTarget | null) => void;
  setTeardownTarget: (t: TeardownModalTarget | null) => void;
  setLaunchTarget: (t: LaunchModalTarget | null) => void;
  setSettingsOpen: (open: boolean) => void;
  openSettingsAt: (tab: SettingsTabId, scrollTarget?: string | null) => void;
  clearSettingsScrollTarget: () => void;
  setPendingPrReviewPrompt: (candidate: PrReviewCandidate | null) => void;
  setReviewPickerTarget: (target: ReviewPickerTarget | null) => void;
  setManualReviewModalOpen: (open: boolean) => void;
  openStandaloneShellModal: (mode?: "pick" | "manage") => void;
  closeStandaloneShellModal: () => void;
  dismissAuthoredReview: (requestIds: string | string[]) => void;
  undismissAuthoredReviewByPr: (repoUrl: string, prNumber: number) => void;
  clearDismissedAuthoredReviews: () => void;
  enqueueReviewCommentAlerts: (alerts: ReviewCommentAlert[]) => void;
  dismissReviewCommentAlert: (id?: string) => void;
  clearReviewCommentAlerts: () => void;
  setAppVersion: (version: string | null) => void;
  setUpdateInfo: (info: UpdateCheckResult | null) => void;
  setUpdateModalOpen: (open: boolean) => void;
  setUpdateModalBusy: (busy: boolean) => void;
  openUpdateModal: (info: UpdateCheckResult) => void;
  showToast: (
    message: string,
    kind?: "info" | "error" | "success",
    durationMs?: number,
    action?: ToastAction
  ) => void;
  clearToast: () => void;
  setMainInBackground: (inBackground: boolean) => void;
  setCompanionMode: (companionMode: boolean) => void;
  setAlwaysOnTop: (alwaysOnTop: boolean) => void;
  clearAllTabSplits: () => void;
  radarBulkSelectMode: boolean;
  radarSelectedWorktreeKeys: Record<string, true>;
  batchTeardownTargets: TeardownModalTarget[] | null;
  toggleRadarBulkSelectMode: () => void;
  toggleRadarBulkWorktree: (cardKey: string) => void;
  setRadarBulkWorktrees: (cardKeys: string[]) => void;
  clearRadarBulkSelection: () => void;
  openBatchTeardownModal: (targets: TeardownModalTarget[]) => void;
  closeBatchTeardownModal: () => void;
  autoReviewTimeoutAlerts: AutoReviewTimeoutAlert[];
  pushAutoReviewTimeoutAlert: (alert: AutoReviewTimeoutAlert) => void;
  dismissAutoReviewTimeoutAlert: (id?: string) => void;
  clearAutoReviewTimeoutAlerts: () => void;
  autoApproveEnabled: boolean;
  autoApproveCount: number;
  autoApproveRevision: number;
  codexDaybreakAutoContinue: boolean;
  autoApproveScope: AutoApproveScope;
  setAutoApproveStatus: (status: {
    enabled: boolean;
    approved_count: number;
    revision?: number;
    codex_daybreak_auto_continue?: boolean;
    scope?: AutoApproveScope;
  }) => void;
  pendingAutoRerequests: Record<string, PendingAutoRerequest>;
  upsertPendingAutoRerequest: (item: PendingAutoRerequest) => void;
  upsertPendingAutoRerequests: (items: PendingAutoRerequest[]) => void;
  updatePendingAutoRerequest: (
    id: string,
    patch: Partial<PendingAutoRerequest>
  ) => void;
  updatePendingAutoRerequests: (
    ids: string[],
    patch: Partial<PendingAutoRerequest>
  ) => void;
  removePendingAutoRerequest: (id: string) => void;
  removePendingAutoRerequests: (ids: string[]) => void;
  exitingWorktreePaths: Record<string, true>;
  markWorktreesExiting: (normPaths: string[]) => void;
  clearWorktreesExiting: (normPaths: string[]) => void;
  recentlyAddedWorktrees: Record<string, number>;
  markWorktreesRecentlyAdded: (normPaths: string[], durationMs?: number) => void;
}
