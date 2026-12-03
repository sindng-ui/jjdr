import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { WebglAddon } from "@xterm/addon-webgl";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import {
  ackTerminalBytes,
  attachTerminal,
  detachTerminal,
  focusTerminal,
  listenTermClosed,
  resizeTerminal,
  writeTerminalInput,
} from "../services/tauriBridge";
import { getThemePreset } from "../utils/themes";
import { hasBlockingModalOpen } from "../utils/modalGuard";
import {
  attachWebglWithRecovery,
  concatBytes,
  copyTextToClipboard,
  decodeOsc52Payload,
  isRealPromptSubmission,
  isReservedGlobalShortcut,
  isSameWorktreeSwitch,
} from "../utils/xtermHelpers";
import {
  createXtermRevealGate,
  type XtermRevealGate,
} from "../utils/xtermRevealGate";

export interface UseXtermSessionOptions {
  /** Keep other active terminal channels open when attaching (required for split top/bottom terminals). */
  keepExisting?: boolean;
  /** Focus nonce to observe; defaults to primary `terminalFocusNonce`. */
  slot?: "primary" | "split";
  /** Scrollback line budget; defaults to 100,000 for primary AI CLI and 15,000 for split shell. */
  scrollback?: number;
  /** Auto-focus xterm right after attaching a new stream (default true). */
  autoFocusOnAttach?: boolean;
  /** Invoked when the attached terminal is already finished or not found on attach. */
  onTerminalUnavailable?: () => void;
  /** Invoked whenever this xterm receives user focus. */
  onFocused?: () => void;
}

/**
 * Reuses a single XTerm + WebGL instance while the drawer stays open and performs
 * atomic DEC-2026 synchronized screen swaps so switching tabs (Ctrl+Tab) or cards
 * never flashes blank screens or replays slow scrollback animations.
 */
