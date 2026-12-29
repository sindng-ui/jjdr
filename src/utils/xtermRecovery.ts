import type { Terminal as XTerm } from "@xterm/xterm";
import type { WebglAddon } from "@xterm/addon-webgl";

export type WebglCanvasHealth =
  | "ok"
  | "zero_size"
  | "context_lost"
  | "no_canvas";

export const BLANK_CHECK_NUDGE_DELAY_MS = 1_800;
export const BLANK_CHECK_VERIFY_DELAY_MS = 2_500;
export const WEBGL_MAX_CONSECUTIVE_FAILURES = 3;
export const LEADING_EDGE_MAX_BYTES = 4_096;
export const LEADING_EDGE_IDLE_MS = 12;
export const INITIAL_PAINT_FAST_MAX_BYTES = 65_536;
export const INITIAL_PAINT_FAST_WINDOW_MS = 250;
export const MAX_CONSECUTIVE_MICROTASK_DRAINS = 2;

export interface LeadingEdgeWriteInput {
  hidden: boolean;
  bgPaused: boolean;
  inFlightWrites: number;
  wasEmpty: boolean;
  byteLength: number;
  nowMs: number;
  lastImmediateWriteMs: number;
  hasUnclosedSync?: boolean;
  isFirstPaintAfterReset?: boolean;
}

const SYNC_BEGIN_BYTES = [0x1b, 0x5b, 0x3f, 0x32, 0x30, 0x32, 0x36, 0x68];
const SYNC_END_BYTES = [0x1b, 0x5b, 0x3f, 0x32, 0x30, 0x32, 0x36, 0x6c];

/**
 * Zero-allocation byte scan returning true when `bytes` opens DEC Mode 2026
 * (`\x1b[?2026h`) without a subsequent matching close (`\x1b[?2026l`).
 */
export function hasUnclosedSyncUpdate(bytes: Uint8Array): boolean {
  const len = bytes.byteLength;
  if (len < 8) return false;
  let lastState = false;
  let sawAny = false;
  const limit = len - 8;
  for (let i = 0; i <= limit; i++) {
    if (bytes[i] !== 0x1b || bytes[i + 1] !== 0x5b || bytes[i + 2] !== 0x3f) {
      continue;
    }
    if (
      bytes[i + 3] === SYNC_BEGIN_BYTES[3] &&
      bytes[i + 4] === SYNC_BEGIN_BYTES[4] &&
      bytes[i + 5] === SYNC_BEGIN_BYTES[5] &&
      bytes[i + 6] === SYNC_BEGIN_BYTES[6]
    ) {
      if (bytes[i + 7] === SYNC_BEGIN_BYTES[7]) {
        lastState = true;
        sawAny = true;
        i += 7;
      } else if (bytes[i + 7] === SYNC_END_BYTES[7]) {
        lastState = false;
        sawAny = true;
        i += 7;
      }
    }
  }
  return sawAny && lastState;
}

/**
 * Zero-allocation check returning true when `chunk` is a tiny (<= 64B) ANSI/control-only
 * frame with zero printable text outside escape sequences (e.g., Codex's 43-byte cursor
 * reset frame emitted right before the actual typed glyph frame).
 */
