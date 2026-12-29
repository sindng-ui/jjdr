import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalInfo } from "../types/domain";
import { useAppStore } from "../store/useAppStore";

const {
  sendTerminalKeysMock,
  submitAiTerminalEnterMock,
  requestPreviewRefreshMock,
} = vi.hoisted(() => ({
  sendTerminalKeysMock: vi.fn().mockResolvedValue(undefined),
  submitAiTerminalEnterMock: vi.fn().mockResolvedValue(undefined),
  requestPreviewRefreshMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../services/tauriBridge", () => ({
  sendTerminalKeys: sendTerminalKeysMock,
  submitAiTerminalEnter: submitAiTerminalEnterMock,
  requestPreviewRefresh: requestPreviewRefreshMock,
}));

import {
  CODEX_SUBMIT_SETTLE_MS,
  DEFAULT_AI_SUBMIT_SETTLE_MS,
  ensureAiPromptSubmitted,
  hasActiveAiWorkingPreview,
  hasExplicitlyEmptyComposer,
  isPromptLikelyStillInComposer,
  SECOND_SUBMIT_CHECK_DELAY_MS,
  shouldSendAiSubmitFollowup,
} from "./aiSubmitGuard";

function mkTerm(
  agent: string,
  overrides: Partial<TerminalInfo> = {}
): TerminalInfo {
  return {
    address: `t-${agent}`,
    name: `t-${agent}`,
    labels: { "jjdr.agent": agent, "jjdr.worktree": "k:/repo" },
    argv: [agent],
    cwd: "K:\\repo",
    state: "live",
    created_ms: 1000,
    screen: "",
    cols: 120,
    rows: 40,
    turn: 0,
    title: agent,
    keep: true,
    status: { state: "idle" },
    ...overrides,
  };
}

