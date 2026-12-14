import type {
  BoardFocusSnapshot,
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
