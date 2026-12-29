import type {
  EnrichedSession,
  MyAuthoredOpenPr,
  ProjectConfig,
  ReviewRequestWithAssignments,
  WorktreeCardMeta,
  WorktreeInfo,
} from "../types/domain";
import type {
  FlowStageId,
  FlowStageKind,
  FlowStageStatus,
  FlowState,
} from "../types/flow";
import { isPlainShellTerminal, normalizePath } from "../workers/dashboardLogic";
import {
  getFlowStageRecord,
  resolveFlowChipSummary,
  resolveFlowWorkingFallbackText,
  type FlowChipSummary,
} from "./flowMachine";
import {
  getEffectiveFlowPipeline,
  getFlowStageDescriptor,
} from "./flowRegistry";
import { isFlowStageInterrupted } from "./flowViewState";
import { resolveWorktreeDisplay } from "./worktreeDisplay";
import { selectWorktreeMatchedOpenPr } from "./worktreePrBadge";
import {
  resolveCanonicalWorktreePr,
  selectCanonicalWorktreeAuthoredReview,
  type SelectWorktreeAuthoredReviewState,
} from "./worktreeReviewStatus";
import {
  resolveChillOutgoingRowKind,
  summarizeChillOutgoingStageCounts,
} from "./zenChillOutgoing";
import type {
  ChillOutgoingSummary,
  ChillOutgoingSummaryItem,
  ChillWorkingBuckets,
  ChillWorkingCategory,
} from "./zenChillOverview";

export type ChillFlowUrgencyGroup = "action" | "active_waiting";

export type ChillFlowActionKind =
  | "changes_requested"
  | "waiting_for_answer"
  | "awaiting_approval"
  | "goal_entry"
  | "interrupted"
  | "dismissed"
  | "needs_reviewer"
  | "commented"
  | "cleanup_ready"
  | "working"
  | "review_waiting"
  | "approved"
  | "idle";

export interface FlowPipelineDotItem {
  stage: FlowStageId;
  label: string;
  status: FlowStageStatus;
  isCurrent: boolean;
}

export interface ChillFlowItem {
  normWorktreePath: string;
  worktreePath: string;
  projectId: string;
  projectName: string;
  projectColor: string;
  branch: string;
  /** Primary display label (custom display_name or resolved worktree/branch name). */
  worktreeName: string;
  /** Collapsed single-line Flow goal snippet rendered in remaining space (`null` if empty/duplicate). */
  goalPreview: string | null;
  /** Backwards-compatible alias for `worktreeName`. */
  title: string;
  flow: FlowState;
  chipSummary: FlowChipSummary;
  pipelineDots: FlowPipelineDotItem[];
  prNumber: number | null;
  prUrl: string | null;
  isMerged: boolean;
  matchedOutgoing: ChillOutgoingSummaryItem | null;
  runningSession: EnrichedSession | null;
  liveAiAddress: string | null;
  hasLiveAiSession: boolean;
  isInterrupted: boolean;
  urgencyGroup: ChillFlowUrgencyGroup;
  actionKind: ChillFlowActionKind;
  sortRank: number;
  actionHint: string | null;
  workingFallbackText: string | null;
  displayActivityMs: number;
}

export interface ZenChillFlowsSummary {
  items: ChillFlowItem[];
  actionItems: ChillFlowItem[];
  activeWaitingItems: ChillFlowItem[];
  hasBothGroups: boolean;
  totalCount: number;
  actionCount: number;
  nonReviewActionCount: number;
  workingFlowCount: number;
  reviewAttentionInFlowsCount: number;
  claimedOutgoingRequestIds: ReadonlySet<string>;
  claimedWorktreePaths: ReadonlySet<string>;
}

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

export const EMPTY_ZEN_CHILL_FLOWS_SUMMARY: ZenChillFlowsSummary = {
  items: [],
  actionItems: [],
  activeWaitingItems: [],
  hasBothGroups: false,
  totalCount: 0,
  actionCount: 0,
  nonReviewActionCount: 0,
  workingFlowCount: 0,
  reviewAttentionInFlowsCount: 0,
  claimedOutgoingRequestIds: EMPTY_STRING_SET,
  claimedWorktreePaths: EMPTY_STRING_SET,
};

export type ScenicDeckCategory = "flows" | ChillWorkingCategory;

