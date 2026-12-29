import { describe, expect, it, vi } from "vitest";

vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {},
}));

import {
  isReservedGlobalShortcut,
  isShiftEnterInput,
  SHIFT_ENTER_SEQUENCE,
} from "./xtermHelpers";

type KeyEventInput = Parameters<typeof isShiftEnterInput>[0];

function makeKeyEvent(overrides: Partial<KeyEventInput> = {}): KeyEventInput {
  return {
    key: "Enter",
    code: "Enter",
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    keyCode: 13,
    ...overrides,
  };
}

describe("isShiftEnterInput", () => {
  it("uses Kitty CSI-u sequence for Shift+Enter", () => {
    expect(SHIFT_ENTER_SEQUENCE).toBe("\x1b[13;2u");
  });

  it("matches Shift+Enter and Shift+NumpadEnter", () => {
    expect(isShiftEnterInput(makeKeyEvent({ shiftKey: true }))).toBe(true);
    expect(
      isShiftEnterInput(
        makeKeyEvent({ shiftKey: true, code: "NumpadEnter", key: "Enter" })
      )
    ).toBe(true);
  });

  it("rejects plain Enter or Enter with other modifiers", () => {
    expect(isShiftEnterInput(makeKeyEvent())).toBe(false);
    expect(isShiftEnterInput(makeKeyEvent({ shiftKey: true, ctrlKey: true }))).toBe(
      false
    );
    expect(isShiftEnterInput(makeKeyEvent({ shiftKey: true, altKey: true }))).toBe(
      false
    );
    expect(isShiftEnterInput(makeKeyEvent({ shiftKey: true, metaKey: true }))).toBe(
      false
    );
  });

  it("rejects IME composition events and non-Enter keys", () => {
    expect(
      isShiftEnterInput(makeKeyEvent({ shiftKey: true, isComposing: true }))
    ).toBe(false);
    expect(isShiftEnterInput(makeKeyEvent({ shiftKey: true, keyCode: 229 }))).toBe(
      false
    );
    expect(
      isShiftEnterInput(makeKeyEvent({ shiftKey: true, key: "a", code: "KeyA" }))
    ).toBe(false);
  });
});

describe("isReservedGlobalShortcut", () => {
  it("reserves Alt+W and Alt+Shift+W across key phases so they never leak into xterm", () => {
    const ev = {
      type: "keydown",
      key: "w",
      code: "KeyW",
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    } as KeyboardEvent;
    expect(isReservedGlobalShortcut(ev)).toBe(true);
    expect(isReservedGlobalShortcut({ ...ev, type: "keyup" } as KeyboardEvent)).toBe(
      true
    );
    const shiftEv = { ...ev, key: "W", shiftKey: true } as KeyboardEvent;
    expect(isReservedGlobalShortcut(shiftEv)).toBe(true);
    expect(
      isReservedGlobalShortcut({ ...shiftEv, type: "keyup" } as KeyboardEvent)
    ).toBe(true);
  });
});
