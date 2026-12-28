import type { ReviewAssignmentStatus } from "../types/domain";
import type { ChillOutgoingSummaryItem } from "./zenChillOverview";

export type ChillOutgoingStage = "ready_for_action" | "waiting";

export type ChillOutgoingRowKind =
  | "changes_requested"
  | "commented"
  | "approved"
  | "waiting"
  | "neutral";

export interface ChillOutgoingStageGroup {
  key: ChillOutgoingStage;
  label: string;
  items: ChillOutgoingSummaryItem[];
}

export interface ChillOutgoingStageSplit {
  actionItems: ChillOutgoingSummaryItem[];
  waitingItems: ChillOutgoingSummaryItem[];
  groups: ChillOutgoingStageGroup[];
  hasBothGroups: boolean;
}

export interface ChillOutgoingStageCounts {
  waitingCount: number;
  nonAttentionWaitingCount: number;
  checkReadyCount: number;
  approvedCount: number;
}

export interface ChillReviewerBadgeStyle {
  bg: string;
  border: string;
  fg: string;
  icon: "check" | "comment" | null;
}

/**
 * Resolves the single semantic row kind for an Outgoing PR in Time to Chill:
 * - `waiting`: at least one reviewer is still pending (`requested`) — wait until all finish
 * - `changes_requested`: all reviewers responded and at least one requested changes
 * - `commented`: all reviewers responded, at least one left comments
 * - `approved`: all reviewers responded and every reviewer approved
 * - `neutral`: dismissed-only or empty assignments
 */
export function resolveChillOutgoingRowKind(
  item: Pick<ChillOutgoingSummaryItem, "pendingCount" | "reviewers">
): ChillOutgoingRowKind {
  if (item.pendingCount > 0) {
    return "waiting";
  }
  if (item.reviewers.some((r) => r.status === "changes_requested")) {
    return "changes_requested";
  }
  if (item.reviewers.some((r) => r.status === "commented")) {
    return "commented";
  }
  if (
    item.reviewers.length > 0 &&
    item.reviewers.every((r) => r.status === "approved")
  ) {
    return "approved";
  }
  return "neutral";
}

function latestItemTimestampMs(item: ChillOutgoingSummaryItem): number {
  let latest =
    item.review.request.updated_ms ?? item.review.request.created_ms ?? 0;
  for (const r of item.reviewers) {
    if (r.updatedMs > latest) latest = r.updatedMs;
  }
  return latest;
}

function actionRowPriority(kind: ChillOutgoingRowKind): number {
  switch (kind) {
    case "changes_requested":
      return 0;
    case "commented":
      return 1;
    case "approved":
      return 2;
    default:
      return 3;
  }
}

/**
 * Splits Time to Chill Outgoing PRs into 2 calm stages:
 * 1) `ready_for_action` ("확인 · 액션"): all reviewers responded (changes_requested > commented > approved > other)
 * 2) `waiting` ("리뷰 받는 중"): at least one reviewer still pending (changes_requested-mixed first)
 */
export function splitChillOutgoingStages(
  items: readonly ChillOutgoingSummaryItem[]
): ChillOutgoingStageSplit {
  const actionItems: ChillOutgoingSummaryItem[] = [];
  const waitingItems: ChillOutgoingSummaryItem[] = [];

  for (const item of items) {
    if (item.pendingCount > 0) {
      waitingItems.push(item);
    } else {
      actionItems.push(item);
    }
  }

  actionItems.sort((a, b) => {
    const pa = actionRowPriority(resolveChillOutgoingRowKind(a));
    const pb = actionRowPriority(resolveChillOutgoingRowKind(b));
    if (pa !== pb) return pa - pb;
    return latestItemTimestampMs(b) - latestItemTimestampMs(a);
  });

  waitingItems.sort((a, b) => {
    const pa = a.reviewers.some((r) => r.status === "changes_requested") ? 0 : 1;
    const pb = b.reviewers.some((r) => r.status === "changes_requested") ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return latestItemTimestampMs(b) - latestItemTimestampMs(a);
  });

  const groups: ChillOutgoingStageGroup[] = [];
  if (actionItems.length > 0) {
    groups.push({
      key: "ready_for_action",
      label: "확인 · 액션",
      items: actionItems,
    });
  }
  if (waitingItems.length > 0) {
    groups.push({
      key: "waiting",
      label: "리뷰 받는 중",
      items: waitingItems,
    });
  }

  return {
    actionItems,
    waitingItems,
    groups,
    hasBothGroups: actionItems.length > 0 && waitingItems.length > 0,
  };
}

