import { describe, expect, it } from "vitest";
import {
  formatEffectiveCommand,
  normalizeCodexYoloMode,
  parseAgentArgv,
} from "./agents";

describe("formatEffectiveCommand", () => {
  it("applies default autonomous (YOLO) flags for agy, claude, gemini, and codex", () => {
    expect(formatEffectiveCommand("agy", true)).toBe(
      "agy --dangerously-skip-permissions"
    );
    expect(formatEffectiveCommand("agy --continue", true)).toBe(
      "agy --continue --dangerously-skip-permissions"
    );
    expect(formatEffectiveCommand("claude", true)).toBe(
      "claude --dangerously-skip-permissions --permission-mode bypassPermissions"
    );
    expect(formatEffectiveCommand("claude --continue", true)).toBe(
      "claude --continue --dangerously-skip-permissions --permission-mode bypassPermissions"
    );
    expect(formatEffectiveCommand("gemini", true)).toBe("gemini -y");
    expect(formatEffectiveCommand("codex", true)).toBe(
      "codex --no-daemon --no-alt-screen --approve-for-me"
    );
    expect(
      formatEffectiveCommand(
        "codex --no-daemon --dangerously-bypass-approvals-and-sandbox",
        true
      )
    ).toBe("codex --no-daemon --no-alt-screen --approve-for-me");
    expect(
      formatEffectiveCommand(
        "codex --no-daemon --no-alt-screen --no-alt-screen",
        true
      )
    ).toBe("codex --no-daemon --no-alt-screen --approve-for-me");
  });

  it("supports codex workspace_write YOLO mode for corporate managed policy compatibility", () => {
    expect(formatEffectiveCommand("codex", true, "workspace_write")).toBe(
      "codex --no-daemon --no-alt-screen --sandbox workspace-write --ask-for-approval never"
    );
    expect(
      formatEffectiveCommand("codex --no-daemon --sandbox read-only", true, "workspace_write")
    ).toBe(
      "codex --no-daemon --no-alt-screen --sandbox read-only --ask-for-approval never"
    );
    expect(
      formatEffectiveCommand("codex --yolo", true, "workspace_write")
    ).toBe("codex --yolo --no-daemon --no-alt-screen");
  });

  it("does not duplicate existing flags and respects autonomous=false", () => {
    expect(formatEffectiveCommand("gemini -y", true)).toBe("gemini -y");
    expect(
      formatEffectiveCommand(
        "claude --dangerously-skip-permissions --permission-mode=acceptEdits",
        true
      )
    ).toBe("claude --dangerously-skip-permissions --permission-mode=acceptEdits");
    expect(formatEffectiveCommand("agy", false)).toBe("agy");
    expect(formatEffectiveCommand("codex", false)).toBe(
      "codex --no-daemon --no-alt-screen"
    );
    expect(
      formatEffectiveCommand("codex --dangerously-bypass-approvals-and-sandbox", false)
    ).toBe("codex --no-daemon --no-alt-screen");
    expect(formatEffectiveCommand("codex", false, "workspace_write")).toBe(
      "codex --no-daemon --no-alt-screen"
    );
  });
});

describe("parseAgentArgv & normalizeCodexYoloMode", () => {
  it("splits multi-token agent defaults cleanly and falls back when empty", () => {
    expect(parseAgentArgv("codex --no-daemon")).toEqual(["codex", "--no-daemon"]);
    expect(parseAgentArgv("  claude   --continue  ")).toEqual([
      "claude",
      "--continue",
    ]);
    expect(parseAgentArgv("", "codex --no-daemon")).toEqual([
      "codex",
      "--no-daemon",
    ]);
    expect(parseAgentArgv(undefined)).toEqual(["claude"]);
  });

  it("normalizes unknown codex YOLO modes to bypass", () => {
    expect(normalizeCodexYoloMode("workspace_write")).toBe("workspace_write");
    expect(normalizeCodexYoloMode("bypass")).toBe("bypass");
    expect(normalizeCodexYoloMode(undefined)).toBe("bypass");
    expect(normalizeCodexYoloMode("invalid")).toBe("bypass");
  });
});
