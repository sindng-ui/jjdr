import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FlowState } from "../types/flow";
import {
  FLOW_PRESET_REGISTRY,
  FLOW_STAGE_ORDER,
  FLOW_STAGE_REGISTRY,
  formatFlowStepperStageLabel,
  getBundleDocCandidates,
  getEffectiveFlowPipeline,
  getNextActiveStage,
  getSkipTargetStage,
  getStageNumberCode,
  inspectFlowStageDoc,
} from "./flowRegistry";
import {
  shouldCheckFlowStageDoc,
  shouldClearStaleWaitingForAnswer,
  shouldMarkWaitingForAnswerOnEdge,
} from "./flowSyncHelpers";
import {
  resolveDecisionHeroCopy,
  resolveWorkingHeroCopy,
} from "../components/flow/stageViewRegistry";

const ROOT = path.resolve(__dirname, "../..");

function mkFlow(overrides: Partial<FlowState> = {}): FlowState {
  return {
    version: 1,
    id: "flow-reg-test",
    project_id: "p1",
    branch: "feat/registry",
    goal: "Test registry architecture",
    preset: "full",
    current_stage: "plan",
    stages: {
      plan: { status: "active", doc_file: "01-plan.md", doc_revision: 0 },
      build: { status: "pending", doc_file: null, doc_revision: 0 },
      self_review: { status: "pending", doc_file: "02-self-review.md", doc_revision: 0 },
      pr: { status: "pending", doc_file: "03-pr-draft.md", doc_revision: 0 },
      code_review: { status: "pending", doc_file: "04-pr-log.md", doc_revision: 0 },
      cleanup: { status: "pending", doc_file: "05-summary.md", doc_revision: 0 },
    },
    waiting_for_answer: false,
    created_ms: 1000,
    updated_ms: 1000,
    ...overrides,
  };
}

