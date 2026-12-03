export const DEFAULT_UI_ZOOM = 1.0;
export const MIN_UI_ZOOM = 0.7;
export const MAX_UI_ZOOM = 1.5;
export const UI_ZOOM_STEP = 0.1;

const UI_ZOOM_STORAGE_KEY = "jjdr.ui_zoom_factor.v1";

export function clampUiZoom(factor: number): number {
  if (!Number.isFinite(factor)) return DEFAULT_UI_ZOOM;
  const clamped = Math.min(MAX_UI_ZOOM, Math.max(MIN_UI_ZOOM, factor));
  return Math.round(clamped * 100) / 100;
}

export function stepUiZoom(current: number, deltaSteps: number): number {
  const next = Math.round((current + deltaSteps * UI_ZOOM_STEP) * 10) / 10;
  return clampUiZoom(next);
}

export function formatUiZoomPercent(factor: number): string {
  return `${Math.round(clampUiZoom(factor) * 100)}%`;
}

export function readStoredUiZoom(): number {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(UI_ZOOM_STORAGE_KEY);
      if (raw) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) return clampUiZoom(parsed);
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_UI_ZOOM;
}

export function writeStoredUiZoom(factor: number): void {
  const clamped = clampUiZoom(factor);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(UI_ZOOM_STORAGE_KEY, String(clamped));
    }
  } catch {
    // ignore storage errors
  }
}
