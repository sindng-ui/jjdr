import { describe, expect, it } from "vitest";
import { parseQuickOpenQuery } from "./quickOpenMode";

describe("quickOpenMode", () => {
  it("parses #, @, :, and file:line:col prefixes accurately", () => {
    expect(parseQuickOpenQuery("#Player::TakeDamage")).toEqual({
      mode: "symbol",
      text: "Player::TakeDamage",
    });
    expect(parseQuickOpenQuery("@render")).toEqual({
      mode: "outline",
      text: "render",
    });
    expect(parseQuickOpenQuery(":142:8")).toEqual({
      mode: "line",
      text: "142:8",
      line: 142,
      col: 8,
    });
    expect(parseQuickOpenQuery("src/App.tsx:55:12")).toEqual({
      mode: "file",
      text: "src/App.tsx",
      line: 55,
      col: 12,
    });
    expect(parseQuickOpenQuery("README.md")).toEqual({
      mode: "file",
      text: "README.md",
    });
  });
});
