import { useCallback, useEffect, useRef, useState } from "react";
import type { CodeViewerTarget } from "../store/useUiStore";
import type { SymbolMatch } from "../types/domain";
import type {
  CallHierarchyResult,
  SymbolHoverInfo,
  SymbolReferenceResult,
} from "../types/codeIntelligence";
import {
  findSymbolImplementations,
  findSymbolReferences,
  getCallHierarchy,
  getSymbolHoverInfo,
} from "../services/tauriSymbolSearchBridge";
import {
  extractSymbolClickTarget,
  resolveClickColumnInLineElement,
} from "../utils/symbolClickTarget";
import type { PeekDrawerTab } from "../components/modals/codeViewer/SymbolPeekDrawer";

export interface PeekState {
  symbolName: string;
  tab: PeekDrawerTab;
  loading: boolean;
  refs: SymbolReferenceResult | null;
  calls: CallHierarchyResult | null;
  impls: SymbolMatch[];
}

export interface HoverState {
  info: SymbolHoverInfo;
  x: number;
  y: number;
  token: string;
}

export function useCodeViewerAnalysis(
  target: CodeViewerTarget | null,
  activeLine: number,
  symbolIndexEnabled: boolean
) {
  const [peekState, setPeekState] = useState<PeekState | null>(null);
  const [hoverState, setHoverState] = useState<HoverState | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverGenRef = useRef(0);
  const peekGenRef = useRef(0);
  const lastHoverKeyRef = useRef<string | null>(null);
  const activeLineRef = useRef(activeLine);
  activeLineRef.current = activeLine;

  const cancelHover = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    hoverGenRef.current += 1;
    lastHoverKeyRef.current = null;
    setHoverState(null);
  }, []);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
      hoverGenRef.current += 1;
      peekGenRef.current += 1;
      lastHoverKeyRef.current = null;
    };
  }, [target?.absolutePath]);

  const openPeekTab = useCallback(
    async (symbolName: string, tab: PeekDrawerTab) => {
      if (!target || !symbolName.trim()) return;
      cancelHover();
      const gen = ++peekGenRef.current;
      setPeekState({
        symbolName,
        tab,
        loading: true,
        refs: null,
        calls: null,
        impls: [],
      });
      try {
        if (tab === "references") {
          const refs = await findSymbolReferences({
            rootPath: target.rootPath,
            symbolName,
            maxResults: 200,
          });
          if (gen !== peekGenRef.current) return;
          setPeekState((prev) =>
            prev && prev.symbolName === symbolName && prev.tab === tab
              ? { ...prev, loading: false, refs }
              : prev
          );
        } else if (tab === "implementations") {
          const impls = await findSymbolImplementations({
            rootPath: target.rootPath,
            symbolName,
            maxResults: 60,
          });
          if (gen !== peekGenRef.current) return;
          setPeekState((prev) =>
            prev && prev.symbolName === symbolName && prev.tab === tab
              ? { ...prev, loading: false, impls }
              : prev
          );
        } else {
          const calls = await getCallHierarchy({
            projectId: target.projectId ?? "",
            rootPath: target.rootPath,
            relPath: target.relativePath,
            line: activeLineRef.current,
            symbolName,
            direction: tab,
          });
          if (gen !== peekGenRef.current) return;
          setPeekState((prev) =>
            prev && prev.symbolName === symbolName && prev.tab === tab
              ? { ...prev, loading: false, calls }
              : prev
          );
        }
      } catch {
        if (gen !== peekGenRef.current) return;
        setPeekState((prev) => (prev ? { ...prev, loading: false } : null));
      }
    },
    [target, cancelHover]
  );

  const handleLineMouseMove = useCallback(
    (e: React.MouseEvent<HTMLSpanElement>, idx: number, rawLine: string) => {
      if (!(e.ctrlKey || e.metaKey) || !target?.projectId || !symbolIndexEnabled) {
        return;
      }
      const el = e.currentTarget;
      const cx = e.clientX;
      const cy = e.clientY;
      if (hoverTimerRef.current !== null) {
        clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
      const gen = ++hoverGenRef.current;
      hoverTimerRef.current = setTimeout(() => {
        hoverTimerRef.current = null;
        if (gen !== hoverGenRef.current) return;
        const col = resolveClickColumnInLineElement(el, cx, cy);
        if (col === null) return;
        const extracted = extractSymbolClickTarget(rawLine, col);
        if (!extracted || extracted.kind !== "symbol") return;
        const hoverKey = `${target.relativePath}:${idx + 1}:${extracted.token}:${extracted.qualifier ?? ""}`;
        if (hoverKey === lastHoverKeyRef.current) return;
        lastHoverKeyRef.current = hoverKey;
        void getSymbolHoverInfo({
          projectId: target.projectId!,
          worktreePath: target.rootPath,
          currentRelPath: target.relativePath,
          currentLine: idx + 1,
          symbolName: extracted.token,
          qualifier: extracted.qualifier,
        })
          .then((info) => {
            if (gen === hoverGenRef.current && info) {
              setHoverState({ info, x: cx, y: cy, token: extracted.token });
            }
          })
          .catch(() => {});
      }, 160);
    },
    [target, symbolIndexEnabled]
  );

  const resetAnalysis = useCallback(() => {
    peekGenRef.current += 1;
    setPeekState(null);
    cancelHover();
  }, [cancelHover]);

  return {
    peekState,
    setPeekState,
    hoverState,
    setHoverState,
    cancelHover,
    openPeekTab,
    handleLineMouseMove,
    resetAnalysis,
  };
}
