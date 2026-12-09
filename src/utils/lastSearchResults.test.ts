import { describe, expect, it } from "vitest";
import {
  clearLastSearchSnapshot,
  setLastSearchSnapshot,
  stepLastSearchResult,
} from "./lastSearchResults";

describe("lastSearchResults", () => {
  it("steps forward and backward with wrap-around for F4 / Shift+F4", () => {
    clearLastSearchSnapshot();
    expect(stepLastSearchResult(1)).toBeNull();

    setLastSearchSnapshot({
      query: "foo",
      projectId: "p1",
      projectName: "jjdr",
      repoPath: "C:/repo",
      rootPath: "C:/repo",
      branch: "main",
      matches: [
        { relative_path: "a.ts", line: 10, col: 2, line_text: "foo()" },
        { relative_path: "b.ts", line: 20, col: 4, line_text: "bar(foo)" },
      ],
    });

    const first = stepLastSearchResult(1);
    expect(first?.index).toBe(1);
    expect(first?.match.relative_path).toBe("b.ts");

    const wrapped = stepLastSearchResult(1);
    expect(wrapped?.index).toBe(0);
    expect(wrapped?.match.relative_path).toBe("a.ts");

    const back = stepLastSearchResult(-1);
    expect(back?.index).toBe(1);
    clearLastSearchSnapshot();
  });
});