export const SCENIC_DECK_CATEGORY_ORDER: readonly ScenicDeckCategory[] = [
  "flows",
  "my_pr",
  "auto_review",
  "other",
] as const;

export interface ScenicDeckAllocation {
  category: ScenicDeckCategory;
  count: number;
  spanCols: 3 | 4 | 6 | 8 | 12;
  innerGridCols: 1 | 2 | 3;
  maxVisibleCompact: number;
}

export interface BuildZenChillFlowsInput {
  flowsByWorktree: Record<string, FlowState>;
  projects: readonly ProjectConfig[];
  worktreesByProject: Record<string, WorktreeInfo[]>;
  worktreeMeta: Record<string, WorktreeCardMeta>;
  removingWorktreePaths?: Record<string, boolean>;
  runningCards: readonly EnrichedSession[];
  liveAiAddressByWorktree: ReadonlyMap<string, string>;
  outgoingSummary: ChillOutgoingSummary;
  authoredReviewsByPr: Record<number, ReviewRequestWithAssignments[]>;
  authoredReviewsByBranch: Record<string, ReviewRequestWithAssignments[]>;
  myOpenPrs: readonly MyAuthoredOpenPr[];
  myOpenPrByProjectBranch: Record<string, MyAuthoredOpenPr>;
  teamEnabled: boolean;
  trackOutgoingPrs: boolean;
}

interface WorktreeLookupEntry {
  project: ProjectConfig;
  worktree: WorktreeInfo;
}

function classifyFlowUrgency(params: {
  flow: FlowState;
  curStatus: FlowStageStatus;
  curStageKind: FlowStageKind;
  supportsGoalEntry: boolean;
  isInterrupted: boolean;
  isMerged: boolean;
  teamEnabled: boolean;
  trackOutgoingPrs: boolean;
  runningSession: EnrichedSession | null;
  matchedOutgoing: ChillOutgoingSummaryItem | null;
}): {
  actionKind: ChillFlowActionKind;
  sortRank: number;
  urgencyGroup: ChillFlowUrgencyGroup;
  actionHint: string | null;
} {
  const {
    flow,
    curStatus,
    curStageKind,
    supportsGoalEntry,
    isInterrupted,
    isMerged,
    teamEnabled,
    trackOutgoingPrs,
    runningSession,
    matchedOutgoing,
  } = params;

  const rowKind = matchedOutgoing
    ? resolveChillOutgoingRowKind(matchedOutgoing)
    : null;

  if (runningSession) {
    return {
      actionKind: "working",
      sortRank: 9,
      urgencyGroup: "active_waiting",
      actionHint: null,
    };
  }

  if (rowKind === "changes_requested") {
    return {
      actionKind: "changes_requested",
      sortRank: 0,
      urgencyGroup: "action",
      actionHint: null,
    };
  }

  // Cleanup stage uses its dedicated green `cleanup_ready` classification even when
  // Rust sets `cleanup` status to `awaiting_approval` after PR merge.
  if (flow.current_stage === "cleanup") {
    return {
      actionKind: "cleanup_ready",
      sortRank: 8,
      urgencyGroup: "action",
      actionHint: isMerged ? "머지됨 · 정리" : null,
    };
  }

  if (flow.waiting_for_answer && curStatus === "active") {
    return {
      actionKind: "waiting_for_answer",
      sortRank: 1,
      urgencyGroup: "action",
      actionHint: null,
    };
  }

  if (curStatus === "awaiting_approval") {
    return {
      actionKind: "awaiting_approval",
      sortRank: 2,
      urgencyGroup: "action",
      actionHint: curStageKind === "action_gate" ? "다음 단계" : null,
    };
  }

  if (supportsGoalEntry && (!flow.goal.trim() || curStatus === "pending")) {
    return {
      actionKind: "goal_entry",
      sortRank: 3,
      urgencyGroup: "action",
      actionHint: "목표 입력",
    };
  }

  if (isInterrupted) {
    return {
      actionKind: "interrupted",
      sortRank: 4,
      urgencyGroup: "action",
      actionHint: "이어서 진행",
    };
  }

  if (
    matchedOutgoing &&
    matchedOutgoing.pendingCount === 0 &&
    matchedOutgoing.hasAttention
  ) {
    return {
      actionKind: "dismissed",
      sortRank: 5,
      urgencyGroup: "action",
      actionHint: null,
    };
  }

  if (
    teamEnabled &&
    trackOutgoingPrs &&
    flow.current_stage === "code_review" &&
    !matchedOutgoing &&
    curStatus !== "done"
  ) {
    return {
      actionKind: "needs_reviewer",
      sortRank: 6,
      urgencyGroup: "action",
      actionHint: "리뷰어 지정",
    };
  }

  if (rowKind === "commented") {
    return {
      actionKind: "commented",
      sortRank: 7,
      urgencyGroup: "action",
      actionHint: null,
    };
  }

  if (rowKind === "waiting") {
    return {
      actionKind: "review_waiting",
      sortRank: 10,
      urgencyGroup: "active_waiting",
      actionHint: null,
    };
  }

  if (rowKind === "approved") {
    return {
      actionKind: "approved",
      sortRank: 11,
      urgencyGroup: "active_waiting",
      actionHint: null,
    };
  }

  return {
    actionKind: "idle",
    sortRank: 12,
    urgencyGroup: "active_waiting",
    actionHint: null,
  };
}

