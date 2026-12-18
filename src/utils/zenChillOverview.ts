import type {
  AutoMissionInfo,
  AutoReviewJob,
  EnrichedSession,
  ReviewAssignmentStatus,
  ReviewModelTier,
  ReviewRequestWithAssignments,
  WorktreeCardMeta,
} from "../types/domain";
import { normalizePath } from "../workers/dashboardLogic";
import {
  resolveEffectiveMission,
  type EffectiveMission,
} from "./missionDetector";
import {
  findAuthoredReviewForCard,
  formatAssignmentChip,
  resolveAssignmentRequestedMs,
  resolvePrLatestRequestedMs,
  type AssignmentChipInfo,
} from "./teamReviews";
import { partitionOutgoingReviews, sortOutgoingReviews } from "./zenReviews";
import {
  findRunningWorkerForPr,
  type RunningPrWorkerIndex,
  type RunningPrWorktreeMatch,
} from "./prWorkingStatus";

export type ChillWorkingCategory = "my_pr" | "auto_review" | "other";
export type ChillHudDensity = "compact" | "ambient";

export const CHILL_HUD_DENSITY_KEY = "jjdr.zen_chill_hud_density.v1";

export const CHILL_CATEGORY_ORDER: readonly ChillWorkingCategory[] = [
  "my_pr",
  "auto_review",
  "other",
] as const;

export function readStoredChillHudDensity(): ChillHudDensity {
  try {
    const raw = window.localStorage.getItem(CHILL_HUD_DENSITY_KEY);
    return raw === "ambient" ? "ambient" : "compact";
  } catch {
    return "compact";
  }
}

export function writeStoredChillHudDensity(density: ChillHudDensity): void {
  try {
    window.localStorage.setItem(CHILL_HUD_DENSITY_KEY, density);
  } catch {
    // ignore storage errors
  }
}

export interface ClassifiedWorkingItem {
  session: EnrichedSession;
  category: ChillWorkingCategory;
  normWorktreePath: string;
  prNumber: number | null;
  prUrl: string | null;
  autoReviewJob: AutoReviewJob | null;
  authoredReview: ReviewRequestWithAssignments | null;
  mission: EffectiveMission;
}

export interface ChillWorkingBuckets {
  myPr: ClassifiedWorkingItem[];
  autoReview: ClassifiedWorkingItem[];
  pendingAutoReviewJobs: AutoReviewJob[];
  other: ClassifiedWorkingItem[];
  totalRunningCount: number;
  nonEmptyCategories: ChillWorkingCategory[];
}

export interface ChillColumnAllocation {
  category: ChillWorkingCategory;
  count: number;
  spanCols: 3 | 4 | 6 | 8 | 12;
  innerGridCols: 1 | 2 | 3;
  maxVisibleCompact: number;
}

export interface ChillOutgoingReviewerChip {
  reviewerId: string;
  status: ReviewAssignmentStatus;
  shortLabel: string;
  koLabel: string;
  tone: AssignmentChipInfo["tone"];
  requestedTier: ReviewModelTier | null;
  canRerequest: boolean;
  requestedAtMs: number;
  updatedMs: number;
  tooltip: string;
}

export interface ChillOutgoingSummaryItem {
  review: ReviewRequestWithAssignments;
  prNumber: number;
  prTitle: string;
  prUrl: string;
  repoShort: string;
  hasAttention: boolean;
  hasActionableComment: boolean;
  isCompleted: boolean;
  pendingCount: number;
  requestedAtMs: number;
  reviewers: ChillOutgoingReviewerChip[];
  linkedWorkingSession: EnrichedSession | null;
  workingInfo: RunningPrWorktreeMatch | null;
}

export interface ChillOutgoingSummary {
  items: ChillOutgoingSummaryItem[];
  active: ChillOutgoingSummaryItem[];
  completed: ChillOutgoingSummaryItem[];
  completedTodayCount: number;
  attentionCount: number;
  totalCount: number;
}

export interface ClassifyChillWorkingInput {
  runningCards: readonly EnrichedSession[];
  worktreeMeta: Record<string, WorktreeCardMeta>;
  autoMissionByWorktree: Record<string, AutoMissionInfo>;
  autoReviewJobs: readonly AutoReviewJob[];
  autoReviewJobsByWorktree: Record<string, AutoReviewJob>;
  authoredReviewsByPr: Record<number, ReviewRequestWithAssignments[]>;
  authoredReviewsByBranch: Record<string, ReviewRequestWithAssignments[]>;
}

