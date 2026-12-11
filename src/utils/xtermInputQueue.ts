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

export interface TerminalInputQueue {
  enqueue: (channel: number, data: string) => void;
  resetChannel: (channel?: number) => void;
  dispose: () => void;
}

interface ChannelQueueState {
  inFlight: boolean;
  pending: string[];
}

/**
 * Per-channel FIFO serialized input queue with safe coalescing of plain text chunks.
 * Guarantees strict keystroke/IME arrival order across async Tauri IPC calls while
 * reducing IPC round-trips during fast typing. Control keys (Enter, Esc, Ctrl+C,
 * ANSI sequences, bracketed pastes) are never merged across boundaries.
 */
export function createTerminalInputQueue(
  sendFn: (channel: number, data: string) => Promise<void>
): TerminalInputQueue {
  const channels = new Map<number, ChannelQueueState>();
  let disposed = false;

  const drain = (channel: number) => {
    if (disposed) return;
    const state = channels.get(channel);
    if (!state || state.inFlight) return;
    const next = state.pending.shift();
    if (next === undefined) {
      channels.delete(channel);
      return;
    }
    state.inFlight = true;
    void Promise.resolve(sendFn(channel, next))
      .catch(() => {
        // Never stall subsequent keystrokes after a transient IPC error
      })
      .finally(() => {
        state.inFlight = false;
        if (disposed) {
          channels.delete(channel);
          return;
        }
        if (state.pending.length > 0) {
          drain(channel);
        } else {
          channels.delete(channel);
        }
      });
  };

  return {
    enqueue(channel: number, data: string) {
      if (disposed || !data) return;
      let state = channels.get(channel);
      if (!state) {
        state = { inFlight: false, pending: [] };
        channels.set(channel, state);
      }

      if (
        state.inFlight &&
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
      if (!state.inFlight) {
        drain(channel);
      }
    },

    resetChannel(channel?: number) {
      if (channel === undefined) {
        channels.clear();
      } else {
        channels.delete(channel);
      }
    },

    dispose() {
      disposed = true;
      channels.clear();
    },
  };
}
