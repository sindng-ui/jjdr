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
} from "../services/tauriBridge";
import { getThemePreset } from "../utils/themes";
import { hasBlockingModalOpen } from "../utils/modalGuard";
import {
  attachWebglWithRecovery,
  concatBytes,
  isSameWorktreeSwitch,
} from "../utils/xtermHelpers";
import { attachXtermInteractionHandlers } from "../utils/xtermInteraction";
import {
  computeSplitScrollbackLines,
  normalizeScrollbackLines,
} from "../utils/performanceSettings";
import {
  createXtermRevealGate,
  type XtermRevealGate,
} from "../utils/xtermRevealGate";
import { fitXtermSafely } from "../utils/xtermFit";

export interface UseXtermSessionOptions {
  /** Keep other active terminal channels open when attaching (required for split top/bottom terminals). */
  keepExisting?: boolean;
  /** Focus nonce to observe; defaults to primary `terminalFocusNonce`. */
  slot?: "primary" | "split";
  /** Scrollback line budget; defaults to configured `terminal_scrollback_lines` (20,000 primary / <=10,000 split). */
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
  const configuredScrollback = useAppStore((s) =>
    normalizeScrollbackLines(s.settings.terminal_scrollback_lines)
  );
  const scrollbackLines =
    options?.scrollback ??
    (slot === "split"
      ? computeSplitScrollbackLines(configuredScrollback)
      : configuredScrollback);
  const scrollbackRef = useRef(scrollbackLines);
  scrollbackRef.current = scrollbackLines;
  const keepExisting = options?.keepExisting ?? true;
  const autoFocusOnAttach = options?.autoFocusOnAttach ?? true;

  const themeId = useAppStore((s) => s.settings.theme);
  const bgPowerSave = useAppStore((s) => s.settings.bg_power_save_enabled ?? true);
  const lowPowerAnims = useAppStore((s) => s.settings.low_power_animations ?? false);
  const mainInBackground = useUiStore((s) => s.mainInBackground);
  const companionMode = useUiStore((s) => s.companionMode);
  const terminalFontSize = useUiStore((s) => s.terminalFontSize);
  const uiZoomFactor = useUiStore((s) => s.uiZoomFactor);
  const bgPaused = (bgPowerSave && mainInBackground) || companionMode;
  const bgPausedRef = useRef(bgPaused);
  bgPausedRef.current = bgPaused;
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
  const writeQueueHeadRef = useRef(0);
  const hadOutputWhileHiddenRef = useRef(false);
  const rafIdRef = useRef<number | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingAckRef = useRef<{ gen: number; bytes: number }>({ gen: 0, bytes: 0 });
  const ackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoRetryCountRef = useRef(0);
  const autoRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingResetStreamRef = useRef(false);
  const useSafeDomRendererRef = useRef(false);
  const pendingDetachRef = useRef<Promise<void>>(Promise.resolve());
  const isComposingRef = useRef(false);
  const pendingFitAfterImeRef = useRef(false);

  const [statusText, setStatusText] = useState<string>("Ready");
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [rendererMode, setRendererMode] = useState<"webgl" | "dom">("webgl");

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
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const term = termRef.current;
    const queue = writeQueueRef.current;
    if (!term || writeQueueHeadRef.current >= queue.length) return;
    // Backpressure gate: wait for xterm parser to drain in-flight writes before feeding another 128KB chunk
    if (inFlightWritesRef.current >= 2) return;