/**
 * Summarizes stage counts used to keep the Default Quiet Lounge hero subtitle
 * in sync with the 2-stage Outgoing PR list.
 */
export function summarizeChillOutgoingStageCounts(
  items: readonly ChillOutgoingSummaryItem[]
): ChillOutgoingStageCounts {
  let waitingCount = 0;
  let nonAttentionWaitingCount = 0;
  let checkReadyCount = 0;
  let approvedCount = 0;

  for (const item of items) {
    if (item.pendingCount > 0) {
      waitingCount += 1;
      nonAttentionWaitingCount += 1;
      continue;
    }
    const kind = resolveChillOutgoingRowKind(item);
    if (kind === "commented") {
      checkReadyCount += 1;
    } else if (kind === "approved") {
      approvedCount += 1;
    }
  }

  return {
    waitingCount,
    nonAttentionWaitingCount,
    checkReadyCount,
    approvedCount,
  };
}

/**
 * Unified 3-signal + monochrome reviewer badge style for Time to Chill Popover & Scenic Strip:
 * - changes_requested: red action
 * - requested: warm yellow (`--warn-fg` across all 7 themes / amber on scenic)
 * - approved: green ready + check icon (green reserved exclusively for approval)
 * - commented: crisp monochrome + speech bubble icon (zero extra hue added)
 */
export function getChillReviewerChipStyle(
  status: ReviewAssignmentStatus,
  surface: "popover" | "scenic"
): ChillReviewerBadgeStyle {
  if (surface === "scenic") {
    switch (status) {
      case "changes_requested":
        return {
          bg: "rgba(153, 27, 27, 0.72)",
          border: "rgba(248, 113, 113, 0.65)",
          fg: "#fecaca",
          icon: null,
        };
      case "approved":
        return {
          bg: "rgba(6, 78, 59, 0.72)",
          border: "rgba(52, 211, 153, 0.6)",
          fg: "#a7f3d0",
          icon: "check",
        };
      case "commented":
        return {
          bg: "rgba(15, 23, 42, 0.74)",
          border: "rgba(226, 232, 240, 0.44)",
          fg: "#f1f5f9",
          icon: "comment",
        };
      case "requested":
        return {
          bg: "rgba(120, 53, 15, 0.72)",
          border: "rgba(251, 191, 36, 0.58)",
          fg: "#fde68a",
          icon: null,
        };
      case "dismissed":
      default:
        return {
          bg: "rgba(30, 41, 59, 0.65)",
          border: "rgba(148, 163, 184, 0.35)",
          fg: "#cbd5e1",
          icon: null,
        };
    }
  }

  switch (status) {
    case "changes_requested":
      return {
        bg: "var(--action-soft)",
        border: "var(--action-border)",
        fg: "var(--action-fg)",
        icon: null,
      };
    case "approved":
      return {
        bg: "var(--ready-soft)",
        border: "var(--ready-border)",
        fg: "var(--ready-fg)",
        icon: "check",
      };
    case "commented":
      return {
        bg: "var(--card-bg)",
        border: "var(--pill-border)",
        fg: "var(--text-primary)",
        icon: "comment",
      };
    case "requested":
      return {
        bg: "var(--warn-soft)",
        border: "var(--warn-border)",
        fg: "var(--warn-fg)",
        icon: null,
      };
    case "dismissed":
    default:
      return {
        bg: "var(--pill-bg)",
        border: "var(--pill-border)",
        fg: "var(--text-muted)",
        icon: null,
      };
  }
}

