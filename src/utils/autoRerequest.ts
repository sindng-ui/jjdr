import type {
  ReviewAssignmentStatus,
  ReviewModelTier,
  WorktreePushStatus,
} from "../types/domain";

export const MAX_PENDING_AUTO_REREQUESTS = 30;
export const AUTO_REREQUEST_TTL_MS = 2 * 60 * 60 * 1000;

export interface ReviewFixRerequestCandidate {
  reviewerId: string;
  status: ReviewAssignmentStatus;
  modelTier?: ReviewModelTier;
}

export interface ReviewFixDispatchContext {
  repoUrl: string;
  prNumber: number;
  prUrl: string;
  headBranch: string;
  baseHeadSha: string;
  reviewerId: string;
  modelTier?: ReviewModelTier;
  candidates?: ReviewFixRerequestCandidate[];
}

export function normalizeReviewFixCandidates(
  ctx: ReviewFixDispatchContext
): ReviewFixRerequestCandidate[] {
  const rawList: ReviewFixRerequestCandidate[] =
    ctx.candidates && ctx.candidates.length > 0
      ? ctx.candidates
      : ctx.reviewerId.trim()
      ? [
          {
            reviewerId: ctx.reviewerId,
            status: "commented",
            modelTier: ctx.modelTier,
          },
        ]
      : [];

  const seen = new Set<string>();
  const out: ReviewFixRerequestCandidate[] = [];
  for (const item of rawList) {
    const clean = item.reviewerId.trim().replace(/^@/, "");
    const key = clean.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      reviewerId: clean,
      status: item.status,
      modelTier: item.modelTier,
    });
  }
  return out;
}

export function makeAutoRerequestPrKey(
  repoUrl: string,
  prNumber: number
): string {
  const normRepo = repoUrl.trim().toLowerCase().replace(/\/+$/, "");
  return `${normRepo}#${prNumber}`;
}

export function groupPendingAutoRerequestsByPr(
  items: readonly PendingAutoRerequest[]
): PendingAutoRerequest[][] {
  const groups = new Map<string, PendingAutoRerequest[]>();
  for (const item of items) {
    const key = makeAutoRerequestPrKey(item.repoUrl, item.prNumber);
    const list = groups.get(key);
    if (list) {
      list.push(item);
    } else {
      groups.set(key, [item]);
    }
  }
  return Array.from(groups.values());
}

export type PendingAutoRerequestState = "waiting" | "not_pushed" | "requesting";

export interface PendingAutoRerequest {
  id: string;
  repoUrl: string;
  prNumber: number;
  prUrl: string;
  headBranch: string;
  baseHeadSha: string;
  reviewerId: string;
  modelTier?: ReviewModelTier;
  worktreePath?: string | null;
  terminalAddress?: string | null;
  createdAtMs: number;
  state: PendingAutoRerequestState;
  dirtyCount?: number;
  aheadCount?: number;
  statusDetail?: string | null;
}

export function makeAutoRerequestKey(
  repoUrl: string,
  prNumber: number,
  reviewerId: string
): string {
  const normRepo = repoUrl.trim().toLowerCase().replace(/\/+$/, "");
  const normReviewer = reviewerId.trim().replace(/^@/, "").toLowerCase();
  return `${normRepo}#${prNumber}:${normReviewer}`;
}

export function buildHiddenPushPromptSuffix(headBranch?: string): string {
  const branchHint = headBranch?.trim()
    ? ` (${headBranch.trim()} 브랜치)`
    : "";
  return `[자동 후속 안내] 모든 수정과 테스트 확인이 끝나면 변경사항을 git commit 한 뒤 원격 저장소${branchHint}에 git push까지 완료해줘. push가 완료되면 리뷰어에게 자동으로 재리뷰가 요청됩니다.`;
}

export function appendHiddenPushPrompt(
  userPrompt: string,
  headBranch?: string
): string {
  const trimmed = userPrompt.trim();
  const suffix = buildHiddenPushPromptSuffix(headBranch);
  if (!trimmed) return suffix;
  return `${trimmed}\n\n${suffix}`;
}

export function buildManualPushFollowupPrompt(
  headBranch: string,
  prNumber: number
): string {
  const branchText = headBranch.trim() || "현재 PR 브랜치";
  return `PR #${prNumber} (${branchText})의 리뷰 코멘트 수정사항이 아직 원격 브랜치에 push되지 않았습니다. git status와 테스트 상태를 확인한 뒤 문제가 없다면 변경사항을 commit하고 원격 브랜치(${branchText})로 git push를 완료해줘.`;
}

export function hasNewPushedCommit(
  baseHeadSha: string,
  latestHeadSha?: string | null
): boolean {
  const base = baseHeadSha.trim().toLowerCase();
  const latest = (latestHeadSha ?? "").trim().toLowerCase();
  if (!base || !latest) return false;
  return base !== latest;
}

export function formatNotPushedDetail(status: WorktreePushStatus): string {
  if (status.dirty_count > 0 && status.ahead_count > 0) {
    return `미커밋 ${status.dirty_count}건 · 미push 커밋 ${status.ahead_count}건`;
  }
  if (status.dirty_count > 0) {
    return `미커밋 변경 ${status.dirty_count}건`;
  }
  if (status.ahead_count > 0) {
    return `미push 커밋 ${status.ahead_count}건`;
  }
  return "변경사항 또는 push된 새 커밋 없음";
}

export function capPendingAutoRerequests(
  map: Record<string, PendingAutoRerequest>,
  nowMs: number = Date.now(),
  maxEntries: number = MAX_PENDING_AUTO_REREQUESTS
): Record<string, PendingAutoRerequest> {
  const entries = Object.entries(map).filter(
    ([, item]) => nowMs - item.createdAtMs <= AUTO_REREQUEST_TTL_MS
  );
  if (entries.length <= maxEntries) {
    return Object.fromEntries(entries);
  }
  entries.sort((a, b) => a[1].createdAtMs - b[1].createdAtMs);
  return Object.fromEntries(entries.slice(-maxEntries));
}

export function upsertPendingAutoRerequestsMap(
  prev: Record<string, PendingAutoRerequest>,
  items: PendingAutoRerequest[]
): Record<string, PendingAutoRerequest> {
  if (items.length === 0) return prev;
  const next = { ...prev };
  for (const item of items) next[item.id] = item;
  return capPendingAutoRerequests(next);
}

export function updatePendingAutoRerequestsMap(
  prev: Record<string, PendingAutoRerequest>,
  ids: string[],
  patch: Partial<PendingAutoRerequest>
): Record<string, PendingAutoRerequest> {
  if (ids.length === 0) return prev;
  let changed = false;
  const next = { ...prev };
  for (const id of ids) {
    const existing = next[id];
    if (existing) {
      next[id] = { ...existing, ...patch };
      changed = true;
    }
  }
  return changed ? next : prev;
}

export function removePendingAutoRerequestsMap(
  prev: Record<string, PendingAutoRerequest>,
  ids: string[]
): Record<string, PendingAutoRerequest> {
  if (ids.length === 0) return prev;
  let changed = false;
  const next = { ...prev };
  for (const id of ids) {
    if (id in next) {
      delete next[id];
      changed = true;
    }
  }
  return changed ? next : prev;
}
