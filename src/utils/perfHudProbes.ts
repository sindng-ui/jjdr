import { recordLongFrame, recordShortcutInputToPaint } from "./perfMetrics";

export const LONG_FRAME_THRESHOLD_MS = 50;

/**
 * Starts lightweight INP (Input-to-Paint) and Long-Frame (>50ms) probes.
 * Intended to be mounted ONLY while `PerfProfilerHud` is open (0-cost when closed).
 */
export function startPerfHudProbes(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  let stopped = false;
  let inpRaf1: number | null = null;
  let inpRaf2: number | null = null;
  let frameRaf: number | null = null;
  let lastFrameMs: number | null = null;

  const onKeyDown = (e: KeyboardEvent) => {
    if (stopped || e.repeat || document.hidden) return;
    if (inpRaf1 !== null || inpRaf2 !== null) return;
    const t0 = performance.now();
    inpRaf1 = requestAnimationFrame(() => {
      inpRaf1 = null;
      if (stopped) return;
      inpRaf2 = requestAnimationFrame(() => {
        inpRaf2 = null;
        if (stopped || document.hidden) return;
        recordShortcutInputToPaint(performance.now() - t0);
      });
    });
  };

  const onFrame = (now: number) => {
    frameRaf = null;
    if (stopped) return;
    if (document.hidden) {
      lastFrameMs = null;
      return;
    }
    if (lastFrameMs !== null) {
      const dt = now - lastFrameMs;
      if (dt > LONG_FRAME_THRESHOLD_MS) {
        recordLongFrame(dt);
      }
    }
    lastFrameMs = now;
    frameRaf = requestAnimationFrame(onFrame);
  };

  const onVisibilityChange = () => {
    lastFrameMs = null;
    if (stopped) return;
    if (document.hidden) {
      if (frameRaf !== null) {
        cancelAnimationFrame(frameRaf);
        frameRaf = null;
      }
    } else if (frameRaf === null) {
      frameRaf = requestAnimationFrame(onFrame);
    }
  };

  window.addEventListener("keydown", onKeyDown, { capture: true, passive: true });
  document.addEventListener("visibilitychange", onVisibilityChange);
  if (!document.hidden) {
    frameRaf = requestAnimationFrame(onFrame);
  }

  return () => {
    stopped = true;
    window.removeEventListener("keydown", onKeyDown, { capture: true });
    document.removeEventListener("visibilitychange", onVisibilityChange);
    if (inpRaf1 !== null) cancelAnimationFrame(inpRaf1);
    if (inpRaf2 !== null) cancelAnimationFrame(inpRaf2);
    if (frameRaf !== null) cancelAnimationFrame(frameRaf);
  };
}