/**
 * Resolves the outer PR pill border color inside `ZenChillOutgoingStrip` consistently
 * with `resolveChillOutgoingRowKind`.
 */
export function getChillStripOuterBorder(
  rowKind: ChillOutgoingRowKind,
  isWorking: boolean,
  isScenic: boolean
): string {
  if (rowKind === "changes_requested") {
    return isScenic ? "rgba(248, 113, 113, 0.72)" : "var(--action-border)";
  }
  if (isWorking) {
    return isScenic ? "rgba(56, 189, 248, 0.58)" : "var(--run-border)";
  }
  if (rowKind === "approved") {
    return isScenic ? "rgba(52, 211, 153, 0.55)" : "var(--ready-border)";
  }
  if (rowKind === "commented") {
    return isScenic ? "rgba(226, 232, 240, 0.44)" : "var(--pill-border)";
  }
  if (rowKind === "waiting") {
    return isScenic ? "rgba(251, 191, 36, 0.42)" : "var(--warn-border)";
  }
  return isScenic ? "rgba(255, 255, 255, 0.18)" : "var(--card-border)";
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
  outgoingWaitingCount?: number;
  outgoingOtherWaitingCount?: number;
  outgoingCheckReadyCount?: number;
  outgoingApprovedCount?: number;
  flowsTotalCount?: number;
  flowsActionCount?: number;
  flowsNonReviewActionCount?: number;
}