const ACTIVE_AUTO_JOB_PHASES = new Set<string>([
  "reviewing",
  "creating_wt",
  "queued",
  "ready_for_ack",
]);

/**
 * Classifies live running sessions into 3 mutually exclusive buckets:
 * 1) auto_review: incoming automated PR review workers
 * 2) my_pr: user's authored PR working sessions
 * 3) other: all other running sessions
 * Also extracts queued / creating_wt auto-review jobs that do not yet have a running session.
 */
interface CachedChillMission {
  cardMeta: WorktreeCardMeta | undefined;
  autoMission: AutoMissionInfo | undefined;
  branch: string;
  statusMsg: string;
  lastPreviewLine: string;
  normWt: string;
  mission: EffectiveMission;
}

interface CachedChillWorkingItem {
  mission: EffectiveMission;
  autoJob: AutoReviewJob | null;
  authoredReview: ReviewRequestWithAssignments | null;
  item: ClassifiedWorkingItem;
}

const chillMissionCacheByAddr = new Map<string, CachedChillMission>();
const chillWorkingItemCache = new WeakMap<
  EnrichedSession,
  CachedChillWorkingItem
>();

export function classifyChillWorkingSessions(
  input: ClassifyChillWorkingInput
): ChillWorkingBuckets {
  const {
    runningCards,
    worktreeMeta,
    autoMissionByWorktree,
    autoReviewJobs,
    autoReviewJobsByWorktree,
    authoredReviewsByPr,
    authoredReviewsByBranch,
  } = input;

  const jobByAddr = new Map<string, AutoReviewJob>();
  for (const job of autoReviewJobs) {
    if (!job.terminal_address) continue;
    const prev = jobByAddr.get(job.terminal_address);
    if (
      !prev ||
      (ACTIVE_AUTO_JOB_PHASES.has(job.phase) &&
        !ACTIVE_AUTO_JOB_PHASES.has(prev.phase))
    ) {
      jobByAddr.set(job.terminal_address, job);
    }
  }

  const matchedAutoJobIds = new Set<string>();
  const myPr: ClassifiedWorkingItem[] = [];
  const autoReview: ClassifiedWorkingItem[] = [];
  const other: ClassifiedWorkingItem[] = [];

  if (chillMissionCacheByAddr.size > 128) {
    chillMissionCacheByAddr.clear();
  }

  for (const session of runningCards) {
    const cachedMission = chillMissionCacheByAddr.get(session.address);
    const normWt = cachedMission?.normWt ?? normalizePath(session.worktreePath);
    const cardMeta = worktreeMeta[normWt];
    const autoMission = autoMissionByWorktree[normWt];
    const statusMsg = session.terminal.status?.msg ?? "";
    const lastPreviewLine =
      session.previewLines.length > 0
        ? session.previewLines[session.previewLines.length - 1]
        : "";
    let mission: EffectiveMission;
    if (
      cachedMission &&
      cachedMission.cardMeta === cardMeta &&
      cachedMission.autoMission === autoMission &&
      cachedMission.branch === session.branch &&
      cachedMission.statusMsg === statusMsg &&
      cachedMission.lastPreviewLine === lastPreviewLine
    ) {
      mission = cachedMission.mission;
    } else {
      mission = resolveEffectiveMission(cardMeta, autoMission, {
        branch: session.branch,
        statusMsg,
        previewLines: session.previewLines,
      });
      chillMissionCacheByAddr.set(session.address, {
        cardMeta,
        autoMission,
        branch: session.branch,
        statusMsg,
        lastPreviewLine,
        normWt,
        mission,
      });
    }

    const autoJob =
      autoReviewJobsByWorktree[normWt] ?? jobByAddr.get(session.address) ?? null;
    if (autoJob) {
      matchedAutoJobIds.add(autoJob.request_id);
      const cachedItem = chillWorkingItemCache.get(session);
      if (
        cachedItem &&
        cachedItem.mission === mission &&
        cachedItem.autoJob === autoJob &&
        cachedItem.authoredReview === null &&
        cachedItem.item.category === "auto_review"
      ) {
        autoReview.push(cachedItem.item);
        continue;
      }
      const nextItem: ClassifiedWorkingItem = {
        session,
        category: "auto_review",
        normWorktreePath: normWt,
        prNumber: autoJob.pr_number,
        prUrl: autoJob.pr_url || null,
        autoReviewJob: autoJob,
        authoredReview: null,
        mission,
      };
      chillWorkingItemCache.set(session, {
        mission,
        autoJob,
        authoredReview: null,
        item: nextItem,
      });
      autoReview.push(nextItem);
      continue;
    }

    const candidates =
      (mission.prNumber !== null
        ? authoredReviewsByPr[mission.prNumber]
        : undefined) ??
      (session.branch ? authoredReviewsByBranch[session.branch] : undefined);

    const authoredReview =
      candidates && candidates.length > 0
        ? findAuthoredReviewForCard(candidates, {
            prNumber: mission.prNumber,
            prUrl: mission.prUrl,
            branch: session.branch,
          })
        : null;

    if (authoredReview !== null) {
      const cachedItem = chillWorkingItemCache.get(session);
      if (
        cachedItem &&
        cachedItem.mission === mission &&
        cachedItem.autoJob === null &&
        cachedItem.authoredReview === authoredReview &&
        cachedItem.item.category === "my_pr"
      ) {
        myPr.push(cachedItem.item);
        continue;
      }
      const nextItem: ClassifiedWorkingItem = {
        session,
        category: "my_pr",
        normWorktreePath: normWt,
        prNumber: authoredReview.request.pr_number,
        prUrl: authoredReview.request.pr_url || mission.prUrl,
        autoReviewJob: null,
        authoredReview,
        mission,
      };
      chillWorkingItemCache.set(session, {
        mission,
        autoJob: null,
        authoredReview,
        item: nextItem,
      });
      myPr.push(nextItem);
      continue;
    }

    if (mission.prNumber !== null && mission.kind !== "review") {
      const cachedItem = chillWorkingItemCache.get(session);
      if (
        cachedItem &&
        cachedItem.mission === mission &&
        cachedItem.autoJob === null &&
        cachedItem.authoredReview === null &&
        cachedItem.item.category === "my_pr"
      ) {
        myPr.push(cachedItem.item);
        continue;
      }
      const nextItem: ClassifiedWorkingItem = {
        session,
        category: "my_pr",
        normWorktreePath: normWt,
        prNumber: mission.prNumber,
        prUrl: mission.prUrl,
        autoReviewJob: null,
        authoredReview: null,
        mission,
      };
      chillWorkingItemCache.set(session, {
        mission,
        autoJob: null,
        authoredReview: null,
        item: nextItem,
      });
      myPr.push(nextItem);
      continue;
    }

    const cachedItem = chillWorkingItemCache.get(session);
    if (
      cachedItem &&
      cachedItem.mission === mission &&
      cachedItem.autoJob === null &&
      cachedItem.authoredReview === null &&
      cachedItem.item.category === "other"
    ) {
      other.push(cachedItem.item);
      continue;
    }
    const nextItem: ClassifiedWorkingItem = {
      session,
      category: "other",
      normWorktreePath: normWt,
      prNumber: mission.prNumber,
      prUrl: mission.prUrl,
      autoReviewJob: null,
      authoredReview: null,
      mission,
    };
    chillWorkingItemCache.set(session, {
      mission,
      autoJob: null,
      authoredReview: null,
      item: nextItem,
    });
    other.push(nextItem);
  }

  const pendingAutoReviewJobs = autoReviewJobs
    .filter(
      (j) =>
        (j.phase === "queued" || j.phase === "creating_wt") &&
        !matchedAutoJobIds.has(j.request_id)
    )
    .sort((a, b) => {
      const pa = a.phase === "creating_wt" ? 0 : 1;
      const pb = b.phase === "creating_wt" ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return a.created_ms - b.created_ms;
    });

  const nonEmptyCategories: ChillWorkingCategory[] = [];
  if (myPr.length > 0) nonEmptyCategories.push("my_pr");
  if (autoReview.length > 0 || pendingAutoReviewJobs.length > 0) {
    nonEmptyCategories.push("auto_review");
  }
  if (other.length > 0) nonEmptyCategories.push("other");

  return {
    myPr,
    autoReview,
    pendingAutoReviewJobs,
    other,
    totalRunningCount: runningCards.length,
    nonEmptyCategories,
  };
}

