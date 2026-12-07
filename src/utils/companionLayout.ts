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

export interface SavedWindowBounds {
  x: number | null;
  y: number | null;
  width: number;
  height: number;
  maximized: boolean;
}

const STORAGE_KEY = "jjdr.full_window_size_v1";
const FULL_BOUNDS_STORAGE_KEY = "jjdr.full_window_bounds_v2";
const COMPANION_BOUNDS_STORAGE_KEY = "jjdr.companion_window_bounds_v1";
const ALWAYS_ON_TOP_STORAGE_KEY = "jjdr.always_on_top_v1";
const ALWAYS_ON_TOP_COMPANION_KEY = "jjdr.always_on_top_companion_v1";
const ALWAYS_ON_TOP_FULL_KEY = "jjdr.always_on_top_full_v1";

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
    const existing = readSavedFullWindowBounds();
    if (existing && !existing.maximized) {
      localStorage.setItem(
        FULL_BOUNDS_STORAGE_KEY,
        JSON.stringify({
          ...existing,
          width: clamped.width,
          height: clamped.height,
        })
      );
    }
  } catch {
    // Ignore storage quota / privacy errors
  }
}

export function clampCompanionWindowBounds(
  bounds: Partial<SavedWindowBounds> | null | undefined
): SavedWindowBounds | null {
  if (!bounds || typeof bounds.width !== "number" || typeof bounds.height !== "number") {
    return null;
  }
  if (!Number.isFinite(bounds.width) || !Number.isFinite(bounds.height)) {
    return null;
  }
  const width = Math.max(
    COMPANION_MIN_WIDTH_PX,
    Math.min(COMPANION_ENTER_WIDTH_PX, Math.round(bounds.width))
  );
  const height = Math.max(COMPANION_MIN_HEIGHT_PX, Math.round(bounds.height));
  const x =
    typeof bounds.x === "number" && Number.isFinite(bounds.x)
      ? Math.round(bounds.x)
      : null;
  const y =
    typeof bounds.y === "number" && Number.isFinite(bounds.y)
      ? Math.round(bounds.y)
      : null;
  return { x, y, width, height, maximized: false };
}

export function readSavedFullWindowBounds(): SavedWindowBounds | null {
  try {
    const raw = localStorage.getItem(FULL_BOUNDS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedWindowBounds>;
      const clamped = clampFullWindowSize(parsed);
      return {
        x:
          typeof parsed.x === "number" && Number.isFinite(parsed.x)
            ? Math.round(parsed.x)
            : null,
        y:
          typeof parsed.y === "number" && Number.isFinite(parsed.y)
            ? Math.round(parsed.y)
            : null,
        width: clamped.width,
        height: clamped.height,
        maximized: Boolean(parsed.maximized),
      };
    }
    const legacyRaw = localStorage.getItem(STORAGE_KEY);
    if (!legacyRaw) return null;
    const legacy = clampFullWindowSize(JSON.parse(legacyRaw) as Partial<SavedWindowSize>);
    return {
      x: null,
      y: null,
      width: legacy.width,
      height: legacy.height,
      maximized: false,
    };
  } catch {
    return null;
  }
}

export function writeSavedFullWindowBounds(bounds: Partial<SavedWindowBounds>): void {
  try {
    const existing = readSavedFullWindowBounds();
    const isMax = Boolean(bounds.maximized);
    if (isMax && existing && existing.x !== null && existing.y !== null) {
      // Preserve last non-maximized rect so unmaximizing later restores cleanly
      localStorage.setItem(
        FULL_BOUNDS_STORAGE_KEY,
        JSON.stringify({ ...existing, maximized: true })
      );
      return;
    }
    const clamped = clampFullWindowSize(bounds);
    const next: SavedWindowBounds = {
      x:
        typeof bounds.x === "number" && Number.isFinite(bounds.x)
          ? Math.round(bounds.x)
          : existing?.x ?? null,
      y:
        typeof bounds.y === "number" && Number.isFinite(bounds.y)
          ? Math.round(bounds.y)
          : existing?.y ?? null,
      width: clamped.width,
      height: clamped.height,
      maximized: isMax,
    };
    localStorage.setItem(FULL_BOUNDS_STORAGE_KEY, JSON.stringify(next));
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ width: next.width, height: next.height })
    );
  } catch {
    // Ignore storage quota / privacy errors
  }
}

export function readSavedCompanionWindowBounds(): SavedWindowBounds | null {
  try {
    const raw = localStorage.getItem(COMPANION_BOUNDS_STORAGE_KEY);
    if (!raw) return null;
    return clampCompanionWindowBounds(JSON.parse(raw) as Partial<SavedWindowBounds>);
  } catch {
    return null;
  }
}

export function writeSavedCompanionWindowBounds(
  bounds: Partial<SavedWindowBounds>
): void {
  try {
    const clamped = clampCompanionWindowBounds(bounds);
    if (!clamped) return;
    localStorage.setItem(COMPANION_BOUNDS_STORAGE_KEY, JSON.stringify(clamped));
  } catch {
    // Ignore storage quota / privacy errors
  }
}

export function readSavedAlwaysOnTop(isCompanion = false): boolean {
  try {
    const modeKey = isCompanion
      ? ALWAYS_ON_TOP_COMPANION_KEY
      : ALWAYS_ON_TOP_FULL_KEY;
    const raw = localStorage.getItem(modeKey);
    if (raw !== null) return raw === "1";
    if (isCompanion) {
      return localStorage.getItem(ALWAYS_ON_TOP_STORAGE_KEY) === "1";
    }
    return false;
  } catch {
    return false;
  }
}

export function writeSavedAlwaysOnTop(
  pinned: boolean,
  isCompanion = false
): void {
  try {
    const modeKey = isCompanion
      ? ALWAYS_ON_TOP_COMPANION_KEY
      : ALWAYS_ON_TOP_FULL_KEY;
    localStorage.setItem(modeKey, pinned ? "1" : "0");
  } catch {
    // Ignore storage quota / privacy errors
  }
}
