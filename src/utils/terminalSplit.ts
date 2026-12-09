import type { EnrichedSession } from "../types/domain";

export type TerminalSlot = "primary" | "split";
export type SplitDirection = "vertical" | "horizontal";

export interface TabSplitEntry {
  shellAddress: string | null;
  open: boolean;
  direction?: SplitDirection;
}

export interface WorkspaceTabSlot {
  primary: EnrichedSession;
  splitShell: EnrichedSession | null;
  splitOpen: boolean;
  splitDirection: SplitDirection;
}

export const DEFAULT_RADAR_NAV_WIDTH_PX = 390;
export const MIN_RADAR_NAV_WIDTH_PX = 280;
export const MAX_RADAR_NAV_WIDTH_PX = 840;
export const MIN_RADAR_RIGHT_STAGE_PX = 380;

export const DEFAULT_SPLIT_PANE_RATIO = 0.62;
export const MIN_SPLIT_PANE_RATIO = 0.25;
export const MAX_SPLIT_PANE_RATIO = 0.8;

export const DEFAULT_SPLIT_HORIZONTAL_RATIO = 0.55;
export const MIN_SPLIT_HORIZONTAL_RATIO = 0.25;
export const MAX_SPLIT_HORIZONTAL_RATIO = 0.75;

const RADAR_NAV_WIDTH_KEY = "jjdr.radar_nav_width_px.v2";
const RADAR_QUIET_STANDBY_KEY = "jjdr.radar_quiet_standby.v2";
const SPLIT_RATIO_KEY = "jjdr.terminal_split_ratio.v1";
const SPLIT_HORIZONTAL_RATIO_KEY = "jjdr.terminal_split_h_ratio.v1";
const TAB_SPLITS_KEY = "jjdr.terminal_tab_splits.v1";

let navWidthTimer: ReturnType<typeof setTimeout> | null = null;
let splitRatioTimer: ReturnType<typeof setTimeout> | null = null;
let splitHRatioTimer: ReturnType<typeof setTimeout> | null = null;

export function normalizeSplitDirection(dir?: string | null): SplitDirection {
  return dir === "horizontal" ? "horizontal" : "vertical";
}

export function clampRadarNavWidthPx(widthPx: number): number {
  if (!Number.isFinite(widthPx)) return DEFAULT_RADAR_NAV_WIDTH_PX;
  return Math.round(
    Math.min(MAX_RADAR_NAV_WIDTH_PX, Math.max(MIN_RADAR_NAV_WIDTH_PX, widthPx))
  );
}

export function computeEffectiveMaxRadarNavWidthPx(
  containerWidthPx?: number | null
): number {
  if (
    typeof containerWidthPx !== "number" ||
    !Number.isFinite(containerWidthPx) ||
    containerWidthPx <= 0
  ) {
    return MAX_RADAR_NAV_WIDTH_PX;
  }
  return Math.max(
    MIN_RADAR_NAV_WIDTH_PX,
    Math.min(
      MAX_RADAR_NAV_WIDTH_PX,
      Math.floor(containerWidthPx - MIN_RADAR_RIGHT_STAGE_PX)
    )
  );
}

export function clampSplitPaneRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_PANE_RATIO;
  return Math.round(
    Math.min(MAX_SPLIT_PANE_RATIO, Math.max(MIN_SPLIT_PANE_RATIO, ratio)) * 1000
  ) / 1000;
}

export function clampSplitHorizontalRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_HORIZONTAL_RATIO;
  return Math.round(
    Math.min(
      MAX_SPLIT_HORIZONTAL_RATIO,
      Math.max(MIN_SPLIT_HORIZONTAL_RATIO, ratio)
    ) * 1000
  ) / 1000;
}

export function readStoredRadarNavWidth(): number {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(RADAR_NAV_WIDTH_KEY);
      if (raw) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) return clampRadarNavWidthPx(parsed);
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_RADAR_NAV_WIDTH_PX;
}

export function writeStoredRadarNavWidthDebounced(widthPx: number): void {
  const clamped = clampRadarNavWidthPx(widthPx);
  if (navWidthTimer !== null) clearTimeout(navWidthTimer);
  navWidthTimer = setTimeout(() => {
    navWidthTimer = null;
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(RADAR_NAV_WIDTH_KEY, String(clamped));
      }
    } catch {
      // ignore storage errors
    }
  }, 180);
}

export function readStoredRadarQuietStandby(): boolean {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(RADAR_QUIET_STANDBY_KEY);
      if (raw === "0" || raw === "false") return false;
      if (raw === "1" || raw === "true") return true;
    }
  } catch {
    // ignore storage errors
  }
  return true;
}

export function writeStoredRadarQuietStandby(enabled: boolean): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(RADAR_QUIET_STANDBY_KEY, enabled ? "1" : "0");
    }
  } catch {
    // ignore storage errors
  }
}

export function readStoredSplitRatio(): number {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(SPLIT_RATIO_KEY);
      if (raw) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) return clampSplitPaneRatio(parsed);
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_SPLIT_PANE_RATIO;
}

export function writeStoredSplitRatioDebounced(ratio: number): void {
  const clamped = clampSplitPaneRatio(ratio);
  if (splitRatioTimer !== null) clearTimeout(splitRatioTimer);
  splitRatioTimer = setTimeout(() => {
    splitRatioTimer = null;
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(SPLIT_RATIO_KEY, String(clamped));
      }
    } catch {
      // ignore storage errors
    }
  }, 180);
}

