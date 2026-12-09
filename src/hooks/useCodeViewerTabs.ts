import { useCallback, useMemo, useRef, useState } from "react";
import type { CodeViewerTarget } from "../store/useUiStore";
import type { TextFileContent } from "../services/tauriBridge";

export interface CodeViewerTab {
  id: string;
  target: CodeViewerTarget;
  activeLine: number;
  lastUsedMs: number;
}

export const MAX_CODE_TABS = 12;
export const MAX_CACHED_FILE_CONTENTS = 6;
export const MAX_CACHED_CONTENT_TOTAL_BYTES = 3 * 1024 * 1024;

export function upsertCodeTab(
  tabs: CodeViewerTab[],
  target: CodeViewerTarget,
  nowMs = Date.now()
): CodeViewerTab[] {
  const id = target.absolutePath;
  const existing = tabs.find((t) => t.id === id);
  if (existing) {
    const nextActiveLine = target.initialLine ?? existing.activeLine;
    if (
      existing.activeLine === nextActiveLine &&
      existing.target.absolutePath === target.absolutePath &&
      existing.target.initialLine === target.initialLine &&
      existing.target.initialCol === target.initialCol
    ) {
      return tabs;
    }
    return tabs.map((t) =>
      t.id === id
        ? {
            ...t,
            target,
            activeLine: nextActiveLine,
            lastUsedMs: nowMs,
          }
        : t
    );
  }
  const next: CodeViewerTab[] = [
    ...tabs,
    {
      id,
      target,
      activeLine: target.initialLine ?? 1,
      lastUsedMs: nowMs,
    },
  ];
  if (next.length <= MAX_CODE_TABS) return next;
  // Evict least-recently-used tab (never evict the newly added one)
  let oldestIdx = 0;
  for (let i = 1; i < next.length - 1; i++) {
    if (next[i].lastUsedMs < next[oldestIdx].lastUsedMs) {
      oldestIdx = i;
    }
  }
  next.splice(oldestIdx, 1);
  return next;
}

export function closeCodeTab(
  tabs: CodeViewerTab[],
  closeId: string,
  activeId: string | null
): { tabs: CodeViewerTab[]; nextActive: CodeViewerTab | null } {
  const idx = tabs.findIndex((t) => t.id === closeId);
  if (idx === -1) {
    return {
      tabs,
      nextActive: tabs.find((t) => t.id === activeId) ?? tabs[0] ?? null,
    };
  }
  const next = tabs.filter((t) => t.id !== closeId);
  if (next.length === 0) return { tabs: [], nextActive: null };
  if (closeId !== activeId) {
    return {
      tabs: next,
      nextActive: next.find((t) => t.id === activeId) ?? next[0],
    };
  }
  const fallback = next[Math.min(idx, next.length - 1)] ?? next[0];
  return { tabs: next, nextActive: fallback };
}

export function useCodeViewerTabs() {
  const [tabs, setTabs] = useState<CodeViewerTab[]>([]);
  const contentCacheRef = useRef<Map<string, TextFileContent>>(new Map());

  const openOrFocusTab = useCallback((target: CodeViewerTarget) => {
    setTabs((prev) => upsertCodeTab(prev, target));
  }, []);

  const updateTabLine = useCallback((absPath: string, line: number) => {
    setTabs((prev) => {
      const hit = prev.find((t) => t.id === absPath);
      if (!hit || hit.activeLine === line) return prev;
      return prev.map((t) => (t.id === absPath ? { ...t, activeLine: line } : t));
    });
  }, []);

  const getCachedContent = useCallback((absPath: string): TextFileContent | null => {
    const map = contentCacheRef.current;
    const hit = map.get(absPath);
    if (!hit) return null;
    // Refresh LRU order
    map.delete(absPath);
    map.set(absPath, hit);
    return hit;
  }, []);

  const putCachedContent = useCallback((absPath: string, data: TextFileContent) => {
    const map = contentCacheRef.current;
    map.delete(absPath);
    map.set(absPath, data);
    let totalBytes = 0;
    for (const v of map.values()) totalBytes += v.size_bytes;
    while (
      map.size > MAX_CACHED_FILE_CONTENTS ||
      (totalBytes > MAX_CACHED_CONTENT_TOTAL_BYTES && map.size > 1)
    ) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestVal = map.get(oldestKey);
      if (oldestVal) totalBytes -= oldestVal.size_bytes;
      map.delete(oldestKey);
    }
  }, []);

  const invalidateCachedContent = useCallback((absPath: string) => {
    contentCacheRef.current.delete(absPath);
  }, []);

  const resetTabs = useCallback(() => {
    setTabs([]);
    contentCacheRef.current.clear();
  }, []);

  return useMemo(
    () => ({
      tabs,
      setTabs,
      openOrFocusTab,
      updateTabLine,
      getCachedContent,
      putCachedContent,
      invalidateCachedContent,
      resetTabs,
    }),
    [
      tabs,
      openOrFocusTab,
      updateTabLine,
      getCachedContent,
      putCachedContent,
      invalidateCachedContent,
      resetTabs,
    ]
  );
}