/**
 * Builds the persistent Zen Flows model from active `flowsByWorktree`, cross-linking
 * live AI working sessions and canonical Outgoing PR reviews so every Flow worktree
 * remains visible from creation until deletion with zero duplication across sections.
 */
export function buildZenChillFlowsModel(
  input: BuildZenChillFlowsInput
): ZenChillFlowsSummary {
  const {
    flowsByWorktree,
    projects,
    worktreesByProject,
    worktreeMeta,
    removingWorktreePaths,
    runningCards,
    liveAiAddressByWorktree,
    outgoingSummary,
    authoredReviewsByPr,
    authoredReviewsByBranch,
    myOpenPrs,
    myOpenPrByProjectBranch,
    teamEnabled,
    trackOutgoingPrs,
  } = input;

  const flowEntries = Object.entries(flowsByWorktree);
  if (flowEntries.length === 0) {
    return EMPTY_ZEN_CHILL_FLOWS_SUMMARY;
  }

  const projectById = new Map<string, ProjectConfig>();
  for (const p of projects) {
    projectById.set(p.id, p);
  }

  const wtByNormPath = new Map<string, WorktreeLookupEntry>();
  for (const [pid, wts] of Object.entries(worktreesByProject)) {
    const project = projectById.get(pid);
    if (!project) continue;
    for (const wt of wts) {
      const norm = normalizePath(wt.path);
      if (!norm) continue;
      if (removingWorktreePaths?.[norm] || removingWorktreePaths?.[wt.path]) {
        continue;
      }
      wtByNormPath.set(norm, { project, worktree: wt });
    }
  }

  const runningByNormWt = new Map<string, EnrichedSession>();
  for (const s of runningCards) {
    if (s.terminal.state !== "live" || isPlainShellTerminal(s.terminal)) {
      continue;
    }
    const norm = normalizePath(s.worktreePath);
    if (!norm) continue;
    const prev = runningByNormWt.get(norm);
    if (
      !prev ||
      s.priorityScore < prev.priorityScore ||
      (s.priorityScore === prev.priorityScore &&
        (s.terminal.created_ms ?? 0) < (prev.terminal.created_ms ?? 0))
    ) {
      runningByNormWt.set(norm, s);
    }
  }

  const outgoingByRequestId = new Map<string, ChillOutgoingSummaryItem>();
  for (const outItem of outgoingSummary.items) {
    outgoingByRequestId.set(outItem.review.request.request_id, outItem);
  }

  const authoredState: SelectWorktreeAuthoredReviewState = {
    settings: {
      team: {
        enabled: teamEnabled,
        track_outgoing_prs: trackOutgoingPrs,
      },
    },
    authoredReviewsByPr,
    authoredReviewsByBranch,
  };

  const claimedOutgoingRequestIds = new Set<string>();
  const claimedWorktreePaths = new Set<string>();
  const items: ChillFlowItem[] = [];
  let workingFlowCount = 0;
  let reviewAttentionInFlowsCount = 0;
  let nonReviewActionCount = 0;

  for (const [rawNormWt, flow] of flowEntries) {
    if (!flow) continue;
    const normWt = normalizePath(rawNormWt);
    const wtEntry = wtByNormPath.get(normWt);
    if (!wtEntry) continue;

    const { project, worktree } = wtEntry;
    const cardMeta = worktreeMeta[normWt];
    const effectiveBranch =
      worktree.rebase_branch?.trim() ||
      worktree.branch?.trim() ||
      flow.branch?.trim() ||
      "(detached)";
    const display = resolveWorktreeDisplay({
      worktree,
      displayName: cardMeta?.display_name,
      isAutoReview: false,
    });
    const worktreeName = display.titleText || effectiveBranch;
    const compactGoal = flow.goal.replace(/\s+/g, " ").trim();
    const goalPreview =
      compactGoal && compactGoal !== worktreeName ? compactGoal : null;
    const title = worktreeName;

    const matchedOpenPr = selectWorktreeMatchedOpenPr(
      worktree.is_main,
      project.id,
      effectiveBranch,
      cardMeta,
      myOpenPrs,
      myOpenPrByProjectBranch
    );

    const canonicalPr = resolveCanonicalWorktreePr({
      isMain: worktree.is_main,
      worktreePath: worktree.path,
      projectId: project.id,
      project,
      branch: effectiveBranch,
      cardMeta,
      matchedOpenPr,
      authoredState,
    });

    let matchedAuthored = canonicalPr.authoredReview;
    if (!matchedAuthored && teamEnabled && trackOutgoingPrs && flow.pr_number != null) {
      matchedAuthored = selectCanonicalWorktreeAuthoredReview(authoredState, {
        isMain: worktree.is_main,
        isAutoReview: false,
        project,
        branch: effectiveBranch,
        prNumber: flow.pr_number,
        prUrl: flow.pr_url ?? null,
        expectedRepoUrl: matchedOpenPr?.repo_url ?? null,
        prBadgeHidden: cardMeta?.pr_badge_hidden,
        hasManualPr: false,
        exactPrNumber: flow.pr_number,
      });
    }

    const matchedOutgoing = matchedAuthored
      ? outgoingByRequestId.get(matchedAuthored.request.request_id) ?? null
      : null;

    if (matchedOutgoing) {
      claimedOutgoingRequestIds.add(matchedOutgoing.review.request.request_id);
    }
    claimedWorktreePaths.add(normWt);

    const runningSession = runningByNormWt.get(normWt) ?? null;
    const liveAiAddress =
      runningSession?.address ?? liveAiAddressByWorktree.get(normWt) ?? null;
    const hasLiveAiSession = Boolean(liveAiAddress);

    const curRec = getFlowStageRecord(flow, flow.current_stage);
    const curDesc = getFlowStageDescriptor(flow.current_stage, flow);
    const isInterrupted = isFlowStageInterrupted({
      flow,
      viewingStage: flow.current_stage,
      isViewingCurrentStage: true,
      isAiRunning: Boolean(runningSession),
      dispatchPending: false,
      hasLiveAiSession,
      hasMarkdownDoc: Boolean(curRec.doc_updated_ms || curRec.doc_revision > 0),
    });

    const pipeline = getEffectiveFlowPipeline(flow);
    const pipelineDots: FlowPipelineDotItem[] = pipeline.map((stage) => {
      const rec = getFlowStageRecord(flow, stage);
      const desc = getFlowStageDescriptor(stage, flow);
      const isCurrent = flow.current_stage === stage;
      const dotStatus: FlowStageStatus =
        runningSession && isCurrent && rec.status === "awaiting_approval"
          ? "active"
          : rec.status;
      return {
        stage,
        label: desc.shortLabel,
        status: dotStatus,
        isCurrent,
      };
    });

    const prNumber = canonicalPr.prNumber ?? flow.pr_number ?? null;
    const prUrl = canonicalPr.prUrl ?? flow.pr_url ?? null;
    const isMerged = Boolean(worktree.is_merged);
    const urgency = classifyFlowUrgency({
      flow,
      curStatus: curRec.status,
      curStageKind: curDesc.kind,
      supportsGoalEntry: Boolean(curDesc.capabilities.supportsGoalEntry),
      isInterrupted,
      isMerged,
      teamEnabled,
      trackOutgoingPrs,
      runningSession,
      matchedOutgoing,
    });

    if (runningSession) {
      workingFlowCount += 1;
    }
    if (
      urgency.actionKind === "changes_requested" ||
      urgency.actionKind === "dismissed"
    ) {
      reviewAttentionInFlowsCount += 1;
    } else if (urgency.urgencyGroup === "action" && urgency.actionKind !== "commented") {
      nonReviewActionCount += 1;
    }

    const displayActivityMs =
      matchedOutgoing && matchedOutgoing.displayActivityMs > 0
        ? matchedOutgoing.displayActivityMs
        : flow.updated_ms || flow.created_ms || 0;

    const hasReviewFeedback = Boolean(
      matchedOutgoing &&
        matchedOutgoing.reviewers.some(
          (r) => r.status === "changes_requested" || r.status === "commented"
        )
    );
    const workingFallbackText = runningSession
      ? resolveFlowWorkingFallbackText(flow, {
          hasReviewFeedback,
          prNumber,
        })
      : null;

    items.push({
      normWorktreePath: normWt,
      worktreePath: worktree.path,
      projectId: project.id,
      projectName: project.name,
      projectColor: project.color,
      branch: effectiveBranch,
      worktreeName,
      goalPreview,
      title,
      flow,
      chipSummary: resolveFlowChipSummary(flow, {
        isAiRunning: Boolean(runningSession),
        hasLiveAiSession,
        omitPrPrefix: prNumber != null,
        hasReviewFeedback,
      }),
      pipelineDots,
      prNumber,
      prUrl,
      isMerged,
      matchedOutgoing,
      runningSession,
      liveAiAddress,
      hasLiveAiSession,
      isInterrupted,
      urgencyGroup: urgency.urgencyGroup,
      actionKind: urgency.actionKind,
      sortRank: urgency.sortRank,
      actionHint: urgency.actionHint,
      workingFallbackText,
      displayActivityMs,
    });
  }

  if (items.length === 0) {
    return EMPTY_ZEN_CHILL_FLOWS_SUMMARY;
  }

  items.sort((a, b) => {
    if (a.sortRank !== b.sortRank) return a.sortRank - b.sortRank;
    if (a.displayActivityMs !== b.displayActivityMs) {
      return b.displayActivityMs - a.displayActivityMs;
    }
    return a.normWorktreePath.localeCompare(b.normWorktreePath);
  });

  const actionItems: ChillFlowItem[] = [];
  const activeWaitingItems: ChillFlowItem[] = [];
  for (const item of items) {
    if (item.urgencyGroup === "action") {
      actionItems.push(item);
    } else {
      activeWaitingItems.push(item);
    }
  }

  return {
    items,
    actionItems,
    activeWaitingItems,
    hasBothGroups: actionItems.length > 0 && activeWaitingItems.length > 0,
    totalCount: items.length,
    actionCount: actionItems.length,
    nonReviewActionCount,
    workingFlowCount,
    reviewAttentionInFlowsCount,
    claimedOutgoingRequestIds,
    claimedWorktreePaths,
  };
}

