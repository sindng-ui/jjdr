import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import {
  resolveSmartActiveWorktreeScope,
  toggleDocTerminalSplitMode,
} from "./docSplitWorkspace";

describe("docSplitWorkspace (Alt+W)", () => {
  beforeEach(() => {
    useUiStore.setState({
      viewMode: "radar",
      companionMode: false,
      docTerminalSplitMode: false,
      lastDocTarget: null,
      codeViewerTarget: null,
      markdownViewerTarget: null,
      attachedAddress: null,
      terminalDrawerOpen: false,
      selectedAddress: null,
      selectedCardKey: null,
      savedBoardFocus: null,
    });
    useAppStore.setState({
      projects: [
        {
          id: "p1",
          name: "jjdr",
          repo_path: "K:\\repo\\jjdr",
          default_branch: "main",
          default_agent: "gemini",
          group: "All",
          color: "#7c8cf8",
          bootstrap: {
            copy_files: [],
            setup_command: "",
          },
          verify_command: "",
        },
      ],
      worktreesByProject: {
        p1: [
          {
            path: "K:\\repo\\jjdr",
            head: "abc",
            branch: "main",
            is_main: true,
            is_bare: false,
            is_detached: false,
            is_merged: false,
            dirty_count: 0,
            added_lines: 0,
            deleted_lines: 0,
            changed_files: [],
            overlap_files: [],
          },
        ],
      },
    });
  });

  it("opens empty terminal drawer when entering Alt+W with no live sessions and restores lastDocTarget", () => {
    const mdTarget = {
      absolutePath: "K:\\repo\\jjdr\\README.md",
      relativePath: "README.md",
      projectName: "jjdr / main",
      rootPath: "K:\\repo\\jjdr",
    };
    useUiStore.getState().setMarkdownViewerTarget(mdTarget);
    useUiStore.getState().setMarkdownViewerTarget(null);
    expect(useUiStore.getState().lastDocTarget?.kind).toBe("markdown");

    const entered = toggleDocTerminalSplitMode();
    expect(entered).toBe(true);
    const ui = useUiStore.getState();
    expect(ui.docTerminalSplitMode).toBe(true);
    expect(ui.terminalDrawerOpen).toBe(true);
    expect(ui.markdownViewerTarget?.absolutePath).toBe(mdTarget.absolutePath);
  });

  it("exits Alt+W cleanly without leaving modal overlays while preserving lastDocTarget", () => {
    const codeTarget = {
      absolutePath: "K:\\repo\\jjdr\\src\\App.tsx",
      relativePath: "src/App.tsx",
      projectName: "jjdr / main",
      rootPath: "K:\\repo\\jjdr",
    };
    useUiStore.getState().setCodeViewerTarget(codeTarget);
    toggleDocTerminalSplitMode();
    expect(useUiStore.getState().docTerminalSplitMode).toBe(true);

    const exited = toggleDocTerminalSplitMode();
    expect(exited).toBe(false);
    const ui = useUiStore.getState();
    expect(ui.docTerminalSplitMode).toBe(false);
    expect(ui.codeViewerTarget).toBeNull();
    expect(ui.markdownViewerTarget).toBeNull();
    expect(ui.lastDocTarget?.kind).toBe("code");
  });

  it("switches mutually exclusively between CodeViewer and MarkdownViewer targets", () => {
    useUiStore.getState().setCodeViewerTarget({
      absolutePath: "K:\\repo\\jjdr\\src\\App.tsx",
      relativePath: "src/App.tsx",
      projectName: "jjdr / main",
      rootPath: "K:\\repo\\jjdr",
    });
    expect(useUiStore.getState().codeViewerTarget).not.toBeNull();

    useUiStore.getState().setMarkdownViewerTarget({
      absolutePath: "K:\\repo\\jjdr\\README.md",
      relativePath: "README.md",
      projectName: "jjdr / main",
      rootPath: "K:\\repo\\jjdr",
    });
    expect(useUiStore.getState().codeViewerTarget).toBeNull();
    expect(useUiStore.getState().markdownViewerTarget?.relativePath).toBe("README.md");
  });

  it("switches out of reviews view and expands companion mode on entry", () => {
    useUiStore.setState({ viewMode: "reviews", companionMode: true });
    const expand = vi.fn();
    toggleDocTerminalSplitMode(expand);
    expect(expand).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().viewMode).toBe("radar");
    expect(useUiStore.getState().docTerminalSplitMode).toBe(true);
  });

  it("resolves fallback project main worktree scope when no terminal is attached", () => {
    const scope = resolveSmartActiveWorktreeScope();
    expect(scope).not.toBeNull();
    expect(scope?.projectId).toBe("p1");
    expect(scope?.branch).toBe("main");
  });
});
