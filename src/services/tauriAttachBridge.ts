import { Channel, invoke } from "@tauri-apps/api/core";
import type { AttachResult } from "../types/domain";
import { isTauriRuntime } from "./tauriBridge";

export interface AttachTerminalV2Options {
  address: string;
  cols: number;
  rows: number;
  keepExisting: boolean;
  slot: "primary" | "split";
  prevChannel?: number | null;
  historyLinesOverride?: number;
  resetStream?: boolean;
  onData: (bytes: Uint8Array) => void;
}

/**
 * Extended terminal attach bridge supporting slot-isolated cancellation,
 * single-IPC detach+attach (`prevChannel`), and 2-Stage fast history overrides.
 */
export async function attachTerminalV2(
  opts: AttachTerminalV2Options
): Promise<AttachResult> {
  if (!isTauriRuntime()) {
    return {
      channel: 1,
      terminal: {
        address: opts.address,
        labels: {},
        argv: [],
        cwd: "",
        state: "live",
        created_ms: Date.now(),
        screen: "",
        cols: opts.cols,
        rows: opts.rows,
        turn: 0,
        title: "",
        keep: true,
      },
      resize_notifications: false,
    };
  }
  const channel = new Channel<ArrayBuffer | Uint8Array | number[]>();
  channel.onmessage = (chunk) => {
    if (chunk instanceof Uint8Array) {
      opts.onData(chunk);
    } else if (chunk instanceof ArrayBuffer) {
      opts.onData(new Uint8Array(chunk));
    } else if (Array.isArray(chunk)) {
      opts.onData(new Uint8Array(chunk));
    }
  };
  return invoke<AttachResult>("attach_terminal", {
    address: opts.address,
    cols: opts.cols,
    rows: opts.rows,
    keepExisting: opts.keepExisting,
    resetStream: opts.resetStream ?? false,
    slot: opts.slot,
    prevChannel: opts.prevChannel ?? null,
    historyLinesOverride: opts.historyLinesOverride ?? null,
    onData: channel,
  });
}

/**
 * Triggers a lightweight 1-column resize nudge (`cols-1 -> cols`) on an active PTY channel
 * to recover from silent zero-byte initial attaches without dropping the stream pipe.
 */
export async function nudgeTerminalRedraw(channel: number): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("nudge_terminal_redraw", { channel });
}
