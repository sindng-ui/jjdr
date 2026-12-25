import { describe, expect, it } from "vitest";
import {
  detectLiveActivityStage,
  extractLiveActivityDetail,
  extractLiveActivityDigest,
  formatLiveDigestForStage,
  isDecorativeOrRuleLine,
  isNoiseActivityLine,
  LIVE_DIGEST_HOLD_MS,
  MAX_DIGEST_HOLD_ENTRIES,
  pickCleanPreviewTail,
  resolveHeldLiveDigest,
  stripAnsiFast,
  type LiveDigestHoldEntry,
} from "./liveDigest";

describe("liveDigest — divider, box-drawing, and TUI chrome filtering", () => {
  it("filters ASCII, box-drawing, Claude double-dash, dashed, rounded-corner, table, block, and Unicode dash dividers", () => {
    const dividers = [
      "------------------------------------------",
      "──────────────────────────────────────────",
      "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
      "══════════════════════════════════════════",
      "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
      "╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍",
      "┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄",
      "┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈",
      "╭────────────────────────────────────────╮",
      "╰────────────────────────────────────────╯",
      "╔════════════════════════════════════════╗",
      "┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛",
      "| --- | --- | --- |",
      "+---------------+---------------+",
      "▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁",
      "▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔",
      "————————————————————————————————",
      "––––––––––––––––––––––––––––––––",
      "⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯",
      "─── ● ───",
      "❯ ",
      ">",
    ];
    for (const line of dividers) {
      expect(isDecorativeOrRuleLine(line), `should filter: ${line}`).toBe(true);
      expect(isNoiseActivityLine(line), `should mark noise: ${line}`).toBe(true);
    }
    expect(extractLiveActivityDigest(dividers, null)).toBeNull();
  });

  it("filters rule-dominated lines with embedded labels, percentages, or ANSI charset remnants", () => {
    const noisyRules = [
      "B──────────────────────────────────────────",
      "────────────────────────────── 12% ──",
      "╭─ Claude Code v2.1.45 ──────────────────────────────────╮",
      "------------------------------------------ ok",
      "\x1b(B──────────────────────────────────────────",
      "\x1b[90m------------------------------------------\x1b[0m",
    ];
    for (const line of noisyRules) {
      expect(isNoiseActivityLine(line), `should filter rule-dominated: ${line}`).toBe(true);
    }
    expect(extractLiveActivityDigest(noisyRules, null)).toBeNull();
  });

  it("rejects decorative or TUI-chrome statusMsg and falls back cleanly to previewLines", () => {
    const lines = ["● Edit(src/utils/liveDigest.ts)", "------------------------------------------"];
    expect(
      extractLiveActivityDigest(lines, "------------------------------------------")
    ).toBe("Edit(src/utils/liveDigest.ts)");
    expect(
      extractLiveActivityDigest(lines, "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌")
    ).toBe("Edit(src/utils/liveDigest.ts)");
    expect(
      extractLiveActivityDigest(
        lines,
        "⏵⏵ bypass permissions on (shift+tab to cycle)"
      )
    ).toBe("Edit(src/utils/liveDigest.ts)");
    expect(
      extractLiveActivityDigest(
        ["------------------------------------------"],
        "──────────────────────────────────────────"
      )
    ).toBeNull();
  });

  it("filters Claude CLI footer hints, placeholder prompts, and empty/collapsed tool results", () => {
    const lines = [
      "● Bash(npm run test)",
      "  ⎿  (No content)",
      "  ⎿  ... +14 lines (ctrl+o to expand)",
      "❯ Try \"refactor src/App.tsx\"",
      "──────────────────────────────────────────",
      "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
      "  Context left until auto-compact: 12%",
    ];
    const detail = extractLiveActivityDetail(lines, "Working...");
    expect(detail.digest).toBe("Bash(npm run test)");
    expect(detail.stage).toBe("running");
  });

  it("preserves legitimate commands, kebab-case paths, and prose with hyphens", () => {
    expect(isNoiseActivityLine("Running cargo test -- --nocapture")).toBe(false);
    expect(isNoiseActivityLine("Editing src/utils/my-long-kebab-case-file.ts")).toBe(false);
    expect(isNoiseActivityLine("$ cargo test --package payment-core")).toBe(false);
    expect(
      extractLiveActivityDigest([], "$ cargo test --package payment-core")
    ).toBe("$ cargo test --package payment-core");
    expect(
      extractLiveActivityDigest(["─── Step 2: Build release ───"], null)
    ).toBe("Step 2: Build release");
  });

  it("strips ANSI CSI, OSC, DCS, APC, and charset sequences in stripAnsiFast", () => {
    const raw = "\x1b[32mPASS\x1b[0m \x1b]7501;state=working\x07\x1b(B\x1bP+q\x1b\\ok";
    expect(stripAnsiFast(raw)).toBe("PASS ok");
  });
});