describe("Flow Stage Registry, Dynamic Pipeline & Rust↔TS Contract", () => {
  it("F-INV-17: keeps Rust flow/registry.rs and TS flowRegistry.ts 1:1 aligned on stage order, docs, presets, and capabilities", () => {
    const rustSrc = fs.readFileSync(
      path.join(ROOT, "src-tauri/src/flow/registry.rs"),
      "utf8"
    );

    // Parse each `FlowStageSpec { ... }` block from Rust registry.rs
    const blockRe = /FlowStageSpec\s*\{([\s\S]*?)\}/g;
    const rustSpecs: Array<{
      label: string;
      docFile: string | null;
      docRole: string;
      allowsWaiting: boolean;
      passiveMerge: boolean;
    }> = [];
    let match: RegExpExecArray | null;
    while ((match = blockRe.exec(rustSrc)) !== null) {
      const body = match[1];
      const label = body.match(/label:\s*"([^"]+)"/)?.[1];
      if (!label) continue;
      const docMatch = body.match(/doc_filename:\s*(?:Some\("([^"]+)"\)|None)/);
      const docRoleRaw = body.match(/doc_role:\s*FlowDocRole::([A-Za-z]+)/)?.[1] ?? "";
      const allowsWaiting =
        body.match(/allows_waiting_for_answer:\s*(true|false)/)?.[1] === "true";
      const passiveMerge =
        body.match(/supports_passive_merge:\s*(true|false)/)?.[1] === "true";

      const roleMap: Record<string, string> = {
        Gate: "gate",
        OptionalDraft: "optional_draft",
        AppendLog: "append_log",
        Summary: "summary",
        None: "none",
      };
      rustSpecs.push({
        label,
        docFile: docMatch?.[1] ?? null,
        docRole: roleMap[docRoleRaw] ?? docRoleRaw,
        allowsWaiting,
        passiveMerge,
      });
    }

    expect(rustSpecs.map((s) => s.label)).toEqual([...FLOW_STAGE_ORDER]);

    for (const rs of rustSpecs) {
      const ts = FLOW_STAGE_REGISTRY[rs.label as keyof typeof FLOW_STAGE_REGISTRY];
      expect(ts, `Missing TS descriptor for ${rs.label}`).toBeDefined();
      expect(ts.docFile).toBe(rs.docFile);
      expect(ts.docRole).toBe(rs.docRole);
      expect(Boolean(ts.capabilities.supportsWaitingForAnswer)).toBe(rs.allowsWaiting);
      expect(Boolean(ts.capabilities.passiveMergeEligible)).toBe(rs.passiveMerge);
    }

    // Verify Hotfix preset skipped_stages parity
    const hotfixBlock = rustSrc.match(
      /FlowPresetId::Hotfix[\s\S]*?skipped_stages:\s*&\[([^\]]*)\]/
    )?.[1];
    expect(hotfixBlock).toContain("FlowStageId::SelfReview");
    expect(FLOW_PRESET_REGISTRY.hotfix.skippedStages).toEqual(["self_review"]);
  });

  it("F-INV-17: resolves dynamic pipeline order, stage numbers, next/skip transitions, and bundle doc candidates", () => {
    const customPipeline: FlowState["pipeline"] = ["plan", "build", "pr", "cleanup"];
    const customFlow = mkFlow({
      pipeline: customPipeline,
      pr_number: 77,
    });

    const effective1 = getEffectiveFlowPipeline(customFlow);
    const effective2 = getEffectiveFlowPipeline(customFlow);
    expect(effective1).toEqual(["plan", "build", "pr", "cleanup"]);
    // WeakMap cache returns identical array reference for repeated calls
    expect(effective2).toBe(effective1);
    expect(getStageNumberCode(customFlow, "pr", "PR #77")).toBe("STAGE 03 · PR #77");
    expect(getStageNumberCode(customFlow, "cleanup")).toBe("STAGE 04 · CLEANUP");
    expect(getNextActiveStage(customFlow, "build")).toBe("pr");
    expect(getSkipTargetStage(customFlow, "build")).toBe("cleanup");

    // Hotfix preset dynamically skips self_review in default 6-stage pipeline
    const hotfixFlow = mkFlow({ preset: "hotfix" });
    expect(getNextActiveStage(hotfixFlow, "build")).toBe("pr");

    // Bundle candidates reflect pipeline order and exclude doc-less ActionGate stages
    expect(getBundleDocCandidates(customFlow).map((c) => c.file)).toEqual([
      "01-plan.md",
      "03-pr-draft.md",
      "05-summary.md",
    ]);

    // Stepper formatter handles PR numbers and review rounds
    expect(formatFlowStepperStageLabel(customFlow, "pr")).toBe("PR #77");
    expect(
      formatFlowStepperStageLabel(
        mkFlow({
          review_tracker: {
            current_round: 3,
            request_count: 3,
            feedback_count: 2,
            fix_count: 2,
            events: [],
          },
        }),
        "code_review"
      )
    ).toBe("코드리뷰 R3");
  });

  it("F-INV-17: inspectFlowStageDoc hook delegates verdict parsing and safely defaults other stages", () => {
    expect(inspectFlowStageDoc("self_review", "## Verdict: NEEDS_FIX\n- Bug").needsFix).toBe(
      true
    );
    expect(inspectFlowStageDoc("self_review", "## Verdict: CLEAN\nAll good").needsFix).toBe(
      false
    );
    expect(inspectFlowStageDoc("plan", "Critical requirement").needsFix).toBe(false);
  });

  it("F-INV-03 & F-INV-17: stageViewRegistry preserves build active/ready distinction and Stage 4/5 working copy with dynamic numbering", () => {
    const activeBuild = mkFlow({
      current_stage: "build",
      stages: {
        ...mkFlow().stages,
        build: { status: "active", doc_file: null, doc_revision: 0 },
      },
    });
    expect(resolveDecisionHeroCopy(activeBuild, "build", true).headline).toBe(
      "구현을 진행할 준비가 되었습니다"
    );

    const readyBuild = mkFlow({
      current_stage: "build",
      stages: {
        ...mkFlow().stages,
        build: { status: "awaiting_approval", doc_file: null, doc_revision: 0 },
      },
    });
    expect(resolveDecisionHeroCopy(readyBuild, "build", true).headline).toBe(
      "구현이 완료되었습니다"
    );

    // Stage 4 PR creation MUST NEVER display feedback copy
    const prWorking = resolveWorkingHeroCopy(mkFlow({ current_stage: "pr" }), "pr", "creating");
    expect(prWorking.code).toBe("STAGE 04 · CREATING PR");
    expect(prWorking.headline).not.toContain("피드백");

    // Stage 5 finishing_create vs feedback copy
    const finishing = resolveWorkingHeroCopy(
      mkFlow({ current_stage: "code_review", pr_number: 42 }),
      "code_review",
      "finishing_create"
    );
    expect(finishing.code).toBe("STAGE 05 · PR #42");
    expect(finishing.headline).toContain("PR #42 생성을 마무리하고 있습니다");

    // Custom 4-stage pipeline updates stage code number automatically
    const customPr = resolveWorkingHeroCopy(
      mkFlow({ current_stage: "pr", pipeline: ["plan", "build", "pr", "cleanup"] }),
      "pr",
      "drafting"
    );
    expect(customPr.code).toBe("STAGE 03 · PR DRAFT");
  });

  it("F-INV-17: shouldCheckFlowStageDoc uses capabilities (requiresLiveAiForCompletion, optional_draft note, doc_gate)", () => {
    const activeBuild = mkFlow({
      current_stage: "build",
      stages: {
        ...mkFlow().stages,
        build: { status: "active", doc_file: null, doc_revision: 0 },
      },
    });
    // Build without live AI must NOT trigger doc check (prevents false completion on crashed terminal)
    expect(
      shouldCheckFlowStageDoc({
        flow: activeBuild,
        prevBucket: "running",
        curBucket: "idle",
        hasLiveAiInWt: false,
      })
    ).toBe(false);
    expect(
      shouldCheckFlowStageDoc({
        flow: activeBuild,
        prevBucket: "running",
        curBucket: "ready",
        hasLiveAiInWt: true,
      })
    ).toBe(true);

    // PR creating_pr must NOT trigger doc check, while drafting_pr DOES
    const prCreating = mkFlow({
      current_stage: "pr",
      stages: {
        ...mkFlow().stages,
        pr: { status: "active", doc_file: "03-pr-draft.md", doc_revision: 0, note: "creating_pr" },
      },
    });
    expect(
      shouldCheckFlowStageDoc({
        flow: prCreating,
        prevBucket: "running",
        curBucket: "ready",
        hasLiveAiInWt: true,
      })
    ).toBe(false);

    const prDrafting = mkFlow({
      current_stage: "pr",
      stages: {
        ...mkFlow().stages,
        pr: { status: "active", doc_file: "03-pr-draft.md", doc_revision: 0, note: "drafting_pr" },
      },
    });
    expect(
      shouldCheckFlowStageDoc({
        flow: prDrafting,
        prevBucket: "running",
        curBucket: "ready",
        hasLiveAiInWt: true,
      })
    ).toBe(true);

    // Strict waiting_for_answer edge guard: ONLY live running -> ready|idle, never needs_you or undefined
    const activePlan = mkFlow({ current_stage: "plan" });
    expect(
      shouldMarkWaitingForAnswerOnEdge({
        flow: activePlan,
        prevBucket: "running",
        curBucket: "ready",
        hasLiveAiInWt: true,
      })
    ).toBe(true);
    expect(
      shouldMarkWaitingForAnswerOnEdge({
        flow: activePlan,
        prevBucket: "needs_you",
        curBucket: "idle",
        hasLiveAiInWt: true,
      })
    ).toBe(false);
    expect(
      shouldMarkWaitingForAnswerOnEdge({
        flow: activePlan,
        prevBucket: undefined,
        curBucket: "ready",
        hasLiveAiInWt: true,
      })
    ).toBe(false);

    expect(
      shouldClearStaleWaitingForAnswer({ waiting_for_answer: true }, "running")
    ).toBe(true);
    expect(
      shouldClearStaleWaitingForAnswer({ waiting_for_answer: true }, "ready")
    ).toBe(false);
  });
});