export function isCursorOnlyControlChunk(chunk: Uint8Array): boolean {
  const len = chunk.byteLength;
  if (len === 0 || len > 64) return false;
  let i = 0;
  while (i < len) {
    const b = chunk[i];
    if (b === 0x1b) {
      if (i + 1 >= len) return true;
      const next = chunk[i + 1];
      if (next === 0x5b /* '[' CSI */) {
        i += 2;
        while (i < len && (chunk[i] < 0x40 || chunk[i] > 0x7e)) {
          i += 1;
        }
        if (i < len) i += 1;
        continue;
      }
      if (next === 0x5d /* ']' OSC */) {
        i += 2;
        while (i < len) {
          if (chunk[i] === 0x07) {
            i += 1;
            break;
          }
          if (chunk[i] === 0x1b && i + 1 < len && chunk[i + 1] === 0x5c) {
            i += 2;
            break;
          }
          i += 1;
        }
        continue;
      }
      if (next >= 0x40 && next <= 0x5f) {
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (b < 0x20 || b === 0x7f) {
      i += 1;
      continue;
    }
    // Found printable non-escape payload byte
    return false;
  }
  return true;
}

/**
 * Allows small interactive echo chunks (and the initial attach first-paint snapshot
 * up to 64KB) arriving on an idle terminal to write synchronously into xterm without
 * waiting an extra `requestAnimationFrame`, while keeping rAF batching for bursts
 * and incomplete DEC-2026 synchronized frames.
 */
export function shouldFlushLeadingEdgeWrite({
  hidden,
  bgPaused,
  inFlightWrites,
  wasEmpty,
  byteLength,
  nowMs,
  lastImmediateWriteMs,
  hasUnclosedSync = false,
  isFirstPaintAfterReset = false,
}: LeadingEdgeWriteInput): boolean {
  if (hidden || bgPaused || hasUnclosedSync) return false;
  if (inFlightWrites !== 0 || !wasEmpty) return false;
  if (byteLength <= 0) return false;
  if (isFirstPaintAfterReset && byteLength <= INITIAL_PAINT_FAST_MAX_BYTES) {
    return true;
  }
  if (byteLength > LEADING_EDGE_MAX_BYTES) return false;
  return nowMs - lastImmediateWriteMs >= LEADING_EDGE_IDLE_MS;
}

/**
 * Tracks consecutive WebGL context/canvas failures so a single transient GPU
 * hiccup falls back for the current surface without permanently latching DOM mode.
 */
export function recordWebglFailure(consecutiveFailures: number): {
  nextFailures: number;
  useSafeDom: boolean;
} {
  const nextFailures = Math.max(0, Math.floor(consecutiveFailures)) + 1;
  return {
    nextFailures,
    useSafeDom: nextFailures >= WEBGL_MAX_CONSECUTIVE_FAILURES,
  };
}

/**
 * Only clear the WebGL glyph texture atlas when zoom changed or WebGL health is
 * degraded; clearing it on every healthy resume forces costly glyph re-rasterization.
 */
export function shouldClearTextureAtlasOnRecover(
  webglHealth: WebglCanvasHealth,
  zoomChanged: boolean
): boolean {
  return zoomChanged || webglHealth !== "ok";
}

export interface BlankStreamResetInput {
  receivedBytes: boolean;
  isVisible: boolean;
  isViewportBlank: boolean;
}

/**
 * Guards full `resetStream` (`hc connect` respawn) so slow PCs or hidden tabs
 * never enter reconnect storms when bytes already arrived or the drawer is hidden.
 */
export function shouldTriggerBlankStreamReset(
  input: BlankStreamResetInput
): boolean {
  if (!input.isVisible) return false;
  if (input.receivedBytes) return false;
  return input.isViewportBlank;
}

/**
 * Returns true if every currently visible row in the XTerm viewport is blank/whitespace.
 */
export function isXtermViewportBlank(term: XTerm): boolean {
  try {
    const buf = term.buffer?.active;
    if (!buf) return true;
    const rows = Math.max(1, term.rows || 0);
    const startY = Math.max(0, buf.viewportY ?? 0);
    const endY = startY + rows;
    for (let y = startY; y < endY; y++) {
      const line = buf.getLine(y);
      if (!line) continue;
      if (line.translateToString(true).trim().length > 0) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Inspects the WebGL canvas element inside an XTerm host for silent WebView2/ANGLE
 * context loss or 0x0 backing-buffer collapse (which occur without firing `webglcontextlost`).
 */
export function inspectWebglCanvasHealth(
  hostEl: HTMLElement | null
): WebglCanvasHealth {
  if (!hostEl) return "no_canvas";
  const canvas = hostEl.querySelector<HTMLCanvasElement>(".xterm-screen canvas");
  if (!canvas) return "no_canvas";
  if (canvas.width === 0 || canvas.height === 0) {
    return "zero_size";
  }
  try {
    const gl =
      (canvas.getContext("webgl2") as WebGL2RenderingContext | null) ??
      (canvas.getContext("webgl") as WebGLRenderingContext | null);
    if (gl && typeof gl.isContextLost === "function" && gl.isContextLost()) {
      return "context_lost";
    }
  } catch {
    // Some WebView2 canvas states throw when re-querying a lost context
    return "context_lost";
  }
  return "ok";
}

export interface RecoverXtermSurfaceOptions {
  term: XTerm;
  hostEl: HTMLElement | null;
  webglAddonRef: { current: WebglAddon | null };
  fitNow: () => void;
  onFallbackDom: () => void;
  zoomChanged?: boolean;
}

/**
 * Repaints and heals an XTerm surface after `hiddenGrace` (`display: none`), window minimize,
 * or monitor-off resume. Automatically falls back to the DOM renderer if the WebGL canvas
 * silently lost its GPU context or collapsed to 0x0 despite a visible container.
 */
export function recoverXtermSurface({
  term,
  hostEl,
  webglAddonRef,
  fitNow,
  onFallbackDom,
  zoomChanged = false,
}: RecoverXtermSurfaceOptions): "dom_fallback" | "repainted" {
  if (hostEl) {
    hostEl.style.opacity = "1";
  }

  const hostVisible = Boolean(
    hostEl && hostEl.clientWidth >= 40 && hostEl.clientHeight >= 40
  );
  let fitted = false;
  let webglHealth: WebglCanvasHealth = webglAddonRef.current ? "ok" : "no_canvas";
  if (webglAddonRef.current && hostVisible) {
    let health = inspectWebglCanvasHealth(hostEl);
    if (health === "zero_size") {
      // Returning from `display: none` (hiddenGrace) can transiently report a 0x0 WebGL canvas
      // until `fitNow()` resizes it; fit first before assuming the WebGL renderer is broken.
      fitNow();
      fitted = true;
      health = inspectWebglCanvasHealth(hostEl);
    }
    webglHealth = health;
    if (health === "context_lost" || health === "zero_size") {
      try {
        webglAddonRef.current.dispose();
      } catch {
        // ignore already-disposed addon
      }
      webglAddonRef.current = null;
      onFallbackDom();
      try {
        term.refresh(0, Math.max(0, term.rows - 1));
      } catch {
        // ignore
      }
      fitNow();
      return "dom_fallback";
    }
  }

  if (shouldClearTextureAtlasOnRecover(webglHealth, zoomChanged)) {
    try {
      term.clearTextureAtlas?.();
    } catch {
      // ignore when DOM renderer is active
    }
  }
  try {
    term.refresh(0, Math.max(0, term.rows - 1));
  } catch {
    // ignore
  }
  if (!fitted) {
    fitNow();
  }
  return "repainted";
}

export interface BlankSelfHealCheckInput {
  isLive: boolean;
  receivedBytes: boolean;
  isViewportBlank: boolean;
  hasBackendContent: boolean;
  alreadyAttempted: boolean;
}

/**
 * Pure decision gate for silent zero-byte blank screen self-healing.
 * Triggers at most once per terminal address when a live session with known backend
 * output/status replays zero bytes and leaves the viewport completely empty.
 */
export function shouldAttemptBlankSelfHeal(
  input: BlankSelfHealCheckInput
): boolean {
  if (!input.isLive || input.alreadyAttempted) return false;
  if (input.receivedBytes) return false;
  if (!input.isViewportBlank) return false;
  return input.hasBackendContent;
}
