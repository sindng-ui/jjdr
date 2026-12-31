import type { FlowSessionMode, FlowStageId, FlowState } from "../types/flow";
import type { EnrichedSession, StatusInfo, TerminalInfo } from "../types/domain";
import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import type { ViewMode, ZenModeTab } from "../store/uiStoreTypes";
import {
  launchSession,
  requestPreviewRefresh,
  sendTerminalKeys,
} from "../services/tauriBridge";
import { flowCheckStageDoc } from "../services/tauriFlowBridge";
import { toggleCompanionWindowMode } from "../services/tauriCompanionBridge";
import {
  isExplicitSecurityWarning,
  isPlainShellTerminal,
  normalizePath,
} from "../workers/dashboardLogic";
import {
  cardKeyForSession,
  pickPreferredWorktreeSession,
} from "./worktreeSessions";
import { resolveWorktreeLaunchArgv } from "./worktreeLaunchGuard";
import { dispatchQuickReply } from "./quickReply";
import { hasBlockingModalOpen } from "./modalGuard";
import { buildFlowDocAbsPath, getFlowStageDocFile } from "./flowMachine";
import { getFlowStageDescriptor } from "./flowRegistry";
import { computeSessionReadyStamp } from "./sessionAck";
import {
  getCanonicalWorktreeBranch,
  selectWorktreeMatchedOpenPr,
} from "./worktreePrBadge";
import { selectCanonicalWorktreeAuthoredReview } from "./worktreeReviewStatus";
import { normalizePrNumber } from "./missionDetector";
import { isFlowAutopilotDispatchBarrierActive } from "./flowAutopilot";
import {
  acknowledgeWorktreeFlowSessions,
  isFlowRecentlyDispatched,
  markFlowDispatched,
  shouldFlowSessionAutoOpenInZen,
} from "./zenFlowRouting";

let flowPaneDispatchDepth = 0;

export function isFlowPaneDispatchActive(): boolean {
  return flowPaneDispatchDepth > 0;
}

/**
 * Marks a left-pane Flow dispatch as in-flight so imperative Zen terminal-submit
 * / working-edge return triggers in `useFlowSync` do not prematurely unmount the
 * Flow pane mid-dispatch before `completeZenFlowAndReturnToInbox` runs.
 */
export async function withFlowPaneDispatchGuard<T>(
  fn: () => Promise<T>
): Promise<T> {
  flowPaneDispatchDepth += 1;
  try {
    return await fn();
  } finally {
    flowPaneDispatchDepth = Math.max(0, flowPaneDispatchDepth - 1);
  }
}

export interface OpenFlowWorkspaceInput {
  projectId: string;
  projectName?: string;
  worktreePath: string;
  branch: string;
  address?: string | null;
  stage?: FlowStageId;
  returnToZenInbox?: boolean;
}

export function findLiveAiSessionForWorktree(
  worktreePath: string,
  preferredAddress?: string | null
): string | null {
  const normWt = normalizePath(worktreePath);
  if (!normWt) return null;
  const app = useAppStore.getState();
  const matchesRawTerminal = (t: TerminalInfo): boolean => {
    if (t.state !== "live" || isPlainShellTerminal(t)) return false;
    const labelWt = t.labels?.["jjdr.worktree"]
      ? normalizePath(t.labels["jjdr.worktree"])
      : "";
    const cwdWt = t.cwd ? normalizePath(t.cwd) : "";
    return labelWt === normWt || cwdWt === normWt;
  };

  const allSessions = app.computed.allSessions;
  const live = allSessions.filter(
    (s) =>
      s.terminal.state === "live" &&
      normalizePath(s.worktreePath) === normWt &&
      !isPlainShellTerminal(s.terminal)
  );
  if (preferredAddress) {
    const exact = live.find((s) => s.address === preferredAddress);
    if (exact) return exact.address;
    // Also check raw `terminals` map before falling back to another worktree session
    // in case `preferredAddress` was just launched before the 80ms worker tick.
    const rawPreferred = app.terminals[preferredAddress];
    if (rawPreferred && matchesRawTerminal(rawPreferred)) {
      return rawPreferred.address;
    }
  }
  const picked = pickPreferredWorktreeSession(live, preferredAddress ?? null);
  if (picked?.address) return picked.address;

  // Fallback to raw `terminals` map when a terminal was just launched before
  // the 80ms dashboardWorker tick has populated `computed.allSessions`.
  const rawList = Object.values(app.terminals).filter(matchesRawTerminal);
  if (preferredAddress) {
    const rawExact = rawList.find((t) => t.address === preferredAddress);
    if (rawExact) return rawExact.address;
  }
  return rawList[0]?.address ?? null;
}