export function useXtermSession(
  containerRef: React.RefObject<HTMLDivElement | null>,
  attachedAddress: string | null,
  options?: UseXtermSessionOptions
) {
  const slot = options?.slot ?? "primary";
  const scrollbackLines = options?.scrollback ?? (slot === "split" ? 15_000 : 100_000);
  const keepExisting = options?.keepExisting ?? true;
  const autoFocusOnAttach = options?.autoFocusOnAttach ?? true;

  const themeId = useAppStore((s) => s.settings.theme);
  const focusNonce = useUiStore((s) =>
    slot === "split" ? s.splitFocusNonce : s.terminalFocusNonce
  );
  const detachToEmptyDrawer = useUiStore((s) => s.detachToEmptyDrawer);
  const showToast = useUiStore((s) => s.showToast);

  const keepExistingRef = useRef(keepExisting);
  keepExistingRef.current = keepExisting;
  const autoFocusOnAttachRef = useRef(autoFocusOnAttach);
  autoFocusOnAttachRef.current = autoFocusOnAttach;
  const onUnavailableRef = useRef(options?.onTerminalUnavailable);
  onUnavailableRef.current = options?.onTerminalUnavailable;
  const onFocusedRef = useRef(options?.onFocused);
  onFocusedRef.current = options?.onFocused;

  const termRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const webglAddonRef = useRef<WebglAddon | null>(null);
  const activeChannelRef = useRef<number | null>(null);
  const activeAddressRef = useRef<string | null>(null);
  const prevAddressRef = useRef<string | null>(null);
  const attachGenRef = useRef(0);
  const detachedChannelsRef = useRef<Set<number>>(new Set());
  const lastSentSizeRef = useRef<{ ch: number; cols: number; rows: number } | null>(null);
  const lastSentFocusRef = useRef<{ ch: number; focused: boolean } | null>(null);
  const hasEverAttachedRef = useRef(false);
  const justAttachedUntilRef = useRef(0);
  const revealGateRef = useRef<XtermRevealGate | null>(null);
  const inFlightWritesRef = useRef(0);
  const writeQueueRef = useRef<Uint8Array[]>([]);
  const rafIdRef = useRef<number | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingAckRef = useRef<{ gen: number; bytes: number }>({ gen: 0, bytes: 0 });
  const ackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoRetryCountRef = useRef(0);
  const autoRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [statusText, setStatusText] = useState<string>("Ready");
  const [reconnectNonce, setReconnectNonce] = useState(0);

  const flushPendingAck = useCallback(() => {
    if (ackTimerRef.current !== null) {
      clearTimeout(ackTimerRef.current);
      ackTimerRef.current = null;
    }
    const ch = activeChannelRef.current;
    const pending = pendingAckRef.current;
    if (ch === null || pending.gen !== attachGenRef.current || pending.bytes <= 0) {
      return;
    }
    const bytes = pending.bytes;
    pending.bytes = 0;
    void ackTerminalBytes(ch, bytes).catch(() => {});
  }, []);

  const reportConsumedBytes = useCallback(
    (gen: number, byteLen: number) => {
      if (gen !== attachGenRef.current || byteLen <= 0) return;
      const pending = pendingAckRef.current;
      if (pending.gen !== gen) {
        pending.gen = gen;
        pending.bytes = byteLen;
      } else {
        pending.bytes += byteLen;
      }
      if (activeChannelRef.current === null) {
        // Channel id is not yet returned from attach_terminal; flushed immediately once resolved.
        return;
      }
      if (pending.bytes >= 16384) {
        flushPendingAck();
      } else if (ackTimerRef.current === null) {
        ackTimerRef.current = setTimeout(flushPendingAck, 24);
      }
    },
    [flushPendingAck]
  );

  const flushWriteQueue = useCallback(() => {
    rafIdRef.current = null;
    flushTimerRef.current = null;
    const term = termRef.current;
    if (!term || writeQueueRef.current.length === 0) return;
    const batch = writeQueueRef.current.splice(0);
    const merged = concatBytes(batch);
    const consumedLen = merged.byteLength;
    const writeGen = attachGenRef.current;
    const forceBottom = Date.now() < justAttachedUntilRef.current;

    inFlightWritesRef.current += 1;
    term.write(merged, () => {
      inFlightWritesRef.current = Math.max(0, inFlightWritesRef.current - 1);
      if (forceBottom && writeGen === attachGenRef.current) {
        term.scrollToBottom();
      }
      reportConsumedBytes(writeGen, consumedLen);
      const hasPending =
        writeQueueRef.current.length > 0 || inFlightWritesRef.current > 0;
      revealGateRef.current?.onWriteParsed(writeGen, hasPending);
    });
  }, [reportConsumedBytes]);

  const enqueueBytes = useCallback(
    (bytes: Uint8Array) => {
      revealGateRef.current?.onBytesQueued(attachGenRef.current);
      writeQueueRef.current.push(bytes);
      if (rafIdRef.current === null && flushTimerRef.current === null) {
        // When hidden, rAF is paused by the browser; use a 16ms timer so xterm parsing & credit flow never stall.
        if (document.hidden) {
          flushTimerRef.current = setTimeout(flushWriteQueue, 16);
        } else {
          rafIdRef.current = requestAnimationFrame(flushWriteQueue);
        }
      }
    },
    [flushWriteQueue]
  );

  const sendFocusIfChanged = useCallback((channel: number, focused: boolean) => {
    const prev = lastSentFocusRef.current;
    if (prev && prev.ch === channel && prev.focused === focused) {
      return;
    }
    lastSentFocusRef.current = { ch: channel, focused };
    void focusTerminal(channel, focused);
  }, []);

  const fitNow = useCallback(() => {
    const term = termRef.current;
    const fitAddon = fitAddonRef.current;
    const hostEl = containerRef.current;
    if (!term || !fitAddon || !hostEl) return;
    if (hostEl.clientWidth < 40 || hostEl.clientHeight < 40) return;
    try {
      const buf = term.buffer.active;
      const wasAtBottom = buf.viewportY >= buf.baseY - 1;
      const withinAttachWindow = Date.now() < justAttachedUntilRef.current;
      fitAddon.fit();
      if (wasAtBottom || withinAttachWindow) {
        term.scrollToBottom();
      }
      const ch = activeChannelRef.current;
      if (ch !== null && term.cols > 0 && term.rows > 0) {
        const prev = lastSentSizeRef.current;
        if (!prev || prev.ch !== ch || prev.cols !== term.cols || prev.rows !== term.rows) {
          lastSentSizeRef.current = { ch, cols: term.cols, rows: term.rows };
          void resizeTerminal(ch, term.cols, term.rows);
        }
      }
    } catch {
      // Ignore transient fit while hidden
    }
  }, [containerRef]);

  const focusNow = useCallback(() => {
    const term = termRef.current;
    if (!term || !activeAddressRef.current) return;
    // Never steal focus when any modal or context menu is open
    const ui = useUiStore.getState();
    if (hasBlockingModalOpen(ui)) {
      return;
    }
    const activeEl = document.activeElement as HTMLElement | null;
    // Never steal focus if user deliberately opened a modal/search input
    if (
      activeEl &&
      (activeEl.tagName === "INPUT" ||
        activeEl.tagName === "SELECT" ||
        (activeEl.tagName === "TEXTAREA" &&
          !activeEl.classList.contains("xterm-helper-textarea")))
    ) {
      return;
    }
    term.focus();
    term.textarea?.focus({ preventScroll: true });
    if (activeChannelRef.current !== null) {
      sendFocusIfChanged(activeChannelRef.current, true);
    }
  }, [sendFocusIfChanged]);

  // 1. Mount a single XTerm + WebGL instance for the lifetime of the open drawer
  useEffect(() => {
    const hostEl = containerRef.current;
    if (!hostEl) return;

    const initialXtermTheme = getThemePreset(
      useAppStore.getState().settings.theme
    ).xterm;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 13,
      lineHeight: 1.25,
      fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
      scrollback: scrollbackLines,
      rightClickSelectsWord: false,
      theme: initialXtermTheme,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(hostEl);

    attachWebglWithRecovery(
      term,
      webglAddonRef,
      () => termRef.current === term,
      fitNow
    );

    // Track latest non-empty selection so Claude CLI redraws or right-click mouse tracking
    // never wipe the dragged text before `contextmenu` fires.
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
      const text =
        liveText || fallbackText || recentCached || domText || recentOsc52;
      if (!text) return false;
      return copyTextWithFeedback(text);
    };

    const selSub = term.onSelectionChange(() => {
      if (term.hasSelection()) {
        rememberSelection(term.getSelection());
      }
    });

    // Support OSC 52 clipboard writes emitted by Claude CLI / TUI apps in mouse-tracking mode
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

      // Let native browser/WebView2 `paste` event handle Ctrl+V instead of xterm sending raw 0x16 (^V),
      // so Claude CLI (which binds ^V to image-only paste) receives text via xterm's paste handler.
      if (hasCtrl && !ev.altKey && !ev.shiftKey && (k === "v" || ev.code === "KeyV")) {
        return false;
      }

      if (ev.type === "keydown") {
        // Smart Ctrl+C: copy when text is selected; otherwise forward SIGINT (^C) to PTY
        if (hasCtrl && !ev.altKey && !ev.shiftKey && (k === "c" || ev.code === "KeyC")) {
          if (term.hasSelection()) {
            ev.preventDefault();
            copyCurrentSelection();
            return false;
          }
        }
        // Ctrl+Shift+C: explicit copy
        if (hasCtrl && ev.shiftKey && !ev.altKey && (k === "c" || ev.code === "KeyC")) {
          if (term.hasSelection()) {
            ev.preventDefault();
            copyCurrentSelection();
            return false;
          }
        }
        // Ctrl+Shift+V: explicit text paste via term.paste() (preserves CRLF normalization & bracketed paste)
        if (hasCtrl && ev.shiftKey && !ev.altKey && (k === "v" || ev.code === "KeyV")) {
          ev.preventDefault();
          void navigator.clipboard
            ?.readText()
            .then((clip) => {
              if (clip && activeChannelRef.current !== null) {
                term.paste(clip);
              }
            })
            .catch(() => {});
          return false;
        }
      }
      return true;
    });

    // Preserve Claude CLI's image-paste shortcut (^V / 0x16) when clipboard holds an image and no plain text
    const onPasteCapture = (ev: ClipboardEvent) => {
      if (activeChannelRef.current === null) return;
      const plainText = ev.clipboardData?.getData("text/plain") ?? "";
      if (plainText.length > 0) {
        // Allow xterm's native textarea paste handler to process text cleanly
        return;
      }
      const items = ev.clipboardData?.items;
      const hasImage =
        items !== undefined &&
        Array.from(items).some((item) => item.type.startsWith("image/"));
      if (hasImage) {
        ev.preventDefault();
        ev.stopPropagation();
        void writeTerminalInput(activeChannelRef.current, "\x16");
      }
    };
    hostEl.addEventListener("paste", onPasteCapture, true);

    // Protect dragged selection on right-click before xterm's mouse tracking / focus handlers run
    const onMouseDownCapture = (ev: MouseEvent) => {
      if (ev.button === 0) {
        // Fresh left-click starts a new gesture: clear stale cached selection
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
          lastOsc52Text && Date.now() - lastOsc52At <= 10_000
            ? lastOsc52Text
            : "";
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
      if (activeChannelRef.current !== null) {
        void writeTerminalInput(activeChannelRef.current, data);
      }
      // Track genuine prompt submission (printable text + Enter) for Zen Dispatch guard & Auto Mission detection
      const addr = activeAddressRef.current;
      if (!addr || !data) return;
      if (typedLineAddr !== addr) {
        typedLineAddr = addr;
        typedLineBuf = "";
      }
      // Unwrap bracketed paste payloads (\x1b[200~...\x1b[201~) so pasted PR URLs/prompts are captured,
      // while ignoring other ANSI escape sequences (arrows, mouse tracking reports, focus in/out).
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

    const onFocusIn = () => {
      onFocusedRef.current?.();
      if (activeChannelRef.current !== null) {
        sendFocusIfChanged(activeChannelRef.current, true);
      }
    };
    const onFocusOut = () => {
      if (activeChannelRef.current !== null) {
        sendFocusIfChanged(activeChannelRef.current, false);
      }
    };
    hostEl.addEventListener("focusin", onFocusIn);
    hostEl.addEventListener("focusout", onFocusOut);

    // Register Tauri closed-stream listener once per mounted XTerm lifecycle;
    // PTY output bytes stream directly over a per-attach binary Tauri Channel (zero Base64/JSON).
    let disposed = false;
    let unlistenClosed: (() => void) | null = null;

    // Prevent rAF pause deadlock when minimizing/hiding, and force a clean repaint on resume
    const onVisibilityChange = () => {
      if (disposed) return;
      if (document.hidden) {
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
          if (flushTimerRef.current === null && writeQueueRef.current.length > 0) {
            flushTimerRef.current = setTimeout(flushWriteQueue, 16);
          }
        }
      } else {
        if (writeQueueRef.current.length > 0) {
          flushWriteQueue();
        }
        requestAnimationFrame(() => {
          if (disposed || termRef.current !== term) return;
          try {
            term.refresh(0, Math.max(0, term.rows - 1));
          } catch {
            // ignore
          }
          fitNow();
        });
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    void listenTermClosed((ev) => {
      if (disposed) return;
      const targetAddr = activeAddressRef.current;
      if (!targetAddr || ev.address !== targetAddr) return;
      if (detachedChannelsRef.current.has(ev.channel)) return;
      if (
        activeChannelRef.current === null ||
        ev.channel === activeChannelRef.current
      ) {
        const liveTerm = useAppStore.getState().terminals[targetAddr];
        if (liveTerm && liveTerm.state === "live" && autoRetryCountRef.current < 2) {
          const attempt = ++autoRetryCountRef.current;
          const backoffMs = attempt === 1 ? 350 : 900;
          setStatusText("Reconnecting...");
          if (autoRetryTimerRef.current !== null) {
            clearTimeout(autoRetryTimerRef.current);
          }
          autoRetryTimerRef.current = setTimeout(() => {
            autoRetryTimerRef.current = null;
            if (!disposed && activeAddressRef.current === targetAddr) {
              setReconnectNonce((n) => n + 1);
            }
          }, backoffMs);
        } else {
          setStatusText("Closed");
        }
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlistenClosed = fn;
    });

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const resizeObserver = new ResizeObserver(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!activeAddressRef.current) return;
        fitNow();
      }, 60);
    });
    resizeObserver.observe(hostEl);

    termRef.current = term;
    fitAddonRef.current = fitAddon;
    fitAddon.fit();

    const revealGate = createXtermRevealGate({
      onHide: () => {
        if (containerRef.current) {
          containerRef.current.style.opacity = "0";
        }
      },
      onBeforeReveal: () => {
        fitNow();
        term.scrollToBottom();
      },
      onShow: () => {
        if (containerRef.current) {
          containerRef.current.style.opacity = "1";
        }
      },
    });
    revealGateRef.current = revealGate;

    return () => {
      disposed = true;
      revealGate.dispose();
      revealGateRef.current = null;
      inFlightWritesRef.current = 0;
      hostEl.style.opacity = "1";
      if (unlistenClosed) unlistenClosed();
      attachGenRef.current += 1;
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      if (ackTimerRef.current !== null) {
        clearTimeout(ackTimerRef.current);
        ackTimerRef.current = null;
      }
      if (autoRetryTimerRef.current !== null) {
        clearTimeout(autoRetryTimerRef.current);
        autoRetryTimerRef.current = null;
      }
      pendingAckRef.current = { gen: 0, bytes: 0 };
      writeQueueRef.current = [];
      detachedChannelsRef.current.clear();
      lastSentSizeRef.current = null;
      lastSentFocusRef.current = null;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      hostEl.removeEventListener("paste", onPasteCapture, true);
      hostEl.removeEventListener("mousedown", onMouseDownCapture, true);
      hostEl.removeEventListener("mouseup", onMouseUpCapture, true);
      hostEl.removeEventListener("contextmenu", onContextMenu, true);
      hostEl.removeEventListener("focusin", onFocusIn);
      hostEl.removeEventListener("focusout", onFocusOut);
      selSub.dispose();
      osc52Sub.dispose();
      dataSub.dispose();
      if (activeChannelRef.current !== null) {
        const ch = activeChannelRef.current;
        activeChannelRef.current = null;
        void detachTerminal(ch);
      }
      if (webglAddonRef.current) {
        try {
          webglAddonRef.current.dispose();
        } catch {
          // ignore
        }
        webglAddonRef.current = null;
      }
      termRef.current = null;
      fitAddonRef.current = null;
      term.dispose();
    };
  }, [containerRef, fitNow, flushWriteQueue, scrollbackLines, sendFocusIfChanged, showToast]);

  // 2. Live theme sync without recreating XTerm
  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = getThemePreset(themeId).xterm;
    }
  }, [themeId]);

  // 2b. Explicit focus requests (e.g. Ctrl+Arrow card switch, Ctrl+N jump, Alt+Up/Down split jump, or Zen card rise)
  useEffect(() => {
    if (focusNonce === 0 || !attachedAddress) return;
    const raf = requestAnimationFrame(() => focusNow());
    const t1 = setTimeout(() => focusNow(), 70);
    const t2 = setTimeout(() => focusNow(), 180);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [focusNonce, attachedAddress, focusNow]);

  // 3. Switch attached stream smoothly without blank-screen flashing
  useEffect(() => {
    const gen = ++attachGenRef.current;
    const prevAddr = prevAddressRef.current;
    prevAddressRef.current = attachedAddress;
    activeAddressRef.current = attachedAddress;

    writeQueueRef.current = [];
    inFlightWritesRef.current = 0;
    pendingAckRef.current = { gen, bytes: 0 };
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    if (ackTimerRef.current !== null) {
      clearTimeout(ackTimerRef.current);
      ackTimerRef.current = null;
    }

    if (activeChannelRef.current !== null) {
      const prevCh = activeChannelRef.current;
      activeChannelRef.current = null;
      lastSentSizeRef.current = null;
      lastSentFocusRef.current = null;
      if (detachedChannelsRef.current.size > 32) {
        detachedChannelsRef.current.clear();
      }
      detachedChannelsRef.current.add(prevCh);
      void detachTerminal(prevCh);
    }

    if (!attachedAddress) {
      termRef.current?.reset();
      revealGateRef.current?.showImmediately();
      setStatusText("Standby");
      return;
    }

    // Immediately hide surface and wipe previous buffer so stale Zen/card lines
    // never linger or visually animate out while the next stream attaches.
    revealGateRef.current?.beginSwitch(gen);
    termRef.current?.reset();
    justAttachedUntilRef.current = Date.now() + 700;

    let cancelled = false;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    let rafAttachId: number | null = null;
    let receivedAnyBytes = false;

    setStatusText("Switching...");

    // Same-worktree tab switches (Ctrl+Tab) & first open attach immediately (0ms);
    // cross-card rapid arrow flips debounce 100ms to prevent Gemini CLI stalls.
    const sameWt = isSameWorktreeSwitch(prevAddr, attachedAddress);
    const delayMs = !hasEverAttachedRef.current || sameWt ? 0 : 100;
    hasEverAttachedRef.current = true;

    const timer = setTimeout(() => {
      const connectStream = async () => {
        if (cancelled || gen !== attachGenRef.current) return;
        const currentTerm = termRef.current;
        if (!currentTerm) return;

        try {
          if (cancelled || gen !== attachGenRef.current) return;

          // Ensure exact viewport cols/rows right before attaching so PTY never overflows bottom lines
          try {
            const host = containerRef.current;
            if (host && host.clientWidth >= 40 && host.clientHeight >= 40) {
              fitAddonRef.current?.fit();
            }
          } catch {
            // ignore transient layout
          }

          const attachCols = Math.max(20, currentTerm.cols || 100);
          const attachRows = Math.max(5, currentTerm.rows || 30);
          const res = await attachTerminal(
            attachedAddress,
            attachCols,
            attachRows,
            keepExistingRef.current,
            (bytes) => {
              if (cancelled || gen !== attachGenRef.current) return;
              if (bytes.byteLength === 0) return;
              receivedAnyBytes = true;
              autoRetryCountRef.current = 0;
              enqueueBytes(bytes);
            }
          );

          if (cancelled || gen !== attachGenRef.current) {
            detachedChannelsRef.current.add(res.channel);
            void detachTerminal(res.channel);
            return;
          }

          detachedChannelsRef.current.delete(res.channel);
          activeChannelRef.current = res.channel;
          // Flush any credits accumulated from initial frames that arrived before invoke resolved
          flushPendingAck();
          lastSentSizeRef.current = {
            ch: res.channel,
            cols: attachCols,
            rows: attachRows,
          };
          lastSentFocusRef.current = null;
          justAttachedUntilRef.current = Date.now() + 700;
          setStatusText(`ch ${res.channel}`);

          // Re-sync PTY size after headers/tabs settle and immediately hand keyboard focus to the prompt
          rafAttachId = requestAnimationFrame(() => {
            rafAttachId = null;
            if (cancelled || gen !== attachGenRef.current) return;
            fitNow();
            termRef.current?.scrollToBottom();
            if (autoFocusOnAttachRef.current) focusNow();
          });
          timers.push(
            setTimeout(() => {
              if (!cancelled && gen === attachGenRef.current) {
                fitNow();
                termRef.current?.scrollToBottom();
                if (autoFocusOnAttachRef.current) focusNow();
              }
            }, 140)
          );
          timers.push(
            setTimeout(() => {
              if (!cancelled && gen === attachGenRef.current) {
                termRef.current?.scrollToBottom();
              }
            }, 320)
          );

          revealGateRef.current?.onAttachResolved(gen, receivedAnyBytes);
        } catch (err) {
          if (!cancelled && gen === attachGenRef.current) {
            revealGateRef.current?.showImmediately();
            const msg = String(err);
            if (msg.includes("has finished") || msg.includes("not_found")) {
              if (onUnavailableRef.current) {
                onUnavailableRef.current();
              } else {
                detachToEmptyDrawer();
              }
              showToast("종료된 세션입니다. 새 세션을 시작하세요.", "info");
            } else {
              setStatusText("Error");
              showToast(`Attach failed: ${msg}`, "error");
            }
          }
        }
      };

      void connectStream();
    }, delayMs);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (rafAttachId !== null) cancelAnimationFrame(rafAttachId);
      for (const t of timers) clearTimeout(t);
    };
  }, [
    attachedAddress,
    containerRef,
    detachToEmptyDrawer,
    enqueueBytes,
    fitNow,
    flushPendingAck,
    focusNow,
    reconnectNonce,
    showToast,
  ]);

  const forceRefresh = useCallback(() => {
    const term = termRef.current;
    const addr = activeAddressRef.current;
    if (!term || !addr) return;
    attachWebglWithRecovery(
      term,
      webglAddonRef,
      () => termRef.current === term,
      fitNow
    );
    term.reset();
    autoRetryCountRef.current = 0;
    setReconnectNonce((n) => n + 1);
    showToast("터미널 화면을 복구하는 중...", "info", 1500);
  }, [fitNow, showToast]);

  const getActiveChannel = useCallback(() => activeChannelRef.current, []);

  return { statusText, fitNow, focusNow, forceRefresh, getActiveChannel };
}