/**
 * Builds a single calm, context-aware subtitle line and visual tone for the
 * Default ("Quiet Lounge") Time to Chill hero without repeating zero counters
 * or double-counting PRs that have both attention and pending reviewers.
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
    outgoingWaitingCount,
    outgoingOtherWaitingCount,
    outgoingCheckReadyCount,
    outgoingApprovedCount,
    flowsTotalCount = 0,
    flowsActionCount = 0,
    flowsNonReviewActionCount,
  } = input;
  const prWord = (n: number) => (n === 1 ? "PR" : "PRs");
  const flowWord = (n: number) => (n === 1 ? "flow" : "flows");
  const needsVerb = (n: number) => (n === 1 ? "needs" : "need");
  const waitingCount = outgoingWaitingCount ?? outgoingActiveCount;
  const checkReadyCount = outgoingCheckReadyCount ?? 0;
  const approvedCount = outgoingApprovedCount ?? 0;
  const attentionWaitCount =
    outgoingOtherWaitingCount ?? outgoingWaitingCount ?? 0;
  const explicitWaitTail =
    attentionWaitCount > 0 ? ` · ${attentionWaitCount} waiting` : "";
  const waitTail = waitingCount > 0 ? ` · ${waitingCount} waiting` : "";
  const nonReviewFlowActions = flowsNonReviewActionCount ?? flowsActionCount;

  if (runningCount === 0 && pendingAutoReviewCount === 0) {
    if (outgoingAttentionCount > 0) {
      const flowTail =
        nonReviewFlowActions > 0
          ? ` · ${nonReviewFlowActions} ${flowWord(nonReviewFlowActions)} ${needsVerb(nonReviewFlowActions)} action`
          : "";
      return {
        text: `All clear · ${outgoingAttentionCount} ${prWord(outgoingAttentionCount)} ${needsVerb(outgoingAttentionCount)} feedback${flowTail}${explicitWaitTail}`,
        tone: "warn",
      };
    }
    if (nonReviewFlowActions > 0) {
      const reviewTail =
        checkReadyCount > 0
          ? ` · ${checkReadyCount} ${prWord(checkReadyCount)} ready to check`
          : "";
      return {
        text: `${nonReviewFlowActions} ${flowWord(nonReviewFlowActions)} ${needsVerb(nonReviewFlowActions)} action${reviewTail}${waitTail}`,
        tone: "warn",
      };
    }
    if (checkReadyCount > 0) {
      return {
        text: `All clear · ${checkReadyCount} ${prWord(checkReadyCount)} ready to check${waitTail}`,
        tone: "ready",
      };
    }
    if (approvedCount > 0) {
      return {
        text: `All clear · ${approvedCount} ${prWord(approvedCount)} approved${waitTail}`,
        tone: "ready",
      };
    }
    if (waitingCount > 0) {
      return {
        text: `All clear · ${waitingCount} ${prWord(waitingCount)} waiting`,
        tone: "ready",
      };
    }
    if (outgoingTotalCount > 0) {
      return {
        text: `All clear · ${outgoingTotalCount} ${prWord(outgoingTotalCount)} reviewed`,
        tone: "ready",
      };
    }
    if (flowsTotalCount > 0) {
      return {
        text: `All clear · ${flowsTotalCount} ${flowWord(flowsTotalCount)} in progress`,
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
        text: `${base} · ${outgoingAttentionCount} ${prWord(outgoingAttentionCount)} ${needsVerb(outgoingAttentionCount)} feedback${explicitWaitTail}`,
        tone: "warn",
      };
    }
    if (nonReviewFlowActions > 0) {
      return {
        text: `${base} · ${nonReviewFlowActions} ${flowWord(nonReviewFlowActions)} ${needsVerb(nonReviewFlowActions)} action${waitTail}`,
        tone: "warn",
      };
    }
    if (checkReadyCount > 0) {
      return {
        text: `${base} · ${checkReadyCount} ${prWord(checkReadyCount)} ready to check${waitTail}`,
        tone: "run",
      };
    }
    if (approvedCount > 0) {
      return {
        text: `${base} · ${approvedCount} ${prWord(approvedCount)} approved${waitTail}`,
        tone: "run",
      };
    }
    if (waitingCount > 0) {
      return {
        text: `${base} · ${waitingCount} ${prWord(waitingCount)} waiting`,
        tone: "run",
      };
    }
    return { text: base, tone: "run" };
  }

  const workPart = `${runningCount} working`;
  if (outgoingAttentionCount > 0) {
    return {
      text: `${workPart} · ${outgoingAttentionCount} ${prWord(outgoingAttentionCount)} ${needsVerb(outgoingAttentionCount)} feedback${explicitWaitTail}`,
      tone: "warn",
    };
  }
  if (nonReviewFlowActions > 0) {
    return {
      text: `${workPart} · ${nonReviewFlowActions} ${flowWord(nonReviewFlowActions)} ${needsVerb(nonReviewFlowActions)} action${waitTail}`,
      tone: "warn",
    };
  }
  if (checkReadyCount > 0) {
    return {
      text: `${workPart} · ${checkReadyCount} ${prWord(checkReadyCount)} ready to check${waitTail}`,
      tone: "run",
    };
  }
  if (approvedCount > 0) {
    return {
      text: `${workPart} · ${approvedCount} ${prWord(approvedCount)} approved${waitTail}`,
      tone: "run",
    };
  }
  if (waitingCount > 0) {
    return {
      text: `${workPart} · ${waitingCount} ${prWord(waitingCount)} waiting`,
      tone: "run",
    };
  }
  if (pendingAutoReviewCount > 0) {
    return {
      text: `${workPart} · ${pendingAutoReviewCount} queued`,
      tone: "run",
    };
  }
  if (flowsTotalCount > 0) {
    return {
      text: `${workPart} · ${flowsTotalCount} ${flowWord(flowsTotalCount)} active`,
      tone: "run",
    };
  }
  return {
    text: `${workPart} · Cards surface automatically when ready`,
    tone: "run",
  };
}
