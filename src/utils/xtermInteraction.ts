import type { Terminal as XTerm } from "@xterm/xterm";
import { writeTerminalInput } from "../services/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import {
  copyTextToClipboard,
  decodeOsc52Payload,
  isRealPromptSubmission,
  isReservedGlobalShortcut,
} from "./xtermHelpers";

export interface AttachXtermInteractionDeps {
  term: XTerm;
  hostEl: HTMLElement;
  getActiveChannel: () => number | null;
  getActiveAddress: () => string | null;
  showToast: (msg: string, kind?: "info" | "success" | "error", durationMs?: number) => void;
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
}: AttachXtermInteractionDeps): () => void {
  let cachedSelection = "";
  let cachedSelectionAt = 0;
  let pendingRightClickCopy = "";
  let lastOsc52Text = "";
  let lastOsc52At = 0;
  let typedLineBuf = "";
  let typedLineAddr: string | null = null;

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

  const selSub = term.onSelectionChange(() => {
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
    if (isReservedGlobalShortcut(ev)) return false;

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
            if (clip && getActiveChannel() !== null) {
              term.paste(clip);
            }
          })
          .catch(() => {});
        return false;
      }
    }
    return true;
  });

  const onPasteCapture = (ev: ClipboardEvent) => {
    const ch = getActiveChannel();
    if (ch === null) return;
    const plainText = ev.clipboardData?.getData("text/plain") ?? "";
    if (plainText.length > 0) return;

    const items = ev.clipboardData?.items;
    const hasImage =
      items !== undefined &&
      Array.from(items).some((item) => item.type.startsWith("image/"));
    if (hasImage) {
      ev.preventDefault();
      ev.stopPropagation();
      void writeTerminalInput(ch, "\x16");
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
    const channel = getActiveChannel();
    if (channel !== null) {
      void writeTerminalInput(channel, data);
    }
    const addr = getActiveAddress();
    if (!addr || !data) return;
    if (typedLineAddr !== addr) {
      typedLineAddr = addr;
      typedLineBuf = "";
    }

    let payload = data;
    if (payload.startsWith("\x1b[200~")) {
      payload = payload.replace(/^\x1b\[200~/, "").replace(/\x1b\[201~$/, "");
    } else if (payload.startsWith("\x1b")) {
      return;
    }

    for (let i = 0; i < payload.length; i++) {
      const ch = payload[i];
      const code = payload.charCodeAt(i);
      if (ch === "\r" || ch === "\n") {
        if (isRealPromptSubmission(typedLineBuf)) {
          useUiStore.getState().recordTerminalSubmit(addr);
          useAppStore.getState().recordTerminalPromptMission(addr, typedLineBuf);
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
  });

  return () => {
    hostEl.removeEventListener("paste", onPasteCapture, true);
    hostEl.removeEventListener("mousedown", onMouseDownCapture, true);
    hostEl.removeEventListener("mouseup", onMouseUpCapture, true);
    hostEl.removeEventListener("contextmenu", onContextMenu, true);
    selSub.dispose();
    osc52Sub.dispose();
    dataSub.dispose();
  };
}
