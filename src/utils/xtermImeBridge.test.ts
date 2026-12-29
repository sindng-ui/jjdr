import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Terminal as XTerm } from "@xterm/xterm";
import {
  containsHangul,
  createXtermImeBridge,
  isCodexTerminalInfo,
  SHIFT_ENTER_SEQUENCE,
} from "./xtermImeBridge";
import type { TerminalInfo } from "../types/domain";

class FakeEventTarget implements EventTarget {
  private listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null
  ): void {
    if (!listener) return;
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null
  ): void {
    if (!listener) return;
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    const set = this.listeners.get(event.type);
    if (!set) return true;
    let stopped = false;
    const origStopImmediate = event.stopImmediatePropagation?.bind(event);
    Object.defineProperty(event, "stopImmediatePropagation", {
      configurable: true,
      value: () => {
        stopped = true;
        origStopImmediate?.();
      },
    });
    for (const listener of [...set]) {
      if (stopped) break;
      if (typeof listener === "function") {
        listener(event);
      } else {
        listener.handleEvent(event);
      }
    }
    return !event.defaultPrevented;
  }
}

function makeFakeXtermEnv() {
  const textarea = new FakeEventTarget() as unknown as HTMLTextAreaElement;
  Object.defineProperty(textarea, "value", {
    writable: true,
    value: "",
  });

  const activeClasses = new Set<string>();
  const compositionView = {
    textContent: "",
    style: {} as CSSStyleDeclaration,
    classList: {
      add: (c: string) => activeClasses.add(c),
      remove: (c: string) => activeClasses.delete(c),
      contains: (c: string) => activeClasses.has(c),
    },
  };

  const hostEl = {
    querySelector: (sel: string) =>
      sel === ".composition-view" ? compositionView : null,
  } as unknown as HTMLElement;

  const term = {
    textarea,
    element: hostEl,
    cols: 80,
    rows: 24,
    options: { fontFamily: "monospace", fontSize: 13 },
    buffer: { active: { cursorX: 4, cursorY: 2 } },
    _core: {
      _renderService: {
        dimensions: { css: { cell: { width: 8, height: 16 } } },
      },
    },
  } as unknown as XTerm;

  return { textarea, compositionView, hostEl, term };
}

function makeEvent(type: string, props: Record<string, unknown> = {}): Event {
  const ev = new Event(type, { cancelable: true });
  for (const [k, v] of Object.entries(props)) {
    Object.defineProperty(ev, k, { configurable: true, value: v });
  }
  return ev;
}

