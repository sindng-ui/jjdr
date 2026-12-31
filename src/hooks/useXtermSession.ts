import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { WebglAddon } from "@xterm/addon-webgl";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import {
  detachTerminal,
  focusTerminal,
  listenTermClosed,
  resizeTerminal,
} from "../services/tauriBridge";
import {
  attachTerminalV2,
  nudgeTerminalRedraw,
} from "../services/tauriAttachBridge";
import { getThemePreset } from "../utils/themes";
import { hasBlockingModalOpen } from "../utils/modalGuard";
import {
  attachWebglWithRecovery,
  isSameWorktreeSwitch,
} from "../utils/xtermHelpers";
import { attachXtermInteractionHandlers } from "../utils/xtermInteraction";
import {
  computeSplitScrollbackLines,
  normalizeAttachHistoryLines,
  normalizeScrollbackLines,
} from "../utils/performanceSettings";
import {
  createXtermRevealGate,
  type XtermRevealGate,
} from "../utils/xtermRevealGate";
import { fitXtermSafely } from "../utils/xtermFit";
import {
  computeSwitchDebounceMs,
  resolveStage1HistoryLines,
  scheduleTerminalConnect,
  shouldAutoUpgradeFullHistory,
  STAGE1_FAST_HISTORY_LINES,
} from "../utils/xtermStageSwitch";
import {
  BLANK_CHECK_NUDGE_DELAY_MS,
  BLANK_CHECK_VERIFY_DELAY_MS,
  isXtermViewportBlank,
  recordWebglFailure,
  recoverXtermSurface,
  shouldAttemptBlankSelfHeal,
  shouldTriggerBlankStreamReset,
  WEBGL_MAX_CONSECUTIVE_FAILURES,
} from "../utils/xtermRecovery";
import { useXtermWriteQueue } from "./useXtermWriteQueue";

export interface UseXtermSessionOptions {
  /** Keep other active terminal channels open when attaching (required for split top/bottom terminals). */
  keepExisting?: boolean;
  /** Focus nonce to observe; defaults to primary `terminalFocusNonce`. */
  slot?: "primary" | "split";
  /** Scrollback line budget; defaults to configured `terminal_scrollback_lines` (20,000 primary / <=10,000 split). */
  scrollback?: number;
  /** Auto-focus xterm right after attaching a new stream (default true). */
  autoFocusOnAttach?: boolean;
  /** True while the drawer stays mounted CSS-hidden during its 30s grace period. */
  hiddenGrace?: boolean;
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
  const hiddenGrace = options?.hiddenGrace ?? false;
  const bgPaused =
    (bgPowerSave && mainInBackground) || companionMode || hiddenGrace;
  const bgPausedRef = useRef(bgPaused);
  bgPausedRef.current = bgPaused;
  const focusNonce = useUiStore((s) =>
    slot === "split" ? s.splitFocusNonce : s.terminalFocusNonce
  );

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
  const lastSwitchAtRef = useRef(0);
  const justAttachedUntilRef = useRef(0);
  const revealGateRef = useRef<XtermRevealGate | null>(null);
  const autoRetryCountRef = useRef(0);
  const autoRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const imeFitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingResetStreamRef = useRef(false);
  const webglFailureCountRef = useRef(0);
  const isComposingRef = useRef(false);
  const pendingFitAfterImeRef = useRef(false);
  const fullHistoryRequestedForRef = useRef<string | null>(null);
  const isStage1TruncatedRef = useRef(false);
  const deferredAttachWhileHiddenRef = useRef(false);
  const selfHealedAddrRef = useRef<Set<string>>(new Set());

  const [statusText, setStatusText] = useState<string>("Ready");
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [rendererMode, setRendererMode] = useState<"webgl" | "dom">("webgl");
  const [isStage1Truncated, setIsStage1Truncated] = useState(false);

  const {
    enqueueBytes,
    flushWriteQueue,
    flushPendingAck,
    resetQueue,
    hasQueuedBytes,
    pauseRafForHidden,
    consumeHadOutputWhileHidden,
  } = useXtermWriteQueue({
    termRef,
    activeChannelRef,
    attachGenRef,
    bgPausedRef,
    justAttachedUntilRef,
    revealGateRef,
  });