describe("liveDigest — tool action priority and stage micro-labels", () => {
  it("prioritizes recent Claude tool invocation over terse sub-output or diff fragments", () => {
    const readLines = [
      "● Read(src/components/board/RadarWorktreeRow.tsx)",
      "  ⎿  Read 120 lines",
      "──────────────────────────────────────────",
    ];
    expect(extractLiveActivityDetail(readLines, null)).toEqual({
      digest: "Read(src/components/board/RadarWorktreeRow.tsx)",
      stage: "reading",
    });

    const editDiffLines = [
      "● Edit(src/utils/liveDigest.ts)",
      "  ⎿  Updated src/utils/liveDigest.ts with 4 additions",
      "  120  +  const stage = detectLiveActivityStage(digest);",
      "  121  +  return { digest, stage };",
      "------------------------------------------",
    ];
    expect(extractLiveActivityDetail(editDiffLines, null)).toEqual({
      digest: "Edit(src/utils/liveDigest.ts)",
      stage: "editing",
    });
  });

  it("does not override genuine prose answers with older tool invocations", () => {
    const lines = [
      "● Bash(npm run test)",
      "  ⎿  Tests: 42 passed",
      "형님, 모든 테스트가 통과했습니다!",
      "──────────────────────────────────────────",
    ];
    expect(extractLiveActivityDigest(lines, null)).toBe(
      "형님, 모든 테스트가 통과했습니다!"
    );
  });

  it("detects stages and unwraps redundant ToolName(...) prefixes for badge display", () => {
    expect(detectLiveActivityStage("Read(src/App.tsx)")).toBe("reading");
    expect(detectLiveActivityStage("Edit(src/utils/liveDigest.ts)")).toBe("editing");
    expect(detectLiveActivityStage("Bash(npm run test)")).toBe("running");
    expect(detectLiveActivityStage("Grep(extractLiveActivityDigest)")).toBe("searching");
    expect(detectLiveActivityStage("WebSearch(tauri v2)")).toBe("web");
    expect(detectLiveActivityStage("Agent(explore codebase)")).toBe("agent");
    expect(detectLiveActivityStage("Thinking about edge cases")).toBe("thinking");

    expect(formatLiveDigestForStage("Read(src/App.tsx)", "reading")).toBe("src/App.tsx");
    expect(formatLiveDigestForStage("Bash(npm run test)", "running")).toBe("npm run test");
    expect(formatLiveDigestForStage("Compiling rust crate jjdr", "running")).toBe(
      "Compiling rust crate jjdr"
    );
  });

  it("pickCleanPreviewTail filters horizontal lines and chrome while preserving order", () => {
    const lines = [
      "Step 1 ready",
      "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
      "Step 2 compiling",
      "------------------------------------------",
      "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
      "Step 3 done",
    ];
    expect(pickCleanPreviewTail(lines, 3)).toEqual([
      "Step 1 ready",
      "Step 2 compiling",
      "Step 3 done",
    ]);
  });
});

