import { describe, expect, it } from "vitest";
import {
  MAX_MD_NAV_HISTORY,
  classifyMarkdownHref,
  computeRelativeDisplayPath,
  parseLineFragment,
  pushMarkdownNavHistory,
  resolveRelativeFsPath,
  type MarkdownNavEntry,
} from "./markdownLinkResolver";

describe("markdownLinkResolver", () => {
  const winCur = "K:\\Antigravity_Projects\\gitbase\\jjdr\\docs\\app_map\\backend_team.md";
  const winRoot = "K:\\Antigravity_Projects\\gitbase\\jjdr";

  it("classifies hash anchors and external links", () => {
    expect(classifyMarkdownHref("#section-1", winCur, winRoot)).toEqual({
      kind: "anchor",
      headingId: "section-1",
    });
    expect(classifyMarkdownHref("https://github.com/org/repo", winCur, winRoot)).toEqual({
      kind: "external",
      url: "https://github.com/org/repo",
    });
    expect(classifyMarkdownHref("mailto:dev@example.com", winCur, winRoot)).toEqual({
      kind: "external",
      url: "mailto:dev@example.com",
    });
  });

  it("blocks dangerous and unknown schemes", () => {
    expect(classifyMarkdownHref("javascript:alert(1)", winCur, winRoot).kind).toBe("blocked");
    expect(classifyMarkdownHref("data:text/html,hi", winCur, winRoot).kind).toBe("blocked");
    expect(classifyMarkdownHref("vbscript:msgbox(1)", winCur, winRoot).kind).toBe("blocked");
    expect(classifyMarkdownHref("customproto://foo", winCur, winRoot).kind).toBe("blocked");
  });

  it("resolves sibling, parent, and heading-anchored markdown links on Windows", () => {
    const sibling = classifyMarkdownHref("./frontend_team.md#overview", winCur, winRoot);
    expect(sibling).toEqual({
      kind: "local_file",
      candidatePaths: [
        "K:\\Antigravity_Projects\\gitbase\\jjdr\\docs\\app_map\\frontend_team.md",
      ],
      isMarkdown: true,
      headingId: "overview",
      initialLine: undefined,
    });

    const parent = classifyMarkdownHref("../../APP_MAP.md", winCur, winRoot);
    expect(parent).toEqual({
      kind: "local_file",
      candidatePaths: ["K:\\Antigravity_Projects\\gitbase\\jjdr\\APP_MAP.md"],
      isMarkdown: true,
      headingId: undefined,
      initialLine: undefined,
    });
  });

  it("includes rootPath fallback for bare repo-relative markdown links and decodes spaces", () => {
    const res = classifyMarkdownHref("docs/My%20Guide.md#step-2", winCur, winRoot);
    expect(res).toEqual({
      kind: "local_file",
      candidatePaths: [
        "K:\\Antigravity_Projects\\gitbase\\jjdr\\docs\\app_map\\docs\\My Guide.md",
        "K:\\Antigravity_Projects\\gitbase\\jjdr\\docs\\My Guide.md",
      ],
      isMarkdown: true,
      headingId: "step-2",
      initialLine: undefined,
    });
  });

  it("resolves root-relative `/docs/...` links against rootPath", () => {
    const res = classifyMarkdownHref("/docs/UI_SCENARIOS.md", winCur, winRoot);
    expect(res).toEqual({
      kind: "local_file",
      candidatePaths: ["K:\\Antigravity_Projects\\gitbase\\jjdr\\docs\\UI_SCENARIOS.md"],
      isMarkdown: true,
      headingId: undefined,
      initialLine: undefined,
    });
  });

  it("resolves file:// URLs with line numbers for code files", () => {
    const res = classifyMarkdownHref(
      "file:///K:/Antigravity_Projects/gitbase/jjdr/src/App.tsx#L42-L50",
      winCur,
      winRoot
    );
    expect(res).toEqual({
      kind: "local_file",
      candidatePaths: ["K:\\Antigravity_Projects\\gitbase\\jjdr\\src\\App.tsx"],
      isMarkdown: false,
      headingId: undefined,
      initialLine: 42,
    });
  });

  it("resolves POSIX paths cleanly", () => {
    const cur = "/home/user/repo/docs/guide.md";
    const root = "/home/user/repo";
    const res = classifyMarkdownHref("../src/main.ts#L15", cur, root);
    expect(res).toEqual({
      kind: "local_file",
      candidatePaths: ["/home/user/repo/src/main.ts"],
      isMarkdown: false,
      headingId: undefined,
      initialLine: 15,
    });
  });

  it("parses line fragments and computes relative display paths", () => {
    expect(parseLineFragment("L12")).toBe(12);
    expect(parseLineFragment("L12-L40")).toBe(12);
    expect(parseLineFragment("45")).toBe(45);
    expect(parseLineFragment("overview")).toBeUndefined();

    expect(
      computeRelativeDisplayPath(
        "K:\\Antigravity_Projects\\gitbase\\jjdr\\docs\\UI_SCENARIOS.md",
        winRoot
      )
    ).toBe("docs/UI_SCENARIOS.md");
    expect(computeRelativeDisplayPath("D:\\other\\notes.md", winRoot)).toBe("notes.md");
    expect(resolveRelativeFsPath("C:\\repo\\docs", "..\\README.md")).toBe("C:\\repo\\README.md");
  });

  it("bounds navigation history to MAX_MD_NAV_HISTORY and truncates forward entries", () => {
    const makeEntry = (i: number): MarkdownNavEntry => ({
      target: {
        absolutePath: `C:\\repo\\doc${i}.md`,
        relativePath: `doc${i}.md`,
        projectName: "repo",
        rootPath: "C:\\repo",
      },
      scrollTop: i * 10,
    });

    let stack: MarkdownNavEntry[] = [];
    let index = -1;
    for (let i = 0; i < MAX_MD_NAV_HISTORY + 5; i++) {
      const next = pushMarkdownNavHistory(stack, index, makeEntry(i));
      stack = next.stack;
      index = next.index;
    }
    expect(stack.length).toBe(MAX_MD_NAV_HISTORY);
    expect(index).toBe(MAX_MD_NAV_HISTORY - 1);
    expect(stack[0].target.relativePath).toBe("doc5.md");

    // Go back 3 steps and push a new entry -> forward entries truncated
    const branched = pushMarkdownNavHistory(stack, index - 3, makeEntry(999));
    expect(branched.stack.length).toBe(MAX_MD_NAV_HISTORY - 2);
    expect(branched.stack[branched.index].target.relativePath).toBe("doc999.md");
  });
});
