import { useEffect, useRef } from "react";
import { useUiStore, type CodeViewerTarget } from "../store/useUiStore";
import { closeCodeTab, type CodeViewerTab } from "./useCodeViewerTabs";
import type { PeekDrawerTab } from "../components/modals/codeViewer/SymbolPeekDrawer";

export interface UseCodeViewerShortcutsOptions {
  target: CodeViewerTarget | null;
  inlineMode?: boolean;
  modalContainerRef: React.RefObject<HTMLDivElement | null>;
  findInputRef: React.RefObject<HTMLInputElement | null>;
  tabs: CodeViewerTab[];
  setTabs: (tabs: CodeViewerTab[]) => void;
  invalidateCachedContent: (absPath: string) => void;
  setTarget: (t: CodeViewerTarget | null) => void;
  activeLine: number;
  hasHover: boolean;
  hasPicker: boolean;
  outlineOpen: boolean;
  gotoOpen: boolean;
  hasPeek: boolean;
  findOpen: boolean;
  clearHover: () => void;
  clearPicker: () => void;
  setOutlineOpen: (v: boolean) => void;
  setGotoOpen: (v: boolean) => void;
  clearPeek: () => void;
  setFindOpen: (v: boolean) => void;
  toggleDocked: () => void;
  onToggleCompanion: () => void;
  onGoBack: () => void;
  onGoForward: () => void;
  getActiveSymbolToken: () => string | null;
  onOpenPeek: (symbolName: string, tab: PeekDrawerTab) => void;
  onJumpDefinition: (lineNo: number, rawLine: string, col: number) => void;
}

export function useCodeViewerShortcuts(opts: UseCodeViewerShortcutsOptions) {
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const isOpen = Boolean(opts.target);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const cur = optsRef.current;
      const target = cur.target;
      if (!target) return;
      const uiState = useUiStore.getState();
      if (uiState.workspaceSearchOpen || uiState.quickFileOpen || uiState.shortcutGuideOpen) return;
      if (cur.inlineMode && (e.target as HTMLElement | null)?.closest(".xterm") !== null) {
        return;
      }

      if (e.key === "Control" || e.key === "Meta") {
        cur.modalContainerRef.current?.classList.add("ctrl-jump-ready");
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && (e.key.toLowerCase() === "o" || e.code === "KeyO")) {
        e.preventDefault();
        e.stopPropagation();
        cur.clearPicker();
        cur.setOutlineOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "f" || e.code === "KeyF")) {
        e.preventDefault();
        e.stopPropagation();
        cur.setFindOpen(true);
        requestAnimationFrame(() => {
          cur.findInputRef.current?.focus();
          cur.findInputRef.current?.select();
        });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "g" || e.code === "KeyG")) {
        e.preventDefault();
        e.stopPropagation();
        cur.setGotoOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "w" || e.code === "KeyW")) {
        e.preventDefault();
        e.stopPropagation();
        cur.invalidateCachedContent(target.absolutePath);
        const res = closeCodeTab(cur.tabs, target.absolutePath, target.absolutePath);
        cur.setTabs(res.tabs);
        cur.setTarget(res.nextActive ? res.nextActive.target : null);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key.toLowerCase() === "d" || e.code === "KeyD")) {
        e.preventDefault();
        e.stopPropagation();
        cur.toggleDocked();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key.toLowerCase() === "o" || e.code === "KeyO")) {
        e.preventDefault();
        e.stopPropagation();
        cur.onToggleCompanion();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        cur.onGoBack();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        cur.onGoForward();
        return;
      }
      if (e.key === "F12") {
        e.preventDefault();
        e.stopPropagation();
        const tok = cur.getActiveSymbolToken();
        if (!tok) return;
        if (e.shiftKey || e.altKey) cur.onOpenPeek(tok, "references");
        else if (e.ctrlKey || e.metaKey) cur.onOpenPeek(tok, "implementations");
        else cur.onJumpDefinition(cur.activeLine, tok, 0);
        return;
      }
      if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (cur.hasHover) {
          cur.clearHover();
          return;
        }
        if (cur.hasPicker) {
          e.preventDefault();
          e.stopPropagation();
          cur.clearPicker();
          return;
        }
        if (cur.outlineOpen) {
          e.preventDefault();
          e.stopPropagation();
          cur.setOutlineOpen(false);
          return;
        }
        if (cur.gotoOpen) {
          e.preventDefault();
          e.stopPropagation();
          cur.setGotoOpen(false);
          return;
        }
        if (cur.hasPeek) {
          e.preventDefault();
          e.stopPropagation();
          cur.clearPeek();
          return;
        }
        if (cur.findOpen) {
          e.preventDefault();
          e.stopPropagation();
          cur.setFindOpen(false);
          return;
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Control" || e.key === "Meta") {
        const cur = optsRef.current;
        cur.modalContainerRef.current?.classList.remove("ctrl-jump-ready");
        cur.clearHover();
      }
    };
    const onBlur = () => {
      const cur = optsRef.current;
      cur.modalContainerRef.current?.classList.remove("ctrl-jump-ready");
      cur.clearHover();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [isOpen]);
}
