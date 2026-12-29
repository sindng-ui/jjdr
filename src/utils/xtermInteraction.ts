import type { Terminal as XTerm } from "@xterm/xterm";
import { writeTerminalInput } from "../services/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import {
  copyTextToClipboard,
  decodeOsc52Payload,
  isRealPromptSubmission,
  isReservedGlobalShortcut,
  isShiftEnterInput,
  SHIFT_ENTER_SEQUENCE,
} from "./xtermHelpers";
import { createImeShiftEnterCoordinator } from "./xtermImeShiftEnter";
import {
  createXtermImeBridge,
  isCodexTerminalInfo,
} from "./xtermImeBridge";
import { createTerminalInputQueue } from "./xtermInputQueue";
import { classifyXtermOnData } from "./xtermAutoReplyFilter";
import { buildTerminalPastePayload, isAiCliTerminal } from "./xtermPaste";

export interface AttachXtermInteractionDeps {
  term: XTerm;
  hostEl: HTMLElement;
  getActiveChannel: () => number | null;
  getActiveAddress: () => string | null;
  showToast: (msg: string, kind?: "info" | "success" | "error", durationMs?: number) => void;
  onCompositionChange?: (composing: boolean) => void;
}

export interface CodexSubmitGapParams {
  sinceLastSendMs: number;
  prevWasPaste: boolean;
  prevLen: number;
  burstCount: number;
}

/**
 * Computes the pre-Enter safety gap for Codex CLI submissions.
 * Applies a 55ms settle window only after bracketed pastes, multi-character chunks,
 * or rapid keystroke bursts (>= 3 consecutive fast inputs) so normal single-char
 * typing followed by Enter has 0ms artificial delay.
 */
export function computeCodexSubmitGapMs({
  sinceLastSendMs,
  prevWasPaste,
  prevLen,
  burstCount,
}: CodexSubmitGapParams): number {
  if (sinceLastSendMs >= 65) return 0;
  const needsBurstSettle = prevWasPaste || prevLen >= 2 || burstCount >= 3;
  if (!needsBurstSettle) return 0;
  const remaining = 55 - sinceLastSendMs;
  return remaining > 2 ? remaining : 0;
}

export interface CodexSubmitTracker {
  recordInput: (ch: number, data: string, nowMs?: number) => void;
  consumeEnterGapMs: (
    ch: number,
    prevChunk: string,
    nextChunk: string,
    sinceLastSendMs: number,
    isCodex: boolean
  ) => number;
}

/**
 * Pure per-channel tracker coordinating burst/paste metadata with `createTerminalInputQueue`'s
 * `getSubmitGapMs` hook. Isolates burst state across channels and resets cleanly only when
 * Enter is actually consumed (preserving burst detection across async queued drains).
 */
export function createCodexSubmitTracker(): CodexSubmitTracker {
  let lastCh: number | null = null;
  let lastAt = 0;
  let wasPaste = false;
  let burstCount = 0;

  return {
    recordInput(ch, data, nowMs = performance.now()) {
      if (data === "\r") return;
      const isPaste = data.startsWith("\x1b[200~");
      if (lastCh !== ch || nowMs - lastAt > 120) {
        burstCount = 1;
      } else {
        burstCount += 1;
      }
      lastCh = ch;
      lastAt = nowMs;
      wasPaste = isPaste;
    },
    consumeEnterGapMs(ch, prevChunk, nextChunk, sinceLastSendMs, isCodex) {
      if (nextChunk !== "\r") return 0;
      const sameCh = lastCh === ch;
      const prevWasPaste =
        (sameCh && wasPaste) || prevChunk.startsWith("\x1b[200~");
      const count = sameCh ? burstCount : 0;
      burstCount = 0;
      wasPaste = false;
      if (!isCodex) return 0;
      return computeCodexSubmitGapMs({
        sinceLastSendMs,
        prevWasPaste,
        prevLen: prevChunk.length,
        burstCount: count,
      });
    },
  };
}

/**
 * Wires selection caching, OSC 52 clipboard writes, smart Ctrl+C/V & image paste,
 * right-click copy, and prompt submission tracking onto an XTerm instance.
 * Returns a disposer that removes all listeners and subscriptions cleanly.
 */
