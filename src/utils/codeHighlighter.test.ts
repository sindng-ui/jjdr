import { describe, expect, it } from "vitest";
import { detectCodeLanguage, highlightCodeLine } from "./codeHighlighter";

describe("codeHighlighter", () => {
  it("detects common source languages by file extension", () => {
    expect(detectCodeLanguage("src/engine/Render.cpp")).toBe("cpp");
    expect(detectCodeLanguage("src-tauri/src/lib.rs")).toBe("rust");
    expect(detectCodeLanguage("src/App.tsx")).toBe("typescript");
    expect(detectCodeLanguage("package.json")).toBe("json");
    expect(detectCodeLanguage("Cargo.toml")).toBe("toml");
    expect(detectCodeLanguage("notes.unknown")).toBe("plain");
  });

  it("highlights keywords, strings, and comments while escaping HTML safely", () => {
    const cpp = highlightCodeLine('const char* s = "<script>"; // note', "cpp");
    expect(cpp).toContain('class="cv-keyword">const</span>');
    expect(cpp).toContain('class="cv-string">&quot;&lt;script&gt;&quot;</span>');
    expect(cpp).toContain('class="cv-comment">// note</span>');
    expect(cpp).not.toContain("<script>");

    const preproc = highlightCodeLine("#include <vector>", "cpp");
    expect(preproc).toContain('class="cv-preproc"');
    expect(preproc).toContain("&lt;vector&gt;");
  });

  it("highlights JSON/YAML keys in O(1) lookahead and falls back cleanly on huge lines", () => {
    const jsonLine = '  "name" : "jjdr", "count": 42';
    const jsonHtml = highlightCodeLine(jsonLine, "json");
    expect(jsonHtml).toContain('class="cv-prop">&quot;name&quot;</span>');
    expect(jsonHtml).toContain('class="cv-prop">&quot;count&quot;</span>');
    expect(jsonHtml).toContain('class="cv-string">&quot;jjdr&quot;</span>');

    const yamlLine = "service_name : jjdr";
    const yamlHtml = highlightCodeLine(yamlLine, "yaml");
    expect(yamlHtml).toContain('class="cv-prop">service_name</span>');

    const hugeLine = `"${"a".repeat(4500)}"<tag>`;
    const hugeHtml = highlightCodeLine(hugeLine, "json");
    expect(hugeHtml).not.toContain('class="cv-string"');
    expect(hugeHtml).toContain("&lt;tag&gt;");
  });
});
