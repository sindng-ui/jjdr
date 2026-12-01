import { describe, expect, it } from "vitest";
import { findMatchRangesInText } from "./markdownFind";

describe("markdownFind", () => {
  it("finds case-insensitive non-overlapping matches", () => {
    const ranges = findMatchRangesInText(
      "Alpha beta ALPHA alphaa",
      "alpha",
      false
    );
    expect(ranges).toEqual([
      { start: 0, end: 5 },
      { start: 11, end: 16 },
      { start: 17, end: 22 },
    ]);
  });

  it("respects caseSensitive flag", () => {
    const ranges = findMatchRangesInText("Foo foo FOO Foo", "Foo", true);
    expect(ranges).toEqual([
      { start: 0, end: 3 },
      { start: 12, end: 15 },
    ]);
  });

  it("handles empty query safely", () => {
    expect(findMatchRangesInText("hello world", "", false)).toEqual([]);
  });
});
