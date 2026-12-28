import { describe, expect, it } from "vitest";
import type { FlowCustomStageSpec, FlowState } from "../types/flow";
import {
  formatFlowStepperStageLabel,
  getBundleDocCandidates,
  getEffectiveFlowPipeline,
  getFlowStageDescriptor,
  getNextActiveStage,
  getStageNumberCode,
} from "./flowRegistry";
import { resolveFlowGateActions } from "./flowGateResolver";
import {
  isFlowStageInterrupted,
  resolveFlowPaneMode,
  resolveInterruptedResumeSpec,
} from "./flowViewState";
import {
  resolveDecisionHeroCopy,
  resolveWorkingHeroCopy,
} from "../components/flow/stageViewRegistry";
import {
  buildInitialPipelineDraft,
  createCustomStageFromRepoSkill,
  formatProjectFlowSummary,
  formatSkillDirectSlashToken,
  generateCustomDocFilename,
  generateCustomStageId,
  insertStageIntoPipeline,
  movePipelineStage,
  toggleOptionalBuiltinStage,
} from "./flowPipelineConfig";

const DESIGN_STAGE: FlowCustomStageSpec = {
  id: "c_design",
  label: "아키텍처 설계",
  short_label: "설계",
  mode: "doc_gate",
  doc_file: "c-design.md",
  skill: "/corp-design",
  prompt_hint: "API 스펙 정리",
  allow_code_edits: false,
  skip_in_hotfix: true,
};

const QA_STAGE: FlowCustomStageSpec = {
  id: "c_qa",
  label: "단위·통합 테스트",
  short_label: "테스트",
  mode: "action_gate",
  doc_file: null,
  skill: "/corp-test",
  prompt_hint: "핵심 테스트 작성",
  allow_code_edits: true,
  skip_in_hotfix: false,
};

const RELEASE_STAGE: FlowCustomStageSpec = {
  id: "c_release",
  label: "릴리즈 노트",
  short_label: "릴리즈",
  mode: "doc_gate",
  doc_file: "c-release.md",
  skill: null,
  prompt_hint: null,
  allow_code_edits: false,
  skip_in_hotfix: true,
};

function mkCustomFlow(overrides: Partial<FlowState> = {}): FlowState {
  const customStages = [DESIGN_STAGE, QA_STAGE, RELEASE_STAGE];
  return {
    version: 1,
    id: "flow-custom-1",
    project_id: "p1",
    branch: "feat/custom",
    goal: "Build dynamic custom flow",
    preset: "full",
    pipeline: [
      "plan",
      "c_design",
      "build",
      "c_qa",
      "self_review",
      "pr",
      "code_review",
      "c_release",
      "cleanup",
    ],
    custom_stages: customStages,
    current_stage: "plan",
    stages: {
      plan: { status: "awaiting_approval", doc_file: "01-plan.md", doc_revision: 1 },
      c_design: { status: "pending", doc_file: "c-design.md", doc_revision: 0 },
      build: { status: "pending", doc_file: null, doc_revision: 0 },
      c_qa: { status: "pending", doc_file: null, doc_revision: 0 },
      self_review: { status: "pending", doc_file: "02-self-review.md", doc_revision: 0 },
      pr: { status: "pending", doc_file: "03-pr-draft.md", doc_revision: 0 },
      code_review: { status: "pending", doc_file: "04-pr-log.md", doc_revision: 0 },
      c_release: { status: "pending", doc_file: "c-release.md", doc_revision: 0 },
      cleanup: { status: "pending", doc_file: "05-summary.md", doc_revision: 0 },
    },
    waiting_for_answer: false,
    created_ms: 1000,
    updated_ms: 1000,
    ...overrides,
  };
}

