import { describe, expect, it } from "vitest";
import { evaluateFlowHumanDecision } from "../flowHumanDecision";
import type { TerminalInfo } from "../../types/domain";

function makeTerminal(overrides: Partial<TerminalInfo> = {}): TerminalInfo {
  return {
    address: "t1",
    cwd: "K:\\repo-wt",
    state: "live",
    turn: 2,
    argv: ["codex"],
    labels: {},
    status: { state: "ready", kind: "", msg: "" },
    ...overrides,
  } as TerminalInfo;
}

describe("evaluateFlowHumanDecision", () => {
  it("stops on explicit security warnings with highest priority", () => {
    const res = evaluateFlowHumanDecision({
      stage: "build",
      stageKind: "action_gate",
      hasFreshDoc: false,
      terminal: makeTerminal({
        status: {
          state: "blocked",
          kind: "permission",
          msg: "Security warning: potentially destructive command",
        },
      }),
      previewLines: ["Security warning: rm -rf / detected"],
      isAutopilot: true,
    });
    expect(res.kind).toBe("security_warning");
    expect(res.reason).toBe("security_warning");
    expect(res.autoResumable).toBe(true);
  });

  it("stops on interactive permission prompts and marks autoResumable", () => {
    const res = evaluateFlowHumanDecision({
      stage: "build",
      stageKind: "action_gate",
      hasFreshDoc: false,
      terminal: makeTerminal({
        status: { state: "blocked", kind: "permission", msg: "Allow edit to foo.ts?" },
      }),
      previewLines: ["Allow this command? [y/N]"],
      isAutopilot: true,
    });
    expect(res.kind).toBe("permission");
    expect(res.reason).toBe("permission_pending");
    expect(res.autoResumable).toBe(true);
  });

  it("stops on fatal CLI / quota / auth errors as non-auto-resumable", () => {
    const res = evaluateFlowHumanDecision({
      stage: "pr",
      stageKind: "external_action",
      hasFreshDoc: false,
      terminal: makeTerminal(),
      previewLines: ["Error: HTTP 401 Unauthorized — please run gh auth login"],
      isAutopilot: true,
    });
    expect(res.kind).toBe("error");
    expect(res.reason).toBe("terminal_error");
    expect(res.autoResumable).toBe(false);
  });

  it("filters out formal stage handoff confirmation questions during Autopilot", () => {
    const res = evaluateFlowHumanDecision({
      stage: "build",
      stageKind: "action_gate",
      hasFreshDoc: false,
      terminal: makeTerminal(),
      previewLines: [
        "구현을 완료했습니다. src/foo.ts 와 테스트를 수정했습니다.",
        "이대로 진행할까요?",
      ],
      isAutopilot: true,
    });
    expect(res.kind).toBe("none");
  });

  it("detects genuine clarifying questions and multiple-choice options even after doc creation", () => {
    const res = evaluateFlowHumanDecision({
      stage: "plan",
      stageKind: "doc_gate",
      hasFreshDoc: true,
      terminal: makeTerminal(),
      previewLines: [
        "계획서 초안을 작성했습니다.",
        "1. 옵션 A: JWT 토큰 방식",
        "2. 옵션 B: Redis 세션 방식",
        "어느 방식으로 진행할지 선택해 주세요.",
      ],
      isAutopilot: true,
    });
    expect(res.kind).toBe("question");
    expect(res.reason).toBe("human_decision");
    expect(res.autoResumable).toBe(true);
  });

  it("allows clean declarative doc_gate completion without false positives", () => {
    const res = evaluateFlowHumanDecision({
      stage: "self_review",
      stageKind: "doc_gate",
      hasFreshDoc: true,
      terminal: makeTerminal(),
      previewLines: [
        "02-self-review.md 작성을 완료했습니다.",
        "Verdict: CLEAN — 추가 수정 필요 사항이 없습니다.",
        "추가로 필요한 사항이 있으면 말씀해 주세요.",
      ],
      isAutopilot: true,
    });
    expect(res.kind).toBe("none");
  });

  it("never false-positives on agy plan summary with numbered items, nullish syntax, and shortcut bar", () => {
    const res = evaluateFlowHumanDecision({
      stage: "plan",
      stageKind: "doc_gate",
      hasFreshDoc: true,
      terminal: makeTerminal({
        argv: ["agy", "--dangerously-skip-permissions"],
        status: {
          state: "done",
          app: "antigravity",
          kind: "",
          msg: "Plan 단계 산출물인 01-plan.md 작성을 완료했습니다.",
        },
      }),
      previewLines: [
        "계획 요약",
        "• P0 최우선 병목 (5건):",
        "  1. walker.rs의 fs::symlink_metadata 시스템콜 전환.",
        "  2. commands/scan.rs 3중 중복 디스크 탐색 통합.",
        "  3. AiAdvisorPanel.tsx IPC 디바운스.",
        "  4. doctorWorker.ts 인라인 ?? [] 제거.",
        "  5. doctor/mod.rs 직렬 git config 통합.",
        "Plan 단계가 정상 완료되었습니다.",
        ">",
        "? for shortcuts    auto · Orchestrator · Gemini Neon · xhigh · AI: 53 (/credits to add more)",
      ],
      isAutopilot: true,
    });
    expect(res.kind).toBe("none");
  });

  it("ignores polite closing offers on doc_gate and bulleted test summaries mentioning auth/rate-limit", () => {
    const politeDocDone = evaluateFlowHumanDecision({
      stage: "plan",
      stageKind: "doc_gate",
      hasFreshDoc: true,
      terminal: makeTerminal(),
      previewLines: [
        "01-plan.md 계획서 작성을 완료했습니다.",
        "수정이 필요하면 알려 주세요.",
      ],
      isAutopilot: true,
    });
    expect(politeDocDone.kind).toBe("none");

    const testSummaryBuildDone = evaluateFlowHumanDecision({
      stage: "build",
      stageKind: "action_gate",
      hasFreshDoc: false,
      terminal: makeTerminal(),
      previewLines: [
        "구현 및 테스트를 완료했습니다.",
        "- Added unit test for 401 Unauthorized and rate limit exceeded fallback",
        "✓ handles authentication failed cleanly",
      ],
      isAutopilot: true,
    });
    expect(testSummaryBuildDone.kind).toBe("none");
  });
});