/**
 * Excludes Outgoing PRs already owned and displayed inside active Flows so Zen never
 * renders duplicate PR rows. Returns the exact input reference when nothing is claimed.
 */
export function filterNonFlowOutgoingSummary(
  summary: ChillOutgoingSummary,
  claimedRequestIds: ReadonlySet<string>,
  localDayAnchorMs?: number
): ChillOutgoingSummary {
  if (claimedRequestIds.size === 0 || summary.totalCount === 0) {
    return summary;
  }
  const items = summary.items.filter(
    (item) => !claimedRequestIds.has(item.review.request.request_id)
  );
  if (items.length === summary.items.length) {
    return summary;
  }
  const active = summary.active.filter(
    (item) => !claimedRequestIds.has(item.review.request.request_id)
  );
  const completed = summary.completed.filter(
    (item) => !claimedRequestIds.has(item.review.request.request_id)
  );
  const attentionCount = items.filter(
    (item) => item.pendingCount === 0 && item.hasAttention
  ).length;
  const stageCounts = summarizeChillOutgoingStageCounts(items);
  const completedTodayCount =
    localDayAnchorMs !== undefined
      ? completed.filter((item) => item.displayActivityMs >= localDayAnchorMs).length
      : Math.min(summary.completedTodayCount, completed.length);

  return {
    items,
    active,
    completed,
    completedTodayCount,
    attentionCount,
    ...stageCounts,
    totalCount: items.length,
  };
}