describe("aiSubmitGuard", () => {
  beforeEach(() => {
    sendTerminalKeysMock.mockClear();
    submitAiTerminalEnterMock.mockClear();
    requestPreviewRefreshMock.mockClear();
    useAppStore.setState({
      terminals: {},
      previews: {},
    });
  });

  it("detects live working previews across Codex, Gemini, Claude, and Agy", () => {
    expect(hasActiveAiWorkingPreview(["Working (12s · esc to interrupt)"])).toBe(
      true
    );
    expect(
      hasActiveAiWorkingPreview(["⠋ Thinking... (esc to cancel, 2s)"])
    ).toBe(true);
    expect(hasActiveAiWorkingPreview(["⊶ Shell running tests"])).toBe(true);
    expect(
      hasActiveAiWorkingPreview([
        "› Use skill plan - read .jjdr-flow/prompt-latest.md",
        "? for shortcuts · 95% context left",
      ])
    ).toBe(false);
  });

  it("detects unsubmitted prompt still sitting in the CLI composer", () => {
    const prompt =
      "Use skill my-plan - read .jjdr-flow/prompt-latest.md (plan) and save final output to .jjdr-flow/01-plan.md.";
    expect(
      isPromptLikelyStillInComposer(
        [
          "› Use skill my-plan - read .jjdr-flow/prompt-latest.md (plan)",
          "",
          "? for shortcuts · 98% context left",
        ],
        prompt
      )
    ).toBe(true);
    expect(
      isPromptLikelyStillInComposer(
        ["› Ask Codex anything", "? for shortcuts · 98% context left"],
        prompt
      )
    ).toBe(false);
    expect(
      isPromptLikelyStillInComposer(
        ["│ > Type your message or @path/to/file │"],
        prompt
      )
    ).toBe(false);
  });

  it("blocks follow-up Enter for plain shells, running/blocked/error terminals, incremented turns, and security warnings", () => {
    const prompt = "Read .jjdr-flow/prompt-latest.md (plan) and follow it.";
    expect(
      shouldSendAiSubmitFollowup({
        term: mkTerm("pwsh"),
        previewLines: [],
        prevTurn: 0,
        sentText: prompt,
        requirePreviewEvidence: false,
      })
    ).toBe(false);

    expect(
      shouldSendAiSubmitFollowup({
        term: mkTerm("codex", { status: { state: "working" } }),
        previewLines: [],
        prevTurn: 0,
        sentText: prompt,
        requirePreviewEvidence: false,
      })
    ).toBe(false);

    expect(
      shouldSendAiSubmitFollowup({
        term: mkTerm("gemini", { turn: 1 }),
        previewLines: [],
        prevTurn: 0,
        sentText: prompt,
        requirePreviewEvidence: false,
      })
    ).toBe(false);

    expect(
      shouldSendAiSubmitFollowup({
        term: mkTerm("codex", {
          status: { state: "blocked", kind: "permission", msg: "Allow edit?" },
        }),
        previewLines: ["Would you like to make this edit?"],
        prevTurn: 0,
        sentText: prompt,
        requirePreviewEvidence: false,
      })
    ).toBe(false);

    expect(
      shouldSendAiSubmitFollowup({
        term: mkTerm("claude"),
        previewLines: ["Critical security warning: untrusted command flags"],
        prevTurn: 0,
        sentText: prompt,
        requirePreviewEvidence: false,
      })
    ).toBe(false);
  });

  it("sends 1 conditional follow-up Enter for idle Codex/Gemini and skips 2nd when AI starts working", async () => {
    const codex = mkTerm("codex");
    const gemini = mkTerm("gemini");
    useAppStore.setState({
      terminals: { "t-codex": codex, "t-gemini": gemini },
      previews: {},
    });

    const delays: number[] = [];
    let callCount = 0;
    const fakeSleep = async (ms: number) => {
      delays.push(ms);
      callCount += 1;
      // After 1st follow-up enter is sent, simulate Codex transitioning to working
      if (callCount >= 3) {
        useAppStore.setState({
          terminals: {
            ...useAppStore.getState().terminals,
            "t-codex": mkTerm("codex", { status: { state: "working" } }),
          },
        });
      }
    };

    await ensureAiPromptSubmitted(
      "t-codex",
      "Use skill plan - read .jjdr-flow/prompt-latest.md",
      0,
      { sleep: fakeSleep }
    );
    expect(submitAiTerminalEnterMock).toHaveBeenCalledTimes(1);
    expect(submitAiTerminalEnterMock).toHaveBeenCalledWith("t-codex", true);
    expect(sendTerminalKeysMock).not.toHaveBeenCalled();
    expect(delays[0] + delays[1]).toBe(CODEX_SUBMIT_SETTLE_MS);
    expect(delays[2] + delays[3]).toBe(SECOND_SUBMIT_CHECK_DELAY_MS);

    // Gemini idle with composer still visible on 2nd check gets at most 2 plain Enters (flushPasteBurst=false)
    submitAiTerminalEnterMock.mockClear();
    const gemDelays: number[] = [];
    useAppStore.setState({
      previews: {
        "t-gemini": {
          address: "t-gemini",
          updated_ms: 1000,
          lines: [
            "│ > Read .jjdr-flow/prompt-latest.md (plan) and follow it. │",
          ],
        },
      },
    });
    await ensureAiPromptSubmitted(
      "t-gemini",
      "Read .jjdr-flow/prompt-latest.md (plan) and follow it.",
      0,
      {
        sleep: async (ms) => {
          gemDelays.push(ms);
        },
      }
    );
    expect(gemDelays[0] + gemDelays[1]).toBe(DEFAULT_AI_SUBMIT_SETTLE_MS);
    expect(submitAiTerminalEnterMock).toHaveBeenCalledTimes(2);
    expect(submitAiTerminalEnterMock).toHaveBeenNthCalledWith(
      1,
      "t-gemini",
      false
    );
    expect(submitAiTerminalEnterMock).toHaveBeenNthCalledWith(
      2,
      "t-gemini",
      false
    );
  });

  it("sends 0 follow-up Enters for Claude/Agy when already running or plain shell", async () => {
    useAppStore.setState({
      terminals: {
        "t-claude": mkTerm("claude", { status: { state: "working" } }),
        "t-agy": mkTerm("agy", { status: { state: "running" } }),
        "t-pwsh": mkTerm("pwsh"),
      },
    });
    const instantSleep = async () => {};
    await ensureAiPromptSubmitted("t-claude", "hello", 0, {
      sleep: instantSleep,
    });
    await ensureAiPromptSubmitted("t-agy", "hello", 0, { sleep: instantSleep });
    await ensureAiPromptSubmitted("t-pwsh", "dir", 0, { sleep: instantSleep });
    expect(submitAiTerminalEnterMock).not.toHaveBeenCalled();
    expect(sendTerminalKeysMock).not.toHaveBeenCalled();
  });

  it("returns false when an empty composer or placeholder appears below echoed transcript history", () => {
    expect(
      isPromptLikelyStillInComposer(
        [
          "› Read .jjdr-flow/prompt-latest.md (plan) and follow it.",
          "Done! Plan written.",
          "╭───────────────────────────╮",
          "│ ›                         │",
          "╰───────────────────────────╯",
        ],
        "Read .jjdr-flow/prompt-latest.md (plan) and follow it."
      )
    ).toBe(false);

    expect(
      isPromptLikelyStillInComposer(
        [
          "> Use skill plan - read .jjdr-flow/prompt-latest.md",
          "Ask Codex anything...",
        ],
        "Use skill plan - read .jjdr-flow/prompt-latest.md"
      )
    ).toBe(false);
  });

  it("cancels an earlier in-flight submit guard when a newer dispatch targets the same terminal", async () => {
    useAppStore.setState({
      terminals: { "t-codex": mkTerm("codex") },
      previews: {},
    });

    const resolvers: Array<() => void> = [];
    const deferredSleep = () =>
      new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });

    const first = ensureAiPromptSubmitted("t-codex", "first prompt", 0, {
      sleep: deferredSleep,
    });
    // Start a second dispatch before the first finishes sleeping
    const second = ensureAiPromptSubmitted("t-codex", "second prompt", 0, {
      sleep: async () => {},
    });
    await second;
    expect(submitAiTerminalEnterMock).toHaveBeenCalledTimes(1);

    // Unblock the first (now superseded) guard — it must abort with 0 extra keys
    while (resolvers.length > 0) {
      resolvers.shift()?.();
    }
    await first;
    expect(submitAiTerminalEnterMock).toHaveBeenCalledTimes(1);
  });

  it("blocks 1st follow-up Enter when composer is already empty/placeholder, or permission/trust prompt is visible, and swallows key errors", async () => {
    const prompt = "Read .jjdr-flow/prompt-latest.md (plan) and follow it.";
    expect(
      hasExplicitlyEmptyComposer([
        "╭────────────────────────╮",
        "│ ›                      │",
        "╰────────────────────────╯",
        "? for shortcuts",
      ])
    ).toBe(true);
    expect(
      shouldSendAiSubmitFollowup({
        term: mkTerm("codex"),
        previewLines: ["› Ask Codex anything", "? for shortcuts"],
        prevTurn: 0,
        sentText: prompt,
        requirePreviewEvidence: false,
      })
    ).toBe(false);
    expect(
      shouldSendAiSubmitFollowup({
        term: mkTerm("claude"),
        previewLines: ["Do you want to allow this command? [Y/n]"],
        prevTurn: 0,
        sentText: prompt,
        requirePreviewEvidence: false,
      })
    ).toBe(false);
    expect(
      shouldSendAiSubmitFollowup({
        term: mkTerm("codex"),
        previewLines: ["Do you trust the contents of this directory?", "1. Yes, continue"],
        prevTurn: 0,
        sentText: prompt,
        requirePreviewEvidence: false,
      })
    ).toBe(false);

    // Swallows submitAiTerminalEnter rejection gracefully when terminal closed mid-wait
    submitAiTerminalEnterMock.mockRejectedValueOnce(new Error("terminal closed"));
    useAppStore.setState({
      terminals: { "t-codex": mkTerm("codex") },
      previews: {},
    });
    await expect(
      ensureAiPromptSubmitted("t-codex", prompt, 0, { sleep: async () => {} })
    ).resolves.toBeUndefined();
  });

  it("does NOT abort on stale pre-dispatch empty Codex preview and rescues Enter cleanly", async () => {
    const preLines = ["형님, 계획서 작성 완료했습니다!", "› Ask Codex anything"];
    useAppStore.setState({
      terminals: { "t-codex": mkTerm("codex") },
      previews: {
        "t-codex": {
          address: "t-codex",
          updated_ms: 5000,
          lines: preLines,
        },
      },
    });

    await ensureAiPromptSubmitted(
      "t-codex",
      "NEW TASK (code_review_fix #rev1): Re-read .jjdr-flow/prompt-latest.md now and address the PR review comments.",
      0,
      {
        sleep: async () => {},
        preDispatchPreviewUpdatedMs: 5000,
        preDispatchPreviewLines: preLines,
      }
    );

    // Must send 1st rescue Enter despite stale pre-dispatch `› Ask Codex anything` preview,
    // and must NOT fire a blind 2nd Enter while preview remains stale.
    expect(submitAiTerminalEnterMock).toHaveBeenCalledTimes(1);
    expect(submitAiTerminalEnterMock).toHaveBeenCalledWith("t-codex", true);
  });

  it("detects wrapped 50%-split multi-line Codex prompts with swallowed-Enter blank line and avoids false placeholder matches", () => {
    const prompt =
      "NEW TASK (self_review_fix #rev1): Re-read .jjdr-flow/prompt-latest.md now and write tests for all edge cases.";
    const wrappedCodexScreen = [
      "Previous turn output mentioning working... done.",
      "────────────────────────────────────────────────",
      "› NEW TASK (self_review_fix #rev1): Re-read .jjdr-flow/prompt-la",
      "  test.md now and write tests for all edge cases.",
      "  ",
      "────────────────────────────────────────────────",
      "  ? for shortcuts · 84% context left",
    ];
    expect(isPromptLikelyStillInComposer(wrappedCodexScreen, prompt)).toBe(true);
    expect(hasExplicitlyEmptyComposer(wrappedCodexScreen)).toBe(false);
    expect(
      shouldSendAiSubmitFollowup({
        term: mkTerm("codex"),
        previewLines: wrappedCodexScreen,
        prevTurn: 0,
        sentText: prompt,
        requirePreviewEvidence: true,
        previewIsFresh: true,
      })
    ).toBe(true);

    // Prefixed rotating Codex placeholder below echoed prompt IS detected as empty composer
    expect(
      hasExplicitlyEmptyComposer([
        "› Read .jjdr-flow/prompt-latest.md (build) and follow it.",
        "› Improve documentation in @filename",
        "  ? for shortcuts · 84% context left",
      ])
    ).toBe(true);
  });

  it("sends 0 follow-up Enters when raw screen tail shows live Working indicator or empty › composer", async () => {
    useAppStore.setState({
      terminals: { "t-codex": mkTerm("codex") },
      previews: {},
    });

    await ensureAiPromptSubmitted(
      "t-codex",
      "Read .jjdr-flow/prompt-latest.md (build) and follow it.",
      0,
      {
        sleep: async () => {},
        readScreenTail: async () => [
          "› Read .jjdr-flow/prompt-latest.md (build) and follow it.",
          "",
          "• Working (1s • esc to interrupt)",
          "────────────────────────────────",
          "› ",
          "  ? for shortcuts · 84% context left",
        ],
      }
    );
    expect(submitAiTerminalEnterMock).not.toHaveBeenCalled();

    await ensureAiPromptSubmitted(
      "t-codex",
      "Read .jjdr-flow/prompt-latest.md (build) and follow it.",
      0,
      {
        sleep: async () => {},
        readScreenTail: async () => [
          "› Read .jjdr-flow/prompt-latest.md (build) and follow it.",
          "────────────────────────────────",
          "› ",
          "────────────────────────────────",
          "  ? for shortcuts · 84% context left",
        ],
      }
    );
    expect(submitAiTerminalEnterMock).not.toHaveBeenCalled();
  });

  it("handles real codex-cli 0.180.0 stuck and working screens with model/agent footers accurately", async () => {
    const prompt =
      "Read .jjdr-flow/prompt-latest.md (plan) and save final output to .jjdr-flow/01-plan.md.";

    const stuckScreen = [
      "  Local  ctrl+x b cycle",
      "",
      "",
      "› Read .jjdr-flow/prompt-latest.md (plan) and save final output to .jjdr-flow/01-",
      "  plan.md.",
      "",
      "",
      "  GPT-6.1 Terra medium · ~\\AppData\\Local\\Temp\\dir",
    ];
    expect(isPromptLikelyStillInComposer(stuckScreen, prompt)).toBe(true);
    expect(hasExplicitlyEmptyComposer(stuckScreen)).toBe(false);

    useAppStore.setState({
      terminals: { "t-codex": mkTerm("codex") },
      previews: {},
    });
    await ensureAiPromptSubmitted("t-codex", prompt, 0, {
      sleep: async () => {},
      readScreenTail: async () => stuckScreen,
    });
    expect(submitAiTerminalEnterMock).toHaveBeenCalledTimes(2);
    expect(submitAiTerminalEnterMock).toHaveBeenNthCalledWith(1, "t-codex", true);
    expect(submitAiTerminalEnterMock).toHaveBeenNthCalledWith(2, "t-codex", true);

    submitAiTerminalEnterMock.mockClear();
    const workingScreenWithShortcuts = [
      "◦ Working (1s • esc to interrupt)",
      "",
      "",
      "› Ask Codex to do anything",
      "",
      "  GPT-6.1 Terra medium · ~\\dir · Read .jjdr-",
      "  flow/prompt-latest.md (plan) and save final outp…",
      "  ← for agents · ? for shortcuts",
    ];
    expect(isPromptLikelyStillInComposer(workingScreenWithShortcuts, prompt)).toBe(
      false
    );
    expect(hasExplicitlyEmptyComposer(workingScreenWithShortcuts)).toBe(true);

    await ensureAiPromptSubmitted("t-codex", prompt, 0, {
      sleep: async () => {},
      readScreenTail: async () => workingScreenWithShortcuts,
    });
    expect(submitAiTerminalEnterMock).not.toHaveBeenCalled();

    const workingScreenEscFooter = [
      "› Read .jjdr-flow/prompt-latest.md (plan) and save final output to .jjdr-flow/01-",
      "  plan.md.",
      "",
      "• I'll read the planning prompt and inspect the workspace.",
      "",
      "› Ask Codex to do anything",
      "",
      "  GPT-6.1 Terra medium · ~\\dir · Read .jjdr-",
      "  flow/prompt-latest.md (plan) and save final outp…",
      "  ← for agents · esc to interrupt",
    ];
    await ensureAiPromptSubmitted("t-codex", prompt, 0, {
      sleep: async () => {},
      readScreenTail: async () => workingScreenEscFooter,
    });
    expect(submitAiTerminalEnterMock).not.toHaveBeenCalled();
  });

  it("uses flushPasteBurst=false for Claude rescue so Right arrow never accepts ghost suggestions", async () => {
    const prompt = "Read .jjdr-flow/prompt-latest.md (plan) and follow it.";
    useAppStore.setState({
      terminals: { "t-claude": mkTerm("claude") },
      previews: {},
    });
    await ensureAiPromptSubmitted("t-claude", prompt, 0, {
      sleep: async () => {},
      readScreenTail: async () => [
        "› Read .jjdr-flow/prompt-latest.md (plan) and follow it.",
      ],
    });
    expect(submitAiTerminalEnterMock).toHaveBeenCalledTimes(2);
    expect(submitAiTerminalEnterMock).toHaveBeenNthCalledWith(
      1,
      "t-claude",
      false
    );
    expect(submitAiTerminalEnterMock).toHaveBeenNthCalledWith(
      2,
      "t-claude",
      false
    );
  });
});