describe("xtermImeBridge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("detects Hangul syllables/jamo and Codex terminals accurately", () => {
    expect(containsHangul("안녕")).toBe(true);
    expect(containsHangul("ㄱㄴㄷ")).toBe(true);
    expect(containsHangul("hello 123")).toBe(false);
    expect(containsHangul("漢字")).toBe(false);

    const codex = {
      labels: { "jjdr.agent": "codex" },
      argv: ["codex.cmd"],
    } as unknown as TerminalInfo;
    const wrappedNodeCodex = {
      labels: {},
      argv: ["pwsh.exe"],
      foreground: {
        pid: 12,
        name: "node.exe",
        argv: [
          "node.exe",
          "C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js",
        ],
        cwd: "C:\\repo",
      },
    } as unknown as TerminalInfo;
    const wrappedCmdCodex = {
      labels: {},
      argv: ["cmd.exe", "/c", "codex.cmd"],
    } as unknown as TerminalInfo;
    const claude = {
      labels: { "jjdr.agent": "claude" },
      argv: ["claude"],
      cwd: "C:\\repos\\fix-codex-submit",
      title: "Fix codex submit bug | fix-codex-submit",
      foreground: {
        pid: 34,
        name: "claude.exe",
        argv: ["claude.exe", "--permission-mode", "auto"],
        cwd: "C:\\repos\\fix-codex-submit",
      },
    } as unknown as TerminalInfo;
    expect(isCodexTerminalInfo(codex)).toBe(true);
    expect(isCodexTerminalInfo(wrappedNodeCodex)).toBe(true);
    expect(isCodexTerminalInfo(wrappedCmdCodex)).toBe(true);
    expect(isCodexTerminalInfo(claude)).toBe(false);
  });

  it("emits exact committed Hangul once and clears textarea value without duplication", () => {
    const { textarea, compositionView, hostEl, term } = makeFakeXtermEnv();
    const sent: Array<[number, string]> = [];
    const compStates: boolean[] = [];

    const bridge = createXtermImeBridge({
      term,
      hostEl,
      getActiveChannel: () => 5,
      sendData: (ch, data) => sent.push([ch, data]),
      onCompositionChange: (c) => compStates.push(c),
    });

    // Simulate accumulated previous textarea value that xterm 5.5.0 would explode on
    textarea.value = "이전에 쌓여있던 문장 리뷰해줘";
    textarea.dispatchEvent(makeEvent("compositionstart"));
    expect(bridge.isComposing()).toBe(true);

    textarea.dispatchEvent(makeEvent("compositionupdate", { data: "줘" }));
    expect(compositionView.textContent).toBe("줘");
    expect(compositionView.classList.contains("active")).toBe(true);

    textarea.dispatchEvent(makeEvent("compositionend", { data: "줘" }));
    expect(bridge.isComposing()).toBe(false);
    expect(compositionView.classList.contains("active")).toBe(false);
    expect(textarea.value).toBe("");
    expect(sent).toEqual([[5, "줘"]]);
    expect(compStates).toEqual([true, false]);

    // Duplicate insertText from WebView2 right after compositionend is suppressed
    textarea.dispatchEvent(
      makeEvent("input", {
        inputType: "insertText",
        data: "줘",
        isComposing: false,
      })
    );
    expect(sent).toEqual([[5, "줘"]]);

    bridge.dispose();
  });

  it("forwards trailing Space insertText after keydown(229) + compositionend once", () => {
    const { textarea, hostEl, term } = makeFakeXtermEnv();
    const sent: Array<[number, string]> = [];

    const bridge = createXtermImeBridge({
      term,
      hostEl,
      getActiveChannel: () => 2,
      sendData: (ch, data) => sent.push([ch, data]),
    });

    textarea.dispatchEvent(makeEvent("compositionstart"));
    const key229Space = makeEvent("keydown", {
      keyCode: 229,
      code: "Space",
      isComposing: true,
    }) as KeyboardEvent;
    expect(bridge.handleCustomKeyDown(key229Space, 2)).toBe("block_xterm");
    expect(key229Space.defaultPrevented).toBe(false);

    textarea.dispatchEvent(makeEvent("compositionend", { data: "안" }));
    textarea.dispatchEvent(
      makeEvent("input", {
        inputType: "insertText",
        data: " ",
        isComposing: false,
      })
    );

    expect(sent).toEqual([
      [2, "안"],
      [2, " "],
    ]);
    bridge.dispose();
  });

  it("completes single-Enter submission when Windows Korean IME consumes keydown(229, Enter)", () => {
    const { textarea, hostEl, term } = makeFakeXtermEnv();
    const sent: Array<[number, string]> = [];
    const promptLog: string[] = [];

    const bridge = createXtermImeBridge({
      term,
      hostEl,
      getActiveChannel: () => 9,
      sendData: (ch, data) => sent.push([ch, data]),
      onPromptText: (t) => promptLog.push(t),
    });

    textarea.dispatchEvent(makeEvent("compositionstart"));
    const enter229 = makeEvent("keydown", {
      keyCode: 229,
      code: "Enter",
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      isComposing: true,
    }) as KeyboardEvent;
    expect(bridge.handleCustomKeyDown(enter229, 9)).toBe("block_xterm");
    expect(enter229.defaultPrevented).toBe(false);

    textarea.dispatchEvent(makeEvent("compositionend", { data: "줘" }));
    expect(sent).toEqual([[9, "줘"]]);

    vi.advanceTimersByTime(25);
    expect(sent).toEqual([
      [9, "줘"],
      [9, "\r"],
    ]);
    expect(promptLog).toEqual(["줘", "\r"]);

    bridge.dispose();
  });

  it("cancels synthesized Enter if browser also emits a real keydown(13) (no double Enter)", () => {
    const { textarea, hostEl, term } = makeFakeXtermEnv();
    const sent: Array<[number, string]> = [];

    const bridge = createXtermImeBridge({
      term,
      hostEl,
      getActiveChannel: () => 9,
      sendData: (ch, data) => sent.push([ch, data]),
    });

    textarea.dispatchEvent(makeEvent("compositionstart"));
    bridge.handleCustomKeyDown(
      makeEvent("keydown", {
        keyCode: 229,
        code: "Enter",
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        isComposing: true,
      }) as KeyboardEvent,
      9
    );
    textarea.dispatchEvent(makeEvent("compositionend", { data: "줘" }));

    // Real keydown(13) arrives within observation window
    const realEnter = makeEvent("keydown", {
      keyCode: 13,
      key: "Enter",
      code: "Enter",
      isComposing: false,
    }) as KeyboardEvent;
    expect(bridge.handleCustomKeyDown(realEnter, 9)).toBe("pass");

    vi.advanceTimersByTime(50);
    expect(sent).toEqual([[9, "줘"]]);
    bridge.dispose();
  });

  it("sends SHIFT_ENTER_SEQUENCE for Hangul keydown(229, Shift+Enter) and does not submit Hanja/CJK", () => {
    const { textarea, hostEl, term } = makeFakeXtermEnv();
    const sent: Array<[number, string]> = [];

    const bridge = createXtermImeBridge({
      term,
      hostEl,
      getActiveChannel: () => 4,
      sendData: (ch, data) => sent.push([ch, data]),
    });

    // Shift+Enter while composing Hangul
    textarea.dispatchEvent(makeEvent("compositionstart"));
    bridge.handleCustomKeyDown(
      makeEvent("keydown", {
        keyCode: 229,
        code: "Enter",
        shiftKey: true,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        isComposing: true,
      }) as KeyboardEvent,
      4
    );
    textarea.dispatchEvent(makeEvent("compositionend", { data: "녕" }));
    vi.advanceTimersByTime(25);
    expect(sent).toEqual([
      [4, "녕"],
      [4, SHIFT_ENTER_SEQUENCE],
    ]);

    // Non-Hangul candidate selection (Hanja/Japanese/Chinese) must NOT auto-submit Enter
    sent.length = 0;
    textarea.dispatchEvent(makeEvent("compositionstart"));
    bridge.handleCustomKeyDown(
      makeEvent("keydown", {
        keyCode: 229,
        code: "Enter",
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        isComposing: true,
      }) as KeyboardEvent,
      4
    );
    textarea.dispatchEvent(makeEvent("compositionend", { data: "漢字" }));
    vi.advanceTimersByTime(50);
    expect(sent).toEqual([[4, "漢字"]]);

    bridge.dispose();
  });

  it("does not double-send normal keydown(32) Space insertText right after Korean composition", () => {
    const { textarea, hostEl, term } = makeFakeXtermEnv();
    const sent: Array<[number, string]> = [];

    const bridge = createXtermImeBridge({
      term,
      hostEl,
      getActiveChannel: () => 3,
      sendData: (ch, data) => sent.push([ch, data]),
    });

    textarea.dispatchEvent(makeEvent("compositionstart"));
    bridge.handleCustomKeyDown(
      makeEvent("keydown", { keyCode: 229, code: "KeyG", isComposing: true }) as KeyboardEvent,
      3
    );
    textarea.dispatchEvent(makeEvent("compositionend", { data: "하" }));

    // 20ms later user presses normal Space -> xterm handles keydown(32); input(insertText) must NOT duplicate
    vi.advanceTimersByTime(20);
    expect(
      bridge.handleCustomKeyDown(
        makeEvent("keydown", {
          keyCode: 32,
          key: " ",
          code: "Space",
          isComposing: false,
        }) as KeyboardEvent,
        3
      )
    ).toBe("pass");
    textarea.dispatchEvent(
      makeEvent("input", {
        inputType: "insertText",
        data: " ",
        isComposing: false,
      })
    );

    expect(sent).toEqual([[3, "하"]]);
    bridge.dispose();
  });

  it("emits Enter after 22ms for standalone keydown(229, Enter) with no composition, and cancels on real keydown(13)", () => {
    const { hostEl, term } = makeFakeXtermEnv();
    const sent: Array<[number, string]> = [];

    const bridge = createXtermImeBridge({
      term,
      hostEl,
      getActiveChannel: () => 7,
      sendData: (ch, data) => sent.push([ch, data]),
    });

    // Standalone keydown(229, Enter) without compositionend -> emits \r after 22ms
    const standalone = makeEvent("keydown", {
      keyCode: 229,
      code: "Enter",
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      isComposing: false,
    }) as KeyboardEvent;
    expect(bridge.handleCustomKeyDown(standalone, 7)).toBe("block_xterm");
    vi.advanceTimersByTime(25);
    expect(sent).toEqual([[7, "\r"]]);

    // If real keydown(13) arrives within 22ms -> synthesized Enter is cancelled
    sent.length = 0;
    bridge.handleCustomKeyDown(standalone, 7);
    vi.advanceTimersByTime(5);
    expect(
      bridge.handleCustomKeyDown(
        makeEvent("keydown", {
          keyCode: 13,
          key: "Enter",
          code: "Enter",
          isComposing: false,
        }) as KeyboardEvent,
        7
      )
    ).toBe("pass");
    vi.advanceTimersByTime(30);
    expect(sent).toEqual([]);

    bridge.dispose();
  });

  it("caches connected .composition-view element and skips unchanged style writes per jamo", () => {
    const { textarea, compositionView, hostEl, term } = makeFakeXtermEnv();
    Object.defineProperty(compositionView, "isConnected", {
      configurable: true,
      value: true,
    });
    const querySpy = vi.spyOn(hostEl, "querySelector");
    let leftWrites = 0;
    let leftVal = "";
    Object.defineProperty(compositionView.style, "left", {
      configurable: true,
      get: () => leftVal,
      set: (v: string) => {
        leftWrites += 1;
        leftVal = v;
      },
    });

    const bridge = createXtermImeBridge({
      term,
      hostEl,
      getActiveChannel: () => 7,
      sendData: () => {},
    });

    textarea.dispatchEvent(makeEvent("compositionstart"));
    textarea.dispatchEvent(makeEvent("compositionupdate", { data: "ㅎ" }));
    textarea.dispatchEvent(makeEvent("compositionupdate", { data: "하" }));
    textarea.dispatchEvent(makeEvent("compositionupdate", { data: "한" }));

    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(leftWrites).toBe(1);
    expect(compositionView.textContent).toBe("한");

    bridge.dispose();
  });
});
