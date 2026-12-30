import { describe, expect, it } from "vitest";
import type { FlowState } from "../types/flow";
import {
  AUTO_NUDGE_MIN_STAGE_ELAPSED_MS,
  detectTerminalPlanOutputWithoutQuestion,
  shouldAutoNudgeMissingStageDoc,
} from "./flowArtifactRecovery";

function mkPlanFlow(overrides: Partial<FlowState> = {}): FlowState {
  return {
    version: 1,
    id: "flow-nudge",
    project_id: "p1",
    branch: "feat/nudge",
    goal: "Fix status badge and plan sync",
    preset: "full",
    current_stage: "plan",
    stages: {
      plan: {
        status: "active",
        started_ms: 10_000,
        doc_file: "01-plan.md",
        doc_revision: 0,
      },
      build: { status: "pending", doc_file: null, doc_revision: 0 },
      self_review: {
        status: "pending",
        doc_file: "02-self-review.md",
        doc_revision: 0,
      },
      pr: { status: "pending", doc_file: "03-pr-draft.md", doc_revision: 0 },
      code_review: {
        status: "pending",
        doc_file: "04-pr-log.md",
        doc_revision: 0,
      },
      cleanup: {
        status: "pending",
        doc_file: "05-summary.md",
        doc_revision: 0,
      },
    },
    waiting_for_answer: true,
    created_ms: 10_000,
    updated_ms: 20_000,
    ...overrides,
  };
}

const STRUCTURED_PLAN_LINES = [
  "# Plan: Fix Flow status badge and plan sync",
  "## Goal",
  "Eliminate false waiting_for_answer and recover missing 01-plan.md",
  "## Implementation Steps",
  "1. Guard apply_stage_doc_check with allow_mark_waiting and ai_running",
  "2. Pass isAiRunning into FlowStageChip and resolveFlowChipSummary",
  "3. Add 1-click SyncStageDoc recovery action",
  "## Verification Strategy",
  "Run npm run check:flow and cargo test",
  "Done summarizing the plan above.",
  "> ",
  "? for shortcuts",
];

describe("flowArtifactRecovery (Idea C conservative Auto-Nudge)", () => {
  it("detects structured plan output without questions while ignoring terminal chrome and URL queries", () => {
    expect(
      detectTerminalPlanOutputWithoutQuestion(STRUCTURED_PLAN_LINES, "plan")
    ).toBe(true);

    // URL containing `?` query param must NOT falsely trigger the question guard
    expect(
      detectTerminalPlanOutputWithoutQuestion(
        [
          ...STRUCTURED_PLAN_LINES.slice(0, -2),
          "Reference: https://github.com/org/repo/issues?q=is%3Aopen",
        ],
        "plan"
      )
    ).toBe(true);
  });

  it("conservatively rejects Korean and English clarifying questions even after structured context", () => {
    expect(
      detectTerminalPlanOutputWithoutQuestion(
        [
          "## 구현 계획 초안",
          "1. 옵션 A: 로컬 캐시",
          "2. 옵션 B: 원격 동기화",
          "어느 쪽 방식으로 진행할까요?",
        ],
        "plan"
      )
    ).toBe(false);

    expect(
      detectTerminalPlanOutputWithoutQuestion(
        [
          "# Plan: Auth Refactor",
          "1. Update token refresh",
          "2. Update middleware",
          "Before I write the plan, could you confirm which option you prefer?",
        ],
        "plan"
      )
    ).toBe(false);

    expect(
      detectTerminalPlanOutputWithoutQuestion(
        [
          "## 구현 계획",
          "1. 단계 1",
          "2. 단계 2",
          "세부 요구사항을 알려주세요.",
        ],
        "plan"
      )
    ).toBe(false);
  });

  it("enforces all Auto-Nudge safety guards (1-shot, elapsed, dirtyCount, status, trust)", () => {
    const flow = mkPlanFlow();
    const baseInput = {
      flow,
      stage: "plan" as const,
      previewLines: STRUCTURED_PLAN_LINES,
      terminalStatus: { state: "done", msg: "Completed" },
      hasLiveAiSession: true,
      isAiRunning: false,
      dirtyCount: 0,
      nowMs: 10_000 + AUTO_NUDGE_MIN_STAGE_ELAPSED_MS + 1_000,
      alreadyNudgedKey: false,
    };

    // Happy path
    expect(shouldAutoNudgeMissingStageDoc(baseInput)).toBe(true);

    // 1-shot lock prevents duplicate nudges
    expect(
      shouldAutoNudgeMissingStageDoc({ ...baseInput, alreadyNudgedKey: true })
    ).toBe(false);

    // Never nudge while AI is still running or dead
    expect(
      shouldAutoNudgeMissingStageDoc({ ...baseInput, isAiRunning: true })
    ).toBe(false);
    expect(
      shouldAutoNudgeMissingStageDoc({ ...baseInput, hasLiveAiSession: false })
    ).toBe(false);

    // Minimum elapsed guard (< 5s)
    expect(
      shouldAutoNudgeMissingStageDoc({ ...baseInput, nowMs: 12_000 })
    ).toBe(false);

    // Dirty worktree on read-only plan stage means AI/user moved to coding -> do NOT nudge
    expect(
      shouldAutoNudgeMissingStageDoc({ ...baseInput, dirtyCount: 2 })
    ).toBe(false);

    // Blocked / permission / question / error terminal status -> do NOT nudge
    expect(
      shouldAutoNudgeMissingStageDoc({
        ...baseInput,
        terminalStatus: { state: "blocked", kind: "permission", msg: "Allow?" },
      })
    ).toBe(false);
    expect(
      shouldAutoNudgeMissingStageDoc({
        ...baseInput,
        terminalStatus: { state: "waiting", kind: "question", msg: "Waiting" },
      })
    ).toBe(false);

    // Trust folder dialog -> do NOT nudge
    expect(
      shouldAutoNudgeMissingStageDoc({
        ...baseInput,
        previewLines: [
          ...STRUCTURED_PLAN_LINES,
          "Do you trust the files in this folder?",
        ],
      })
    ).toBe(false);

    // Non-doc-gate stage (build) -> never nudge
    expect(
      shouldAutoNudgeMissingStageDoc({
        ...baseInput,
        flow: mkPlanFlow({
          current_stage: "build",
          stages: {
            ...flow.stages,
            build: {
              status: "active",
              started_ms: 10_000,
              doc_file: null,
              doc_revision: 0,
            },
          },
        }),
        stage: "build",
      })
    ).toBe(false);

    // Post-build self_review intentionally has uncommitted edits (dirtyCount > 0) -> MUST allow Auto-Nudge
    expect(
      shouldAutoNudgeMissingStageDoc({
        ...baseInput,
        flow: mkPlanFlow({
          current_stage: "self_review",
          stages: {
            ...flow.stages,
            plan: { ...flow.stages.plan, status: "done" },
            build: { ...flow.stages.build, status: "done" },
            self_review: {
              status: "active",
              started_ms: 10_000,
              doc_file: "02-self-review.md",
              doc_revision: 0,
            },
          },
        }),
        stage: "self_review",
        dirtyCount: 3,
      })
    ).toBe(true);
  });
});