/**
 * Computes proportional 12-column allocations for non-empty working categories
 * so skewed counts automatically expand into 2-column sub-grids to keep heights balanced.
 */
export function computeChillColumnLayout(
  countsByCategory: Record<ChillWorkingCategory, number>,
  mode: "scenic" | "classic"
): ChillColumnAllocation[] {
  const active = CHILL_CATEGORY_ORDER.map((category) => ({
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
        maxVisibleCompact: mode === "scenic" ? innerGridCols * 2 : only.count,
      },
    ];
  }

  if (active.length === 2) {
    const [a, b] = active;
    let spanA: 4 | 6 | 8 = 6;
    let spanB: 4 | 6 | 8 = 6;
    let gridA: 1 | 2 = 1;
    let gridB: 1 | 2 = 1;

    if (a.count >= 3 && a.count >= b.count * 2) {
      spanA = 8;
      gridA = 2;
      spanB = 4;
      gridB = 1;
    } else if (b.count >= 3 && b.count >= a.count * 2) {
      spanA = 4;
      gridA = 1;
      spanB = 8;
      gridB = 2;
    } else if (mode === "classic") {
      gridA = a.count >= 4 ? 2 : 1;
      gridB = b.count >= 4 ? 2 : 1;
    }

    return [
      {
        category: a.category,
        count: a.count,
        spanCols: spanA,
        innerGridCols: gridA,
        maxVisibleCompact: mode === "scenic" ? gridA * 2 : a.count,
      },
      {
        category: b.category,
        count: b.count,
        spanCols: spanB,
        innerGridCols: gridB,
        maxVisibleCompact: mode === "scenic" ? gridB * 2 : b.count,
      },
    ];
  }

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
      maxVisibleCompact: mode === "scenic" ? innerGridCols * 2 : entry.count,
    };
  });
}