let flowDocSyncGen = 0;

/**
 * Invalidates any in-flight `syncFlowStageDocInLeftPane` IPC so stale stage
 * docs cannot overwrite `markdownViewerTarget` after switching to a non-doc view.
 */
export function invalidateFlowDocSync(): void {
  flowDocSyncGen += 1;
}

export async function syncFlowStageDocInLeftPane(
  worktreePath: string,
  projectName: string,
  stage: FlowStageId
): Promise<boolean> {
  const myGen = ++flowDocSyncGen;
  const normWt = normalizePath(worktreePath);
  const flowBefore = useFlowStore.getState().flowsByWorktree[normWt] ?? null;
  const filename = getFlowStageDocFile(stage, flowBefore);

  const isPaneEligible = (): boolean => {
    if (myGen !== flowDocSyncGen) return false;
    const latestUi = useUiStore.getState();
    if (
      !latestUi.docTerminalSplitMode ||
      latestUi.companionMode ||
      latestUi.codeViewerTarget
    ) {
      return false;
    }
    const latestWs = useFlowStore.getState().activeFlowWorkspace;
    if (
      !latestWs ||
      latestWs.browseAllFiles ||
      latestWs.editingDoc ||
      normalizePath(latestWs.worktreePath) !== normWt
    ) {
      return false;
    }
    if (
      latestWs.viewingStage !== stage &&
      !(
        getFlowStageDescriptor(latestWs.viewingStage, flowBefore).capabilities
          .canPeekApprovedPlan && stage === "plan"
      )
    ) {
      return false;
    }
    return true;
  };

  if (!filename) {
    if (isPaneEligible() && useUiStore.getState().markdownViewerTarget) {
      useUiStore.getState().setMarkdownViewerTarget(null);
    }
    return false;
  }
  try {
    const check = await flowCheckStageDoc(worktreePath, stage, {
      markWaitingIfMissing: false,
    });
    useFlowStore.getState().upsertFlow(worktreePath, check.state);
    if (!isPaneEligible()) {
      return Boolean(check.exists && check.non_empty);
    }
    const resolvedFilename = getFlowStageDocFile(stage, check.state) ?? filename;
    const absPath = buildFlowDocAbsPath(worktreePath, resolvedFilename);
    if (check.exists && check.non_empty) {
      const nextAbs = check.abs_path ?? absPath;
      const nextRel = `.jjdr-flow/${resolvedFilename}`;
      const curTarget = useUiStore.getState().markdownViewerTarget;
      if (
        !curTarget ||
        curTarget.absolutePath !== nextAbs ||
        curTarget.relativePath !== nextRel ||
        curTarget.rootPath !== worktreePath
      ) {
        useUiStore.getState().setMarkdownViewerTarget({
          absolutePath: nextAbs,
          relativePath: nextRel,
          projectName,
          rootPath: worktreePath,
        });
      }
      return true;
    }
  } catch {
    // Fallback to clearing viewer if doc not ready yet
  }
  if (isPaneEligible() && useUiStore.getState().markdownViewerTarget) {
    useUiStore.getState().setMarkdownViewerTarget(null);
  }
  return false;
}

/**
 * Imperatively checks if the given worktree is an active Flow worktree and, if so,
 * opens it directly in the Flow left-pane split workspace. Returns `true` when opened.
 */
export function tryOpenFlowWorkspaceForWorktree(
  input: OpenFlowWorkspaceInput
): boolean {
  const normWt = normalizePath(input.worktreePath);
  if (!normWt) return false;
  const flow = useFlowStore.getState().flowsByWorktree[normWt];
  if (!flow) return false;
  openFlowWorkspace({
    ...input,
    stage: input.stage ?? flow.current_stage,
  });
  return true;
}

/**
 * 1-Click entry point from Radar, Glance, Zen Inbox, or Terminal Header into the
 * native `Alt+Shift+W` / Flow Document | Terminal split workspace.
 */
