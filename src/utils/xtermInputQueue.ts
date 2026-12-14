const MAX_COALESCED_CHARS = 512;

function isControlOrBoundaryChunk(data: string): boolean {
  if (!data) return true;
  if (data.startsWith("\x1b")) return true;
  for (let i = 0; i < data.length; i++) {
    const code = data.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export interface TerminalInputQueueOptions {
  /**
   * Optional inter-chunk pacing delay (ms) before transmitting `nextChunk`.
   * Used to prevent Codex CLI's `PasteBurst` heuristic from swallowing `\r`
   * immediately following a paste or multi-char IME burst.
   */
  getSubmitGapMs?: (
    channel: number,
    prevChunk: string,
    nextChunk: string,
    sinceLastSendMs: number
  ) => number;
}

export interface TerminalInputQueue {
  enqueue: (channel: number, data: string) => void;
  resetChannel: (channel?: number) => void;
  dispose: () => void;
}

interface ChannelQueueState {
  inFlight: boolean;
  pending: string[];
  lastChunk: string;
  lastSentAtMs: number;
  gapTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * Per-channel FIFO serialized input queue with safe coalescing of plain text chunks.
 * Guarantees strict keystroke/IME arrival order across async Tauri IPC calls while
 * reducing IPC round-trips during fast typing. Control keys (Enter, Esc, Ctrl+C,
 * ANSI sequences, bracketed pastes) are never merged across boundaries.
 */
export function createTerminalInputQueue(
  sendFn: (channel: number, data: string) => Promise<void>,
  options?: TerminalInputQueueOptions
): TerminalInputQueue {
  const channels = new Map<number, ChannelQueueState>();
  let disposed = false;

  const clearChannelTimer = (state: ChannelQueueState) => {
    if (state.gapTimer !== null) {
      clearTimeout(state.gapTimer);
      state.gapTimer = null;
    }
  };

  const cleanupIdleChannel = (channel: number, state: ChannelQueueState) => {
    if (!state.inFlight && state.pending.length === 0 && state.gapTimer === null) {
      // Keep lastChunk/lastSentAtMs briefly only if getSubmitGapMs is configured;
      // otherwise delete immediately to keep map minimal.
      if (!options?.getSubmitGapMs) {
        channels.delete(channel);
      } else if (channels.size > 32) {
        for (const [k, s] of channels) {
          if (k !== channel && !s.inFlight && s.pending.length === 0 && s.gapTimer === null) {
            channels.delete(k);
          }
        }
      }
    }
  };

  const drain = (channel: number, waitedGap = false) => {
    if (disposed) return;
    const state = channels.get(channel);
    if (!state || state.inFlight || state.gapTimer !== null) return;
    if (state.pending.length === 0) {
      cleanupIdleChannel(channel, state);
      return;
    }

    const peek = state.pending[0];
    if (!waitedGap && options?.getSubmitGapMs && state.lastSentAtMs > 0) {
      const sinceLast = Math.max(0, Date.now() - state.lastSentAtMs);
      const gapMs = options.getSubmitGapMs(channel, state.lastChunk, peek, sinceLast);
      if (gapMs > 0) {
        state.gapTimer = setTimeout(() => {
          state.gapTimer = null;
          drain(channel, true);
        }, gapMs);
        return;
      }
    }

    const next = state.pending.shift();
    if (next === undefined) {
      cleanupIdleChannel(channel, state);
      return;
    }
    state.inFlight = true;
    state.lastChunk = next;
    state.lastSentAtMs = Date.now();
    void Promise.resolve(sendFn(channel, next))
      .catch(() => {
        // Never stall subsequent keystrokes after a transient IPC error
      })
      .finally(() => {
        state.inFlight = false;
        state.lastSentAtMs = Date.now();
        if (disposed) {
          clearChannelTimer(state);
          channels.delete(channel);
          return;
        }
        if (state.pending.length > 0) {
          drain(channel);
        } else {
          cleanupIdleChannel(channel, state);
        }
      });
  };

  return {
    enqueue(channel: number, data: string) {
      if (disposed || !data) return;
      let state = channels.get(channel);
      if (!state) {
        state = {
          inFlight: false,
          pending: [],
          lastChunk: "",
          lastSentAtMs: 0,
          gapTimer: null,
        };
        channels.set(channel, state);
      }

      if (
        (state.inFlight || state.gapTimer !== null) &&
        state.pending.length > 0 &&
        !isControlOrBoundaryChunk(data)
      ) {
        const lastIdx = state.pending.length - 1;
        const prev = state.pending[lastIdx];
        if (
          !isControlOrBoundaryChunk(prev) &&
          prev.length + data.length <= MAX_COALESCED_CHARS
        ) {
          state.pending[lastIdx] = prev + data;
          return;
        }
      }

      state.pending.push(data);
      if (!state.inFlight && state.gapTimer === null) {
        drain(channel);
      }
    },

    resetChannel(channel?: number) {
      if (channel === undefined) {
        for (const s of channels.values()) clearChannelTimer(s);
        channels.clear();
      } else {
        const s = channels.get(channel);
        if (s) clearChannelTimer(s);
        channels.delete(channel);
      }
    },

    dispose() {
      disposed = true;
      for (const s of channels.values()) clearChannelTimer(s);
      channels.clear();
    },
  };
}
