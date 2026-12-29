import type { CodexYoloMode } from "../types/domain";

export type { CodexYoloMode };

export interface AgentOption {
  id: string;
  label: string;
  cmd: string;
  safeCmd: string;
  hint: string;
}

export const AGENT_OPTIONS: AgentOption[] = [
  {
    id: "agy",
    label: "Antigravity (agy)",
    cmd: "agy",
    safeCmd: "agy",
    hint: "Google Antigravity CLI (--dangerously-skip-permissions)",
  },
  {
    id: "claude",
    label: "Claude Code",
    cmd: "claude",
    safeCmd: "claude",
    hint: "Anthropic Claude CLI (--dangerously-skip-permissions --permission-mode bypassPermissions)",
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    cmd: "gemini",
    safeCmd: "gemini",
    hint: "Google Gemini CLI (-y)",
  },
  {
    id: "codex",
    label: "Codex",
    cmd: "codex --no-daemon --no-alt-screen",
    safeCmd: "codex --no-daemon --no-alt-screen",
    hint: "OpenAI Codex CLI (--no-daemon --no-alt-screen --approve-for-me)",
  },
];

export const RESUME_AGENT_OPTIONS: AgentOption[] = [
  {
    id: "agy",
    label: "Antigravity (agy)",
    cmd: "agy",
    safeCmd: "agy",
    hint: "New autonomous session",
  },
  {
    id: "agy-c",
    label: "agy --continue",
    cmd: "agy --continue",
    safeCmd: "agy --continue",
    hint: "Resume latest",
  },
  {
    id: "claude",
    label: "Claude Code",
    cmd: "claude",
    safeCmd: "claude",
    hint: "New autonomous session",
  },
  {
    id: "claude-c",
    label: "claude --continue",
    cmd: "claude --continue",
    safeCmd: "claude --continue",
    hint: "Resume latest",
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    cmd: "gemini",
    safeCmd: "gemini",
    hint: "New autonomous session",
  },
  {
    id: "codex",
    label: "Codex",
    cmd: "codex --no-daemon --no-alt-screen",
    safeCmd: "codex --no-daemon --no-alt-screen",
    hint: "New autonomous session",
  },
];

export function normalizeCodexYoloMode(
  raw: string | null | undefined
): CodexYoloMode {
  return raw === "workspace_write" ? "workspace_write" : "bypass";
}

export function parseAgentArgv(
  raw: string | null | undefined,
  fallback = "claude"
): string[] {
  const tokens = (raw ?? "").trim().split(/\s+/).filter(Boolean);
  if (tokens.length > 0) return tokens;
  return fallback.trim().split(/\s+/).filter(Boolean);
}

export function formatEffectiveCommand(
  cmd: string,
  autonomous: boolean,
  codexYoloMode: CodexYoloMode = "bypass"
): string {
  const parts = cmd.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  const bin = parts[0].toLowerCase();
  const out =
    bin === "codex"
      ? (() => {
          const next: string[] = [];
          let seenApprove = false;
          let seenNoAltScreen = false;
          for (let i = 0; i < parts.length; i += 1) {
            const tok = parts[i];
            if (i > 0 && tok.toLowerCase().startsWith("--dangerously-")) {
              if (autonomous && !seenApprove) {
                next.push("--approve-for-me");
                seenApprove = true;
              }
              continue;
            }
            if (i > 0 && tok === "--approve-for-me") {
              if (!autonomous || seenApprove) continue;
              seenApprove = true;
            }
            if (i > 0 && tok === "--no-alt-screen") {
              if (seenNoAltScreen) continue;
              seenNoAltScreen = true;
            }
            next.push(tok);
          }
          if (!next.includes("--no-daemon")) {
            next.push("--no-daemon");
          }
          if (!seenNoAltScreen) {
            const idx = next.indexOf("--no-daemon");
            if (idx >= 0) {
              next.splice(idx + 1, 0, "--no-alt-screen");
            } else {
              next.push("--no-alt-screen");
            }
          }
          return next;
        })()
      : [...parts];

  if (autonomous) {
    if (bin === "agy") {
      if (!out.includes("--dangerously-skip-permissions")) {
        out.push("--dangerously-skip-permissions");
      }
    } else if (bin === "claude") {
      if (!out.includes("--dangerously-skip-permissions")) {
        out.push("--dangerously-skip-permissions");
      }
      if (
        !out.some(
          (arg) =>
            arg === "--permission-mode" || arg.startsWith("--permission-mode=")
        )
      ) {
        out.push("--permission-mode", "bypassPermissions");
      }
    } else if (bin === "gemini" && !out.includes("-y") && !out.includes("--yolo")) {
      out.push("-y");
    } else if (bin === "codex") {
      const hasApprove =
        out.includes("--approve-for-me") || out.includes("--yolo");
      if (codexYoloMode === "workspace_write") {
        if (!hasApprove) {
          const hasSandbox = out.some(
            (arg) =>
              arg === "--sandbox" ||
              arg === "-s" ||
              arg.startsWith("--sandbox=")
          );
          if (!hasSandbox) {
            out.push("--sandbox", "workspace-write");
          }
          const hasApproval = out.some(
            (arg) =>
              arg === "--ask-for-approval" ||
              arg === "-a" ||
              arg.startsWith("--ask-for-approval=")
          );
          if (!hasApproval) {
            out.push("--ask-for-approval", "never");
          }
        }
      } else if (!hasApprove) {
        out.push("--approve-for-me");
      }
    }
  }
  return out.join(" ");
}

export const DEFAULT_PROJECT_GROUPS = ["Default", "Work", "Side", "Personal"];

export const BRANCH_PREFIXES = ["feat/", "fix/", "refactor/", "chore/"];
