export const COMPANION_ENTER_WIDTH_PX = 560;
export const COMPANION_EXIT_WIDTH_PX = 620;
export const COMPANION_DEFAULT_WIDTH_PX = 420;
export const COMPANION_MIN_WIDTH_PX = 340;
export const COMPANION_MIN_HEIGHT_PX = 480;
export const DEFAULT_FULL_WINDOW_WIDTH = 1380;
export const DEFAULT_FULL_WINDOW_HEIGHT = 860;

export interface SavedWindowSize {
  width: number;
  height: number;
}

const STORAGE_KEY = "jjdr.full_window_size_v1";
const ALWAYS_ON_TOP_STORAGE_KEY = "jjdr.always_on_top_v1";

/**
 * Hysteresis-based Companion Rail mode resolver so resizing around the
 * boundary never flickers between Full and Rail layouts.
 */
export function resolveCompanionMode(
  widthPx: number,
  wasCompanion: boolean
): boolean {
  if (!Number.isFinite(widthPx) || widthPx <= 0) return wasCompanion;
  if (widthPx <= COMPANION_ENTER_WIDTH_PX) return true;
  if (widthPx > COMPANION_EXIT_WIDTH_PX) return false;
  return wasCompanion;
}

export function clampFullWindowSize(
  size: Partial<SavedWindowSize> | null | undefined
): SavedWindowSize {
  const rawW = size?.width;
  const rawH = size?.height;
  const width =
    typeof rawW === "number" && Number.isFinite(rawW)
      ? Math.max(960, Math.round(rawW))
      : DEFAULT_FULL_WINDOW_WIDTH;
  const height =
    typeof rawH === "number" && Number.isFinite(rawH)
      ? Math.max(620, Math.round(rawH))
      : DEFAULT_FULL_WINDOW_HEIGHT;
  return { width, height };
}

export function readSavedFullWindowSize(): SavedWindowSize {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        width: DEFAULT_FULL_WINDOW_WIDTH,
        height: DEFAULT_FULL_WINDOW_HEIGHT,
      };
    }
    const parsed = JSON.parse(raw) as Partial<SavedWindowSize>;
    return clampFullWindowSize(parsed);
  } catch {
    return {
      width: DEFAULT_FULL_WINDOW_WIDTH,
      height: DEFAULT_FULL_WINDOW_HEIGHT,
    };
  }
}

export function writeSavedFullWindowSize(size: SavedWindowSize): void {
  try {
    const clamped = clampFullWindowSize(size);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(clamped));
  } catch {
    // Ignore storage quota / privacy errors
  }
}

export function readSavedAlwaysOnTop(): boolean {
  try {
    return localStorage.getItem(ALWAYS_ON_TOP_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeSavedAlwaysOnTop(pinned: boolean): void {
  try {
    localStorage.setItem(ALWAYS_ON_TOP_STORAGE_KEY, pinned ? "1" : "0");
  } catch {
    // Ignore storage quota / privacy errors
  }
}
