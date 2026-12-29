import type { Terminal as XTerm } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";

/** Minimum reserved width for custom WebKit scrollbars so right-edge TUI borders never clip. */
export const MIN_SCROLLBAR_RESERVE_PX = 8;
/** Default VS Code custom scrollbar width used by `@xterm/xterm@6.x` / `@xterm/addon-fit@0.11+`. */
export const XTERM_V6_DEFAULT_SCROLLBAR_PX = 14;
/** Safety margin absorbing Windows DPI fractional scaling and WebGL glyph rounding. */
export const RIGHT_SAFETY_MARGIN_PX = 6;

export interface SafeTerminalDimensionInput {
  containerWidth: number;
  containerHeight: number;
  padLeft?: number;
  padRight?: number;
  padTop?: number;
  padBottom?: number;
  cellWidth: number;
  cellHeight: number;
  scrollBarWidth: number;
  hasScrollback: boolean;
}

export interface TerminalDimensions {
  cols: number;
  rows: number;
}

/**
 * Computes terminal cols/rows guaranteeing that `cols * cellWidth + reservedRight <= availWidth`
 * so box-drawing borders on the rightmost column never clip under `overflow: hidden` or overlap
 * the scrollbar on Windows WebView2 / WebGL.
 */
export function computeSafeTerminalDimensions(
  input: SafeTerminalDimensionInput
): TerminalDimensions | null {
  const {
    containerWidth,
    containerHeight,
    padLeft = 0,
    padRight = 0,
    padTop = 0,
    padBottom = 0,
    cellWidth,
    cellHeight,
    scrollBarWidth,
    hasScrollback,
  } = input;

  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(containerHeight) ||
    !Number.isFinite(cellWidth) ||
    !Number.isFinite(cellHeight) ||
    containerWidth < 40 ||
    containerHeight < 40 ||
    cellWidth <= 0 ||
    cellHeight <= 0
  ) {
    return null;
  }

  const effectiveScrollBar = hasScrollback
    ? Math.max(Number.isFinite(scrollBarWidth) ? scrollBarWidth : 0, MIN_SCROLLBAR_RESERVE_PX)
    : 0;
  const availWidth = Math.max(
    0,
    containerWidth - padLeft - padRight - effectiveScrollBar - RIGHT_SAFETY_MARGIN_PX
  );
  const availHeight = Math.max(0, containerHeight - padTop - padBottom);

  const cols = Math.max(2, Math.floor(availWidth / cellWidth));
  const rows = Math.max(1, Math.floor(availHeight / cellHeight));
  return { cols, rows };
}

interface XtermCoreLike {
  _renderService?: {
    dimensions?: {
      css?: {
        cell?: {
          width?: number;
          height?: number;
        };
      };
    };
    clear?: () => void;
  };
  viewport?: {
    scrollBarWidth?: number;
  };
}

/**
 * Fits an XTerm instance to its host container using `computeSafeTerminalDimensions`,
 * falling back to `FitAddon.proposeDimensions()` with a 1-column safety adjustment if
 * internal render dimensions are unavailable.
 */
export function fitXtermSafely(
  term: XTerm,
  fitAddon: FitAddon,
  hostEl: HTMLElement
): TerminalDimensions | null {
  if (hostEl.clientWidth < 40 || hostEl.clientHeight < 40) {
    return null;
  }

  const core = (term as unknown as { _core?: XtermCoreLike })._core;
  const cell = core?._renderService?.dimensions?.css?.cell;
  const cellWidth = cell?.width ?? 0;
  const cellHeight = cell?.height ?? 0;

  let dims: TerminalDimensions | null = null;
  if (cellWidth > 0 && cellHeight > 0) {
    const termStyle = term.element ? window.getComputedStyle(term.element) : null;
    const padLeft = termStyle ? parseFloat(termStyle.paddingLeft) || 0 : 0;
    const padRight = termStyle ? parseFloat(termStyle.paddingRight) || 0 : 0;
    const padTop = termStyle ? parseFloat(termStyle.paddingTop) || 0 : 0;
    const padBottom = termStyle ? parseFloat(termStyle.paddingBottom) || 0 : 0;
    const overviewRulerWidth = (
      term.options as { overviewRuler?: { width?: number } }
    ).overviewRuler?.width;
    const rawScrollBarWidth = core?.viewport?.scrollBarWidth;
    const scrollBarWidth =
      typeof rawScrollBarWidth === "number" && Number.isFinite(rawScrollBarWidth)
        ? rawScrollBarWidth
        : typeof overviewRulerWidth === "number" && overviewRulerWidth > 0
          ? overviewRulerWidth
          : XTERM_V6_DEFAULT_SCROLLBAR_PX;
    const hasScrollback = (term.options.scrollback ?? 0) !== 0;

    dims = computeSafeTerminalDimensions({
      containerWidth: hostEl.clientWidth,
      containerHeight: hostEl.clientHeight,
      padLeft,
      padRight,
      padTop,
      padBottom,
      cellWidth,
      cellHeight,
      scrollBarWidth,
      hasScrollback,
    });
  }

  if (!dims) {
    const proposed = fitAddon.proposeDimensions();
    if (!proposed || Number.isNaN(proposed.cols) || Number.isNaN(proposed.rows)) {
      return null;
    }
    dims = {
      cols: Math.max(2, proposed.cols - 1),
      rows: Math.max(1, proposed.rows),
    };
  }

  if (term.cols !== dims.cols || term.rows !== dims.rows) {
    core?._renderService?.clear?.();
    term.resize(dims.cols, dims.rows);
  }
  return dims;
}
