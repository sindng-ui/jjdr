import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnrichedSession, PromptPreset } from "../types/domain";

const {
  sendTerminalTextMock,
  sendTerminalKeysMock,
  requestPreviewRefreshMock,
} = vi.hoisted(() => ({
  sendTerminalTextMock: vi.fn().mockResolvedValue(undefined),
  sendTerminalKeysMock: vi.fn().mockResolvedValue(undefined),
  requestPreviewRefreshMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../services/tauriBridge", () => ({
  sendTerminalText: sendTerminalTextMock,
  sendTerminalKeys: sendTerminalKeysMock,
  requestPreviewRefresh: requestPreviewRefreshMock,
}));

import { useAppStore } from "../store/useAppStore";
import {
  dispatchQuickReply,
  extractLiveActivityDigest,
  extractSmartReplyChips,
} from "./quickReply";

function makeSession(overrides: Partial<EnrichedSession> = {}): EnrichedSession {
  return {
    address: "term-1",
    terminal: {
      address: "term-1",
      name: "worker-1",
      labels: {},
      argv: ["claude"],
      cwd: "C:/repo",
      state: "live",
      created_ms: 1000,
      screen: "",
      cols: 120,
      rows: 30,
      status: { state: "done" },
      turn: 1,
      title: "claude",
      keep: true,
    },
    previewLines: [],
    bucket: "ready",
    priorityScore: 10,
    isStuck: false,
    stuckMinutes: 0,
    unackedDone: false,
    elapsedMs: 5000,
    projectId: "proj-1",
    projectName: "jjdr",
    projectColor: "#38bdf8",
    projectGroup: "Default",
    worktreePath: "C:/repo",
    branch: "feat/test",
    worktree: null,
    queuedCount: 0,
    agentLabel: "claude",
    ...overrides,
  };
}

describe("extractLiveActivityDigest", () => {
  it("prefers non-generic statusMsg over previewLines", () => {
    expect(
      extractLiveActivityDigest(["some line"], "Running vitest (14/18)")
    ).toBe("Running vitest (14/18)");
  });

  it("ignores generic statusMsg and extracts latest meaningful preview line", () => {
    const lines = [
      "Editing src/utils/quickReply.ts",
      "────────────────────────",
      "⠋ Running vitest...",
      ">",
      "? for shortcuts",
    ];
    expect(extractLiveActivityDigest(lines, "Working...")).toBe(
      "Running vitest..."
    );
  });

  it("clamps overly long lines to 84 characters", () => {
    const longLine = "A".repeat(120);
    const digest = extractLiveActivityDigest([longLine], null);
    expect(digest).not.toBeNull();
    expect(digest!.length).toBeLessThanOrEqual(84);
    expect(digest!.endsWith("…")).toBe(true);
  });

  it("returns null when only decorative lines exist", () => {
    expect(extractLiveActivityDigest(["─────", ">", "   "], "Idle")).toBeNull();
  });
});

describe("extractSmartReplyChips", () => {
  it("returns approve/reject chips when permission approval is pending", () => {
    const session = makeSession({
      bucket: "needs_you",
      terminal: {
        ...makeSession().terminal,
        status: { state: "blocked", kind: "permission", msg: "Run bash?" },
      },
    });
    const chips = extractSmartReplyChips(session);
    expect(chips.map((c) => c.id)).toEqual(["approve", "reject"]);
    expect(chips[0].keys).toEqual(["enter"]);
  });

  it("returns y/n chips when confirmation prompt is detected in preview", () => {
    const session = makeSession({
      bucket: "needs_you",
      previewLines: ["Do you want to continue? (y/n)"],
    });
    const chips = extractSmartReplyChips(session);
    expect(chips.map((c) => c.id)).toEqual(["approve", "reject"]);
    expect(chips[0].text).toBe("y");
  });

  it("returns numbered choice chips when 2+ options are detected", () => {
    const session = makeSession({
      bucket: "needs_you",
      previewLines: [
        "Choose an approach:",
        "1. Keep existing layout",
        "2. Switch to rail layout",
        "3. Ask later",
      ],
    });
    const chips = extractSmartReplyChips(session);
    expect(chips.map((c) => c.text)).toEqual(["1", "2", "3"]);
    expect(chips[0].label).toBe("1번");
  });

  it("returns user presets (up to 4) for ready sessions", () => {
    const presets: PromptPreset[] = [
      { id: "p1", label: "Test", prompt: "npm test" },
      { id: "p2", label: "PR", prompt: "gh pr create" },
    ];
    const chips = extractSmartReplyChips(makeSession({ bucket: "ready" }), presets);
    expect(chips.map((c) => c.label)).toEqual(["Test", "PR"]);
  });

  it("falls back to default ready chips when user has no presets", () => {
    const chips = extractSmartReplyChips(makeSession({ bucket: "ready" }), []);
    expect(chips.length).toBe(2);
    expect(chips[0].kind).toBe("preset");
  });
});

describe("dispatchQuickReply", () => {
  beforeEach(() => {
    sendTerminalTextMock.mockClear();
    sendTerminalKeysMock.mockClear();
    requestPreviewRefreshMock.mockClear();
    useAppStore.setState({ terminals: {}, previews: {} });
  });

  it("uses terminal.send once without sending a duplicate enter key when terminal is absent or plain shell", async () => {
    await dispatchQuickReply("t-codex", "Use skill /pr-fix - read .jjdr-flow/prompt-latest.md.");
    expect(sendTerminalTextMock).toHaveBeenCalledTimes(1);
    expect(sendTerminalTextMock).toHaveBeenCalledWith(
      "t-codex",
      "Use skill /pr-fix - read .jjdr-flow/prompt-latest.md.",
      true
    );
    expect(sendTerminalKeysMock).not.toHaveBeenCalled();
  });

  it("sends conditional follow-up enter when live AI CLI remains idle after terminal.send", async () => {
    vi.useFakeTimers();
    try {
      useAppStore.setState({
        terminals: {
          "t-codex": {
            address: "t-codex",
            name: "t-codex",
            labels: { "jjdr.agent": "codex" },
            argv: ["codex"],
            cwd: "K:/repo",
            state: "live",
            created_ms: 1000,
            screen: "",
            cols: 120,
            rows: 40,
            turn: 0,
            title: "codex",
            keep: true,
            status: { state: "idle" },
          },
        },
        previews: {},
      });
      await dispatchQuickReply(
        "t-codex",
        "Use skill plan - read .jjdr-flow/prompt-latest.md."
      );
      expect(sendTerminalTextMock).toHaveBeenCalledTimes(1);
      // Follow-up submit guard runs asynchronously without blocking dispatchQuickReply
      expect(sendTerminalKeysMock).not.toHaveBeenCalled();
      await vi.runAllTimersAsync();
      expect(sendTerminalKeysMock).toHaveBeenCalledTimes(1);
      expect(sendTerminalKeysMock).toHaveBeenCalledWith("t-codex", ["enter"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends key sequences when only keys are provided", async () => {
    await dispatchQuickReply("t-codex", undefined, ["enter"]);
    expect(sendTerminalTextMock).not.toHaveBeenCalled();
    expect(sendTerminalKeysMock).toHaveBeenCalledTimes(1);
    expect(sendTerminalKeysMock).toHaveBeenCalledWith("t-codex", ["enter"]);
  });
});
