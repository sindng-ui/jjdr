import { useEffect } from "react";
import { useUiStore, type CodeViewerTarget } from "../store/useUiStore";
import { closeCodeTab, type CodeViewerTab } from "./useCodeViewerTabs";
import type { PeekDrawerTab } from "../components/modals/codeViewer/SymbolPeekDrawer";

export interface UseCodeViewerShortcutsOptions {
  target: CodeViewerTarget | null;
  modalContainerRef: React.RefObject<HTMLDivElement | null>;
  findInputRef: React.RefObject<HTMLInputElement | null>;
  tabs: CodeViewerTab[];
  setTabs: (tabs: CodeViewerTab[]) => void;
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
  const {
    target,
    modalContainerRef,
    findInputRef,
    tabs,
    setTabs,
    setTarget,
    activeLine,
    hasHover,
    hasPicker,
    outlineOpen,
    gotoOpen,
    hasPeek,
    findOpen,
    clearHover,
    clearPicker,
    setOutlineOpen,
    setGotoOpen,
    clearPeek,
    setFindOpen,
    toggleDocked,
    onToggleCompanion,
    onGoBack,
    onGoForward,
    getActiveSymbolToken,
    onOpenPeek,
    onJumpDefinition,
  } = opts;

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const uiState = useUiStore.getState();
      if (uiState.workspaceSearchOpen || uiState.quickFileOpen || uiState.shortcutGuideOpen) return;

      if (e.key === "Control" || e.key === "Meta") {
        modalContainerRef.current?.classList.add("ctrl-jump-ready");
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && (e.key.toLowerCase() === "o" || e.code === "KeyO")) {
        e.preventDefault();
        e.stopPropagation();
        clearPicker();
        setOutlineOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "f" || e.code === "KeyF")) {
        e.preventDefault();
        e.stopPropagation();
        setFindOpen(true);
        requestAnimationFrame(() => {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "g" || e.code === "KeyG")) {
        e.preventDefault();
        e.stopPropagation();
        setGotoOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "w" || e.code === "KeyW")) {
        e.preventDefault();
        e.stopPropagation();
        const res = closeCodeTab(tabs, target.absolutePath, target.absolutePath);
        setTabs(res.tabs);
        setTarget(res.nextActive ? res.nextActive.target : null);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key.toLowerCase() === "d" || e.code === "KeyD")) {
        e.preventDefault();
        e.stopPropagation();
        toggleDocked();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key.toLowerCase() === "o" || e.code === "KeyO")) {
        e.preventDefault();
        e.stopPropagation();
        onToggleCompanion();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        onGoBack();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        onGoForward();
        return;
      }
      if (e.key === "F12") {
        e.preventDefault();
        e.stopPropagation();
        const tok = getActiveSymbolToken();
        if (!tok) return;
        if (e.shiftKey || e.altKey) onOpenPeek(tok, "references");
        else if (e.ctrlKey || e.metaKey) onOpenPeek(tok, "implementations");
        else onJumpDefinition(activeLine, tok, 0);
        return;
      }
      if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (hasHover) {
          clearHover();
          return;
        }
        if (hasPicker) {
          e.preventDefault();
          e.stopPropagation();
          clearPicker();
          return;
        }
        if (outlineOpen) {
          e.preventDefault();
          e.stopPropagation();
          setOutlineOpen(false);
          return;
        }
        if (gotoOpen) {
          e.preventDefault();
          e.stopPropagation();
          setGotoOpen(false);
          return;
        }
        if (hasPeek) {
          e.preventDefault();
          e.stopPropagation();
          clearPeek();
          return;
        }
        if (findOpen) {
          e.preventDefault();
          e.stopPropagation();
          setFindOpen(false);
          return;
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Control" || e.key === "Meta") {
        modalContainerRef.current?.classList.remove("ctrl-jump-ready");
        clearHover();
      }
    };
    const onBlur = () => {
      modalContainerRef.current?.classList.remove("ctrl-jump-ready");
      clearHover();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [
    target,
    modalContainerRef,
    findInputRef,
    tabs,
    setTabs,
    setTarget,
    activeLine,
    hasHover,
    hasPicker,
    outlineOpen,
    gotoOpen,
    hasPeek,
    findOpen,
    clearHover,
    clearPicker,
    setOutlineOpen,
    setGotoOpen,
    clearPeek,
    setFindOpen,
    toggleDocked,
    onToggleCompanion,
    onGoBack,
    onGoForward,
    getActiveSymbolToken,
    onOpenPeek,
    onJumpDefinition,
  ]);
}
