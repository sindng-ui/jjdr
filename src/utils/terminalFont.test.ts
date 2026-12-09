import { describe, expect, it } from "vitest";
import {
  clampTerminalFontSize,
  DEFAULT_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  stepTerminalFontSize,
} from "./terminalFont";

describe("terminalFont", () => {
  it("clamps and steps terminal font size within safe bounds", () => {
    expect(clampTerminalFontSize(4)).toBe(MIN_TERMINAL_FONT_SIZE);
    expect(clampTerminalFontSize(40)).toBe(MAX_TERMINAL_FONT_SIZE);
    expect(clampTerminalFontSize(Number.NaN)).toBe(DEFAULT_TERMINAL_FONT_SIZE);
    expect(stepTerminalFontSize(13, 1)).toBe(14);
    expect(stepTerminalFontSize(13, -1)).toBe(12);
    expect(stepTerminalFontSize(MAX_TERMINAL_FONT_SIZE, 1)).toBe(
      MAX_TERMINAL_FONT_SIZE
    );
    expect(stepTerminalFontSize(MIN_TERMINAL_FONT_SIZE, -1)).toBe(
      MIN_TERMINAL_FONT_SIZE
    );
  });
});
