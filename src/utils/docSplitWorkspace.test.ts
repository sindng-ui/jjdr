import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import {
  closeDocTerminalSplitMode,
  handleDocSplitEscape,
  resolveSmartActiveWorktreeScope,
  toggleDocTerminalSplitMode,
  toggleFlowWorkspaceSplitMode,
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

  it("opens empty terminal drawer on Alt+W without auto-restoring lastDocTarget (always lands on workspace home)", () => {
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
    expect(ui.markdownViewerTarget).toBeNull();
    expect(ui.codeViewerTarget).toBeNull();
  });

  it("opens on workspace home when re-entering Alt+W after opening and closing a file", () => {
    const codeTarget = {
      absolutePath: "K:\\repo\\jjdr\\src\\App.tsx",
      relativePath: "src/App.tsx",
      projectName: "jjdr / main",
      rootPath: "K:\\repo\\jjdr",
    };
    toggleDocTerminalSplitMode();
    useUiStore.getState().setCodeViewerTarget(codeTarget);
    expect(useUiStore.getState().codeViewerTarget?.relativePath).toBe("src/App.tsx");

    expect(toggleDocTerminalSplitMode()).toBe(false);
    expect(useUiStore.getState().docTerminalSplitMode).toBe(false);
    expect(useUiStore.getState().codeViewerTarget).toBeNull();

    expect(toggleDocTerminalSplitMode()).toBe(true);
    const ui = useUiStore.getState();
    expect(ui.docTerminalSplitMode).toBe(true);
    expect(ui.codeViewerTarget).toBeNull();
    expect(ui.markdownViewerTarget).toBeNull();
  });

  it("keeps an already-open modal viewer docked when entering Alt+W directly from the viewer", () => {
    const codeTarget = {
      absolutePath: "K:\\repo\\jjdr\\src\\App.tsx",
      relativePath: "src/App.tsx",
      projectName: "jjdr / main",
      rootPath: "K:\\repo\\jjdr",
    };
    useUiStore.getState().setCodeViewerTarget(codeTarget);
    expect(toggleDocTerminalSplitMode()).toBe(true);
    expect(useUiStore.getState().docTerminalSplitMode).toBe(true);
    expect(useUiStore.getState().codeViewerTarget?.absolutePath).toBe(codeTarget.absolutePath);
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

  it("handles layered Escape: closes open code/markdown doc back to workspace home, then exits Alt+W", () => {
    expect(handleDocSplitEscape()).toBe("inactive");

    toggleDocTerminalSplitMode();
    useUiStore.getState().setCodeViewerTarget({
      absolutePath: "K:\\repo\\jjdr\\src\\App.tsx",
      relativePath: "src/App.tsx",
      projectName: "jjdr / main",
      rootPath: "K:\\repo\\jjdr",
    });

    // 1st Esc: returns from CodeViewer to workspace home
    expect(handleDocSplitEscape()).toBe("closed_doc");
    expect(useUiStore.getState().codeViewerTarget).toBeNull();
    expect(useUiStore.getState().docTerminalSplitMode).toBe(true);

    // Open Markdown doc, 1st Esc returns to workspace home
    useUiStore.getState().setMarkdownViewerTarget({
      absolutePath: "K:\\repo\\jjdr\\README.md",
      relativePath: "README.md",
      projectName: "jjdr / main",
      rootPath: "K:\\repo\\jjdr",
    });
    expect(handleDocSplitEscape()).toBe("closed_doc");
    expect(useUiStore.getState().markdownViewerTarget).toBeNull();
    expect(useUiStore.getState().docTerminalSplitMode).toBe(true);

    // 2nd Esc on workspace home: exits Alt+W split mode
    expect(handleDocSplitEscape()).toBe("exited_split");
    expect(useUiStore.getState().docTerminalSplitMode).toBe(false);
  });

  it("yields Escape to internal viewer sub-overlays before closing the inline document", () => {
    toggleDocTerminalSplitMode();
    useUiStore.getState().setCodeViewerTarget({
      absolutePath: "K:\\repo\\jjdr\\src\\App.tsx",
      relativePath: "src/App.tsx",
      projectName: "jjdr / main",
      rootPath: "K:\\repo\\jjdr",
    });

    vi.stubGlobal("document", {
      querySelector: vi.fn((sel: string) =>
        sel.includes("data-viewer-find-open") ? ({} as Element) : null
      ),
    });
    try {
      expect(handleDocSplitEscape()).toBe("yield_suboverlay");
      expect(useUiStore.getState().codeViewerTarget).not.toBeNull();
      expect(useUiStore.getState().docTerminalSplitMode).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }

    useUiStore.getState().setMarkdownViewerTarget({
      absolutePath: "K:\\repo\\jjdr\\README.md",
      relativePath: "README.md",
      projectName: "jjdr / main",
      rootPath: "K:\\repo\\jjdr",
    });
    vi.stubGlobal("document", {
      querySelector: vi.fn((sel: string) =>
        sel.includes("data-md-find-open") ? ({} as Element) : null
      ),
    });
    try {
      expect(handleDocSplitEscape()).toBe("yield_suboverlay");
      expect(useUiStore.getState().markdownViewerTarget).not.toBeNull();
      expect(useUiStore.getState().docTerminalSplitMode).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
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

  it("shows toast when Alt+Shift+W is pressed on a non-Flow worktree and closes split via closeDocTerminalSplitMode", () => {
    useFlowStore.setState({ flowsByWorktree: {}, activeFlowWorkspace: null });
    expect(toggleFlowWorkspaceSplitMode()).toBe(false);
    expect(useUiStore.getState().docTerminalSplitMode).toBe(false);

    toggleDocTerminalSplitMode();
    expect(useUiStore.getState().docTerminalSplitMode).toBe(true);
    closeDocTerminalSplitMode();
    expect(useUiStore.getState().docTerminalSplitMode).toBe(false);
  });
});