export function openFlowWorkspace(input: OpenFlowWorkspaceInput): void {
  const ui = useUiStore.getState();
  const app = useAppStore.getState();
  const normWt = normalizePath(input.worktreePath);
  const flow = useFlowStore.getState().flowsByWorktree[normWt] ?? null;
  const project = app.projects.find((p) => p.id === input.projectId);
  const projectName = input.projectName || project?.name || "Project";

  if (ui.companionMode) {
    void toggleCompanionWindowMode(false).catch(() => {});
  }

  const cardKey = `wt::${input.projectId}::${normWt}`;
  // Trust explicit `input.address` (e.g. freshly created by `createWorktreeAndLaunch`)
  // even before the 80ms dashboardWorker tick populates `computed.allSessions`.
  const targetAddr =
    findLiveAiSessionForWorktree(input.worktreePath, input.address) ||
    input.address?.trim() ||
    null;

  const viewingStage: FlowStageId = input.stage ?? flow?.current_stage ?? "plan";

  useFlowStore.getState().setActiveFlowWorkspace({
    worktreePath: input.worktreePath,
    projectId: input.projectId,
    projectName,
    branch: input.branch,
    viewingStage,
    browseAllFiles: false,
    editingDoc: false,
    docVersionTick: 0,
    returnToZenInbox: Boolean(input.returnToZenInbox),
    openedAtMs: Date.now(),
  });

  if (targetAddr) {
    useUiStore
      .getState()
      .selectCardAndAttach({ cardKey, address: targetAddr, attach: true, remember: true });
    useUiStore.setState((s) => ({
      ...(s.viewMode === "reviews" ? { viewMode: "radar" as const } : {}),
      codeViewerTarget: null,
      codeViewerDocked: false,
      docTerminalSplitMode: true,
    }));
  } else {
    useUiStore.setState((s) => ({
      ...(s.viewMode === "reviews" ? { viewMode: "radar" as const } : {}),
      selectedCardKey: cardKey,
      attachedAddress: null,
      terminalDrawerOpen: true,
      codeViewerTarget: null,
      codeViewerDocked: false,
      docTerminalSplitMode: true,
    }));
  }

  void syncFlowStageDocInLeftPane(input.worktreePath, projectName, viewingStage);
}

const TRUST_FOLDER_PROMPT_RE =
  /\b(?:trust\s+this\s+folder|do\s+you\s+trust|trust\s+the\s+(?:files|contents|workspace|directory|folder)|yes,\s*(?:i\s+)?trust(?:\s+this)?\s+folder)\b/i;

/**
 * Pure detector for startup "Trust this folder?" interactive prompts in AI CLIs
 * (agy / claude / codex / gemini) that swallow typed text and only consume Enter.
 * Never auto-confirms explicit security warnings.
 */
export function isTrustFolderPromptVisible(
  previewLines: readonly string[],
  status?: StatusInfo | null
): boolean {
  if (isExplicitSecurityWarning(status?.msg ?? "", previewLines)) {
    return false;
  }
  if (
    status &&
    status.state?.toLowerCase() === "blocked" &&
    status.kind?.toLowerCase() === "permission" &&
    TRUST_FOLDER_PROMPT_RE.test(status.msg ?? "")
  ) {
    return true;
  }
  const tail = previewLines.slice(-12);
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    if (TRUST_FOLDER_PROMPT_RE.test(tail[i])) {
      return true;
    }
  }
  return false;
}

export async function dismissTrustFolderPromptIfNeeded(
  address: string
): Promise<void> {
  const isLive = () => useAppStore.getState().terminals[address]?.state === "live";
  const checkNow = () => {
    const app = useAppStore.getState();
    const term = app.terminals[address];
    if (!term || term.state !== "live") return false;
    const status = term.status ?? null;
    // Once a session has already progressed past turn 0 and is not blocked,
    // avoid false positives from scrollback lines mentioning trust dialogs.
    if ((term.turn ?? 0) > 0 && status?.state?.toLowerCase() !== "blocked") {
      return false;
    }
    const lines = app.previews[address]?.lines ?? [];
    return isTrustFolderPromptVisible(lines, status);
  };
  if (!checkNow()) return;

  await sendTerminalKeys(address, ["enter"]);
  void requestPreviewRefresh(address).catch(() => {});
  // Wait at least 600ms for the CLI to transition from the Trust dialog into its main input bar,
  // and up to 2.6s until the trust prompt disappears from the live preview.
  await new Promise<void>((resolve) => setTimeout(resolve, 600));
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline && isLive() && checkNow()) {
    void requestPreviewRefresh(address).catch(() => {});
    await new Promise<void>((resolve) => setTimeout(resolve, 200));
  }
}