/**
 * Excludes running AI sessions already owned and rendered inside active Flows so Zen
 * never duplicates live Flow workers in the Working section. Returns the exact input
 * reference when nothing is claimed.
 */
export function filterNonFlowWorkingBuckets(
  buckets: ChillWorkingBuckets,
  claimedWorktreePaths: ReadonlySet<string>
): ChillWorkingBuckets {
  if (claimedWorktreePaths.size === 0 || buckets.totalRunningCount === 0) {
    return buckets;
  }
  const myPr = buckets.myPr.filter(
    (item) => !claimedWorktreePaths.has(item.normWorktreePath)
  );
  const autoReview = buckets.autoReview.filter(
    (item) => !claimedWorktreePaths.has(item.normWorktreePath)
  );
  const other = buckets.other.filter(
    (item) => !claimedWorktreePaths.has(item.normWorktreePath)
  );
  const totalRunningCount = myPr.length + autoReview.length + other.length;
  if (totalRunningCount === buckets.totalRunningCount) {
    return buckets;
  }
  const nonEmptyCategories: ChillWorkingCategory[] = [];
  if (myPr.length > 0) nonEmptyCategories.push("my_pr");
  if (autoReview.length > 0 || buckets.pendingAutoReviewJobs.length > 0) {
    nonEmptyCategories.push("auto_review");
  }
  if (other.length > 0) nonEmptyCategories.push("other");

  return {
    myPr,
    autoReview,
    pendingAutoReviewJobs: buckets.pendingAutoReviewJobs,
    other,
    totalRunningCount,
    nonEmptyCategories,
  };
}

