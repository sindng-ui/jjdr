export interface XtermRevealGateOptions {
  /** Idle settle delay after the last parsed chunk before revealing (ms). */
  settleMs?: number;
  /** Maximum time to wait after first bytes arrive before revealing even during active output (ms). */
  maxWaitMs?: number;
  /** Fallback reveal delay when attach resolves with zero initial bytes (ms). */
  emptyMs?: number;
  /** Absolute maximum delay from beginSwitch before forcing reveal so opacity:0 can never stick (ms). */
  hardTimeoutMs?: number;
  /** Schedule frame callback for final paint synchronization. */
  scheduleRaf?: (cb: () => void) => number;
  cancelRaf?: (id: number) => void;
  onHide: () => void;
  onBeforeReveal: () => void;
  onShow: () => void;
}

export interface XtermRevealGate {
  beginSwitch: (gen: number) => void;
  showImmediately: () => void;
  onBytesQueued: (gen: number) => void;
  onWriteParsed: (gen: number, hasPendingWrites: boolean) => void;
  onAttachResolved: (gen: number, hadBytes: boolean) => void;
  dispose: () => void;
}

const DEFAULT_SETTLE_MS = 60;
const DEFAULT_MAX_WAIT_MS = 260;
const DEFAULT_EMPTY_MS = 140;
const DEFAULT_HARD_TIMEOUT_MS = 1200;

/**
 * Hides the XTerm surface during stream/view switches until initial replay chunks
 * and terminal reset/clear sequences finish parsing, avoiding visible wipe animations.
 */
export function createXtermRevealGate(
  options: XtermRevealGateOptions
): XtermRevealGate {
  const settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const emptyMs = options.emptyMs ?? DEFAULT_EMPTY_MS;
  const hardTimeoutMs = options.hardTimeoutMs ?? DEFAULT_HARD_TIMEOUT_MS;
  const scheduleRaf =
    options.scheduleRaf ?? ((cb) => requestAnimationFrame(cb));
  const cancelRaf = options.cancelRaf ?? ((id) => cancelAnimationFrame(id));

  let activeGen = 0;
  let revealed = true;
  let sawFirstByte = false;
  let capReached = false;
  let hasPendingWrites = false;

  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let capTimer: ReturnType<typeof setTimeout> | null = null;
  let emptyTimer: ReturnType<typeof setTimeout> | null = null;
  let hardTimer: ReturnType<typeof setTimeout> | null = null;
  let revealFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let rafId: number | null = null;

  const clearSettle = () => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  const clearTimers = () => {
    clearSettle();
    if (capTimer !== null) {
      clearTimeout(capTimer);
      capTimer = null;
    }
    if (emptyTimer !== null) {
      clearTimeout(emptyTimer);
      emptyTimer = null;
    }
    if (hardTimer !== null) {
      clearTimeout(hardTimer);
      hardTimer = null;
    }
    if (revealFallbackTimer !== null) {
      clearTimeout(revealFallbackTimer);
      revealFallbackTimer = null;
    }
    if (rafId !== null) {
      cancelRaf(rafId);
      rafId = null;
    }
  };

  const reveal = (gen: number) => {
    if (gen !== activeGen || revealed) return;
    revealed = true;
    clearTimers();
    options.onBeforeReveal();
    let shown = false;
    const showOnce = () => {
      if (shown) return;
      shown = true;
      if (revealFallbackTimer !== null) {
        clearTimeout(revealFallbackTimer);
        revealFallbackTimer = null;
      }
      if (rafId !== null) {
        cancelRaf(rafId);
        rafId = null;
      }
      if (gen === activeGen && revealed) {
        options.onShow();
      }
    };
    rafId = scheduleRaf(() => {
      rafId = null;
      showOnce();
    });
    // Safety watchdog so WebView2 background/hidden rAF throttling can never leave opacity:0 stuck
    revealFallbackTimer = setTimeout(() => {
      revealFallbackTimer = null;
      showOnce();
    }, 120);
  };

  return {
    beginSwitch(gen: number) {
      activeGen = gen;
      revealed = false;
      sawFirstByte = false;
      capReached = false;
      hasPendingWrites = false;
      clearTimers();
      options.onHide();
      hardTimer = setTimeout(() => {
        hardTimer = null;
        reveal(gen);
      }, hardTimeoutMs);
    },

    showImmediately() {
      activeGen += 1;
      revealed = true;
      sawFirstByte = false;
      capReached = false;
      hasPendingWrites = false;
      clearTimers();
      options.onShow();
    },

    onBytesQueued(gen: number) {
      if (gen !== activeGen || revealed) return;
      sawFirstByte = true;
      hasPendingWrites = true;
      clearSettle();
      if (emptyTimer !== null) {
        clearTimeout(emptyTimer);
        emptyTimer = null;
      }
      if (capTimer === null) {
        capTimer = setTimeout(() => {
          capTimer = null;
          if (gen !== activeGen || revealed) return;
          capReached = true;
          reveal(gen);
        }, maxWaitMs);
      }
    },

    onWriteParsed(gen: number, pending: boolean) {
      if (gen !== activeGen || revealed) return;
      hasPendingWrites = pending;
      if (pending) return;
      if (capReached) {
        reveal(gen);
        return;
      }
      clearSettle();
      settleTimer = setTimeout(() => {
        settleTimer = null;
        if (gen === activeGen && !revealed && !hasPendingWrites) {
          reveal(gen);
        }
      }, settleMs);
    },

    onAttachResolved(gen: number, hadBytes: boolean) {
      if (gen !== activeGen || revealed) return;
      if (hadBytes || sawFirstByte) return;
      if (emptyTimer !== null) clearTimeout(emptyTimer);
      emptyTimer = setTimeout(() => {
        emptyTimer = null;
        if (gen === activeGen && !revealed && !sawFirstByte) {
          reveal(gen);
        }
      }, emptyMs);
    },

    dispose() {
      activeGen += 1;
      revealed = true;
      clearTimers();
    },
  };
}