function statusToKoLabel(status: ReviewAssignmentStatus): string {
  switch (status) {
    case "requested":
      return "대기";
    case "approved":
      return "승인";
    case "changes_requested":
      return "수정요청";
    case "commented":
      return "코멘트";
    case "dismissed":
    default:
      return "해제";
  }
}

function toOutgoingItem(
  review: ReviewRequestWithAssignments,
  isCompleted: boolean,
  myPrWorkingItems: readonly ClassifiedWorkingItem[],
  runningPrWorkers?: RunningPrWorkerIndex
): ChillOutgoingSummaryItem {
  const { request, assignments } = review;
  const repoShort = request.repo_url.split("/").pop() ?? request.repo_url;
  const prFallbackMs = request.updated_ms ?? request.created_ms;
  const requestedAtMs = resolvePrLatestRequestedMs(review);
  const reviewers: ChillOutgoingReviewerChip[] = assignments.map((a) => {
    const chip = formatAssignmentChip(a);
    return {
      reviewerId: a.reviewer_id,
      status: a.status,
      shortLabel: chip.shortLabel,
      koLabel: statusToKoLabel(a.status),
      tone: chip.tone,
      requestedTier: chip.requestedTier,
      canRerequest: chip.canRerequest,
      requestedAtMs: resolveAssignmentRequestedMs(a, prFallbackMs),
      updatedMs: a.updated_ms,
      tooltip: chip.tooltip,
    };
  });

  const hasAttention = assignments.some(
    (a) => a.status === "changes_requested" || a.status === "dismissed"
  );
  const hasActionableComment = assignments.some(
    (a) => a.status === "changes_requested" || a.status === "commented"
  );
  const pendingCount = assignments.filter((a) => a.status === "requested").length;

  const workingInfo = runningPrWorkers
    ? findRunningWorkerForPr(runningPrWorkers, {
        repoUrl: request.repo_url,
        prNumber: request.pr_number,
        headBranch: request.head_branch,
      })
    : null;

  const linked = runningPrWorkers
    ? workingInfo?.session ?? null
    : myPrWorkingItems.find(
        (item) =>
          item.authoredReview?.request.request_id === request.request_id ||
          item.prNumber === request.pr_number ||
          (Boolean(request.head_branch) &&
            item.session.branch === request.head_branch)
      )?.session ?? null;

  return {
    review,
    prNumber: request.pr_number,
    prTitle: request.pr_title || `PR #${request.pr_number}`,
    prUrl: request.pr_url,
    repoShort,
    hasAttention,
    hasActionableComment,
    isCompleted,
    pendingCount,
    requestedAtMs,
    reviewers,
    linkedWorkingSession: linked,
    workingInfo,
  };
}