describe("F-INV-18: Project Custom Flow Stages & Skill Chain", () => {
  it("resolves custom stage descriptors with WeakMap caching and safe unknown fallback", () => {
    const flow = mkCustomFlow();
    const d1 = getFlowStageDescriptor("c_design", flow);
    const d2 = getFlowStageDescriptor("c_design", flow);
    const readonlyRef: readonly FlowCustomStageSpec[] = flow.custom_stages!;
    const d3 = getFlowStageDescriptor("c_design", { custom_stages: readonlyRef });
    expect(d1).toBe(d2);
    expect(d1).toBe(d3);
    expect(d1.kind).toBe("doc_gate");
    expect(d1.docFile).toBe("c-design.md");
    expect(d1.capabilities.enterPromptKind).toBe("custom_stage");
    expect(d1.capabilities.revisePromptKind).toBe("custom_stage_revise");

    const qa = getFlowStageDescriptor("c_qa", flow);
    expect(qa.kind).toBe("action_gate");
    expect(qa.docFile).toBeNull();
    expect(qa.capabilities.requiresLiveAiForCompletion).toBe(true);
    expect(qa.capabilities.canPeekApprovedPlan).toBe(true);

    // Unknown custom stage ID never crashes
    const fallback = getFlowStageDescriptor("c_deleted_stage", flow);
    expect(fallback.label).toBe("deleted_stage");
    expect(fallback.capabilities.enterPromptKind).toBe("custom_stage");
  });

  it("computes effective pipeline, dynamic stage numbers, hotfix skip_in_hotfix, and bundle candidates", () => {
    const flow = mkCustomFlow();
    const pipeline = getEffectiveFlowPipeline(flow);
    expect(pipeline).toEqual([
      "plan",
      "c_design",
      "build",
      "c_qa",
      "self_review",
      "pr",
      "code_review",
      "c_release",
      "cleanup",
    ]);
    expect(getStageNumberCode(flow, "c_design")).toBe("STAGE 02 · DESIGN");
    expect(getStageNumberCode(flow, "cleanup")).toBe("STAGE 09 · CLEANUP");
    expect(formatFlowStepperStageLabel(flow, "c_design")).toBe("설계");

    // Hotfix skips c_design (skip_in_hotfix=true) & self_review, but keeps c_qa (skip_in_hotfix=false)
    const hotfix = mkCustomFlow({ preset: "hotfix" });
    expect(getNextActiveStage(hotfix, "plan")).toBe("build");
    expect(getNextActiveStage(hotfix, "build")).toBe("c_qa");
    expect(getNextActiveStage(hotfix, "c_qa")).toBe("pr");

    // Bundle candidates include custom DocGate docs in pipeline order and omit ActionGate stages
    expect(getBundleDocCandidates(flow).map((c) => c.file)).toEqual([
      "01-plan.md",
      "c-design.md",
      "02-self-review.md",
      "03-pr-draft.md",
      "04-pr-log.md",
      "c-release.md",
      "05-summary.md",
    ]);
  });

  it("resolves gate actions smoothly across all built-in <-> custom stage boundaries", () => {
    // 1. plan -> c_design
    const planGate = resolveFlowGateActions(mkCustomFlow({ current_stage: "plan" }));
    expect(planGate.primary?.targetStage).toBe("c_design");
    expect(planGate.primary?.promptKind).toBe("custom_stage");
    expect(planGate.primary?.label).toContain("아키텍처 설계");

    // 2. c_design -> build
    const designGate = resolveFlowGateActions(
      mkCustomFlow({
        current_stage: "c_design",
        stages: {
          ...mkCustomFlow().stages,
          c_design: { status: "awaiting_approval", doc_file: "c-design.md", doc_revision: 1 },
        },
      })
    );
    expect(designGate.primary?.targetStage).toBe("build");
    expect(designGate.primary?.promptKind).toBe("build");
    expect(designGate.canRevise).toBe(true);
    expect(designGate.revisePromptKind).toBe("custom_stage_revise");
    expect(designGate.canEditDoc).toBe(true);

    // 3. build -> c_qa (even under Hotfix because c_qa.skip_in_hotfix is false)
    const buildHotfixGate = resolveFlowGateActions(
      mkCustomFlow({ current_stage: "build", preset: "hotfix" }),
      { buildPolicy: "local", verifyCommand: "npm test" }
    );
    expect(buildHotfixGate.primary?.targetStage).toBe("c_qa");
    expect(buildHotfixGate.primary?.promptKind).toBe("custom_stage");
    expect(buildHotfixGate.showLocalVerify).toBe(true);

    // 4. self_review -> custom stage inserted before PR
    const flowBeforePr = mkCustomFlow({
      pipeline: ["plan", "build", "self_review", "c_design", "pr", "code_review", "cleanup"],
      current_stage: "self_review",
    });
    const srClean = resolveFlowGateActions(flowBeforePr, { selfReviewNeedsFix: false });
    expect(srClean.primary?.targetStage).toBe("c_design");
    expect(srClean.primary?.promptKind).toBe("custom_stage");
    expect(srClean.skip?.targetStage).toBe("pr");

    // 5a. pending custom stage offers start_custom_stage primary + skip to next stage
    const pendingCustom = resolveFlowGateActions({
      ...flowBeforePr,
      current_stage: "c_design",
      stages: {
        ...flowBeforePr.stages,
        c_design: { status: "pending", doc_file: "c-design.md", doc_revision: 0 },
      },
    });
    expect(pendingCustom.primary?.id).toBe("start_custom_stage");
    expect(pendingCustom.primary?.targetStage).toBe("c_design");
    expect(pendingCustom.primary?.promptKind).toBe("custom_stage");
    expect(pendingCustom.skip?.targetStage).toBe("pr");
    expect(pendingCustom.skip?.markCurrent).toBe("skipped");

    // 5b. custom stage awaiting_approval directly before PR promotes 1-click PR creation + draft secondary
    const beforePrCustom = resolveFlowGateActions({
      ...flowBeforePr,
      current_stage: "c_design",
      stages: {
        ...flowBeforePr.stages,
        c_design: { status: "awaiting_approval", doc_file: "c-design.md", doc_revision: 1 },
      },
    });
    expect(beforePrCustom.primary?.id).toBe("create_pr");
    expect(beforePrCustom.primary?.promptKind).toBe("pr_create");
    expect(beforePrCustom.secondaryPrDraft?.promptKind).toBe("pr_draft");

    // 6. code_review -> c_release
    const crGate = resolveFlowGateActions(mkCustomFlow({ current_stage: "code_review", pr_number: 12 }));
    expect(crGate.primary?.targetStage).toBe("c_release");
    expect(crGate.primary?.promptKind).toBe("custom_stage");
  });

  it("handles pane modes, interrupted recovery, and hero copy for custom DocGate & ActionGate stages", () => {
    const flow = mkCustomFlow({
      current_stage: "c_design",
      stages: {
        ...mkCustomFlow().stages,
        c_design: { status: "active", doc_file: "c-design.md", doc_revision: 0 },
      },
    });

    // Pending custom DocGate (e.g., passively entered after PR merge) renders decision_hero, not working_hero
    expect(
      resolveFlowPaneMode({
        needsGoalEntry: false,
        editingDoc: false,
        hasDocFilename: true,
        hasCodeDoc: false,
        hasMarkdownDoc: false,
        viewingStage: "c_release",
        viewingStatus: "pending",
        viewingDocUpdatedMs: 0,
        isViewingCurrentStage: true,
        peekPlanDuringBuild: false,
        isAiRunning: false,
        dispatchPending: false,
        waitingForAnswer: false,
        hasLiveAiSession: true,
        customStages: flow.custom_stages,
      })
    ).toBe("decision_hero");
    const pendingReleaseCopy = resolveDecisionHeroCopy(
      mkCustomFlow({ current_stage: "c_release" }),
      "c_release",
      true
    );
    expect(pendingReleaseCopy.headline).toContain("시작할 준비가 되었습니다");

    // Live AI waiting for c-design.md -> working_hero
    expect(
      resolveFlowPaneMode({
        needsGoalEntry: false,
        editingDoc: false,
        hasDocFilename: true,
        hasCodeDoc: false,
        hasMarkdownDoc: false,
        viewingStage: "c_design",
        viewingStatus: "active",
        viewingDocUpdatedMs: 0,
        isViewingCurrentStage: true,
        peekPlanDuringBuild: false,
        isAiRunning: false,
        dispatchPending: false,
        waitingForAnswer: false,
        hasLiveAiSession: true,
        customStages: flow.custom_stages,
      })
    ).toBe("working_hero");

    // Dead AI session -> interrupted recovery with custom_stage prompt
    expect(
      isFlowStageInterrupted({
        flow,
        viewingStage: "c_design",
        isViewingCurrentStage: true,
        isAiRunning: false,
        dispatchPending: false,
        hasLiveAiSession: false,
        hasMarkdownDoc: false,
      })
    ).toBe(true);
    const resume = resolveInterruptedResumeSpec("c_design", {
      customStages: flow.custom_stages,
    });
    expect(resume.promptKind).toBe("custom_stage");
    expect(resume.label).toContain("아키텍처 설계");

    // Working & Decision hero copy reflect custom stage label & dynamic sequence
    const workCopy = resolveWorkingHeroCopy(flow, "c_design");
    expect(workCopy.code).toBe("STAGE 02 · DESIGN");
    expect(workCopy.headline).toContain("아키텍처 설계");

    const qaReadyFlow = mkCustomFlow({
      current_stage: "c_qa",
      stages: {
        ...mkCustomFlow().stages,
        c_qa: { status: "awaiting_approval", doc_file: null, doc_revision: 0 },
      },
    });
    const qaCopy = resolveDecisionHeroCopy(qaReadyFlow, "c_qa", true);
    expect(qaCopy.code).toBe("STAGE 04 · READY");
    expect(qaCopy.headline).toContain("단위·통합 테스트");
  });

  it("validates flowPipelineConfig pure helpers (ID/doc generation, anchor move, skill-to-stage, summary)", () => {
    const usedIds = new Set<string>(["c_design"]);
    expect(generateCustomStageId("Design", usedIds)).toBe("c_design_2");
    expect(generateCustomStageId("보안 점검", usedIds)).toBe("c_step");

    const usedDocs = new Set<string>(["c-design.md"]);
    expect(generateCustomDocFilename("c_design", usedDocs)).toBe("c-design-2.md");

    // Anchor-preserving move keeps plan at 0 and cleanup at last
    const base = insertStageIntoPipeline(
      ["plan", "build", "self_review", "pr", "code_review", "cleanup"],
      "c_design",
      "plan"
    );
    expect(base[1]).toBe("c_design");
    expect(movePipelineStage(base, 1, -1)[0]).toBe("plan");
    expect(movePipelineStage(base, 1, 1)[2]).toBe("c_design");

    // Toggle optional built-in stages
    const withoutSr = toggleOptionalBuiltinStage(base, "self_review");
    expect(withoutSr).not.toContain("self_review");
    const restoredSr = toggleOptionalBuiltinStage(withoutSr, "self_review");
    expect(restoredSr.indexOf("self_review")).toBeLessThan(restoredSr.indexOf("pr"));

    // Create custom stage from discovered repo skill
    const created = createCustomStageFromRepoSkill(
      {
        name: "corp-audit",
        invoke_token: "/corp-audit",
        source: ".claude/skills",
        description: "Security and perf audit",
      },
      new Set(),
      new Set()
    );
    expect(created.id).toBe("c_corp_audit");
    expect(created.doc_file).toBe("c-corp-audit.md");
    expect(created.skill).toBe("/corp-audit");

    // Direct slash token formatting
    expect(formatSkillDirectSlashToken("corp-plan")).toBe("/corp-plan");
    expect(formatSkillDirectSlashToken("/corp-plan")).toBe("/corp-plan");
    expect(formatSkillDirectSlashToken("$codex-plan")).toBe("$codex-plan");

    // Summary & draft builder
    expect(formatProjectFlowSummary(null)).toBe("기본 6단계");
    const draft = buildInitialPipelineDraft({
      flow_custom_stages: [DESIGN_STAGE],
      flow_pipeline: ["plan", "c_design", "build", "pr", "cleanup"],
      flow_stage_skills: { plan: "/p", build: "/b", c_design: "/d" },
      flow_skill_chain_mode: "direct_slash",
    });
    expect(draft.skillChainMode).toBe("direct_slash");
    expect(draft.pipeline).toEqual(["plan", "c_design", "build", "pr", "cleanup"]);
    expect(
      formatProjectFlowSummary({
        flow_custom_stages: [DESIGN_STAGE],
        flow_pipeline: ["plan", "c_design", "build", "pr", "cleanup"],
        flow_stage_skills: { plan: "/p", build: "/b", c_design: "/d" },
      })
    ).toBe("5단계 (커스텀 +1) · 스킬 3개");
  });
});
