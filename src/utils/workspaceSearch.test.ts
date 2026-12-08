import { describe, expect, it } from "vitest";
import { joinFsPath, splitHighlightSegments } from "./workspaceSearch";

describe("workspaceSearch utils", () => {
  it("joins root and relative paths using host separator", () => {
    expect(joinFsPath("C:\\repo\\jjdr\\", "src/App.tsx")).toBe(
      "C:\\repo\\jjdr\\src\\App.tsx"
    );
    expect(joinFsPath("/repo/jjdr/", "/src/App.tsx")).toBe(
      "/repo/jjdr/src/App.tsx"
    );
  });

  it("splits line text into matched and unmatched segments safely", () => {
    const segs = splitHighlightSegments("const Foo = foo + bar;", "foo", {
      useRegex: false,
      caseSensitive: false,
      wholeWord: false,
    });
    expect(segs).toEqual([
      { text: "const ", matched: false },
      { text: "Foo", matched: true },
      { text: " = ", matched: false },
      { text: "foo", matched: true },
      { text: " + bar;", matched: false },
    ]);

    const invalidRegex = splitHighlightSegments("hello [world", "[unclosed", {
      useRegex: true,
      caseSensitive: false,
      wholeWord: false,
    });
    expect(invalidRegex).toEqual([{ text: "hello [world", matched: false }]);
  });

  it("supports whole-word highlighting without matching partial identifiers", () => {
    const segs = splitHighlightSegments("alpha alpha_beta alpha", "alpha", {
      useRegex: false,
      caseSensitive: true,
      wholeWord: true,
    });
    expect(segs.filter((s) => s.matched)).toHaveLength(2);
  });
});
