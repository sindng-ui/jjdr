import { describe, expect, it } from "vitest";
import { FLOW_STAGE_NOTE_WAITING_QUESTION } from "../types/flow";
import { evaluateActionGateTurnOutcome } from "./flowBuildCompletion";

describe("evaluateActionGateTurnOutcome", () => {
  it("flags Korean mid-build clarification questions as waiting_question", () => {
    const res = evaluateActionGateTurnOutcome({
      previewLines: [
        "기존 API 응답 형식을 유지할까요, 아니면 새 필드로 교체할까요?",
        "❯ ",
      ],
      terminalStatus: { state: "done", msg: "Turn complete" },
    });
    expect(res).toEqual({
      outcome: "waiting_question",
      reason: FLOW_STAGE_NOTE_WAITING_QUESTION,
    });
  });

  it("flags English clarification questions and option prompts as waiting_question", () => {
    const res = evaluateActionGateTurnOutcome({
      previewLines: [
        "Before I modify the schema, should I keep backward compatibility with v1?",
        "Option A: keep v1 fallback",
        "Option B: drop v1 completely",
      ],
      terminalStatus: { state: "idle", msg: "Idle" },
    });
    expect(res.outcome).toBe("waiting_question");
    expect(res.reason).toBe(FLOW_STAGE_NOTE_WAITING_QUESTION);
  });

  it("flags blocked / permission / question / daybreak terminal status as waiting_question", () => {
    expect(
      evaluateActionGateTurnOutcome({
        previewLines: ["Done"],
        terminalStatus: { state: "blocked", kind: "permission", msg: "Approve bash" },
      }).outcome
    ).toBe("waiting_question");

    expect(
      evaluateActionGateTurnOutcome({
        previewLines: [],
        terminalStatus: { state: "done", kind: "daybreak", msg: "Needs choice" },
      }).outcome
    ).toBe("waiting_question");
  });

  it("does NOT false-positive on polite closing offers after real completion", () => {
    const kr = evaluateActionGateTurnOutcome({
      previewLines: [
        "요청하신 기능 구현과 테스트 검증을 완료했습니다.",
        "추가로 수정할 부분이 있으면 알려주세요?",
      ],
      terminalStatus: { state: "done", msg: "Completed" },
    });
    expect(kr).toEqual({ outcome: "ready", reason: null });

    const en = evaluateActionGateTurnOutcome({
      previewLines: [
        "Implementation is complete and all 42 tests pass.",
        "Let me know if you need any further changes or have anything else I can help with!",
      ],
      terminalStatus: { state: "done", msg: "Completed" },
    });
    expect(en).toEqual({ outcome: "ready", reason: null });
  });

  it("does NOT false-positive on code optional chaining, ternary, or URL query strings", () => {
    const res = evaluateActionGateTurnOutcome({
      previewLines: [
        "Updated src/api.ts: fetch('https://example.com/items?limit=20')",
        "const label = user?.name ?? 'guest';",
        "All unit tests passed (18/18).",
      ],
      terminalStatus: { state: "done", msg: "Done" },
    });
    expect(res).toEqual({ outcome: "ready", reason: null });
  });

  it("ignores box-bordered AI TUI footer chrome so mid-build questions above the composer are still detected", () => {
    const res = evaluateActionGateTurnOutcome({
      previewLines: [
        "기존 DB 마이그레이션 스크립트도 함께 수정할까요?",
        "╭──────────────────────────────────────────╮",
        "│ ❯                                        │",
        "╰──────────────────────────────────────────╯",
        "bypass permissions on (shift+tab to cycle)",
        "Auto mode: edits & safe commands auto-approved",
        "claude-sonnet-4 · 74% context left",
        "? for shortcuts",
      ],
      terminalStatus: { state: "done", msg: "Idle" },
    });
    expect(res.outcome).toBe("waiting_question");
    expect(res.reason).toBe(FLOW_STAGE_NOTE_WAITING_QUESTION);
  });
});