export function attachXtermInteractionHandlers({
  term,
  hostEl,
  getActiveChannel,
  getActiveAddress,
  showToast,
  onCompositionChange,
}: AttachXtermInteractionDeps): () => void {
  let cachedSelection = "";
  let cachedSelectionAt = 0;
  let pendingRightClickCopy = "";
  let lastOsc52Text = "";
  let lastOsc52At = 0;
  let typedLineBuf = "";
  let typedLineAddr: string | null = null;
  const submitTracker = createCodexSubmitTracker();
  const imeShiftEnter = createImeShiftEnterCoordinator();
  const inputQueue = createTerminalInputQueue(writeTerminalInput, {
    getSubmitGapMs: (ch, prevChunk, nextChunk, sinceLastSendMs) => {
      if (nextChunk !== "\r") return 0;
      const addr = getActiveAddress();
      const termInfo = addr ? useAppStore.getState().terminals[addr] : undefined;
      return submitTracker.consumeEnterGapMs(
        ch,
        prevChunk,
        nextChunk,
        sinceLastSendMs,
        isCodexTerminalInfo(termInfo)
      );
    },
  });

  const enqueueUserInput = (ch: number, data: string) => {
    submitTracker.recordInput(ch, data);
    inputQueue.enqueue(ch, data);
  };

  const trackPromptInput = (data: string) => {
    const addr = getActiveAddress();
    if (!addr || !data) return;
    if (typedLineAddr !== addr) {
      typedLineAddr = addr;
      typedLineBuf = "";
    }

    if (data.startsWith("\x1b[200~")) {
      // Bracketed paste: never treat embedded newlines as prompt submissions.
      const stripped = data
        .replace(/^\x1b\[200~/, "")
        .replace(/\x1b\[201~$/, "")
        .replace(/[\r\n]+/g, " ");
      if (typedLineBuf.length < 512) {
        typedLineBuf = (typedLineBuf + stripped).slice(0, 512);
      }
      return;
    }
    if (data.startsWith("\x1b")) {
      return;
    }

    let submittedPrompt: string | null = null;
    for (let i = 0; i < data.length; i++) {
      const ch = data[i];
      const code = data.charCodeAt(i);
      if (ch === "\r" || ch === "\n") {
        if (isRealPromptSubmission(typedLineBuf)) {
          submittedPrompt = typedLineBuf;
        }
        typedLineBuf = "";
      } else if (code === 0x7f || code === 0x08) {
        typedLineBuf = typedLineBuf.slice(0, -1);
      } else if (code === 0x03 || code === 0x15) {
        typedLineBuf = "";
      } else if (code >= 0x20) {
        if (typedLineBuf.length < 512) {
          typedLineBuf += ch;
        }
      }
    }
    if (submittedPrompt !== null) {
      useUiStore.getState().recordTerminalSubmit(addr);
      const app = useAppStore.getState();
      app.recordTerminalPromptMission(addr, submittedPrompt);
      const liveTerm = app.terminals[addr];
      if (liveTerm && liveTerm.turn > 0) {
        app.acknowledgeTurn(addr, liveTerm.turn);
      }
    }
  };

  const imeBridge = createXtermImeBridge({
    term,
    hostEl,
    getActiveChannel,
    sendData: (ch, data) => {
      const appendShiftEnter = imeShiftEnter.consumePendingAfterData(ch);
      enqueueUserInput(ch, data);
      if (appendShiftEnter) {
        enqueueUserInput(ch, SHIFT_ENTER_SEQUENCE);
      }
    },
    onCompositionChange: (composing) => {
      if (composing) imeShiftEnter.onCompositionStart();
      else imeShiftEnter.onCompositionEnd();
      onCompositionChange?.(composing);
    },
    onPromptText: trackPromptInput,
  });

  const rememberSelection = (raw: string) => {
    if (raw && raw.length > 0) {
      cachedSelection = raw;
      cachedSelectionAt = Date.now();
    }
  };

  const copyTextWithFeedback = (text: string) => {
    if (!text) return false;
    void copyTextToClipboard(text).then((ok) => {
      if (ok) {
        cachedSelection = "";
        term.clearSelection();
        showToast(`Copied to clipboard (${text.length} chars)`, "success", 1400);
      } else {
        showToast("Failed to copy to clipboard.", "error", 2000);
      }
      term.focus();
    });
    return true;
  };

  const copyCurrentSelection = (fallbackText = "") => {
    const liveText = term.hasSelection() ? term.getSelection() : "";
    const domText = window.getSelection()?.toString() ?? "";
    const recentCached =
      cachedSelection && Date.now() - cachedSelectionAt <= 10_000
        ? cachedSelection
        : "";
    const recentOsc52 =
      lastOsc52Text && Date.now() - lastOsc52At <= 10_000 ? lastOsc52Text : "";
    const text = liveText || fallbackText || recentCached || domText || recentOsc52;
    if (!text) return false;
    return copyTextWithFeedback(text);
  };

  let isPointerSelecting = false;
  const onMouseDownTrack = () => {
    isPointerSelecting = true;
  };
  const onMouseUpTrack = () => {
    isPointerSelecting = false;
  };
  hostEl.addEventListener("mousedown", onMouseDownTrack, true);
  window.addEventListener("mouseup", onMouseUpTrack, true);
  window.addEventListener("blur", onMouseUpTrack);

  const selSub = term.onSelectionChange(() => {
    if (isPointerSelecting) return;
    if (term.hasSelection()) {
      rememberSelection(term.getSelection());
    }
  });

  const osc52Sub = term.parser.registerOscHandler(52, (data) => {
    const decoded = decodeOsc52Payload(data);
    if (decoded) {
      lastOsc52Text = decoded;
      lastOsc52At = Date.now();
      void copyTextToClipboard(decoded);
    }
    return true;
  });

  term.attachCustomKeyEventHandler((ev) => {
    if (imeBridge.handleCustomKeyDown(ev, getActiveChannel()) === "block_xterm") {
      return false;
    }
    if (isReservedGlobalShortcut(ev)) return false;

    // Forward Shift+Enter as Kitty CSI-u (\x1b[13;2u) across all key phases so xterm.js
    // does not emit a plain `\r` that immediately submits multi-line AI CLI prompts.
    // Defer via imeShiftEnter when IME composition is flushing its final Hangul syllable.
    if (isShiftEnterInput(ev)) {
      if (ev.type === "keydown") {
        const ch = getActiveChannel();
        if (ch !== null) {
          ev.preventDefault();
          imeShiftEnter.handleShiftEnter(ch, (targetCh) => {
            enqueueUserInput(targetCh, SHIFT_ENTER_SEQUENCE);
          });
        }
      }
      return false;
    }

    const hasCtrl = ev.ctrlKey || ev.metaKey;
    const k = ev.key.toLowerCase();

    if (hasCtrl && !ev.altKey && !ev.shiftKey && (k === "v" || ev.code === "KeyV")) {
      return false;
    }

    if (ev.type === "keydown") {
      if (hasCtrl && !ev.altKey && !ev.shiftKey && (k === "c" || ev.code === "KeyC")) {
        if (term.hasSelection()) {
          ev.preventDefault();
          copyCurrentSelection();
          return false;
        }
      }
      if (hasCtrl && ev.shiftKey && !ev.altKey && (k === "c" || ev.code === "KeyC")) {
        if (term.hasSelection()) {
          ev.preventDefault();
          copyCurrentSelection();
          return false;
        }
      }
      if (hasCtrl && ev.shiftKey && !ev.altKey && (k === "v" || ev.code === "KeyV")) {
        ev.preventDefault();
        void navigator.clipboard
          ?.readText()
          .then((clip) => {
            if (clip) {
              pasteTextToTerminal(clip);
            }
          })
          .catch(() => {});
        return false;
      }
    }
    return true;
  });

  const pasteTextToTerminal = (rawText: string) => {
    const ch = getActiveChannel();
    if (ch === null || !rawText) return;
    const addr = getActiveAddress();
    const termInfo = addr ? useAppStore.getState().terminals[addr] : undefined;
    const built = buildTerminalPastePayload(rawText, {
      bracketedPasteMode: Boolean(term.modes?.bracketedPasteMode),
      isAiCli: isAiCliTerminal(termInfo),
    });
    if (!built.payload) return;

    term.scrollToBottom();
    enqueueUserInput(ch, built.payload);

    if (addr) {
      if (typedLineAddr !== addr) {
        typedLineAddr = addr;
        typedLineBuf = "";
      }
      if (typedLineBuf.length < 512) {
        const summary = built.sanitizedText.replace(/[\r\n]+/g, " ");
        typedLineBuf = (typedLineBuf + summary).slice(0, 512);
      }
    }

    if (built.lineCount >= 20 || rawText.length >= 500) {
      showToast(`Pasted ${built.lineCount} lines`, "info", 1200);
    }
  };

  const onPasteCapture = (ev: ClipboardEvent) => {
    const ch = getActiveChannel();
    if (ch === null) return;
    const plainText = ev.clipboardData?.getData("text/plain") ?? "";
    if (plainText.length > 0) {
      ev.preventDefault();
      ev.stopPropagation();
      pasteTextToTerminal(plainText);
      return;
    }

    const items = ev.clipboardData?.items;
    const hasImage =
      items !== undefined &&
      Array.from(items).some((item) => item.type.startsWith("image/"));
    if (hasImage) {
      ev.preventDefault();
      ev.stopPropagation();
      enqueueUserInput(ch, "\x16");
    }
  };
  hostEl.addEventListener("paste", onPasteCapture, true);

  const onMouseDownCapture = (ev: MouseEvent) => {
    if (ev.button === 0) {
      cachedSelection = "";
      cachedSelectionAt = 0;
      pendingRightClickCopy = "";
      return;
    }
    if (ev.button === 2) {
      const live = term.hasSelection() ? term.getSelection() : "";
      const dom = window.getSelection()?.toString() ?? "";
      const recent =
        cachedSelection && Date.now() - cachedSelectionAt <= 10_000
          ? cachedSelection
          : "";
      const osc =
        lastOsc52Text && Date.now() - lastOsc52At <= 10_000 ? lastOsc52Text : "";
      const candidate = live || recent || dom || osc;
      if (candidate) {
        pendingRightClickCopy = candidate;
        ev.preventDefault();
        ev.stopPropagation();
      }
    }
  };
  const onMouseUpCapture = (ev: MouseEvent) => {
    if (ev.button === 0 && term.hasSelection()) {
      rememberSelection(term.getSelection());
    }
  };
  hostEl.addEventListener("mousedown", onMouseDownCapture, true);
  hostEl.addEventListener("mouseup", onMouseUpCapture, true);

  const onContextMenu = (ev: MouseEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    const pending = pendingRightClickCopy;
    pendingRightClickCopy = "";
    copyCurrentSelection(pending);
  };
  hostEl.addEventListener("contextmenu", onContextMenu, true);

  const dataSub = term.onData((data) => {
    const kind = classifyXtermOnData(data);
    if (kind === "drop_duplicate_focus" || kind === "drop_mouse_hover") {
      return;
    }
    const channel = getActiveChannel();
    if (kind === "automatic_reply") {
      if (channel !== null) {
        void writeTerminalInput(channel, data).catch(() => {});
      }
      return;
    }
    if (channel !== null) {
      const appendShiftEnter = imeShiftEnter.consumePendingAfterData(channel);
      enqueueUserInput(channel, data);
      if (appendShiftEnter) {
        enqueueUserInput(channel, SHIFT_ENTER_SEQUENCE);
      }
    }
    trackPromptInput(data);
  });

  return () => {
    hostEl.removeEventListener("mousedown", onMouseDownTrack, true);
    window.removeEventListener("mouseup", onMouseUpTrack, true);
    window.removeEventListener("blur", onMouseUpTrack);
    imeBridge.dispose();
    imeShiftEnter.dispose();
    inputQueue.dispose();
    hostEl.removeEventListener("paste", onPasteCapture, true);
    hostEl.removeEventListener("mousedown", onMouseDownCapture, true);
    hostEl.removeEventListener("mouseup", onMouseUpCapture, true);
    hostEl.removeEventListener("contextmenu", onContextMenu, true);
    selSub.dispose();
    osc52Sub.dispose();
    dataSub.dispose();
  };
}
