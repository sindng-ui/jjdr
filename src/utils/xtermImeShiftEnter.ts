/**
 * Coordinates Shift+Enter keystrokes with IME composition (e.g., Korean on Windows WebView2).
 *
 * xterm.js's `CompositionHelper.compositionend()` dispatches the final composed character
 * asynchronously via `setTimeout(..., 0)`. If the user presses Shift+Enter right after typing
 * a Hangul syllable, `keydown(Shift+Enter)` can fire in the same tick before `term.onData`
 * emits the finalized syllable, causing `\x1b[13;2u` (newline) to arrive before the last
 * syllable. This coordinator defers Shift+Enter when composition is active or just ended,
 * letting the finalized syllable transmit first, with a short safety fallback timer if no
 * `onData` arrives.
 */
export interface ImeShiftEnterCoordinator {
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  handleShiftEnter: (channel: number, sendNow: (ch: number) => void) => void;
  consumePendingAfterData: (channel: number) => boolean;
  dispose: () => void;
}

export interface ImeShiftEnterOptions {
  flushWindowMs?: number;
  fallbackDelayMs?: number;
}

export function createImeShiftEnterCoordinator(
  options?: ImeShiftEnterOptions
): ImeShiftEnterCoordinator {
  const flushWindowMs = options?.flushWindowMs ?? 32;
  const fallbackDelayMs = options?.fallbackDelayMs ?? 24;

  let composing = false;
  let awaitingFlush = false;
  let pendingChannel: number | null = null;
  let flushWindowTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingFallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const clearFlushWindow = () => {
    awaitingFlush = false;
    if (flushWindowTimer !== null) {
      clearTimeout(flushWindowTimer);
      flushWindowTimer = null;
    }
  };

  const clearPendingFallback = () => {
    if (pendingFallbackTimer !== null) {
      clearTimeout(pendingFallbackTimer);
      pendingFallbackTimer = null;
    }
  };

  return {
    onCompositionStart() {
      composing = true;
      clearFlushWindow();
    },

    onCompositionEnd() {
      composing = false;
      clearFlushWindow();
      awaitingFlush = true;
      flushWindowTimer = setTimeout(() => {
        flushWindowTimer = null;
        awaitingFlush = false;
      }, flushWindowMs);
    },

    handleShiftEnter(channel: number, sendNow: (ch: number) => void) {
      if (!composing && !awaitingFlush) {
        sendNow(channel);
        return;
      }

      pendingChannel = channel;
      clearPendingFallback();
      pendingFallbackTimer = setTimeout(() => {
        pendingFallbackTimer = null;
        if (pendingChannel === channel) {
          pendingChannel = null;
          clearFlushWindow();
          sendNow(channel);
        }
      }, fallbackDelayMs);
    },

    consumePendingAfterData(channel: number): boolean {
      clearFlushWindow();
      if (pendingChannel === null) {
        return false;
      }
      const target = pendingChannel;
      pendingChannel = null;
      clearPendingFallback();
      return target === channel;
    },

    dispose() {
      composing = false;
      pendingChannel = null;
      clearFlushWindow();
      clearPendingFallback();
    },
  };
}
