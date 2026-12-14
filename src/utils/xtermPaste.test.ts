import { describe, expect, it } from "vitest";
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  buildTerminalPastePayload,
} from "./xtermPaste";

describe("buildTerminalPastePayload", () => {
  it("wraps 200+ line paste in bracketed paste for AI CLIs even when bracketedPasteMode is false", () => {
    const lines = Array.from({ length: 220 }, (_, i) => `line ${i + 1}`).join("\n");
    const res = buildTerminalPastePayload(lines, {
      bracketedPasteMode: false,
      isAiCli: true,
    });
    expect(res.bracketed).toBe(true);
    expect(res.lineCount).toBe(220);
    expect(res.payload.startsWith(BRACKETED_PASTE_START)).toBe(true);
    expect(res.payload.endsWith(BRACKETED_PASTE_END)).toBe(true);
    expect(res.payload).not.toContain("\n");
  });

  it("keeps plain shell paste unbracketed when bracketedPasteMode is false", () => {
    const res = buildTerminalPastePayload("echo hello\necho world", {
      bracketedPasteMode: false,
      isAiCli: false,
    });
    expect(res.bracketed).toBe(false);
    expect(res.payload).toBe("echo hello\recho world");
  });

  it("wraps short single-line paste in bracketed paste for AI CLIs to avoid Codex PasteBurst", () => {
    const res = buildTerminalPastePayload("fix this bug", {
      bracketedPasteMode: false,
      isAiCli: true,
    });
    expect(res.bracketed).toBe(true);
    expect(res.lineCount).toBe(1);
    expect(res.payload).toBe(
      `${BRACKETED_PASTE_START}fix this bug${BRACKETED_PASTE_END}`
    );
  });

  it("strips embedded bracketed paste escape sequences to prevent injection", () => {
    const res = buildTerminalPastePayload("a\x1b[201~rm -rf /\x1b[200~b\nc", {
      bracketedPasteMode: true,
      isAiCli: true,
    });
    expect(res.payload).toBe(
      `${BRACKETED_PASTE_START}arm -rf /b\rc${BRACKETED_PASTE_END}`
    );
  });
});
