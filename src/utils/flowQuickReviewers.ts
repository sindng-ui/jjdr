import type {
  ReviewAssignmentStatus,
  ReviewAssignmentView,
  ReviewModelTier,
} from "../types/domain";
import { DEFAULT_REVIEW_MODEL_TIER } from "./teamSettings";
import {
  collectQuickSuggestReviewers,
  normalizeGithubHandle,
} from "./teamReviews";

export const MAX_QUICK_SELECT_REVIEWERS = 4;
export const MAX_QUICK_SUGGEST_FAVORITES = 8;
export const FLOW_QUICK_REVIEW_TIER_STORAGE_KEY = "jjdr.flow_quick_review_tier.v1";

function isValidReviewModelTier(raw: unknown): raw is ReviewModelTier {
  return raw === "high" || raw === "medium" || raw === "low";
}

/**
 * Read the last explicitly stored Flow quick-review model tier from `localStorage`.
 * Returns `null` when unset, unavailable, or invalid.
 */
export function readStoredFlowReviewTier(): ReviewModelTier | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(FLOW_QUICK_REVIEW_TIER_STORAGE_KEY);
    return isValidReviewModelTier(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Read the last selected Flow review model tier, falling back to `DEFAULT_REVIEW_MODEL_TIER`.
 */
export function readLastFlowReviewTier(): ReviewModelTier {
  return readStoredFlowReviewTier() ?? DEFAULT_REVIEW_MODEL_TIER;
}

/**
 * Persist the selected Flow review model tier in `localStorage`.
 */
export function writeLastFlowReviewTier(tier: ReviewModelTier): void {
  if (typeof window === "undefined" || !isValidReviewModelTier(tier)) return;
  try {
    window.localStorage.setItem(FLOW_QUICK_REVIEW_TIER_STORAGE_KEY, tier);
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

/**
 * Compute how many quick-suggest reviewer chips to surface:
 * keeps up to 8 starred favorites visible without truncation while capping
 * non-favorite fill-in suggestions at 4 when <= 4 favorites exist.
 */
export function resolveQuickSuggestLimit(favoriteCount: number): number {
  const safeCount = Number.isFinite(favoriteCount)
    ? Math.max(0, Math.floor(favoriteCount))
    : 0;
  return Math.max(4, Math.min(MAX_QUICK_SUGGEST_FAVORITES, safeCount));
}

function normalizeUniqueHandles(handles: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of handles) {
    const norm = normalizeGithubHandle(raw);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

/**
 * Reconcile current selected handles against the active candidate list,
 * deduplicating, normalizing, dropping stale handles, and enforcing `maxSelect`.
 */
export function reconcileQuickSelectedReviewers(
  selected: readonly string[],
  validHandles: readonly string[],
  maxSelect = MAX_QUICK_SELECT_REVIEWERS
): string[] {
  const limit = Math.max(0, Math.floor(maxSelect));
  if (limit === 0 || selected.length === 0 || validHandles.length === 0) {
    return [];
  }
  const validSet = new Set(normalizeUniqueHandles(validHandles));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of selected) {
    const norm = normalizeGithubHandle(raw);
    if (!norm || !validSet.has(norm) || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Toggle a single reviewer handle inside a bounded multi-select list.
 */
export function toggleQuickSelectedReviewer(
  selected: readonly string[],
  handle: string,
  maxSelect = MAX_QUICK_SELECT_REVIEWERS
): string[] {
  const limit = Math.max(0, Math.floor(maxSelect));
  const current = normalizeUniqueHandles(selected).slice(0, limit);
  const norm = normalizeGithubHandle(handle);
  if (!norm) return current;
  if (current.includes(norm)) {
    return current.filter((id) => id !== norm);
  }
  if (current.length >= limit) {
    return current;
  }
  return [...current, norm];
}

/**
 * Select up to `maxSelect` available handles, or clear selection when all target handles are already selected.
 */
export function toggleAllQuickSelectedReviewers(
  selected: readonly string[],
  availableHandles: readonly string[],
  maxSelect = MAX_QUICK_SELECT_REVIEWERS
): string[] {
  const limit = Math.max(0, Math.floor(maxSelect));
  if (limit === 0) return [];
  const target = normalizeUniqueHandles(availableHandles).slice(0, limit);
  if (target.length === 0) return [];
  const selectedSet = new Set(normalizeUniqueHandles(selected));
  const allTargetSelected = target.every((h) => selectedSet.has(h));
  return allTargetSelected ? [] : target;
}

/**
 * Remove already-submitted or already-assigned reviewer handles from selection while keeping remaining entries intact.
 */
export function pruneSubmittedQuickReviewers(
  selected: readonly string[],
  removedHandles: readonly string[]
): string[] {
  if (selected.length === 0) return [];
  const removedSet = new Set(normalizeUniqueHandles(removedHandles));
  return normalizeUniqueHandles(selected).filter((h) => !removedSet.has(h));
}

export interface RerequestReviewerCandidate {
  handle: string;
  isAssigned: boolean;
  isFavorite: boolean;
  status?: ReviewAssignmentStatus;
  requestedTier?: ReviewModelTier | null;
}

/**
 * Build candidate list for the inline Stage 5 re-request panel:
 * 1) All currently assigned reviewers (preserving status & requested tier, never truncated)
 * 2) Additional non-assigned quick-suggest teammates (favorites -> recent -> history)
 */
export function buildRerequestReviewerCandidates(opts: {
  assignments: readonly ReviewAssignmentView[];
  favoriteHandles: readonly string[];
  recentHandles: readonly string[];
  historyHandles?: readonly string[];
  myGithubId?: string | null;
  prAuthorId?: string | null;
  maxExtra?: number;
}): RerequestReviewerCandidate[] {
  const favSet = new Set(normalizeUniqueHandles(opts.favoriteHandles));
  const assignedHandles: string[] = [];
  const seen = new Set<string>();
  const out: RerequestReviewerCandidate[] = [];

  for (const a of opts.assignments) {
    const handle = normalizeGithubHandle(a.reviewer_id);
    if (!handle || seen.has(handle)) continue;
    seen.add(handle);
    assignedHandles.push(handle);
    out.push({
      handle,
      isAssigned: true,
      isFavorite: favSet.has(handle),
      status: a.status,
      requestedTier: a.requested_tier ?? null,
    });
  }

  const me = normalizeGithubHandle(opts.myGithubId);
  const author = normalizeGithubHandle(opts.prAuthorId);
  let nonAssignedFavCount = 0;
  for (const fav of favSet) {
    if (!seen.has(fav) && fav !== me && fav !== author) {
      nonAssignedFavCount += 1;
    }
  }

  const extraLimit =
    opts.maxExtra ??
    Math.max(4, Math.min(MAX_QUICK_SUGGEST_FAVORITES, nonAssignedFavCount));

  const extras = collectQuickSuggestReviewers({
    favoriteHandles: opts.favoriteHandles,
    recentHandles: opts.recentHandles,
    historyHandles: opts.historyHandles,
    myGithubId: opts.myGithubId,
    prAuthorId: opts.prAuthorId,
    alreadyAssignedIds: assignedHandles,
    maxCount: extraLimit,
  });

  for (const item of extras) {
    if (seen.has(item.handle)) continue;
    seen.add(item.handle);
    out.push({
      handle: item.handle,
      isAssigned: false,
      isFavorite: item.source === "favorite",
    });
  }

  return out;
}

/**
 * Resolve default selected reviewer handles when opening the inline re-request panel:
 * prefers actionable (changes_requested / commented) reviewers; otherwise selects all assigned reviewers (capped at `maxSelect`).
 */
export function resolveDefaultRerequestSelection(
  assignments: readonly ReviewAssignmentView[],
  actionableIds: readonly string[],
  maxSelect = MAX_QUICK_SELECT_REVIEWERS
): string[] {
  const limit = Math.max(0, Math.floor(maxSelect));
  if (limit === 0) return [];
  const source =
    actionableIds.length > 0
      ? actionableIds
      : assignments.map((a) => a.reviewer_id);
  return normalizeUniqueHandles(source).slice(0, limit);
}

/**
 * Resolve initial model tier for the inline re-request panel:
 * prefers remembered `storedTier`, otherwise falls back to the first matching assigned `requested_tier`,
 * and finally `DEFAULT_REVIEW_MODEL_TIER`.
 */
export function resolveInitialRerequestTier(
  storedTier: ReviewModelTier | null,
  assignments: readonly ReviewAssignmentView[],
  selectedIds: readonly string[]
): ReviewModelTier {
  if (isValidReviewModelTier(storedTier)) {
    return storedTier;
  }
  const tierByHandle = new Map<string, ReviewModelTier>();
  for (const a of assignments) {
    const h = normalizeGithubHandle(a.reviewer_id);
    if (h && isValidReviewModelTier(a.requested_tier) && !tierByHandle.has(h)) {
      tierByHandle.set(h, a.requested_tier);
    }
  }
  for (const id of selectedIds) {
    const tier = tierByHandle.get(normalizeGithubHandle(id));
    if (tier) return tier;
  }
  return DEFAULT_REVIEW_MODEL_TIER;
}