export async function dispatchFlowPromptToSession(opts: {
  projectId: string;
  worktreePath: string;
  branch: string;
  currentAddress: string | null;
  promptInstruction: string;
  sessionMode: FlowSessionMode;
  customAgent?: string | null;
  autonomous?: boolean;
  stealFocus?: boolean;
}): Promise<string | null> {
  const app = useAppStore.getState();
  const project = app.projects.find((p) => p.id === opts.projectId);
  const normWt = normalizePath(opts.worktreePath);
  const liveAddr = findLiveAiSessionForWorktree(
    opts.worktreePath,
    opts.currentAddress
  );

  if (opts.sessionMode === "same_session" && liveAddr && !opts.customAgent) {
    const cardKey = `wt::${opts.projectId}::${normWt}`;
    if (
      opts.stealFocus !== false &&
      useUiStore.getState().attachedAddress !== liveAddr
    ) {
      useUiStore
        .getState()
        .selectCardAndAttach({ cardKey, address: liveAddr, attach: true, remember: true });
    }
    await dismissTrustFolderPromptIfNeeded(liveAddr);
    await dispatchQuickReply(liveAddr, opts.promptInstruction);
    return liveAddr;
  }

  const argv = resolveWorktreeLaunchArgv({
    worktreePath: opts.worktreePath,
    projectDefaultAgent: project?.default_agent,
    lastAgentByWorktree: app.lastAgentByWorktree,
    customAgent: opts.customAgent,
  });
  const newAddr = await launchSession({
    project_id: opts.projectId,
    cwd: opts.worktreePath,
    branch: opts.branch,
    argv,
    initial_prompt: opts.promptInstruction,
    autonomous: opts.autonomous ?? true,
  });
  if (newAddr) {
    useAppStore.getState().recordLastAgent(normWt, argv);
    if (opts.stealFocus !== false) {
      const cardKey = `wt::${opts.projectId}::${normWt}`;
      useUiStore
        .getState()
        .selectCardAndAttach({ cardKey, address: newAddr, attach: true, remember: true });
    }
  }
  return newAddr;
}

/**
 * Automatically opens `Alt+W` Flow Workspace when a Flow worktree surfaces in
 * Zen Mode Inbox needing user confirmation (stage gate, permission approval,
 * question, or error — never rendering a Zen Pebble Slip stamp card).
 * Uses `zenAutoOpenedStamps` to guarantee zero infinite re-open loops if the
 * user explicitly exits `Alt+W` via `Esc` or `[← Inbox]`.
 */
export function tryAutoOpenZenFlowCard(
  activeCard: EnrichedSession,
  activeKey: string,
  flow: FlowState | null
): boolean {
  if (!flow || !activeCard.projectId) return false;

  const ui = useUiStore.getState();
  if (ui.docTerminalSplitMode || ui.companionMode || hasBlockingModalOpen(ui)) {
    return false;
  }

  const normWt = normalizePath(activeCard.worktreePath);
  const app = useAppStore.getState();
  const teamEnabled = app.settings.team?.enabled ?? false;
  const trackOutgoing = app.settings.team?.track_outgoing_prs !== false;
  const branch = getCanonicalWorktreeBranch(activeCard);
  const meta = app.worktreeMeta[normWt];
  const manualPr = normalizePrNumber(meta?.pr_number);
  const matchedOpenPr = selectWorktreeMatchedOpenPr(
    Boolean(activeCard.worktree?.is_main),
    activeCard.projectId,
    branch,
    meta,
    app.myOpenPrs,
    app.myOpenPrByProjectBranch
  );
  const exactPr =
    manualPr ?? normalizePrNumber(matchedOpenPr?.pr_number) ?? flow.pr_number ?? null;
  const project =
    app.projects.find((p) => p.id === activeCard.projectId) ?? null;
  const authoredReview =
    flow.current_stage === "code_review" && teamEnabled && trackOutgoing
      ? selectCanonicalWorktreeAuthoredReview(app, {
          isMain: Boolean(activeCard.worktree?.is_main),
          isAutoReview: false,
          project,
          branch,
          prNumber: exactPr,
          prUrl: meta?.pr_url ?? matchedOpenPr?.pr_url ?? flow.pr_url ?? null,
          expectedRepoUrl: matchedOpenPr?.repo_url ?? null,
          prBadgeHidden: meta?.pr_badge_hidden,
          hasManualPr: manualPr !== null,
          exactPrNumber: exactPr,
        })
      : null;

  if (
    !shouldFlowSessionAutoOpenInZen({
      session: activeCard,
      flow,
      authoredReview,
      teamEnabled,
      trackOutgoing,
      isDispatchActive: isFlowPaneDispatchActive(),
      isAutopilotBarrierActive: isFlowAutopilotDispatchBarrierActive(normWt),
      isRecentlyDispatched: isFlowRecentlyDispatched(normWt),
    })
  ) {
    return false;
  }

  const autoOpenToken = `${computeSessionReadyStamp(activeCard)}::${flow.current_stage}`;
  const flowStore = useFlowStore.getState();
  if (flowStore.zenAutoOpenedStamps[activeKey] === autoOpenToken) {
    return false;
  }

  flowStore.markZenAutoOpened(activeKey, autoOpenToken);
  openFlowWorkspace({
    projectId: activeCard.projectId,
    projectName: activeCard.projectName,
    worktreePath: activeCard.worktreePath,
    branch,
    address: activeCard.address,
    stage: flow.current_stage,
    returnToZenInbox: true,
  });
  return true;
}

