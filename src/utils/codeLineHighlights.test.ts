import { describe, expect, it } from "vitest";
import {
  applyViewportHtmlHighlight,
  buildCodeFindRegex,
  compileWordHighlightRegex,
} from "./codeLineHighlights";

describe("codeLineHighlights", () => {
  it("builds literal, whole-word, and regex find patterns safely", () => {
    const { regex, error } = buildCodeFindRegex("foo", {
      useRegex: false,
      caseSensitive: false,
      wholeWord: true,
    });
    expect(error).toBeNull();
    expect(regex?.test("const foo = 1")).toBe(true);
    expect(regex?.test("const foobar = 1")).toBe(false);

    const bad = buildCodeFindRegex("[unclosed", {
      useRegex: true,
      caseSensitive: false,
      wholeWord: false,
    });
    expect(bad.regex).toBeNull();
    expect(bad.error).toBeTruthy();
  });

  it("highlights text nodes without corrupting syntax highlight HTML tags", () => {
    const html = '<span class="tok-kw">const</span> <span class="tok-id">spanName</span> = 1;';
    const { regex } = buildCodeFindRegex("span", {
      useRegex: false,
      caseSensitive: false,
      wholeWord: false,
    });
    const out = applyViewportHtmlHighlight(html, regex, null);
    expect(out).toContain('<span class="tok-kw">');
    expect(out).toContain('<mark class="jjdr-code-find-mark">span</mark>Name');
  });

  it("supports precompiled word highlight regex without recompiling per line", () => {
    const html = '<span class="tok-id">player</span>.run();';
    const wordRe = compileWordHighlightRegex("player");
    expect(wordRe).not.toBeNull();
    const out = applyViewportHtmlHighlight(html, null, "player", wordRe);
    expect(out).toContain('<span class="jjdr-code-word-occ">player</span>');
    expect(compileWordHighlightRegex("123bad")).toBeNull();
  });
});
