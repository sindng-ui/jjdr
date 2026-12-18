import { useCallback, useEffect, useRef, useState } from "react";

const FORCE_OFFER_TTL_MS = 15_000;
const MAX_FORCE_OFFER_ENTRIES = 32;

/**
 * Ephemeral 15-second TTL tracker for manual "강제 재요청" offers shown right after
 * `duplicate_guard` skips one or more reviewers on the exact same commit SHA.
 * Bounded to 32 keys and cleans up all pending timers cleanly on unmount.
 */
export function useForceRerequestOffers() {
  const [offers, setOffers] = useState<Record<string, true>>({});
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const clearOffers = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    for (const k of keys) {
      const existing = timersRef.current.get(k);
      if (existing) {
        clearTimeout(existing);
        timersRef.current.delete(k);
      }
    }
    setOffers((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const k of keys) {
        if (next[k]) {
          delete next[k];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const markOffers = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    const timers = timersRef.current;
    for (const k of keys) {
      const existing = timers.get(k);
      if (existing) {
        clearTimeout(existing);
        timers.delete(k);
      }
      const timer = setTimeout(() => {
        timersRef.current.delete(k);
        setOffers((prev) => {
          if (!prev[k]) return prev;
          const next = { ...prev };
          delete next[k];
          return next;
        });
      }, FORCE_OFFER_TTL_MS);
      timers.set(k, timer);
    }

    const evictedKeys: string[] = [];
    while (timers.size > MAX_FORCE_OFFER_ENTRIES) {
      const oldestKey = timers.keys().next().value;
      if (oldestKey === undefined) break;
      const oldTimer = timers.get(oldestKey);
      if (oldTimer) clearTimeout(oldTimer);
      timers.delete(oldestKey);
      evictedKeys.push(oldestKey);
    }

    setOffers((prev) => {
      const next: Record<string, true> = { ...prev };
      for (const dropKey of evictedKeys) {
        delete next[dropKey];
      }
      for (const k of keys) {
        if (timers.has(k)) {
          next[k] = true;
        }
      }
      const allKeys = Object.keys(next);
      if (allKeys.length > MAX_FORCE_OFFER_ENTRIES) {
        for (const dropKey of allKeys.slice(0, allKeys.length - MAX_FORCE_OFFER_ENTRIES)) {
          delete next[dropKey];
        }
      }
      return next;
    });
  }, []);

  return { offers, markOffers, clearOffers };
}
