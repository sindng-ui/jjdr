import { describe, expect, it } from "vitest";
import {
  isMarkdownFile,
  renderMarkdownDocument,
  renderMarkdownToHtml,
} from "./markdownRenderer";

describe("markdownRenderer", () => {
  it("renders headings, tables, code blocks, alerts, and task lists", () => {
    const sample = [
      "# Hello World",
      "",
      "> [!TIP]",
      "> Fast viewer",
      "",
      "| Col A | Col B |",
      "| :--- | ---: |",
      "| **bold** | `code` |",
      "",
      "- [x] Done",
      "- [ ] Todo",
      "",
      "```ts",
      "const x = 1 < 2;",
      "```",
    ].join("\n");

    const res = renderMarkdownDocument(sample);
    expect(res.html).toContain('<h1 id="hello-world">Hello World</h1>');
    expect(res.html).toContain("md-alert-tip");
    expect(res.html).toContain("<table>");
    expect(res.html).toContain("<strong>bold</strong>");
    expect(res.html).toContain("<code>code</code>");
    expect(res.html).toContain('type="checkbox"');
    expect(res.html).toContain("checked");
    expect(res.html).toContain("&lt;");
    expect(res.headings).toEqual([
      { id: "hello-world", text: "Hello World", level: 1 },
    ]);
  });

  it("preserves nested 2-level and 3-level checkbox indentation like GitHub", () => {
    const nested = [
      "- [x] Parent task 1",
      "  - [ ] Child task 1a",
      "    - [x] Grandchild task",
      "  - Regular nested bullet",
      "- [ ] Parent task 2",
    ].join("\n");

    const html = renderMarkdownToHtml(nested);
    // Must contain nested <ul> inside <li> rather than flattening into a 1D list!
    const ulCount = (html.match(/<ul>/g) ?? []).length;
    expect(ulCount).toBe(3);
    expect(html).toContain('class="md-task-item"');
    expect(html).toContain("Child task 1a");
    expect(html).toContain("Grandchild task");
  });

  it("renders safe inline HTML tags (<a>, <details>, <kbd>) while blocking XSS", () => {
    const md = [
      'Click <a href="https://example.com/docs" title="Docs">Documentation</a> now.',
      "",
      "<details><summary>More info</summary>",
      "",
      "Hidden **markdown** inside details with <kbd>Ctrl</kbd>+<kbd>F</kbd>",
      "",
      "</details>",
      "",
      `<script>alert(1)</script> <img src=x onerror=alert(2)>`,
      "",
      `[click](javascript:alert(3)) <a href="javascript:alert(4)">bad</a>`,
    ].join("\n");

    const html = renderMarkdownToHtml(md);
    expect(html).toContain('<a href="https://example.com/docs"');
    expect(html).toContain("<details>");
    expect(html).toContain("<summary>More info</summary>");
    expect(html).toContain("<kbd>Ctrl</kbd>");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("onerror=");
    expect(html).not.toContain("javascript:");
  });

  it("extracts mermaid blocks separately and marks local relative images", () => {
    const md = [
      "# Architecture",
      "",
      "```mermaid",
      "flowchart TD",
      "  A[Start] --> B[End]",
      "```",
      "",
      "![Arch](./assets/arch.png)",
    ].join("\n");

    const res = renderMarkdownDocument(md);
    expect(res.mermaidBlocks).toEqual(["flowchart TD\n  A[Start] --> B[End]"]);
    expect(res.html).toContain('class="md-mermaid-slot" data-mermaid-idx="0"');
    expect(res.html).toContain('data-local-img-src="./assets/arch.png"');
  });

  it("generates unique heading slugs for TOC navigation", () => {
    const md = "# Setup\n\n## Setup\n\n### API Overview\n";
    const res = renderMarkdownDocument(md);
    expect(res.headings).toEqual([
      { id: "setup", text: "Setup", level: 1 },
      { id: "setup-1", text: "Setup", level: 2 },
      { id: "api-overview", text: "API Overview", level: 3 },
    ]);
  });

  it("detects markdown file extensions accurately", () => {
    expect(isMarkdownFile("README.md")).toBe(true);
    expect(isMarkdownFile("docs/GUIDE.MDX")).toBe(true);
    expect(isMarkdownFile("src/App.tsx")).toBe(false);
  });
});