/**
 * Cleans up active Flow workspace state whenever `Alt+W` split mode exits via
 * view navigation (`Ctrl+1..4`, `Ctrl+Shift+D`, `LeftNavRail`, `Esc`, `[← Inbox]`).
 * When landing on Zen Inbox from a Flow worktree currently waiting for confirmation
 * (`ready`/`needs_you`, including permission prompts), pre-marks `zenAutoOpenedStamps`
 * so `ZenModeView` does not immediately re-open `Alt+W` in the user's face.
 * When `suppressOtherPendingFlows` is true (explicit `Esc`/`[← Inbox]` exit),
 * also snapshots stamps of other already-waiting Flows so exiting lands cleanly in Zen.
 */
export function cleanupFlowWorkspaceOnDocSplitExit(
  nextViewMode: ViewMode,
  nextZenModeTab: ZenModeTab,
  opts?: { suppressOtherPendingFlows?: boolean }
): void {
  invalidateFlowDocSync();
  const flowStore = useFlowStore.getState();
  const activeWs = flowStore.activeFlowWorkspace;
  if (!activeWs) return;

  if (nextViewMode === "zen" && nextZenModeTab === "inbox") {
    const activeNormWt = normalizePath(activeWs.worktreePath);
    const allSessions = useAppStore.getState().computed.allSessions;
    for (const sess of allSessions) {
      if (sess.terminal.state !== "live" || isPlainShellTerminal(sess.terminal)) {
        continue;
      }
      if (sess.bucket !== "ready" && sess.bucket !== "needs_you") {
        continue;
      }
      const sessNormWt = normalizePath(sess.worktreePath);
      const isCurrentFlow = sessNormWt === activeNormWt;
      if (!isCurrentFlow && !opts?.suppressOtherPendingFlows) {
        continue;
      }
      const flow = flowStore.flowsByWorktree[sessNormWt] ?? null;
      if (!flow) continue;
      const cardKey = cardKeyForSession(sess);
      const token = `${computeSessionReadyStamp(sess)}::${flow.current_stage}`;
      flowStore.markZenAutoOpened(cardKey, token);
    }
  }

  flowStore.setActiveFlowWorkspace(null);
}

/**
 * Completes a Zen-originated Flow `Alt+W` turn: immediately marks dispatch grace
 * & acknowledges the current ready/decision sessions (preventing bounce-back
 * flicker while `herdr-core` transitions to `working`), closes `Alt+W`, and
 * returns smoothly to Zen Inbox. No-op when `activeFlowWorkspace.returnToZenInbox` is false.
 */
export function completeZenFlowAndReturnToInbox(opts: {
  worktreePath: string;
  address?: string | null;
  toastMessage?: string;
  playSfx?: boolean;
}): boolean {
  const flowStore = useFlowStore.getState();
  const activeWs = flowStore.activeFlowWorkspace;
  const normWt = normalizePath(opts.worktreePath);
  if (
    !activeWs?.returnToZenInbox ||
    normalizePath(activeWs.worktreePath) !== normWt
  ) {
    return false;
  }

  markFlowDispatched(opts.worktreePath);
  acknowledgeWorktreeFlowSessions(opts.worktreePath, {
    address: opts.address,
    playSfx: opts.playSfx,
    incrementDailyCount: true,
    includeNonPermNeedsYou: true,
  });

  flowStore.setActiveFlowWorkspace(null);
  useUiStore.setState({
    markdownViewerTarget: null,
    codeViewerTarget: null,
    codeViewerDocked: false,
    docTerminalSplitMode: false,
    viewMode: "zen",
    zenModeTab: "inbox",
  });
  const ui = useUiStore.getState();

  if (opts.toastMessage) {
    ui.showToast(opts.toastMessage, "success", 2600);
  }
  return true;
}
