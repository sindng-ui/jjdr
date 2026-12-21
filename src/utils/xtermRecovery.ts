import type { Terminal as XTerm } from "@xterm/xterm";
import type { WebglAddon } from "@xterm/addon-webgl";

export type WebglCanvasHealth =
  | "ok"
  | "zero_size"
  | "context_lost"
  | "no_canvas";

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
}: RecoverXtermSurfaceOptions): "dom_fallback" | "repainted" {
  if (hostEl) {
    hostEl.style.opacity = "1";
  }

  const hostVisible = Boolean(
    hostEl && hostEl.clientWidth >= 40 && hostEl.clientHeight >= 40
  );
  let fitted = false;
  if (webglAddonRef.current && hostVisible) {
    let health = inspectWebglCanvasHealth(hostEl);
    if (health === "zero_size") {
      // Returning from `display: none` (hiddenGrace) can transiently report a 0x0 WebGL canvas
      // until `fitNow()` resizes it; fit first before assuming the WebGL renderer is broken.
      fitNow();
      fitted = true;
      health = inspectWebglCanvasHealth(hostEl);
    }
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

  try {
    term.clearTextureAtlas?.();
  } catch {
    // ignore when DOM renderer is active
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
