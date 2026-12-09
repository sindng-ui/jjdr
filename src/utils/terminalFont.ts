export const DEFAULT_TERMINAL_FONT_SIZE = 13;
export const MIN_TERMINAL_FONT_SIZE = 9;
export const MAX_TERMINAL_FONT_SIZE = 24;
export const TERMINAL_FONT_STEP = 1;

const TERMINAL_FONT_SIZE_KEY = "jjdr.terminal_font_size.v1";

export function clampTerminalFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_TERMINAL_FONT_SIZE;
  return Math.round(
    Math.min(MAX_TERMINAL_FONT_SIZE, Math.max(MIN_TERMINAL_FONT_SIZE, size))
  );
}

export function stepTerminalFontSize(
  current: number,
  deltaSteps: number
): number {
  return clampTerminalFontSize(current + deltaSteps * TERMINAL_FONT_STEP);
}

export function readStoredTerminalFontSize(): number {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(TERMINAL_FONT_SIZE_KEY);
      if (raw) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) return clampTerminalFontSize(parsed);
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_TERMINAL_FONT_SIZE;
}

export function writeStoredTerminalFontSize(size: number): void {
  const clamped = clampTerminalFontSize(size);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(TERMINAL_FONT_SIZE_KEY, String(clamped));
    }
  } catch {
    // ignore storage errors
  }
}
