import type { TabSplitEntry } from "../utils/terminalSplit";
import type {
  BoardFocusSnapshot,
  ReviewCommentAlert,
  SelectCardAndAttachPatch,
  UiStoreState,
  ViewMode,
} from "./uiStoreTypes";

const DISMISSED_AUTHORED_KEY = "jjdr.dismissed_authored_reviews.v1";

export function capRecordEntries<T>(
  map: Record<string, T>,
  maxEntries: number
): Record<string, T> {
  const keys = Object.keys(map);
  if (keys.length <= maxEntries) return map;
  const keepKeys = keys.slice(-maxEntries);
  const out: Record<string, T> = {};
  for (const k of keepKeys) {
    out[k] = map[k];
  }
  return out;
}

export function readDismissedAuthoredIds(): Record<string, true> {
  try {
    const raw = window.localStorage.getItem(DISMISSED_AUTHORED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return {};
    const out: Record<string, true> = {};
    for (const id of parsed.slice(-200)) {
      if (typeof id === "string" && id) out[id] = true;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeDismissedAuthoredIds(map: Record<string, true>): void {
  try {
    const keys = Object.keys(map).slice(-200);
    window.localStorage.setItem(DISMISSED_AUTHORED_KEY, JSON.stringify(keys));
  } catch {
    // ignore storage failures
  }
}

export function pickBoardFocus(s: UiStoreState): BoardFocusSnapshot {
  return {
    selectedCardKey: s.selectedCardKey,
    selectedAddress: s.selectedAddress,
    attachedAddress: s.attachedAddress,
    terminalDrawerOpen: s.terminalDrawerOpen,
    radarGlancePinned: s.radarGlancePinned,
  };
}

export function isBoardView(mode: ViewMode): boolean {
  return mode === "radar" || mode === "queue";
}

/** Clears Alt+W split workspace and its inline document targets atomically on view navigation. */
export function buildExitDocSplitPatch(
  s: Pick<
    UiStoreState,
    | "docTerminalSplitMode"
    | "markdownViewerTarget"
    | "codeViewerTarget"
    | "codeViewerDocked"
  >
): Partial<UiStoreState> {
  if (!s.docTerminalSplitMode) return {};
  return {
    docTerminalSplitMode: false,
    markdownViewerTarget: null,
    codeViewerTarget: null,
    codeViewerDocked: false,
  };
}

/** Snapshot radar/queue focus & drawer state when leaving board views, and restore it when returning. */
export function transitionBoardFocus(
  s: UiStoreState,
  nextViewMode: ViewMode
): Partial<UiStoreState> {
  if (!isBoardView(nextViewMode) && isBoardView(s.viewMode)) {
    return { savedBoardFocus: pickBoardFocus(s) };
  }
  if (isBoardView(nextViewMode) && !isBoardView(s.viewMode) && s.savedBoardFocus) {
    return {
      ...s.savedBoardFocus,
      radarGlancePinned: Boolean(s.savedBoardFocus.radarGlancePinned),
      savedBoardFocus: null,
    };
  }
  return {};
}

/** Computes a single atomic state patch for card selection, terminal attachment, and focus. */
export function buildSelectCardAndAttachPatch(
  s: UiStoreState,
  patch: SelectCardAndAttachPatch
): Partial<UiStoreState> | null {
  const next: Partial<UiStoreState> = {};
  let changed = false;

  if (patch.clearProjectFilter && s.selectedProjectId !== null) {
    next.selectedProjectId = null;
    changed = true;
  }
  if (patch.cardKey !== undefined && s.selectedCardKey !== patch.cardKey) {
    next.selectedCardKey = patch.cardKey;
    changed = true;
  }
  if (patch.address !== undefined && s.selectedAddress !== patch.address) {
    next.selectedAddress = patch.address;
    changed = true;
  }

  const targetAddr =
    patch.address !== undefined ? patch.address : s.selectedAddress;

  if (patch.attach && targetAddr) {
    if (s.viewMode === "reviews") {
      if (s.attachedAddress !== null || s.terminalDrawerOpen) {
        next.attachedAddress = null;
        next.terminalDrawerOpen = false;
        changed = true;
      }
    } else {
      if (s.attachedAddress !== targetAddr) {
        next.attachedAddress = targetAddr;
        changed = true;
      }
      if (!s.terminalDrawerOpen) {
        next.terminalDrawerOpen = true;
        changed = true;
      }
      if (s.radarGlancePinned) {
        next.radarGlancePinned = false;
        changed = true;
      }
    }
  } else if (patch.closeDrawer) {
    if (s.attachedAddress !== null) {
      next.attachedAddress = null;
      changed = true;
    }
    if (s.terminalDrawerOpen) {
      next.terminalDrawerOpen = false;
      changed = true;
    }
    if (s.radarGlancePinned) {
      next.radarGlancePinned = false;
      changed = true;
    }
  } else if (patch.detachToEmpty) {
    if (s.viewMode === "reviews") {
      if (s.attachedAddress !== null || s.terminalDrawerOpen) {
        next.attachedAddress = null;
        next.terminalDrawerOpen = false;
        changed = true;
      }
    } else {
      if (s.attachedAddress !== null) {
        next.attachedAddress = null;
        changed = true;
      }
      if (!s.terminalDrawerOpen) {
        next.terminalDrawerOpen = true;
        changed = true;
      }
    }
  }

  if (patch.remember && targetAddr) {
    const key = patch.cardKey !== undefined ? patch.cardKey : s.selectedCardKey;
    if (key && s.lastSessionByCardKey[key] !== targetAddr) {
      next.lastSessionByCardKey = capRecordEntries(
        { ...s.lastSessionByCardKey, [key]: targetAddr },
        200
      );
      changed = true;
    }
  }

  if (patch.focusTerminal) {
    next.terminalFocusNonce = s.terminalFocusNonce + 1;
    if (s.focusedTerminalSlot !== "primary") {
      next.focusedTerminalSlot = "primary";
    }
    changed = true;
  }

  return changed ? next : null;
}

export function mergeDismissedAuthoredIds(
  prev: Record<string, true>,
  requestIds: string | string[]
): Record<string, true> | null {
  const incoming = (Array.isArray(requestIds) ? requestIds : [requestIds]).filter(
    (id) => Boolean(id) && !prev[id]
  );
  if (incoming.length === 0) return null;
  const merged = [...Object.keys(prev), ...incoming].slice(-200);
  const next: Record<string, true> = {};
  for (const k of merged) next[k] = true;
  return next;
}

export function removeDismissedAuthoredByPr(
  prev: Record<string, true>,
  repoUrl: string,
  prNumber: number
): Record<string, true> | null {
  const norm = repoUrl
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\.git$/, "");
  const prefix = `gh:${norm}#${prNumber}@`;
  const keys = Object.keys(prev);
  const remaining = keys.filter((k) => !k.toLowerCase().startsWith(prefix));
  if (remaining.length === keys.length) return null;
  const next: Record<string, true> = {};
  for (const k of remaining) next[k] = true;
  return next;
}

export function mergeReviewCommentAlerts(
  prev: ReviewCommentAlert[],
  alerts: ReviewCommentAlert[]
): ReviewCommentAlert[] | null {
  if (alerts.length === 0) return null;
  const keyOf = (a: { repoUrl: string; prNumber: number; reviewerId: string }) =>
    `${a.repoUrl.toLowerCase()}#${a.prNumber}:${a.reviewerId.toLowerCase()}`;

  const next = [...prev];
  let mutated = false;
  for (const incoming of alerts) {
    if (next.some((a) => a.id === incoming.id)) continue;
    const k = keyOf(incoming);
    const sameReviewerIdx = next.findIndex((a) => keyOf(a) === k);
    if (sameReviewerIdx >= 0) {
      const existing = next[sameReviewerIdx];
      if (
        incoming.updatedMs >= existing.updatedMs ||
        incoming.status !== existing.status
      ) {
        next[sameReviewerIdx] = incoming;
        mutated = true;
      }
    } else {
      next.push(incoming);
      mutated = true;
    }
  }
  return mutated ? next.slice(-20) : null;
}

export function pruneTabSplitsMap(
  prev: Record<string, TabSplitEntry>,
  removedAddresses: string[]
): Record<string, TabSplitEntry> | null {
  if (removedAddresses.length === 0) return null;
  const removedSet = new Set(removedAddresses);
  let changed = false;
  const next: Record<string, TabSplitEntry> = {};
  for (const [primaryAddr, entry] of Object.entries(prev)) {
    if (
      removedSet.has(primaryAddr) ||
      (entry.shellAddress && removedSet.has(entry.shellAddress))
    ) {
      changed = true;
      continue;
    }
    next[primaryAddr] = entry;
  }
  return changed ? next : null;
}

export function markExitingPathsMap(
  prev: Record<string, true>,
  normPaths: string[]
): Record<string, true> | null {
  if (normPaths.length === 0) return null;
  const next = { ...prev };
  for (const p of normPaths) next[p] = true;
  const keys = Object.keys(next);
  if (keys.length > 60) {
    for (const old of keys.slice(0, keys.length - 60)) delete next[old];
  }
  return next;
}

export function clearExitingPathsMap(
  prev: Record<string, true>,
  normPaths: string[]
): Record<string, true> | null {
  if (normPaths.length === 0) return null;
  let changed = false;
  const next = { ...prev };
  for (const p of normPaths) {
    if (p in next) {
      delete next[p];
      changed = true;
    }
  }
  return changed ? next : null;
}

export function markRecentlyAddedMap(
  prev: Record<string, number>,
  normPaths: string[],
  expireAt: number
): Record<string, number> {
  const next = { ...prev };
  for (const p of normPaths) next[p] = expireAt;
  const entries = Object.entries(next);
  if (entries.length > 40) {
    entries.sort((a, b) => a[1] - b[1]);
    for (const [oldKey] of entries.slice(0, entries.length - 40)) {
      delete next[oldKey];
    }
  }
  return next;
}

export function pruneExpiredRecentMap(
  prev: Record<string, number>,
  now: number
): Record<string, number> | null {
  let changed = false;
  const next: Record<string, number> = {};
  for (const [k, exp] of Object.entries(prev)) {
    if (exp > now) {
      next[k] = exp;
    } else {
      changed = true;
    }
  }
  return changed ? next : null;
}
