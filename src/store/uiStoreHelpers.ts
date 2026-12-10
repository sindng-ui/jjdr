import type { BoardFocusSnapshot, UiStoreState, ViewMode } from "./uiStoreTypes";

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
  };
}

export function isBoardView(mode: ViewMode): boolean {
  return mode === "radar" || mode === "queue";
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
      savedBoardFocus: null,
    };
  }
  return {};
}
