import type { Terminal as XTerm } from "@xterm/xterm";
import { WebglAddon } from "@xterm/addon-webgl";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import { cardKeyForSession } from "./worktreeSessions";

// DEC Mode 2026 (Synchronized Output): lets xterm.js paint an entire screen swap in one atomic frame
export const SYNC_START = new TextEncoder().encode("\x1b[?2026h");
export const SYNC_END = new TextEncoder().encode("\x1b[?2026l");
// Kitty Keyboard Protocol CSI-u sequence for Shift+Enter (Enter=13, Shift=2)
export const SHIFT_ENTER_SEQUENCE = "\x1b[13;2u";

export function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function concatBytes(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for restricted WebView2 focus states
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function decodeOsc52Payload(payload: string): string {
  const semi = payload.indexOf(";");
  if (semi === -1) return "";
  const b64 = payload.slice(semi + 1).trim();
  if (!b64 || b64 === "?") return "";
  try {
    const bytes = decodeBase64ToBytes(b64);
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return "";
  }
}

/**
 * Detect whether a line buffer represents a genuine prompt submission rather than
 * a bare Enter or single-key confirmation (`y`/`n`/`1`/`2`) on a Folder Trust prompt.
 */
export function isRealPromptSubmission(buf: string): boolean {
  const trimmed = buf.trim();
  if (!trimmed) return false;
  if (/^[yYnN123]$/.test(trimmed)) return false;
  return true;
}

export function isReservedGlobalShortcut(ev: KeyboardEvent): boolean {
  const hasCtrl = ev.ctrlKey || ev.metaKey;
  // Block Ctrl+Shift+Alt+Arrow (keyboard card grab/swap) across ALL phases
  if (
    hasCtrl &&
    ev.shiftKey &&
    ev.altKey &&
    (ev.key === "ArrowUp" ||
      ev.key === "ArrowDown" ||
      ev.key === "ArrowLeft" ||
      ev.key === "ArrowRight")
  ) {
    return true;
  }
  // Block Ctrl+Tab / Ctrl+Shift+Tab and Alt+Enter across ALL key phases so they never leak into xterm
  if (hasCtrl && !ev.altKey && (ev.key === "Tab" || ev.code === "Tab")) {
    return true;
  }
  if (ev.altKey && !hasCtrl && !ev.shiftKey && ev.key === "Enter") {
    return true;
  }
  // Block Alt+W (classic Document | Terminal split) and Alt+Shift+W (Flow split) across ALL key phases
  if (
    ev.altKey &&
    !hasCtrl &&
    (ev.key.toLowerCase() === "w" || ev.code === "KeyW")
  ) {
    return true;
  }
  // Block Alt+Arrow (split terminal focus switch) and Alt+0..9 (Radar project jump)
  if (
    ev.altKey &&
    !hasCtrl &&
    !ev.shiftKey &&
    (ev.key === "ArrowUp" ||
      ev.key === "ArrowDown" ||
      ev.key === "ArrowLeft" ||
      ev.key === "ArrowRight" ||
      /^Digit[0-9]$/.test(ev.code))
  ) {
    return true;
  }
  if (ev.type !== "keydown") return false;
  const isPlainCtrl = hasCtrl && !ev.altKey && !ev.shiftKey;
  const isCtrlShift = hasCtrl && !ev.altKey && ev.shiftKey;
  const k = ev.key.toLowerCase();

  return (
    (isCtrlShift &&
      (k === "t" ||
        ev.code === "KeyT" ||
        k === "a" ||
        ev.code === "KeyA" ||
        k === "s" ||
        ev.code === "KeyS" ||
        k === "h" ||
        ev.code === "KeyH" ||
        k === "r" ||
        ev.code === "KeyR" ||
        k === "f" ||
        ev.code === "KeyF" ||
        k === "d" ||
        ev.code === "KeyD" ||
        k === "p" ||
        ev.code === "KeyP")) ||
    (hasCtrl &&
      !ev.altKey &&
      (ev.key === "+" ||
        ev.key === "=" ||
        ev.key === "-" ||
        ev.key === "_" ||
        ev.code === "Equal" ||
        ev.code === "Minus" ||
        ev.code === "NumpadAdd" ||
        ev.code === "NumpadSubtract" ||
        ev.key === "0" ||
        ev.key === ")" ||
        ev.code === "Digit0" ||
        ev.code === "Numpad0")) ||
    (isPlainCtrl &&
      (ev.code === "Backquote" ||
        ev.key === "`" ||
        ev.key === "ArrowUp" ||
        ev.key === "ArrowDown" ||
        ev.key === "ArrowLeft" ||
        ev.key === "ArrowRight" ||
        k === "n" ||
        ev.code === "KeyN" ||
        k === "f" ||
        ev.code === "KeyF" ||
        k === "k" ||
        ev.code === "KeyK" ||
        k === "p" ||
        ev.code === "KeyP" ||
        k === "m" ||
        ev.code === "KeyM" ||
        k === "b" ||
        ev.code === "KeyB" ||
        k === "1" ||
        ev.code === "Digit1" ||
        k === "2" ||
        ev.code === "Digit2" ||
        k === "3" ||
        ev.code === "Digit3" ||
        k === "4" ||
        ev.code === "Digit4" ||
        (ev.key === "Enter" && useUiStore.getState().viewMode === "zen") ||
        ev.key === "\\" ||
        ev.code === "Backslash")) ||
    (ev.altKey && (ev.key === "Escape" || ev.key === "Enter"))
  );
}

export function isShiftEnterInput(
  ev: Pick<
    KeyboardEvent,
    "key" | "code" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "isComposing" | "keyCode"
  >
): boolean {
  if (!ev.shiftKey || ev.ctrlKey || ev.metaKey || ev.altKey) {
    return false;
  }
  if (ev.isComposing || ev.keyCode === 229) {
    return false;
  }
  return ev.key === "Enter" || ev.code === "Enter" || ev.code === "NumpadEnter";
}

export function isSameWorktreeSwitch(
  prevAddr: string | null,
  nextAddr: string | null
): boolean {
  if (!prevAddr || !nextAddr) return false;
  const all = useAppStore.getState().computed.allSessions;
  const prev = all.find((s) => s.address === prevAddr);
  const next = all.find((s) => s.address === nextAddr);
  if (!prev || !next) return false;
  return cardKeyForSession(prev) === cardKeyForSession(next);
}

/**
 * Safely disposes any existing WebGL addon, mounts a fresh one, and wires
 * automatic DOM-renderer fallback + full repaint on GPU context loss.
 */
export function attachWebglWithRecovery(
  term: XTerm,
  webglRef: { current: WebglAddon | null },
  isCurrentTerm: () => boolean,
  onRecovered: () => void,
  onContextLost?: () => void
): void {
  if (webglRef.current) {
    try {
      webglRef.current.dispose();
    } catch {
      // ignore already-disposed addon
    }
    webglRef.current = null;
  }
  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => {
      try {
        webgl.dispose();
      } catch {
        // ignore dispose failure
      }
      if (webglRef.current === webgl) {
        webglRef.current = null;
      }
      onContextLost?.();
      requestAnimationFrame(() => {
        if (!isCurrentTerm()) return;
        try {
          term.refresh(0, Math.max(0, term.rows - 1));
        } catch {
          // ignore
        }
        onRecovered();
      });
    });
    term.loadAddon(webgl);
    webglRef.current = webgl;
  } catch {
    webglRef.current = null;
  }
}
