import { useCallback, useSyncExternalStore } from "react";
import { useUiStore } from "../store/useUiStore";

interface SharedTicker {
  nowMs: number;
  listeners: Set<() => void>;
  timerId: ReturnType<typeof setInterval> | null;
  unsubBg: (() => void) | null;
  onVisibility: (() => void) | null;
}

const tickersByInterval = new Map<number, SharedTicker>();

function isForeground(): boolean {
  if (typeof document !== "undefined" && document.hidden) return false;
  return !useUiStore.getState().mainInBackground;
}

function getOrCreateTicker(intervalMs: number): SharedTicker {
  let ticker = tickersByInterval.get(intervalMs);
  if (!ticker) {
    ticker = {
      nowMs: Date.now(),
      listeners: new Set(),
      timerId: null,
      unsubBg: null,
      onVisibility: null,
    };
    tickersByInterval.set(intervalMs, ticker);
  }
  return ticker;
}

function emitTick(ticker: SharedTicker): void {
  ticker.nowMs = Date.now();
  for (const listener of ticker.listeners) {
    listener();
  }
}

function stopInterval(ticker: SharedTicker): void {
  if (ticker.timerId !== null) {
    clearInterval(ticker.timerId);
    ticker.timerId = null;
  }
}

function syncInterval(intervalMs: number, ticker: SharedTicker): void {
  if (ticker.listeners.size === 0 || !isForeground()) {
    stopInterval(ticker);
    return;
  }
  if (ticker.timerId === null) {
    ticker.timerId = setInterval(() => {
      if (!isForeground()) {
        stopInterval(ticker);
        return;
      }
      emitTick(ticker);
    }, intervalMs);
  }
}

export function subscribeTicker(intervalMs: number, listener: () => void): () => void {
  const ticker = getOrCreateTicker(intervalMs);
  const wasEmpty = ticker.listeners.size === 0;
  ticker.listeners.add(listener);

  if (wasEmpty) {
    ticker.nowMs = Date.now();
    const handleResumeOrPause = () => {
      if (isForeground()) {
        emitTick(ticker);
        syncInterval(intervalMs, ticker);
      } else {
        stopInterval(ticker);
      }
    };
    ticker.unsubBg = useUiStore.subscribe((state, prev) => {
      if (state.mainInBackground !== prev.mainInBackground) {
        handleResumeOrPause();
      }
    });
    if (typeof document !== "undefined") {
      ticker.onVisibility = handleResumeOrPause;
      document.addEventListener("visibilitychange", handleResumeOrPause);
    }
    syncInterval(intervalMs, ticker);
  }

  return () => {
    ticker.listeners.delete(listener);
    if (ticker.listeners.size === 0) {
      stopInterval(ticker);
      ticker.unsubBg?.();
      ticker.unsubBg = null;
      if (ticker.onVisibility && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", ticker.onVisibility);
        ticker.onVisibility = null;
      }
      tickersByInterval.delete(intervalMs);
    }
  };
}

const NOOP_SUBSCRIBE = () => () => {};
const FALLBACK_SNAPSHOT = () => Date.now();

/**
 * Shared ref-counted foreground-only relative time ticker (default 60s).
 * Holds zero timers when disabled, pauses immediately on background/hidden,
 * and emits a fresh tick immediately on foreground resume.
 */
export function useRelativeTimeTick(
  enabled: boolean,
  intervalMs = 60_000
): number {
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      enabled ? subscribeTicker(intervalMs, onStoreChange) : NOOP_SUBSCRIBE(),
    [enabled, intervalMs]
  );
  const getSnapshot = useCallback(
    () => (enabled ? getOrCreateTicker(intervalMs).nowMs : FALLBACK_SNAPSHOT()),
    [enabled, intervalMs]
  );
  return useSyncExternalStore(subscribe, getSnapshot, FALLBACK_SNAPSHOT);
}