describe("liveDigest — same-turn anti-flicker hold", () => {
  it("holds last valid digest for <= 6s on same turn while running, then expires or resets on turn/bucket change", () => {
    const holdMap = new Map<string, LiveDigestHoldEntry>();
    const first = resolveHeldLiveDigest(
      holdMap,
      "t1",
      { digest: "Read(src/App.tsx)", stage: "reading" },
      { isLive: true, bucket: "running", turn: 3, nowMs: 10_000 }
    );
    expect(first).toEqual({ digest: "Read(src/App.tsx)", stage: "reading" });

    // Within 6s on same turn while running: hold prevents flicker to null
    const held = resolveHeldLiveDigest(
      holdMap,
      "t1",
      { digest: null, stage: null },
      { isLive: true, bucket: "running", turn: 3, nowMs: 10_000 + LIVE_DIGEST_HOLD_MS }
    );
    expect(held).toEqual({ digest: "Read(src/App.tsx)", stage: "reading" });

    // Past 6s: expires cleanly
    const expired = resolveHeldLiveDigest(
      holdMap,
      "t1",
      { digest: null, stage: null },
      { isLive: true, bucket: "running", turn: 3, nowMs: 10_000 + LIVE_DIGEST_HOLD_MS + 1 }
    );
    expect(expired).toEqual({ digest: null, stage: null });

    // Re-seed and verify new turn resets immediately
    resolveHeldLiveDigest(
      holdMap,
      "t1",
      { digest: "Bash(npm test)", stage: "running" },
      { isLive: true, bucket: "running", turn: 4, nowMs: 20_000 }
    );
    const nextTurn = resolveHeldLiveDigest(
      holdMap,
      "t1",
      { digest: null, stage: null },
      { isLive: true, bucket: "running", turn: 5, nowMs: 21_000 }
    );
    expect(nextTurn).toEqual({ digest: null, stage: null });

    // Re-seed and verify leaving running bucket clears immediately
    resolveHeldLiveDigest(
      holdMap,
      "t1",
      { digest: "Bash(npm test)", stage: "running" },
      { isLive: true, bucket: "running", turn: 5, nowMs: 22_000 }
    );
    const readyBucket = resolveHeldLiveDigest(
      holdMap,
      "t1",
      { digest: null, stage: null },
      { isLive: true, bucket: "ready", turn: 5, nowMs: 23_000 }
    );
    expect(readyBucket).toEqual({ digest: null, stage: null });
  });

  it("enforces bounded map cap (MAX_DIGEST_HOLD_ENTRIES = 200) with O(1) LRU recency refresh", () => {
    const holdMap = new Map<string, LiveDigestHoldEntry>();
    for (let i = 0; i < MAX_DIGEST_HOLD_ENTRIES; i += 1) {
      resolveHeldLiveDigest(
        holdMap,
        `term-${i}`,
        { digest: `Task ${i}`, stage: null },
        { isLive: true, bucket: "running", turn: 1, nowMs: 1_000 + i }
      );
    }
    // Refresh term-0 so term-1 becomes the LRU entry
    resolveHeldLiveDigest(
      holdMap,
      "term-0",
      { digest: "Task 0 refreshed", stage: null },
      { isLive: true, bucket: "running", turn: 1, nowMs: 5_000 }
    );
    resolveHeldLiveDigest(
      holdMap,
      "term-overflow",
      { digest: "Overflow task", stage: null },
      { isLive: true, bucket: "running", turn: 1, nowMs: 5_001 }
    );
    expect(holdMap.size).toBe(MAX_DIGEST_HOLD_ENTRIES);
    expect(holdMap.has("term-0")).toBe(true);
    expect(holdMap.has("term-1")).toBe(false);
    expect(holdMap.has("term-overflow")).toBe(true);
  });

  it("handles astral emoji / surrogate-pair text without corrupting rule detection", () => {
    expect(extractLiveActivityDigest(["🚀 Deploying build artifact"], null)).toBe(
      "🚀 Deploying build artifact"
    );
    expect(isDecorativeOrRuleLine("🚀 ────────────────────────")).toBe(true);
  });
});
