import { useEffect, useRef } from "react";
import { useUiStore } from "../store/useUiStore";
import { hasBlockingModalOpen } from "../utils/modalGuard";

interface UseZenDispatchShortcutsParams {
  hasHiringState: boolean;
  isAwaitingHireConfirm: boolean;
  isSolo: boolean;
  zenSkipNonce: number;
  zenPrevNonce: number;
  zenApproveNonce: number;
  enableListArrowNav?: boolean;
  onConfirmHire: () => void;
  onStepWorker: (delta: number) => void;
  onWakeDormantAi: () => void;
  onDialSearchChar: (char: string) => void;
  onMoveListCursor?: (delta: number) => void;
  onConfirmListSelection?: () => void;
}

function isEditableOrTerminalTarget(target: HTMLElement | null): boolean {
  if (!target) return false;
  if (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  ) {
    return true;
  }
  return Boolean(target.closest(".xterm"));
}

/**
 * Keyboard & global-nonce bindings dedicated to the 1-screen Zen Dispatch switchboard:
 * - Solo hire reveal: Enter / Ctrl+Enter stamps HIRED! and opens terminal
 * - No-click PR dialer: pressing `0-9` or `#` outside inputs/xterm immediately focuses search
 * - Global nonces: Ctrl+N / Ctrl+Right (next), Ctrl+Left (prev), Ctrl+Enter (wake dormant AI)
 */
export function useZenDispatchShortcuts({
  hasHiringState,
  isAwaitingHireConfirm,
  isSolo,
  zenSkipNonce,
  zenPrevNonce,
  zenApproveNonce,
  enableListArrowNav = false,
  onConfirmHire,
  onStepWorker,
  onWakeDormantAi,
  onDialSearchChar,
  onMoveListCursor,
  onConfirmListSelection,
}: UseZenDispatchShortcutsParams) {
  const prevSkipNonceRef = useRef(zenSkipNonce);
  const prevPrevNonceRef = useRef(zenPrevNonce);
  const prevApproveNonceRef = useRef(zenApproveNonce);
  const onConfirmHireRef = useRef(onConfirmHire);
  onConfirmHireRef.current = onConfirmHire;
  const onDialSearchCharRef = useRef(onDialSearchChar);
  onDialSearchCharRef.current = onDialSearchChar;
  const onMoveListCursorRef = useRef(onMoveListCursor);
  onMoveListCursorRef.current = onMoveListCursor;
  const onConfirmListSelectionRef = useRef(onConfirmListSelection);
  onConfirmListSelectionRef.current = onConfirmListSelection;

  // Enter key confirms HIRED! during solo reveal
  useEffect(() => {
    if (!isAwaitingHireConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.repeat) return;
      if (e.key !== "Enter" || e.altKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (isEditableOrTerminalTarget(target)) return;
      if (hasBlockingModalOpen(useUiStore.getState())) return;
      e.preventDefault();
      onConfirmHireRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isAwaitingHireConfirm]);

  // No-click PR number dialer (`0-9` or `#` outside inputs/xterm)
  useEffect(() => {
    if (hasHiringState || isAwaitingHireConfirm || isSolo) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!/^[0-9#]$/.test(e.key)) return;
      const target = e.target as HTMLElement | null;
      if (isEditableOrTerminalTarget(target)) return;
      if (hasBlockingModalOpen(useUiStore.getState())) return;
      e.preventDefault();
      onDialSearchCharRef.current(e.key);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasHiringState, isAwaitingHireConfirm, isSolo]);

  // Formal list keyboard navigation (`ArrowUp`/`ArrowDown` cursor move, `Enter` attach/focus)
  useEffect(() => {
    if (!enableListArrowNav || hasHiringState || isAwaitingHireConfirm || isSolo) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter") {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (isEditableOrTerminalTarget(target)) return;
      if (hasBlockingModalOpen(useUiStore.getState())) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (target?.closest("button, [role='button'], a")) {
          target.blur();
        }
        onMoveListCursorRef.current?.(e.key === "ArrowDown" ? 1 : -1);
      } else if (e.key === "Enter") {
        if (e.repeat) return;
        if (target?.closest("button, [role='button'], a")) return;
        e.preventDefault();
        onConfirmListSelectionRef.current?.();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enableListArrowNav, hasHiringState, isAwaitingHireConfirm, isSolo]);

  // React to global Ctrl+N / Ctrl+Right (next), Ctrl+Left (prev), Ctrl+Enter (confirm hire or wake AI)
  useEffect(() => {
    if (zenSkipNonce !== prevSkipNonceRef.current) {
      prevSkipNonceRef.current = zenSkipNonce;
      onStepWorker(1);
    }
  }, [zenSkipNonce, onStepWorker]);

  useEffect(() => {
    if (zenPrevNonce !== prevPrevNonceRef.current) {
      prevPrevNonceRef.current = zenPrevNonce;
      onStepWorker(-1);
    }
  }, [zenPrevNonce, onStepWorker]);

  useEffect(() => {
    if (zenApproveNonce !== prevApproveNonceRef.current) {
      prevApproveNonceRef.current = zenApproveNonce;
      if (isAwaitingHireConfirm) {
        onConfirmHire();
      } else if (!hasHiringState) {
        onWakeDormantAi();
      }
    }
  }, [
    zenApproveNonce,
    isAwaitingHireConfirm,
    hasHiringState,
    onConfirmHire,
    onWakeDormantAi,
  ]);
}