/**
 * Builds concise outgoing review summary items for all open authored PRs
 * (sorted by priority: attention -> waiting -> completed), cross-linked to
 * any matching local My PR working session.
 */
export function buildChillOutgoingSummary(
  visibleAuthoredReviews: readonly ReviewRequestWithAssignments[],
  myPrWorkingItems: readonly ClassifiedWorkingItem[],
  nowMs = Date.now(),
  runningPrWorkers?: RunningPrWorkerIndex
): ChillOutgoingSummary {
  const partitioned = partitionOutgoingReviews(visibleAuthoredReviews, nowMs);
  const completedIds = new Set(
    partitioned.completed.map((r) => r.request.request_id)
  );
  const itemById = new Map<string, ChillOutgoingSummaryItem>();
  const items = sortOutgoingReviews(visibleAuthoredReviews).map((r) => {
    const item = toOutgoingItem(
      r,
      completedIds.has(r.request.request_id),
      myPrWorkingItems,
      runningPrWorkers
    );
    itemById.set(r.request.request_id, item);
    return item;
  });
  const active = partitioned.active
    .map((r) => itemById.get(r.request.request_id))
    .filter((it): it is ChillOutgoingSummaryItem => Boolean(it));
  const completed = partitioned.completed
    .map((r) => itemById.get(r.request.request_id))
    .filter((it): it is ChillOutgoingSummaryItem => Boolean(it));
  const attentionCount = items.filter((item) => item.hasAttention).length;

  return {
    items,
    active,
    completed,
    completedTodayCount: partitioned.completedTodayCount,
    attentionCount,
    totalCount: items.length,
  };
}

export type ChillHeaderHighlightTone = "sky" | "amber" | "violet" | "emerald";
export type ChillHeaderHighlightAction = "reviews" | "recap" | null;

export interface ChillHeaderHighlight {
  id: string;
  label: string;
  tone: ChillHeaderHighlightTone;
  tooltip: string;
  action: ChillHeaderHighlightAction;
}

export interface BuildChillHeaderHighlightsInput {
  runningCount: number;
  outgoingAttentionCount: number;
  outgoingActiveCount: number;
  pendingAutoReviewCount: number;
  clearedToday: number;
}

/**
 * Builds up to 3 high-signal status highlights for the Zen "Time to chill" header,
 * replacing low-value idle/standby counts with actionable work/PR/recap metrics.
 */
export function buildChillHeaderHighlights(
  input: BuildChillHeaderHighlightsInput
): ChillHeaderHighlight[] {
  const chips: ChillHeaderHighlight[] = [];

  if (input.runningCount > 0) {
    chips.push({
      id: "working",
      label: `${input.runningCount} working`,
      tone: "sky",
      tooltip: `현재 작업 중인 에이전트 ${input.runningCount}개`,
      action: null,
    });
  }

  if (input.outgoingAttentionCount > 0) {
    chips.push({
      id: "pr_attention",
      label: `${input.outgoingAttentionCount} PR changes req`,
      tone: "amber",
      tooltip: `수정 요청/확인이 필요한 내 PR ${input.outgoingAttentionCount}건 (클릭하여 Reviews 열기)`,
      action: "reviews",
    });
  } else if (input.outgoingActiveCount > 0) {
    chips.push({
      id: "pr_waiting",
      label: `${input.outgoingActiveCount} PR waiting`,
      tone: "violet",
      tooltip: `리뷰 대기 중인 내 PR ${input.outgoingActiveCount}건 (클릭하여 Reviews 열기)`,
      action: "reviews",
    });
  }

  if (input.pendingAutoReviewCount > 0 && chips.length < 3) {
    chips.push({
      id: "review_queued",
      label: `${input.pendingAutoReviewCount} review queued`,
      tone: "violet",
      tooltip: `대기 중인 자동 리뷰 ${input.pendingAutoReviewCount}건 (클릭하여 Reviews 열기)`,
      action: "reviews",
    });
  }

  if (input.clearedToday > 0 && chips.length < 3) {
    chips.push({
      id: "cleared_today",
      label: `${input.clearedToday} cleared`,
      tone: "emerald",
      tooltip: `오늘 완료한 작업 ${input.clearedToday}건 (클릭하여 Daily Recap 열기)`,
      action: "recap",
    });
  }

  if (chips.length === 0) {
    chips.push({
      id: "all_clear",
      label: "All clear",
      tone: "emerald",
      tooltip: "진행 중인 작업과 대기 중인 리뷰가 없습니다",
      action: null,
    });
  }

  return chips.slice(0, 3);
}

