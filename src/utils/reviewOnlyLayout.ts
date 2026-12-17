import type { WindowBoundsSnapshot } from "../services/tauriCompanionBridge";

export const REVIEW_ONLY_MIN_WIDTH_PX = 380;
export const REVIEW_ONLY_MAX_WIDTH_PX = 700;
export const REVIEW_ONLY_MIN_HEIGHT_PX = 500;
export const REVIEW_ONLY_DEFAULT_WIDTH_PX = 460;
export const REVIEW_ONLY_DEFAULT_HEIGHT_PX = 760;

const STORAGE_BOUNDS_KEY = "jjdr.review_only_window_bounds";
const STORAGE_PIN_KEY = "jjdr.review_only_always_on_top";

export function clampReviewOnlyBounds(
  raw: Partial<WindowBoundsSnapshot> | null | undefined
): WindowBoundsSnapshot {
  const w =
    typeof raw?.width === "number" && Number.isFinite(raw.width)
      ? Math.max(
          REVIEW_ONLY_MIN_WIDTH_PX,
          Math.min(REVIEW_ONLY_MAX_WIDTH_PX, Math.round(raw.width))
        )
      : REVIEW_ONLY_DEFAULT_WIDTH_PX;
  const h =
    typeof raw?.height === "number" && Number.isFinite(raw.height)
      ? Math.max(REVIEW_ONLY_MIN_HEIGHT_PX, Math.min(2000, Math.round(raw.height)))
      : REVIEW_ONLY_DEFAULT_HEIGHT_PX;
  const x =
    typeof raw?.x === "number" && Number.isFinite(raw.x)
      ? Math.round(raw.x)
      : null;
  const y =
    typeof raw?.y === "number" && Number.isFinite(raw.y)
      ? Math.round(raw.y)
      : null;
  return { x, y, width: w, height: h, maximized: false };
}

export function readSavedReviewOnlyBounds(): WindowBoundsSnapshot | null {
  try {
    const raw = localStorage.getItem(STORAGE_BOUNDS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WindowBoundsSnapshot>;
    if (!parsed || typeof parsed !== "object") return null;
    return clampReviewOnlyBounds(parsed);
  } catch {
    return null;
  }
}

export function writeSavedReviewOnlyBounds(
  bounds: Partial<WindowBoundsSnapshot>
): void {
  try {
    const clamped = clampReviewOnlyBounds(bounds);
    localStorage.setItem(STORAGE_BOUNDS_KEY, JSON.stringify(clamped));
  } catch {
    // ignore storage errors
  }
}

export function readSavedReviewOnlyAlwaysOnTop(): boolean {
  try {
    return localStorage.getItem(STORAGE_PIN_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeSavedReviewOnlyAlwaysOnTop(pinned: boolean): void {
  try {
    localStorage.setItem(STORAGE_PIN_KEY, pinned ? "1" : "0");
  } catch {
    // ignore storage errors
  }
}

export function formatCacheBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
