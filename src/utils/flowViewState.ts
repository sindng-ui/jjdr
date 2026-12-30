import {
  FLOW_STAGE_NOTE_DRAFTING_PR,
  type FlowCustomStageSpec,
  type FlowPromptKind,
  type FlowStageId,
  type FlowStageStatus,
  type FlowState,
} from "../types/flow";
import { getFlowStageDescriptor } from "./flowRegistry";

/**
 * Optimistic handoff window after dispatching a Flow prompt to the right-pane
 * AI terminal, covering the ~150ms-2.5s lag before herdr-core flips terminal
 * status to `working`/`running` so intermediate "ready/done" screens never flash.
 */
export const DISPATCH_HANDOFF_GRACE_MS = 6_000;

export const PR_URL_IN_PREVIEW_RE =
  /https?:\/\/[^\s)"'<>`]+\/(?:pull|pulls)\/(\d{1,9})(?=$|[\s)"'<>\].,;:!?`/#])/g;

const PR_PREVIEW_ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const PR_URL_WRAP_TAIL_RE = /https?:\/\/[^\s)"'<>`]+$/;
const PR_URL_WRAP_CONT_RE = /^[A-Za-z0-9._~:/?#[\]@!$&'*+,;=%-]+/;

export type FlowPaneMode =
  | "goal_entry"
  | "doc_editor"
  | "code_viewer"
  | "working_hero"
  | "markdown_viewer"
  | "loading_doc"
  | "decision_hero";

export interface FlowPaneModeInput {
  needsGoalEntry: boolean;
  editingDoc: boolean;
  hasDocFilename: boolean;
  hasCodeDoc: boolean;
  hasMarkdownDoc: boolean;
  viewingStage: FlowStageId;
  viewingStatus: FlowStageStatus;
  viewingDocUpdatedMs: number;
  isViewingCurrentStage: boolean;
  peekPlanDuringBuild: boolean;
  isAiRunning: boolean;
  dispatchPending: boolean;
  waitingForAnswer: boolean;
  /** Defaults to `true` when omitted; when `false`, never traps in `working_hero` on a dead/restarted session. */
  hasLiveAiSession?: boolean;
  /** Defaults to `false`; when `true`, doc-sync has settled so missing files fall back to `decision_hero` instead of trapping in `loading_doc`. */
  docSyncResolved?: boolean;
  /** Defaults to `false`; on dedicated workspace stages (`code_review`, `cleanup`), only opens `markdown_viewer` when explicitly requested by the user. */
  explicitDocPreview?: boolean;
  /** Defaults to `false`; when `true`, Stage 4 (`pr`) is actively probing GitHub/gh for the newly created PR. */
  prDetecting?: boolean;
  /** Optional custom stage definitions snapshot from FlowState for resolving custom stage capabilities. */
  customStages?: readonly FlowCustomStageSpec[] | null;
}

/**
 * Pure, capability-driven deterministic resolver for the mutually exclusive center
 * workspace view in `FlowLeftPaneShell`.
 *
 * Priority order guarantees that:
 * 1. Explicit entry/edit/code modes always win.
 * 2. Active AI work OR an in-flight prompt dispatch (`dispatchPending`) ALWAYS
 *    renders `working_hero` ahead of stale `markdown_viewer` or `decision_hero`
 *    cards — eliminating transient "구현이 완료되었습니다" / "PR 준비" flashes.
 * 3. Ready stage docs that are still loading asynchronously render `loading_doc`
 *    instead of briefly flashing `decision_hero`.
 */
export function resolveFlowPaneMode(input: FlowPaneModeInput): FlowPaneMode {
  if (input.needsGoalEntry) {
    return "goal_entry";
  }
  if (input.editingDoc && input.hasDocFilename) {
    return "doc_editor";
  }
  if (input.hasCodeDoc) {
    return "code_viewer";
  }

  const desc = getFlowStageDescriptor(
    input.viewingStage,
    input.customStages ? { custom_stages: input.customStages } : null
  );
  const isActionGate = desc.kind === "action_gate";
  const hasLiveAi = input.hasLiveAiSession !== false;
  const waitingForDocCreation =
    hasLiveAi &&
    !input.hasMarkdownDoc &&
    input.viewingStatus === "active" &&
    !input.waitingForAnswer &&
    Boolean(desc.capabilities.awaitsDocCreationWhileActive);

  if (
    input.isViewingCurrentStage &&
    !input.peekPlanDuringBuild &&
    (input.isAiRunning ||
      input.dispatchPending ||
      input.prDetecting ||
      waitingForDocCreation)
  ) {
    return "working_hero";
  }

  const isWorkspaceStage = Boolean(desc.capabilities.usesDedicatedWorkspace);

  if (
    input.hasMarkdownDoc &&
    (!isActionGate || input.peekPlanDuringBuild) &&
    (!isWorkspaceStage || Boolean(input.explicitDocPreview))
  ) {
    return "markdown_viewer";
  }

  if (isActionGate && input.peekPlanDuringBuild && !input.hasMarkdownDoc) {
    return "loading_doc";
  }

  if (
    !input.docSyncResolved &&
    !input.hasMarkdownDoc &&
    !isActionGate &&
    !isWorkspaceStage &&
    input.hasDocFilename &&
    (input.viewingStatus === "awaiting_approval" || input.viewingDocUpdatedMs > 0)
  ) {
    return "loading_doc";
  }

  return "decision_hero";
}

/**
 * Detects an active Flow stage that was interrupted (for example, after an app
 * restart or closed/crashed AI terminal) so the UI can offer a 1-click resume.
 */
export function isFlowStageInterrupted(input: {
  flow: FlowState;
  viewingStage: FlowStageId;
  isViewingCurrentStage: boolean;
  isAiRunning: boolean;
  dispatchPending: boolean;
  hasLiveAiSession: boolean;
  hasMarkdownDoc: boolean;
}): boolean {
  if (
    !input.isViewingCurrentStage ||
    input.isAiRunning ||
    input.dispatchPending ||
    input.hasLiveAiSession
  ) {
    return false;
  }
  const rec = input.flow.stages?.[input.viewingStage];
  if (!rec || rec.status !== "active") return false;
  const desc = getFlowStageDescriptor(input.viewingStage, input.flow);
  if (desc.capabilities.suppressInterruptedWarning) {
    return false;
  }
  if (desc.docRole === "optional_draft" && input.flow.pr_number != null) {
    return false;
  }
  if (desc.capabilities.supportsGoalEntry && !input.flow.goal.trim()) {
    return false;
  }
  return true;
}

export interface InterruptedResumeSpec {
  label: string;
  promptKind: FlowPromptKind | null;
  needsGoalStart?: boolean;
}

export function resolveInterruptedResumeSpec(
  stage: FlowStageId,
  opts?: {
    prNumber?: number | null;
    stageNote?: string | null;
    customStages?: readonly FlowCustomStageSpec[] | null;
  }
): InterruptedResumeSpec {
  const desc = getFlowStageDescriptor(
    stage,
    opts?.customStages ? { custom_stages: opts.customStages } : null
  );
  if (stage === "pr") {
    if (opts?.prNumber != null) {
      return { label: "코드리뷰로 이동", promptKind: null };
    }
    if (opts?.stageNote === FLOW_STAGE_NOTE_DRAFTING_PR) {
      return { label: "PR 초안 작성 이어서 진행", promptKind: "pr_draft" };
    }
    return { label: "PR 생성 이어서 진행", promptKind: "pr_create" };
  }
  if (stage === "code_review") {
    return { label: "AI 세션 재연결 · 코드리뷰 작업", promptKind: null };
  }
  if (stage === "cleanup") {
    return { label: "정리 진행", promptKind: null };
  }
  if (desc.capabilities.supportsGoalEntry) {
    return {
      label: "계획서 작성 이어서 진행",
      promptKind: desc.capabilities.enterPromptKind ?? "plan",
      needsGoalStart: true,
    };
  }
  return {
    label: `${desc.label} 이어서 진행`,
    promptKind: desc.capabilities.enterPromptKind ?? null,
  };
}

function cleanPreviewLineForPrScan(raw: string): string {
  return raw
    .replace(PR_PREVIEW_ANSI_RE, "")
    .replace(/^[\s│┃║]+|[\s│┃║]+$/g, "")
    .trim();
}

function matchLastPrUrlInLine(
  line: string
): { prNumber: number; prUrl: string } | null {
  if (!line || (!line.includes("/pull/") && !line.includes("/pulls/"))) {
    return null;
  }
  PR_URL_IN_PREVIEW_RE.lastIndex = 0;
  let lastMatch: { prNumber: number; prUrl: string } | null = null;
  let match: RegExpExecArray | null;
  while ((match = PR_URL_IN_PREVIEW_RE.exec(line)) !== null) {
    const prNumber = Number.parseInt(match[1], 10);
    if (
      Number.isFinite(prNumber) &&
      prNumber > 0 &&
      prNumber <= 0xffff_ffff
    ) {
      lastMatch = { prNumber, prUrl: match[0] };
    }
  }
  return lastMatch;
}

/**
 * Zero-API PR URL detector scanning all preview lines (up to 120) for a
 * GitHub/GHE Pull Request URL printed by `gh pr create`, including URLs
 * soft-wrapped across up to 3 lines in narrow split terminals.
 */
export function extractPrUrlFromPreviewLines(
  lines: readonly string[]
): { prNumber: number; prUrl: string } | null {
  if (lines.length === 0) return null;
  const cleaned = lines.map((line) => cleanPreviewLineForPrScan(line ?? ""));

  for (let i = cleaned.length - 1; i >= 0; i -= 1) {
    const line = cleaned[i];
    if (!line) continue;

    // Reconstruct soft-wrapped URL starting on this line and continuing across next 1-2 lines
    if (PR_URL_WRAP_TAIL_RE.test(line)) {
      let joined = line;
      let bestWrapped: { prNumber: number; prUrl: string } | null = null;
      for (let j = i + 1; j < Math.min(cleaned.length, i + 3); j += 1) {
        const next = cleaned[j];
        if (!next) break;
        const cont = PR_URL_WRAP_CONT_RE.exec(next);
        if (!cont) break;
        joined += cont[0];
        const wrappedHit = matchLastPrUrlInLine(joined);
        if (wrappedHit) {
          bestWrapped = wrappedHit;
        }
        if (cont[0].length < next.length) break;
      }
      if (bestWrapped) return bestWrapped;
    }

    const directHit = matchLastPrUrlInLine(line);
    if (directHit) return directHit;
  }
  return null;
}

export const PASSIVE_MERGE_GRACE_AFTER_PR_MS = 30_000;

/**
 * Frontend counterpart to Rust `sync_pr_and_merge`'s `eligible_for_merge` guard.
 * Prevents brand-new or uncommitted branches (0 commits ahead -> `git branch --merged` true)
 * or stale `worktreesByProject` caches right after PR creation from jumping into `cleanup`.
 */
export function isEligibleForPassiveFlowMerge(
  flow: Pick<FlowState, "current_stage" | "custom_stages"> &
    Partial<Pick<FlowState, "stages">>,
  prNumber: number | null,
  dirtyCount: number,
  isMerged: boolean,
  opts?: { hasOpenPrSignal?: boolean; nowMs?: number }
): boolean {
  if (!isMerged || dirtyCount !== 0) return false;
  if (flow.current_stage === "cleanup") return true;
  if (opts?.hasOpenPrSignal) return false;
  const prReadyMs = Math.max(
    flow.stages?.pr?.completed_ms ?? 0,
    flow.stages?.code_review?.started_ms ?? 0
  );
  const nowMs = opts?.nowMs ?? Date.now();
  if (prReadyMs > 0 && nowMs - prReadyMs < PASSIVE_MERGE_GRACE_AFTER_PR_MS) {
    return false;
  }
  const desc = getFlowStageDescriptor(flow.current_stage, flow);
  return (
    prNumber !== null &&
    prNumber > 0 &&
    Boolean(desc.capabilities.passiveMergeEligible)
  );
}

/**
 * Resolves passive `(hasChangesRequested, allApproved)` signals for `flowSyncPrStatus`
 * without snapping back a user's manual `code_review -> cleanup` completion when stale
 * `commented`/`changes_requested` assignments remain from before completion.
 */
export function resolvePassiveFlowReviewSignals(
  flow: Pick<FlowState, "current_stage" | "stages">,
  assignments: ReadonlyArray<{ status: string; updated_ms?: number | null }>,
  requestUpdatedMs?: number | null
): { hasChangesRequested: boolean; allApproved: boolean } {
  let rawChangesRequested = false;
  let latestFeedbackMs = 0;
  let latestApprovedMs = 0;

  for (const a of assignments) {
    const ts = a.updated_ms ?? requestUpdatedMs ?? 0;
    if (a.status === "changes_requested" || a.status === "commented") {
      rawChangesRequested = true;
      if (ts > latestFeedbackMs) latestFeedbackMs = ts;
    } else if (a.status === "approved") {
      if (ts > latestApprovedMs) latestApprovedMs = ts;
    }
  }

  const rawAllApproved =
    assignments.length > 0 && assignments.every((a) => a.status === "approved");

  // If the user explicitly marked `code_review` done and entered `cleanup`, only pull
  // the flow back into `code_review` when genuinely newer review feedback arrived
  // strictly AFTER `code_review.completed_ms`.
  let hasChangesRequested = rawChangesRequested;
  if (flow.current_stage === "cleanup" && rawChangesRequested) {
    const completedMs = flow.stages?.code_review?.completed_ms ?? 0;
    if (completedMs > 0 && latestFeedbackMs <= completedMs) {
      hasChangesRequested = false;
    }
  }

  // Symmetrically, if the user manually stepped back from `cleanup` to `code_review`
  // after approvals were already settled, do not immediately bounce back.
  let allApproved = rawAllApproved;
  if (flow.current_stage === "code_review" && rawAllApproved) {
    const startedMs = flow.stages?.code_review?.started_ms ?? 0;
    const cleanupWasVisited = Boolean(flow.stages?.cleanup?.started_ms);
    if (cleanupWasVisited && startedMs > 0 && latestApprovedMs <= startedMs) {
      allApproved = false;
    }
  }

  return { hasChangesRequested, allApproved };
}