export type ChillQuietSubtitleTone = "ready" | "run" | "warn";

export interface ChillQuietSubtitle {
  text: string;
  tone: ChillQuietSubtitleTone;
}

export interface BuildChillQuietSubtitleInput {
  runningCount: number;
  pendingAutoReviewCount: number;
  outgoingTotalCount: number;
  outgoingActiveCount: number;
  outgoingAttentionCount: number;
}

/**
 * Builds a single calm, context-aware subtitle line and visual tone for the
 * Default ("Quiet Lounge") Time to Chill hero without repeating zero counters.
 */
export function buildChillQuietSubtitle(
  input: BuildChillQuietSubtitleInput
): ChillQuietSubtitle {
  const {
    runningCount,
    pendingAutoReviewCount,
    outgoingTotalCount,
    outgoingActiveCount,
    outgoingAttentionCount,
  } = input;
  const prWord = (n: number) => (n === 1 ? "PR" : "PRs");
  const needsVerb = (n: number) => (n === 1 ? "needs" : "need");

  if (runningCount === 0 && pendingAutoReviewCount === 0) {
    if (outgoingAttentionCount > 0) {
      return {
        text: `All clear · ${outgoingAttentionCount} ${prWord(outgoingAttentionCount)} ${needsVerb(outgoingAttentionCount)} feedback`,
        tone: "warn",
      };
    }
    if (outgoingActiveCount > 0) {
      return {
        text: `All clear · ${outgoingActiveCount} ${prWord(outgoingActiveCount)} waiting`,
        tone: "ready",
      };
    }
    if (outgoingTotalCount > 0) {
      return {
        text: `All clear · ${outgoingTotalCount} ${prWord(outgoingTotalCount)} reviewed`,
        tone: "ready",
      };
    }
    return {
      text: "All clear · Everything is settled",
      tone: "ready",
    };
  }

  if (runningCount === 0 && pendingAutoReviewCount > 0) {
    const base = `${pendingAutoReviewCount} auto-${
      pendingAutoReviewCount === 1 ? "review" : "reviews"
    } queued`;
    if (outgoingAttentionCount > 0) {
      return {
        text: `${base} · ${outgoingAttentionCount} ${prWord(outgoingAttentionCount)} ${needsVerb(outgoingAttentionCount)} feedback`,
        tone: "warn",
      };
    }
    if (outgoingActiveCount > 0) {
      return {
        text: `${base} · ${outgoingActiveCount} ${prWord(outgoingActiveCount)} waiting`,
        tone: "run",
      };
    }
    return { text: base, tone: "run" };
  }

  const workPart = `${runningCount} working`;
  if (outgoingAttentionCount > 0) {
    return {
      text: `${workPart} · ${outgoingAttentionCount} ${prWord(outgoingAttentionCount)} ${needsVerb(outgoingAttentionCount)} feedback`,
      tone: "warn",
    };
  }
  if (outgoingActiveCount > 0) {
    return {
      text: `${workPart} · ${outgoingActiveCount} ${prWord(outgoingActiveCount)} waiting`,
      tone: "run",
    };
  }
  if (pendingAutoReviewCount > 0) {
    return {
      text: `${workPart} · ${pendingAutoReviewCount} queued`,
      tone: "run",
    };
  }
  return {
    text: `${workPart} · Cards surface automatically when ready`,
    tone: "run",
  };
}
