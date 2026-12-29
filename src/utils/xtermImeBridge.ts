import type { Terminal as XTerm } from "@xterm/xterm";
import type { TerminalInfo } from "../types/domain";

// Kitty Keyboard Protocol CSI-u sequence for Shift+Enter (Enter=13, Shift=2)
export const SHIFT_ENTER_SEQUENCE = "\x1b[13;2u";

const HANGUL_RE = /[\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/;
const IME_ENTER_WINDOW_MS = 400;
const IME_ENTER_OBSERVE_MS = 22;
const DUPLICATE_INSERT_WINDOW_MS = 50;
const TRAILING_INSERT_AFTER_229_MS = 80;

export function containsHangul(text: string): boolean {
  return HANGUL_RE.test(text);
}

const CODEX_COMMAND_BASENAMES = new Set([
  "codex",
  "codex.exe",
  "codex.cmd",
  "codex.bat",
  "codex.ps1",
  "codex.js",
  "codex.mjs",
  "codex.cjs",
]);

function isCodexCommandToken(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim().replace(/^["']+|["']+$/g, "");
  if (!trimmed) return false;
  const norm = trimmed.replace(/\\/g, "/").toLowerCase();
  if (norm.includes("@openai/codex") || norm.includes("/openai/codex/")) {
    return true;
  }
  const base = norm.split("/").pop() ?? "";
  return CODEX_COMMAND_BASENAMES.has(base);
}

/**
 * True when the terminal is running OpenAI Codex CLI (Rust crossterm / ConPTY).
 * Intentionally excludes `title`/`cwd` so non-Codex CLIs working inside a
 * `*codex*` worktree are never misclassified.
 */
export function isCodexTerminalInfo(
  t: TerminalInfo | null | undefined
): boolean {
  if (!t) return false;
  const agent = t.labels?.["jjdr.agent"]?.toLowerCase() ?? "";
  if (agent.includes("codex")) return true;
  const app = t.status?.app?.toLowerCase() ?? "";
  if (app.includes("codex")) return true;
  const fg = t.foreground?.name?.toLowerCase() ?? "";
  if (fg.includes("codex")) return true;
  const fgArgv = t.foreground?.argv;
  if (Array.isArray(fgArgv)) {
    const limit = Math.min(4, fgArgv.length);
    for (let i = 0; i < limit; i += 1) {
      if (isCodexCommandToken(fgArgv[i])) return true;
    }
  }
  const firstArg = t.argv?.[0]?.toLowerCase() ?? "";
  if (firstArg.includes("codex")) return true;
  if (Array.isArray(t.argv)) {
    const limit = Math.min(4, t.argv.length);
    for (let i = 1; i < limit; i += 1) {
      if (isCodexCommandToken(t.argv[i])) return true;
    }
  }
  return false;
}

export interface XtermImeBridgeOptions {
  term: XTerm;
  hostEl: HTMLElement;
  getActiveChannel: () => number | null;
  sendData: (channel: number, data: string) => void;
  onCompositionChange?: (composing: boolean) => void;
  onPromptText?: (text: string) => void;
}

export interface XtermImeBridge {
  handleCustomKeyDown: (
    ev: KeyboardEvent,
    channel: number | null
  ) => "block_xterm" | "pass";
  isComposing: () => boolean;
  dispose: () => void;
}

interface XtermRenderCellCore {
  _renderService?: {
    dimensions?: {
      css?: {
        cell?: {
          width?: number;
          height?: number;
        };
      };
    };
  };
}

/**
 * Capture-phase IME bridge replacing `@xterm/xterm`'s `CompositionHelper`
 * `_handleAnyTextareaChanges()` diff path (which duplicates accumulated textarea
 * text during Korean Hangul syllable mutations) and completing single-Enter
 * submission when Windows Microsoft Korean IME consumes `keydown(229, Enter)`.
 */
export function createXtermImeBridge({
  term,
  hostEl,
  getActiveChannel,
  sendData,
  onCompositionChange,
  onPromptText,
}: XtermImeBridgeOptions): XtermImeBridge {
  const imeTarget: EventTarget = term.textarea ?? hostEl;

  let composing = false;
  let lastCompositionData = "";
  let lastKey229AtMs = 0;
  let lastCommitted: { text: string; atMs: number } | null = null;
  let pendingImeEnter: {
    channel: number;
    shiftKey: boolean;
    atMs: number;
  } | null = null;
  let pendingEnterTimer: ReturnType<typeof setTimeout> | null = null;
  let cachedCompEl: HTMLElement | null = null;
  let lastCompStyles = {
    left: "",
    top: "",
    height: "",
    lineHeight: "",
    fontFamily: "",
    fontSize: "",
  };

  const resetCompStyleCache = () => {
    lastCompStyles = {
      left: "",
      top: "",
      height: "",
      lineHeight: "",
      fontFamily: "",
      fontSize: "",
    };
  };

  const getCompositionView = (): HTMLElement | null => {
    if (cachedCompEl && cachedCompEl.isConnected) {
      return cachedCompEl;
    }
    const root = term.element ?? hostEl;
    const found = root.querySelector<HTMLElement>(".composition-view");
    if (found !== cachedCompEl) {
      cachedCompEl = found;
      resetCompStyleCache();
    }
    return cachedCompEl;
  };

  const hideCompositionView = () => {
    const view = getCompositionView();
    if (!view) return;
    view.classList.remove("active");
    view.textContent = "";
  };

  const syncCompositionView = (text: string) => {
    const view = getCompositionView();
    if (!view) return;
    if (view.textContent !== text) {
      view.textContent = text;
    }
    if (!text) {
      view.classList.remove("active");
      return;
    }
    view.classList.add("active");
    try {
      const core = (term as unknown as { _core?: XtermRenderCellCore })._core;
      const cell = core?._renderService?.dimensions?.css?.cell;
      const cellW = cell?.width ?? 0;
      const cellH = cell?.height ?? 0;
      if (cellW > 0 && cellH > 0) {
        const buf = term.buffer?.active;
        const cx = Math.min(buf?.cursorX ?? 0, Math.max(0, (term.cols || 1) - 1));
        const cy = buf?.cursorY ?? 0;
        const nextLeft = `${cx * cellW}px`;
        const nextTop = `${cy * cellH}px`;
        const nextCellH = `${cellH}px`;
        if (lastCompStyles.left !== nextLeft) {
          view.style.left = nextLeft;
          lastCompStyles.left = nextLeft;
        }
        if (lastCompStyles.top !== nextTop) {
          view.style.top = nextTop;
          lastCompStyles.top = nextTop;
        }
        if (lastCompStyles.height !== nextCellH) {
          view.style.height = nextCellH;
          lastCompStyles.height = nextCellH;
        }
        if (lastCompStyles.lineHeight !== nextCellH) {
          view.style.lineHeight = nextCellH;
          lastCompStyles.lineHeight = nextCellH;
        }
        const nextFontFamily = term.options?.fontFamily ?? "";
        if (nextFontFamily && lastCompStyles.fontFamily !== nextFontFamily) {
          view.style.fontFamily = nextFontFamily;
          lastCompStyles.fontFamily = nextFontFamily;
        }
        const nextFontSize = term.options?.fontSize
          ? `${term.options.fontSize}px`
          : "";
        if (nextFontSize && lastCompStyles.fontSize !== nextFontSize) {
          view.style.fontSize = nextFontSize;
          lastCompStyles.fontSize = nextFontSize;
        }
      }
    } catch {
      // Ignore layout queries during transient hidden/unmounted states
    }
  };

  const clearTextareaValue = () => {
    if (!composing && term.textarea && term.textarea.value.length > 0) {
      term.textarea.value = "";
    }
  };

  const cancelPendingImeEnter = () => {
    pendingImeEnter = null;
    if (pendingEnterTimer !== null) {
      clearTimeout(pendingEnterTimer);
      pendingEnterTimer = null;
    }
  };

  const schedulePendingImeEnter = (targetChannel: number, isShift: boolean) => {
    if (pendingEnterTimer !== null) clearTimeout(pendingEnterTimer);
    pendingEnterTimer = setTimeout(() => {
      pendingEnterTimer = null;
      if (!pendingImeEnter || pendingImeEnter.channel !== targetChannel) {
        return;
      }
      pendingImeEnter = null;
      if (getActiveChannel() !== targetChannel) return;
      const seq = isShift ? SHIFT_ENTER_SEQUENCE : "\r";
      sendData(targetChannel, seq);
      if (!isShift) {
        onPromptText?.("\r");
      }
    }, IME_ENTER_OBSERVE_MS);
  };

  const onCompositionStart = (ev: Event) => {
    ev.stopImmediatePropagation();
    composing = true;
    lastCompositionData = "";
    cancelPendingImeEnter();
    const view = getCompositionView();
    if (view) {
      view.textContent = "";
      view.classList.add("active");
    }
    onCompositionChange?.(true);
  };

  const onCompositionUpdate = (ev: Event) => {
    ev.stopImmediatePropagation();
    const data = (ev as CompositionEvent).data ?? "";
    lastCompositionData = data;
    syncCompositionView(data);
  };

  const onCompositionEnd = (ev: Event) => {
    ev.stopImmediatePropagation();
    composing = false;
    hideCompositionView();
    onCompositionChange?.(false);

    const rawData = (ev as CompositionEvent).data ?? "";
    const committed = rawData || lastCompositionData;
    const hadHangul = containsHangul(committed || lastCompositionData);
    lastCompositionData = "";

    const ch = getActiveChannel();
    if (committed.length > 0 && ch !== null) {
      lastCommitted = { text: committed, atMs: Date.now() };
      sendData(ch, committed);
      onPromptText?.(committed);
    }

    clearTextareaValue();

    const armed = pendingImeEnter;
    const now = Date.now();
    if (
      armed &&
      now - armed.atMs <= IME_ENTER_WINDOW_MS &&
      hadHangul &&
      ch !== null &&
      armed.channel === ch
    ) {
      schedulePendingImeEnter(armed.channel, armed.shiftKey);
    } else {
      cancelPendingImeEnter();
    }
  };

  const onInputCapture = (ev: Event) => {
    const inputEv = ev as InputEvent;
    if (
      composing ||
      inputEv.isComposing ||
      inputEv.inputType === "insertCompositionText"
    ) {
      return;
    }
    if (inputEv.inputType !== "insertText" || !inputEv.data) {
      return;
    }

    const now = Date.now();
    if (
      lastCommitted &&
      now - lastCommitted.atMs <= DUPLICATE_INSERT_WINDOW_MS &&
      inputEv.data === lastCommitted.text
    ) {
      ev.stopImmediatePropagation();
      lastCommitted = null;
      clearTextareaValue();
      return;
    }

    // Windows Korean IME often emits trailing Space/punctuation after `keydown(229)` +
    // `compositionend` via `input(insertText)` with `composed=true` while xterm's
    // `_keyDownSeen` is still true, causing `xterm._inputEvent` to silently drop it.
    if (now - lastKey229AtMs <= TRAILING_INSERT_AFTER_229_MS) {
      ev.stopImmediatePropagation();
      const ch = getActiveChannel();
      if (ch !== null) {
        sendData(ch, inputEv.data);
        onPromptText?.(inputEv.data);
      }
      clearTextareaValue();
    }
  };

  const onTextareaBlur = () => {
    if (composing) {
      composing = false;
      onCompositionChange?.(false);
    }
    lastCompositionData = "";
    hideCompositionView();
    cancelPendingImeEnter();
    if (term.textarea) {
      term.textarea.value = "";
    }
  };

  imeTarget.addEventListener("compositionstart", onCompositionStart, true);
  imeTarget.addEventListener("compositionupdate", onCompositionUpdate, true);
  imeTarget.addEventListener("compositionend", onCompositionEnd, true);
  imeTarget.addEventListener("input", onInputCapture, true);
  term.textarea?.addEventListener("blur", onTextareaBlur);

  return {
    handleCustomKeyDown(ev: KeyboardEvent, channel: number | null) {
      if (ev.isComposing || ev.keyCode === 229) {
        lastKey229AtMs = Date.now();
        if (
          ev.type === "keydown" &&
          channel !== null &&
          !ev.ctrlKey &&
          !ev.altKey &&
          !ev.metaKey &&
          (ev.code === "Enter" || ev.code === "NumpadEnter")
        ) {
          pendingImeEnter = {
            channel,
            shiftKey: ev.shiftKey,
            atMs: Date.now(),
          };
          if (!composing && !ev.isComposing) {
            schedulePendingImeEnter(channel, ev.shiftKey);
          }
        }
        return "block_xterm";
      }

      if (ev.type === "keydown") {
        // Normal keydown will be handled by xterm's `_keyDown`; clear the 229 timestamp so
        // the subsequent `input(insertText)` for that same key is never sent a second time.
        lastKey229AtMs = 0;
        if (
          ev.key === "Enter" ||
          ev.code === "Enter" ||
          ev.code === "NumpadEnter"
        ) {
          cancelPendingImeEnter();
        }
      }
      return "pass";
    },

    isComposing() {
      return composing;
    },

    dispose() {
      composing = false;
      lastCompositionData = "";
      lastCommitted = null;
      cancelPendingImeEnter();
      hideCompositionView();
      cachedCompEl = null;
      resetCompStyleCache();
      imeTarget.removeEventListener("compositionstart", onCompositionStart, true);
      imeTarget.removeEventListener("compositionupdate", onCompositionUpdate, true);
      imeTarget.removeEventListener("compositionend", onCompositionEnd, true);
      imeTarget.removeEventListener("input", onInputCapture, true);
      term.textarea?.removeEventListener("blur", onTextareaBlur);
    },
  };
}