  const handleWebglFallback = useCallback(() => {
    webglFailureCountRef.current = recordWebglFailure(webglFailureCountRef.current).nextFailures;
    setRendererMode("dom");
  }, []);

  const sendFocusIfChanged = useCallback((channel: number, focused: boolean) => {
    const prev = lastSentFocusRef.current;
    if (prev && prev.ch === channel && prev.focused === focused) {
      return;
    }
    lastSentFocusRef.current = { ch: channel, focused };
    void focusTerminal(channel, focused).catch(() => {});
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
          void resizeTerminal(ch, term.cols, term.rows).catch(() => {});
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

    if (webglFailureCountRef.current < WEBGL_MAX_CONSECUTIVE_FAILURES) {
      attachWebglWithRecovery(term, webglAddonRef, () => termRef.current === term, fitNow, handleWebglFallback);
      if (webglAddonRef.current) {
        webglFailureCountRef.current = 0;
        setRendererMode("webgl");
      } else {
        setRendererMode("dom");
      }
    } else {
      setRendererMode("dom");
    }

    const disposeInteraction = attachXtermInteractionHandlers({
      term,
      hostEl,
      getActiveChannel: () => activeChannelRef.current,
      getActiveAddress: () => activeAddressRef.current,
      showToast: (m, k, d) => useUiStore.getState().showToast(m, k, d),
      onCompositionChange: (composing) => {
        isComposingRef.current = composing;
        if (!composing && pendingFitAfterImeRef.current) {
          pendingFitAfterImeRef.current = false;
          if (imeFitTimerRef.current !== null) clearTimeout(imeFitTimerRef.current);
          imeFitTimerRef.current = setTimeout(() => {
            imeFitTimerRef.current = null;
            if (!isComposingRef.current) fitNow();
          }, 40);
        }
      },
    });

    const scrollSub = term.onScroll(() => {
      if (!isStage1TruncatedRef.current || !activeAddressRef.current) return;
      const buf = term.buffer.active;
      if (
        shouldAutoUpgradeFullHistory({
          isStage1Truncated: isStage1TruncatedRef.current,
          bufferType: buf.type,
          baseY: buf.baseY,
          viewportY: buf.viewportY,
        })
      ) {
        isStage1TruncatedRef.current = false;
        setIsStage1Truncated(false);
        fullHistoryRequestedForRef.current = activeAddressRef.current;
        setReconnectNonce((n) => n + 1);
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
        term.options.cursorBlink = false;
        pauseRafForHidden();
      } else {
        const appSettings = useAppStore.getState().settings;
        const shouldBlink = !(
          (appSettings.low_power_animations ?? false) ||
          ((appSettings.bg_power_save_enabled ?? true) &&
            useUiStore.getState().mainInBackground)
        );
        term.options.cursorBlink = shouldBlink;
        const hadHiddenOutput = consumeHadOutputWhileHidden();
        if (hasQueuedBytes()) {
          flushWriteQueue();
        }
        if (hadHiddenOutput || activeAddressRef.current) {
          requestAnimationFrame(() => {
            if (disposed || termRef.current !== term) return;
            recoverXtermSurface({
              term,
              hostEl: containerRef.current,
              webglAddonRef,
              fitNow,
              onFallbackDom: handleWebglFallback,
            });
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
          if (attempt >= 2) {
            pendingResetStreamRef.current = true;
          }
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
      settleMs: 16,
      maxWaitMs: 110,
      emptyMs: 90,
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
      hostEl.style.opacity = "1";
      if (unlistenClosed) unlistenClosed();
      attachGenRef.current += 1;
      resetQueue(0);
      if (autoRetryTimerRef.current !== null) {
        clearTimeout(autoRetryTimerRef.current);
        autoRetryTimerRef.current = null;
      }
      if (imeFitTimerRef.current !== null) {
        clearTimeout(imeFitTimerRef.current);
        imeFitTimerRef.current = null;
      }
      detachedChannelsRef.current.clear();
      lastSentSizeRef.current = null;
      lastSentFocusRef.current = null;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      hostEl.removeEventListener("focusin", onFocusIn);
      hostEl.removeEventListener("focusout", onFocusOut);
      scrollSub.dispose();
      disposeInteraction();
      if (activeChannelRef.current !== null) {
        const ch = activeChannelRef.current;
        activeChannelRef.current = null;
        void detachTerminal(ch).catch(() => {});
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
  }, [
    consumeHadOutputWhileHidden,
    containerRef,
    fitNow,
    flushWriteQueue,
    hasQueuedBytes,
    pauseRafForHidden,
    resetQueue,
    sendFocusIfChanged,
  ]);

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

  const prevHiddenGraceRef = useRef(hiddenGrace);
  useEffect(() => {
    const wasHidden = prevHiddenGraceRef.current;
    prevHiddenGraceRef.current = hiddenGrace;
    const term = termRef.current;
    if (!term) return;
    const shouldBlink = !(document.hidden || bgPaused || lowPowerAnims);
    term.options.cursorBlink = shouldBlink;
    if (!bgPaused && !document.hidden && hasQueuedBytes()) {
      flushWriteQueue();
    }
    if (wasHidden && !hiddenGrace) {
      if (deferredAttachWhileHiddenRef.current && activeAddressRef.current) {
        deferredAttachWhileHiddenRef.current = false;
        if (useAppStore.getState().terminals[activeAddressRef.current]?.state !== "finished") {
          setReconnectNonce((n) => n + 1);
        }
      }
      const raf = requestAnimationFrame(() => {
        if (termRef.current !== term) return;
        recoverXtermSurface({
          term,
          hostEl: containerRef.current,
          webglAddonRef,
          fitNow,
          onFallbackDom: handleWebglFallback,
        });
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [bgPaused, containerRef, hiddenGrace, lowPowerAnims, flushWriteQueue, hasQueuedBytes, fitNow]);

  // 2b. Explicit focus requests (single rAF + 1 fallback timer)
  useEffect(() => {
    if (focusNonce === 0 || !attachedAddress) return;
    const raf = requestAnimationFrame(() => focusNow());
    const t1 = setTimeout(() => focusNow(), 90);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t1);
    };
  }, [focusNonce, attachedAddress, focusNow]);

  // 3. Switch attached stream smoothly with 2-Stage Instant History & single-IPC detach+attach
  useEffect(() => {
    const gen = ++attachGenRef.current;
    const prevAddr = prevAddressRef.current;
    prevAddressRef.current = attachedAddress;
    activeAddressRef.current = attachedAddress;

    resetQueue(gen);

    const prevCh = activeChannelRef.current;
    let prevChHandedOff = false;
    if (prevCh !== null) {
      activeChannelRef.current = null;
      lastSentSizeRef.current = null;
      lastSentFocusRef.current = null;
      if (detachedChannelsRef.current.size > 32) {
        const oldest = detachedChannelsRef.current.values().next().value;
        if (oldest !== undefined) detachedChannelsRef.current.delete(oldest);
      }
      detachedChannelsRef.current.add(prevCh);
    }

    if (!attachedAddress) {
      deferredAttachWhileHiddenRef.current = false;
      if (prevCh !== null) {
        prevChHandedOff = true;
        void detachTerminal(prevCh).catch(() => {});
      }
      isStage1TruncatedRef.current = false;
      setIsStage1Truncated(false);
      fullHistoryRequestedForRef.current = null;
      try { termRef.current?.reset(); } catch { /* ignore */ }
      revealGateRef.current?.showImmediately();
      setStatusText("Standby");
      return;
    }
    if (useAppStore.getState().terminals[attachedAddress]?.state === "finished") {
      if (prevCh !== null) { prevChHandedOff = true; void detachTerminal(prevCh).catch(() => {}); }
      revealGateRef.current?.showImmediately();
      setStatusText("Closed");
      return;
    }
    // Defer attaching into a 0x0 CSS-hidden grace container until visible.
    if (prevHiddenGraceRef.current) {
      if (prevCh !== null) { prevChHandedOff = true; void detachTerminal(prevCh).catch(() => {}); }
      deferredAttachWhileHiddenRef.current = true;
      return;
    }
    deferredAttachWhileHiddenRef.current = false;

    const configuredHistory = normalizeAttachHistoryLines(
      useAppStore.getState().settings.terminal_attach_history_lines
    );
    const fullRequested = fullHistoryRequestedForRef.current === attachedAddress;
    if (!fullRequested) {
      fullHistoryRequestedForRef.current = null;
    }
    const historyLines = resolveStage1HistoryLines(
      configuredHistory,
      fullRequested
    );
    const truncated =
      !fullRequested && configuredHistory > STAGE1_FAST_HISTORY_LINES;
    isStage1TruncatedRef.current = truncated;
    setIsStage1Truncated(truncated);

    revealGateRef.current?.beginSwitch(gen);
    try {
      termRef.current?.reset();
    } catch {
      // ignore
    }
    justAttachedUntilRef.current = Date.now() + 500;

    let cancelled = false;
    let rafAttachId: number | null = null;
    let fallbackFitTimer: ReturnType<typeof setTimeout> | null = null;
    let blankCheckTimer: ReturnType<typeof setTimeout> | null = null;
    let blankResetTimer: ReturnType<typeof setTimeout> | null = null;
    let receivedAnyBytes = false;

    const nowMs = Date.now();
    const sameWt = isSameWorktreeSwitch(prevAddr, attachedAddress);
    const delayMs = computeSwitchDebounceMs(sameWt, lastSwitchAtRef.current, nowMs);
    lastSwitchAtRef.current = nowMs;

    const cancelConnect = scheduleTerminalConnect(delayMs, !prevAddr, () => {
      const connectStream = async () => {
        if (cancelled || gen !== attachGenRef.current) {
          if (prevCh !== null && !prevChHandedOff) {
            prevChHandedOff = true;
            void detachTerminal(prevCh).catch(() => {});
          }
          return;
        }
        const currentTerm = termRef.current;
        if (!currentTerm) {
          if (prevCh !== null && !prevChHandedOff) {
            prevChHandedOff = true;
            void detachTerminal(prevCh).catch(() => {});
          }
          return;
        }

        try {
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
          prevChHandedOff = true;
          const res = await attachTerminalV2({
            address: attachedAddress,
            cols: attachCols,
            rows: attachRows,
            keepExisting: keepExistingRef.current,
            slot,
            prevChannel: prevCh,
            historyLinesOverride: historyLines,
            resetStream,
            onData: (bytes) => {
              if (cancelled || gen !== attachGenRef.current) return;
              if (bytes.byteLength === 0) return;
              receivedAnyBytes = true;
              autoRetryCountRef.current = 0;
              enqueueBytes(bytes);
            },
          });

          if (cancelled || gen !== attachGenRef.current) {
            detachedChannelsRef.current.add(res.channel);
            void detachTerminal(res.channel).catch(() => {});
            return;
          }

          detachedChannelsRef.current.delete(res.channel);
          activeChannelRef.current = res.channel;
          flushPendingAck();
          lastSentSizeRef.current = {
            ch: res.channel,
            cols: attachCols,
            rows: attachRows,
          };
          lastSentFocusRef.current = null;
          justAttachedUntilRef.current = Date.now() + 500;
          setStatusText(`ch ${res.channel}`);

          rafAttachId = requestAnimationFrame(() => {
            rafAttachId = null;
            if (cancelled || gen !== attachGenRef.current) return;
            fitNow();
            termRef.current?.scrollToBottom();
            if (autoFocusOnAttachRef.current) focusNow();
          });
          fallbackFitTimer = setTimeout(() => {
            fallbackFitTimer = null;
            if (!cancelled && gen === attachGenRef.current) {
              termRef.current?.scrollToBottom();
              if (autoFocusOnAttachRef.current) focusNow();
            }
          }, 140);

          revealGateRef.current?.onAttachResolved(gen, receivedAnyBytes);

          // Silent zero-byte blank screen self-heal (at most once per terminal address)
          blankCheckTimer = setTimeout(() => {
            blankCheckTimer = null;
            if (cancelled || gen !== attachGenRef.current) return;
            const liveTerm = termRef.current;
            if (!liveTerm || activeChannelRef.current !== res.channel) return;
            const appState = useAppStore.getState();
            const info = appState.terminals[attachedAddress];
            const prevLines = appState.previews[attachedAddress]?.lines;
            const hasBackendContent = Boolean(
              (prevLines && prevLines.length > 0) ||
                info?.status?.msg ||
                (info?.turn ?? 0) > 0
            );
            const shouldHeal = shouldAttemptBlankSelfHeal({
              isLive: info?.state === "live",
              receivedBytes: receivedAnyBytes,
              isViewportBlank: isXtermViewportBlank(liveTerm),
              hasBackendContent,
              alreadyAttempted: selfHealedAddrRef.current.has(attachedAddress),
            });
            if (!shouldHeal) return;
            if (selfHealedAddrRef.current.size >= 64) {
              selfHealedAddrRef.current.clear();
            }
            selfHealedAddrRef.current.add(attachedAddress);
            void nudgeTerminalRedraw(res.channel).catch(() => {});
            blankResetTimer = setTimeout(() => {
              blankResetTimer = null;
              if (cancelled || gen !== attachGenRef.current) return;
              const curTerm = termRef.current;
              if (
                shouldTriggerBlankStreamReset({
                  receivedBytes: receivedAnyBytes,
                  isVisible: !document.hidden && !bgPausedRef.current,
                  isViewportBlank: Boolean(curTerm && isXtermViewportBlank(curTerm)),
                })
              ) {
                pendingResetStreamRef.current = true;
                setReconnectNonce((n) => n + 1);
              }
            }, BLANK_CHECK_VERIFY_DELAY_MS);
          }, BLANK_CHECK_NUDGE_DELAY_MS);
        } catch (err) {
          if (!cancelled && gen === attachGenRef.current) {
            revealGateRef.current?.showImmediately();
            const msg = String(err);
            const ui = useUiStore.getState();
            if (msg.includes("has finished") || msg.includes("not_found")) {
              if (onUnavailableRef.current) {
                onUnavailableRef.current();
              } else if (ui.viewMode === "radar" && !ui.docTerminalSplitMode) {
                ui.closeTerminalDrawer();
              } else {
                ui.detachToEmptyDrawer();
              }
              ui.showToast("종료된 세션입니다. 새 세션을 시작하세요.", "info");
            } else {
              setStatusText("Error");
              ui.showToast(`Attach failed: ${msg}`, "error");
            }
          }
        }
      };

      void connectStream();
    });

    return () => {
      cancelled = true;
      cancelConnect();
      if (prevCh !== null && !prevChHandedOff) {
        prevChHandedOff = true;
        void detachTerminal(prevCh).catch(() => {});
      }
      if (rafAttachId !== null) cancelAnimationFrame(rafAttachId);
      if (fallbackFitTimer !== null) clearTimeout(fallbackFitTimer);
      if (blankCheckTimer !== null) clearTimeout(blankCheckTimer);
      if (blankResetTimer !== null) clearTimeout(blankResetTimer);
    };
  }, [
    attachedAddress,
    containerRef,
    enqueueBytes,
    fitNow,
    flushPendingAck,
    focusNow,
    reconnectNonce,
    resetQueue,
    slot,
  ]);

  const loadFullHistory = useCallback(() => {
    const addr = activeAddressRef.current;
    if (!addr || !isStage1TruncatedRef.current) return;
    isStage1TruncatedRef.current = false;
    setIsStage1Truncated(false);
    fullHistoryRequestedForRef.current = addr;
    setReconnectNonce((n) => n + 1);
  }, []);

  const forceRefresh = useCallback(() => {
    const term = termRef.current;
    const addr = activeAddressRef.current;
    if (!term || !addr) return;
    if (containerRef.current) {
      containerRef.current.style.opacity = "1";
    }
    revealGateRef.current?.showImmediately();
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
    useUiStore
      .getState()
      .showToast("안전 DOM 렌더러 전환 + 스트림 재연결로 복구 중...", "info", 1800);
  }, [containerRef]);

  const getActiveChannel = useCallback(() => activeChannelRef.current, []);

  return {
    statusText,
    rendererMode,
    isStage1Truncated,
    loadFullHistory,
    fitNow,
    focusNow,
    forceRefresh,
    getActiveChannel,
  };
}