export function readStoredSplitHorizontalRatio(): number {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(SPLIT_HORIZONTAL_RATIO_KEY);
      if (raw) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) return clampSplitHorizontalRatio(parsed);
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_SPLIT_HORIZONTAL_RATIO;
}

export function writeStoredSplitHorizontalRatioDebounced(ratio: number): void {
  const clamped = clampSplitHorizontalRatio(ratio);
  if (splitHRatioTimer !== null) clearTimeout(splitHRatioTimer);
  splitHRatioTimer = setTimeout(() => {
    splitHRatioTimer = null;
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(SPLIT_HORIZONTAL_RATIO_KEY, String(clamped));
      }
    } catch {
      // ignore storage errors
    }
  }, 180);
}

export function readStoredTabSplits(): Record<string, TabSplitEntry> {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(TAB_SPLITS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
      }
      const out: Record<string, TabSplitEntry> = {};
      for (const [key, val] of Object.entries(parsed)) {
        if (!key || !val || typeof val !== "object") continue;
        const entry = val as Partial<TabSplitEntry>;
        const shellAddr =
          typeof entry.shellAddress === "string" && entry.shellAddress.trim()
            ? entry.shellAddress
            : null;
        out[key] = {
          shellAddress: shellAddr,
          open: Boolean(entry.open),
          direction: normalizeSplitDirection(entry.direction),
        };
      }
      return out;
    }
  } catch {
    // ignore storage errors
  }
  return {};
}

export function writeStoredTabSplits(map: Record<string, TabSplitEntry>): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const entries = Object.entries(map).slice(-120);
      const compact: Record<string, TabSplitEntry> = {};
      for (const [k, v] of entries) compact[k] = v;
      window.localStorage.setItem(TAB_SPLITS_KEY, JSON.stringify(compact));
    }
  } catch {
    // ignore storage errors
  }
}

/**
 * Groups flat live worktree sessions into Workspace Tab Slots where each tab owns
 * one primary session (typically an AI CLI) and an optional companion split shell.
 * Companion shells owned by a live primary session are folded into that parent tab
 * instead of cluttering the tab strip; orphaned shells promote back to standalone tabs.
 */
export function buildWorkspaceTabSlots(
  worktreeTabs: EnrichedSession[],
  tabSplitsByPrimary: Record<string, TabSplitEntry>
): WorkspaceTabSlot[] {
  if (worktreeTabs.length === 0) return [];

  const liveByAddr = new Map<string, EnrichedSession>();
  for (const s of worktreeTabs) {
    liveByAddr.set(s.address, s);
  }

  // Track companion shells actively owned by another live primary session in this worktree
  const ownedShellToPrimary = new Map<string, string>();
  for (const s of worktreeTabs) {
    const entry = tabSplitsByPrimary[s.address];
    if (!entry?.shellAddress || entry.shellAddress === s.address) continue;
    if (!liveByAddr.has(entry.shellAddress)) continue;
    // Prevent circular or double ownership
    if (
      !ownedShellToPrimary.has(entry.shellAddress) &&
      !ownedShellToPrimary.has(s.address)
    ) {
      ownedShellToPrimary.set(entry.shellAddress, s.address);
    }
  }

  const slots: WorkspaceTabSlot[] = [];
  for (const s of worktreeTabs) {
    if (ownedShellToPrimary.has(s.address)) continue;
    const entry = tabSplitsByPrimary[s.address];
    const shellAddr =
      entry?.shellAddress &&
      ownedShellToPrimary.get(entry.shellAddress) === s.address
        ? entry.shellAddress
        : null;
    const splitShell = shellAddr ? liveByAddr.get(shellAddr) ?? null : null;
    slots.push({
      primary: s,
      splitShell,
      splitOpen: Boolean(splitShell && entry?.open),
      splitDirection: normalizeSplitDirection(entry?.direction),
    });
  }

  return slots;
}

/**
 * If `address` is a companion split shell owned by a live primary tab in `worktreeTabs`,
 * returns that parent primary address; otherwise returns `address` itself.
 */
export function resolvePrimaryAddressForTab(
  worktreeTabs: EnrichedSession[],
  tabSplitsByPrimary: Record<string, TabSplitEntry>,
  address: string | null
): string | null {
  if (!address) return null;
  const slots = buildWorkspaceTabSlots(worktreeTabs, tabSplitsByPrimary);
  for (const slot of slots) {
    if (slot.primary.address === address) return slot.primary.address;
    if (slot.splitShell?.address === address) return slot.primary.address;
  }
  return address;
}

export function getCycledWorkspaceTab(
  slots: WorkspaceTabSlot[],
  currentPrimaryAddress: string,
  delta: 1 | -1
): WorkspaceTabSlot | null {
  if (slots.length <= 1) return null;
  const idx = slots.findIndex(
    (s) =>
      s.primary.address === currentPrimaryAddress ||
      s.splitShell?.address === currentPrimaryAddress
  );
  const start = idx === -1 ? 0 : idx;
  const nextIdx = (start + delta + slots.length) % slots.length;
  return slots[nextIdx] ?? null;
}
