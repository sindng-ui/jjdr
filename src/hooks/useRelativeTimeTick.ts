import { useEffect, useState } from "react";
import { useUiStore } from "../store/useUiStore";

/**
 * Lightweight foreground-only relative time ticker (default 60s).
 * Holds zero timers when `enabled` is false and skips ticks while hidden/in background.
 */
export function useRelativeTimeTick(
  enabled: boolean,
  intervalMs = 60_000
): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) return;
    setNowMs(Date.now());

    const tick = () => {
      if (document.hidden || useUiStore.getState().mainInBackground) return;
      setNowMs(Date.now());
    };

    const id = window.setInterval(tick, intervalMs);
    const onVisibility = () => {
      if (!document.hidden && !useUiStore.getState().mainInBackground) {
        setNowMs(Date.now());
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, intervalMs]);

  return nowMs;
}