/**
 * Computes proportional 12-column allocations for the Scenic bottom floating deck
 * supporting 1..4 active lanes (`flows`, `my_pr`, `auto_review`, `other`) without
 * vertically stacking extra rows over the central pixel/photo horizon.
 */
export function computeScenicDeckLayout(
  countsByCategory: Record<ScenicDeckCategory, number>
): ScenicDeckAllocation[] {
  const active = SCENIC_DECK_CATEGORY_ORDER.map((category) => ({
    category,
    count: countsByCategory[category] ?? 0,
  })).filter((entry) => entry.count > 0);

  if (active.length === 0) return [];

  if (active.length === 1) {
    const only = active[0];
    const innerGridCols: 1 | 2 | 3 =
      only.count === 1 ? 1 : only.count === 2 ? 2 : 3;
    return [
      {
        category: only.category,
        count: only.count,
        spanCols: 12,
        innerGridCols,
        maxVisibleCompact: innerGridCols * 2,
      },
    ];
  }

  if (active.length === 2) {
    const [a, b] = active;
    let spanA: 4 | 6 | 8 = 6;
    let spanB: 4 | 6 | 8 = 6;
    let gridA: 1 | 2 = 1;
    let gridB: 1 | 2 = 1;

    if (
      (a.count >= 3 && a.count >= b.count * 2) ||
      (a.category === "flows" && a.count >= 3 && b.count <= 2)
    ) {
      spanA = 8;
      gridA = 2;
      spanB = 4;
      gridB = 1;
    } else if (b.count >= 3 && b.count >= a.count * 2) {
      spanA = 4;
      gridA = 1;
      spanB = 8;
      gridB = 2;
    }

    return [
      {
        category: a.category,
        count: a.count,
        spanCols: spanA,
        innerGridCols: gridA,
        maxVisibleCompact: gridA * 2,
      },
      {
        category: b.category,
        count: b.count,
        spanCols: spanB,
        innerGridCols: gridB,
        maxVisibleCompact: gridB * 2,
      },
    ];
  }

  if (active.length === 3) {
    const sorted = [...active].sort((x, y) => y.count - x.count);
    const dominant =
      sorted[0].count >= 3 && sorted[0].count >= sorted[1].count * 2
        ? sorted[0].category
        : null;

    return active.map((entry) => {
      const isDom = dominant === entry.category;
      const spanCols: 3 | 4 | 6 = dominant ? (isDom ? 6 : 3) : 4;
      const innerGridCols: 1 | 2 = isDom ? 2 : 1;
      return {
        category: entry.category,
        count: entry.count,
        spanCols,
        innerGridCols,
        maxVisibleCompact: innerGridCols * 2,
      };
    });
  }

  return active.map((entry) => ({
    category: entry.category,
    count: entry.count,
    spanCols: 3,
    innerGridCols: 1,
    maxVisibleCompact: 2,
  }));
}