    // Cap per-frame write payload at 128KB so massive attach-history or burst dumps never freeze UI
    const MAX_FRAME_BYTES = 131_072;
    const batch: Uint8Array[] = [];
    let batchBytes = 0;
    while (writeQueueHeadRef.current < queue.length) {
      const next = queue[writeQueueHeadRef.current];
      if (batch.length > 0 && batchBytes + next.byteLength > MAX_FRAME_BYTES) {
        break;
      }
      writeQueueHeadRef.current += 1;
      batch.push(next);
      batchBytes += next.byteLength;
    }
    if (writeQueueHeadRef.current >= queue.length) {
      queue.length = 0;
      writeQueueHeadRef.current = 0;
    } else if (
      writeQueueHeadRef.current > 64 &&
      writeQueueHeadRef.current * 2 >= queue.length
    ) {
      queue.splice(0, writeQueueHeadRef.current);
      writeQueueHeadRef.current = 0;
    }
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
      const hasRemaining = writeQueueHeadRef.current < writeQueueRef.current.length;
      const hasPending = hasRemaining || inFlightWritesRef.current > 0;
      revealGateRef.current?.onWriteParsed(writeGen, hasPending);
      if (
        hasRemaining &&
        inFlightWritesRef.current < 2 &&
        rafIdRef.current === null &&
        flushTimerRef.current === null
      ) {
        if (document.hidden || bgPausedRef.current) {
          flushTimerRef.current = setTimeout(flushWriteQueue, 300);
        } else {
          rafIdRef.current = requestAnimationFrame(flushWriteQueue);
          flushTimerRef.current = setTimeout(flushWriteQueue, 200);
        }
      }
    });

    if (
      writeQueueHeadRef.current < writeQueueRef.current.length &&
      inFlightWritesRef.current < 2
    ) {
      if (document.hidden || bgPausedRef.current) {
        flushTimerRef.current = setTimeout(flushWriteQueue, 300);
      } else {
        rafIdRef.current = requestAnimationFrame(flushWriteQueue);
        flushTimerRef.current = setTimeout(flushWriteQueue, 200);
      }
    }
  }, [reportConsumedBytes]);

  const enqueueBytes = useCallback(
    (bytes: Uint8Array) => {
      if (document.hidden) {
        hadOutputWhileHiddenRef.current = true;
      }
      revealGateRef.current?.onBytesQueued(attachGenRef.current);
      writeQueueRef.current.push(bytes);
      if (
        inFlightWritesRef.current < 2 &&
        rafIdRef.current === null &&
        flushTimerRef.current === null
      ) {
        // When hidden or in background power-save, coalesce at 300ms (~3.3Hz) to save CPU/GPU
        // while keeping PTY credit flow alive. In foreground, pair rAF with a 200ms watchdog so
        // DWM VSync stalls (monitor power-off without document.hidden) can never deadlock PTY credits.
        if (document.hidden || bgPausedRef.current) {
          flushTimerRef.current = setTimeout(flushWriteQueue, 300);
        } else {
          rafIdRef.current = requestAnimationFrame(flushWriteQueue);
          flushTimerRef.current = setTimeout(flushWriteQueue, 200);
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
    if (isComposingRef.current) {
      pendingFitAfterImeRef.current = true;
      return;
    }
    const term = termRef.current;
    const fitAddon = fitAddonRef.current;
    const hostEl = containerRef.current;
    if (!term || !fitAddon || !hostEl) return;
    if (hostEl.clientWidth < 40 || hostEl.clientHeight < 40) return;
    try {
      const buf = term.buffer.active;
      const wasAtBottom = buf.viewportY >= buf.baseY - 1;
      const withinAttachWindow = Date.now() < justAttachedUntilRef.current;
      fitXtermSafely(term, fitAddon, hostEl);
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
    if (!term || !activeAddressRef.current || isComposingRef.current) return;
    if (term.textarea && document.activeElement === term.textarea) return;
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
      fontSize: useUiStore.getState().terminalFontSize,
      lineHeight: 1.25,
      fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
      scrollback: scrollbackRef.current,
      rightClickSelectsWord: false,
      theme: initialXtermTheme,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    try {
      term.open(hostEl);
    } catch {
      // ignore mount race if container detached
    }

    if (!useSafeDomRendererRef.current) {
      attachWebglWithRecovery(
        term,
        webglAddonRef,
        () => termRef.current === term,
        fitNow,
        () => setRendererMode("dom")
      );
      setRendererMode(webglAddonRef.current ? "webgl" : "dom");
    } else {
      setRendererMode("dom");
    }

    const disposeInteraction = attachXtermInteractionHandlers({
      term,
      hostEl,
      getActiveChannel: () => activeChannelRef.current,
      getActiveAddress: () => activeAddressRef.current,
      showToast,
      onCompositionChange: (composing) => {
        isComposingRef.current = composing;
        if (!composing && pendingFitAfterImeRef.current) {
          pendingFitAfterImeRef.current = false;
          setTimeout(() => {
            if (!isComposingRef.current) fitNow();
          }, 40);
        }
      },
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
        term.options.cursorBlink = false;
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
          if (
            flushTimerRef.current === null &&
            writeQueueHeadRef.current < writeQueueRef.current.length
          ) {
            flushTimerRef.current = setTimeout(flushWriteQueue, 300);
          }
        }
      } else {
        const appSettings = useAppStore.getState().settings;
        const shouldBlink = !(
          (appSettings.low_power_animations ?? false) ||
          ((appSettings.bg_power_save_enabled ?? true) &&
            useUiStore.getState().mainInBackground)
        );
        term.options.cursorBlink = shouldBlink;
        const hadHiddenOutput = hadOutputWhileHiddenRef.current;
        hadOutputWhileHiddenRef.current = false;
        if (writeQueueHeadRef.current < writeQueueRef.current.length) {
          flushWriteQueue();
        }
        if (hadHiddenOutput) {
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
    try {
      fitXtermSafely(term, fitAddon, hostEl);
    } catch {
      // ignore fit race on hidden/unmounted container
    }
    void document.fonts?.ready.then(() => {
      if (!disposed && termRef.current === term) {
        fitNow();
      }
    });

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
      writeQueueHeadRef.current = 0;
      detachedChannelsRef.current.clear();
      lastSentSizeRef.current = null;
      lastSentFocusRef.current = null;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      hostEl.removeEventListener("focusin", onFocusIn);
      hostEl.removeEventListener("focusout", onFocusOut);
      disposeInteraction();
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
      try {
        term.dispose();
      } catch {
        // ignore WebGL/XTerm unmount disposal race on WebView2
      }
    };
  }, [containerRef, fitNow, flushWriteQueue, sendFocusIfChanged, showToast]);

  // 2. Live theme & scrollback sync without recreating XTerm
  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = getThemePreset(themeId).xterm;
    }
  }, [themeId]);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.scrollback = scrollbackLines;
    }
  }, [scrollbackLines]);

  useEffect(() => {
    if (termRef.current && termRef.current.options.fontSize !== terminalFontSize) {
      termRef.current.options.fontSize = terminalFontSize;
      fitNow();
    }
  }, [terminalFontSize, fitNow]);

  const prevUiZoomRef = useRef(uiZoomFactor);
  useEffect(() => {
    if (prevUiZoomRef.current === uiZoomFactor) return;
    prevUiZoomRef.current = uiZoomFactor;
    const term = termRef.current;
    if (!term) return;
    try {
      term.clearTextureAtlas?.();
    } catch {
      // ignore if DOM renderer is active
    }
    const raf = requestAnimationFrame(() => fitNow());
    return () => cancelAnimationFrame(raf);
  }, [uiZoomFactor, fitNow]);

  // Pause 530ms cursorBlink interval & switch write queue to low-power cadence in background/low-power mode
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const shouldBlink = !(document.hidden || bgPaused || lowPowerAnims);
    term.options.cursorBlink = shouldBlink;
    if (
      !bgPaused &&
      !document.hidden &&
      writeQueueHeadRef.current < writeQueueRef.current.length
    ) {
      flushWriteQueue();
    }
  }, [bgPaused, lowPowerAnims, flushWriteQueue]);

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
    writeQueueHeadRef.current = 0;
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
      pendingDetachRef.current = detachTerminal(prevCh).catch(() => {});
    }

    if (!attachedAddress) {
      try {
        termRef.current?.reset();
      } catch {
        // ignore
      }
      revealGateRef.current?.showImmediately();
      setStatusText("Standby");
      return;
    }

    // Immediately hide surface and wipe previous buffer so stale Zen/card lines
    // never linger or visually animate out while the next stream attaches.
    revealGateRef.current?.beginSwitch(gen);
    try {
      termRef.current?.reset();
    } catch {
      // ignore
    }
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
        await pendingDetachRef.current;
        if (cancelled || gen !== attachGenRef.current) return;
        const currentTerm = termRef.current;
        if (!currentTerm) return;

        try {
          if (cancelled || gen !== attachGenRef.current) return;

          // Ensure exact viewport cols/rows right before attaching so PTY never overflows bottom lines
          try {
            const host = containerRef.current;
            if (host && fitAddonRef.current && host.clientWidth >= 40 && host.clientHeight >= 40) {
              fitXtermSafely(currentTerm, fitAddonRef.current, host);
            }
          } catch {
            // ignore transient layout
          }

          const attachCols = Math.max(20, currentTerm.cols || 100);
          const attachRows = Math.max(5, currentTerm.rows || 30);
          const resetStream = pendingResetStreamRef.current;
          pendingResetStreamRef.current = false;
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
            },
            resetStream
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
    if (containerRef.current) {
      containerRef.current.style.opacity = "1";
    }
    revealGateRef.current?.showImmediately();
    useSafeDomRendererRef.current = true;
    if (webglAddonRef.current) {
      try {
        webglAddonRef.current.dispose();
      } catch {
        // ignore already-disposed addon
      }
      webglAddonRef.current = null;
    }
    setRendererMode("dom");
    try {
      term.clearTextureAtlas();
      term.reset();
      term.refresh(0, Math.max(0, term.rows - 1));
    } catch {
      // ignore transient refresh error
    }
    pendingResetStreamRef.current = true;
    autoRetryCountRef.current = 0;
    setReconnectNonce((n) => n + 1);
    showToast("안전 DOM 렌더러 전환 + 스트림 재연결로 복구 중...", "info", 1800);
  }, [containerRef, showToast]);

  const getActiveChannel = useCallback(() => activeChannelRef.current, []);

  return {
    statusText,
    rendererMode,
    fitNow,
    focusNow,
    forceRefresh,
    getActiveChannel,
  };
}
