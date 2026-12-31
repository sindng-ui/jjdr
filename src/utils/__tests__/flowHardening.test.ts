import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { FlowState } from "../../types/flow";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import { handleDocSplitEscape } from "../docSplitWorkspace";
import { cleanupUiForRemovedWorktrees } from "../teardownUiCleanup";
import { resolveFlowGateActions } from "../flowMachine";
import { formatFlowPipelineDotsTooltip } from "../../components/zen/FlowPipelineMiniDots";
import {
  extractPrUrlFromPreviewLines,
  isEligibleForPassiveFlowMerge,
  isFlowStageInterrupted,
  resolveFlowPaneMode,
  resolveInterruptedResumeSpec,
  resolvePassiveFlowReviewSignals,
} from "../flowViewState";

const ROOT = path.resolve(__dirname, "../../..");

function readRepoFile(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function mkFlow(overrides: Partial<FlowState> = {}): FlowState {
  return {
    version: 1,
    id: "flow-hardening",
    project_id: "p1",
    branch: "feat/hardening",
    goal: "Harden Flow regressions",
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

describe("Flow Development Mode hardening & regression suite", () => {
  beforeEach(() => {
    useAppStore.setState({ terminals: {} });
    useFlowStore.setState({
      flowsByWorktree: {},
      activeFlowWorkspace: null,
      promoteFlowTarget: null,
      flowArchiveModalOpen: false,
      zenAutoOpenedStamps: {},
    });
    useUiStore.setState({
      viewMode: "radar",
      zenModeTab: "inbox",
      docTerminalSplitMode: false,
      markdownViewerTarget: null,
      codeViewerTarget: null,
      attachedAddress: null,
      selectedCardKey: null,
      selectedAddress: null,
      terminalDrawerOpen: false,
    });
  });

  it("F-INV-07: extractPrUrlFromPreviewLines parses GitHub/GHE URLs, picks latest, ignores noise", () => {
    expect(
      extractPrUrlFromPreviewLines([
        "Creating pull request for feat/x into main",
        "https://github.com/org/repo/pull/12",
        "Done!",
        "https://github.sec.samsung.net/team/app/pull/408",
      ])
    ).toEqual({
      prNumber: 408,
      prUrl: "https://github.sec.samsung.net/team/app/pull/408",
    });

    expect(
      extractPrUrlFromPreviewLines([
        "https://github.com/org/repo/issues/99",
        "no pr created here",
      ])
    ).toBeNull();
  });

  it("F-INV-06: isEligibleForPassiveFlowMerge blocks uncommitted / pre-PR branches", () => {
    // 0-commit fresh branch or dirty working tree -> strictly blocked
    expect(
      isEligibleForPassiveFlowMerge({ current_stage: "plan" }, null, 0, true)
    ).toBe(false);
    expect(
      isEligibleForPassiveFlowMerge({ current_stage: "self_review" }, null, 0, true)
    ).toBe(false);
    expect(
      isEligibleForPassiveFlowMerge({ current_stage: "pr" }, null, 0, true)
    ).toBe(false);
    expect(
      isEligibleForPassiveFlowMerge({ current_stage: "pr" }, 42, 2, true)
    ).toBe(false);

    // Real PR + clean tree at pr/code_review, or already in cleanup with clean tree -> allowed
    expect(
      isEligibleForPassiveFlowMerge({ current_stage: "pr" }, 42, 0, true)
    ).toBe(true);
    expect(
      isEligibleForPassiveFlowMerge({ current_stage: "code_review" }, 42, 0, true)
    ).toBe(true);
    expect(
      isEligibleForPassiveFlowMerge({ current_stage: "cleanup" }, null, 0, true)
    ).toBe(true);
  });

  it("F-INV-15: Hotfix preset promotes Build primary CTA to direct 1-click PR creation while keeping optional draft and self-review", () => {
    const hotfixBuild = mkFlow({
      preset: "hotfix",
      current_stage: "build",
      stages: {
        ...mkFlow().stages,
        plan: { status: "done", doc_file: "01-plan.md", doc_revision: 1 },
        build: { status: "awaiting_approval", doc_file: null, doc_revision: 0 },
        self_review: { status: "skipped", doc_file: "02-self-review.md", doc_revision: 0 },
      },
    });
    const gate = resolveFlowGateActions(hotfixBuild, { buildPolicy: "ci_only" });
    expect(gate.primary?.id).toBe("create_pr");
    expect(gate.primary?.promptKind).toBe("pr_create");
    expect(gate.primary?.targetStage).toBe("pr");
    expect(gate.secondaryPrDraft?.id).toBe("prepare_pr_draft");
    expect(gate.secondaryPrDraft?.targetStage).toBe("pr");
    expect(gate.skip?.targetStage).toBe("self_review");
    expect(gate.showLocalVerify).toBe(false);
  });

  it("F-INV-16: interrupted active stage without live AI never traps in working_hero", () => {
    const activePlan = mkFlow({ current_stage: "plan" });
    expect(
      resolveFlowPaneMode({
        needsGoalEntry: false,
        editingDoc: false,
        hasDocFilename: true,
        hasCodeDoc: false,
        hasMarkdownDoc: false,
        viewingStage: "plan",
        viewingStatus: "active",
        viewingDocUpdatedMs: 0,
        isViewingCurrentStage: true,
        peekPlanDuringBuild: false,
        isAiRunning: false,
        dispatchPending: false,
        waitingForAnswer: false,
        hasLiveAiSession: false,
      })
    ).toBe("decision_hero");

    expect(
      isFlowStageInterrupted({
        flow: activePlan,
        viewingStage: "plan",
        isViewingCurrentStage: true,
        isAiRunning: false,
        dispatchPending: false,
        hasLiveAiSession: false,
        hasMarkdownDoc: false,
      })
    ).toBe(true);

    expect(resolveInterruptedResumeSpec("build").promptKind).toBe("build");
    expect(resolveInterruptedResumeSpec("self_review").promptKind).toBe("self_review");
    expect(resolveInterruptedResumeSpec("pr").promptKind).toBe("pr_create");
    expect(
      resolveInterruptedResumeSpec("pr", { stageNote: "drafting_pr" }).promptKind
    ).toBe("pr_draft");
    expect(
      resolveInterruptedResumeSpec("pr", { stageNote: "creating_pr" }).promptKind
    ).toBe("pr_create");
    expect(
      resolveInterruptedResumeSpec("pr", { prNumber: 42 }).promptKind
    ).toBeNull();
    // Long-lived Stage 5 (code_review) and Stage 6 (cleanup) must NEVER show false "interrupted" warning
    expect(
      isFlowStageInterrupted({
        flow: mkFlow({
          current_stage: "code_review",
          stages: {
            ...mkFlow().stages,
            code_review: { status: "active", doc_file: "04-pr-log.md", doc_revision: 0 },
          },
        }),
        viewingStage: "code_review",
        isViewingCurrentStage: true,
        isAiRunning: false,
        dispatchPending: false,
        hasLiveAiSession: false,
        hasMarkdownDoc: false,
      })
    ).toBe(false);
    expect(
      isFlowStageInterrupted({
        flow: mkFlow({
          current_stage: "cleanup",
          stages: {
            ...mkFlow().stages,
            cleanup: { status: "active", doc_file: "05-summary.md", doc_revision: 0 },
          },
        }),
        viewingStage: "cleanup",
        isViewingCurrentStage: true,
        isAiRunning: false,
        dispatchPending: false,
        hasLiveAiSession: false,
        hasMarkdownDoc: false,
      })
    ).toBe(false);
  });

  it("F-INV-14: handleDocSplitEscape follows 4-tier priority and returns to Zen Inbox", () => {
    useUiStore.setState({
      docTerminalSplitMode: true,
      codeViewerTarget: {
        absolutePath: "K:/repo/a.ts",
        relativePath: "a.ts",
        projectName: "jjdr",
        rootPath: "K:/repo",
      },
    });
    useFlowStore.setState({
      activeFlowWorkspace: {
        worktreePath: "K:\\repo-wt-1",
        projectId: "p1",
        projectName: "jjdr",
        branch: "feat/1",
        viewingStage: "plan",
        browseAllFiles: false,
        editingDoc: true,
        docVersionTick: 0,
        returnToZenInbox: true,
        openedAtMs: 1000,
      },
    });

    // 1. Editing doc -> closes editor first
    expect(handleDocSplitEscape()).toBe("yield_suboverlay");
    expect(useFlowStore.getState().activeFlowWorkspace?.editingDoc).toBe(false);

    // 2. Code viewer open -> closes code viewer and bumps doc version
    expect(handleDocSplitEscape()).toBe("closed_doc");
    expect(useUiStore.getState().codeViewerTarget).toBeNull();
    expect(useFlowStore.getState().activeFlowWorkspace?.docVersionTick).toBe(1);

    // 3. Final Esc -> exits Alt+W and returns to Zen Inbox
    expect(handleDocSplitEscape()).toBe("exited_split");
    expect(useUiStore.getState().docTerminalSplitMode).toBe(false);
    expect(useUiStore.getState().viewMode).toBe("zen");
    expect(useUiStore.getState().zenModeTab).toBe("inbox");
    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();
  });

  it("F-INV-12: cleanupUiForRemovedWorktrees closes active Flow Alt+W, removes flow, and returns to Zen Inbox", () => {
    const wt = "K:\\repo-wt-done";
    useFlowStore.getState().upsertFlow(wt, mkFlow({ current_stage: "cleanup" }));
    useFlowStore.getState().setActiveFlowWorkspace({
      worktreePath: wt,
      projectId: "p1",
      projectName: "jjdr",
      branch: "feat/done",
      viewingStage: "cleanup",
      browseAllFiles: false,
      editingDoc: false,
      docVersionTick: 0,
      returnToZenInbox: true,
      openedAtMs: 1000,
    });
    useUiStore.setState({
      docTerminalSplitMode: true,
      selectedCardKey: "wt::p1::k:/repo-wt-done",
      attachedAddress: "term-1",
      terminalDrawerOpen: true,
    });

    cleanupUiForRemovedWorktrees([
      { projectId: "p1", worktreePath: wt, terminalAddresses: ["term-1"] },
    ]);

    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();
    expect(useFlowStore.getState().flowsByWorktree["k:/repo-wt-done"]).toBeUndefined();
    expect(useUiStore.getState().docTerminalSplitMode).toBe(false);
    expect(useUiStore.getState().viewMode).toBe("zen");
    expect(useUiStore.getState().zenModeTab).toBe("inbox");
  });

  it("F-INV-10 & F-INV-13: zenAutoOpenedStamps stays capped at 200 and bumpFlowDocVersion normalizes paths", () => {
    const store = useFlowStore.getState();
    for (let i = 0; i < 225; i += 1) {
      store.markZenAutoOpened(`wt::p1::/repo/wt-${i}`, `stamp-${i}`);
    }
    expect(Object.keys(useFlowStore.getState().zenAutoOpenedStamps).length).toBeLessThanOrEqual(
      200
    );

    useFlowStore.getState().setActiveFlowWorkspace({
      worktreePath: "K:\\Repo\\WT-1\\",
      projectId: "p1",
      projectName: "jjdr",
      branch: "feat/1",
      viewingStage: "plan",
      browseAllFiles: false,
      editingDoc: false,
      docVersionTick: 0,
    });
    useFlowStore.getState().bumpFlowDocVersion("k:/repo/wt-1");
    expect(useFlowStore.getState().activeFlowWorkspace?.docVersionTick).toBe(1);
  });

  it("F-INV-03 & F-INV-14 static contracts: luxury minimal UI, handoff latch, and build copy branch", () => {
    const workingHero = readRepoFile("src/components/flow/FlowWorkingHero.tsx");
    const stageViewReg = readRepoFile("src/components/flow/stageViewRegistry.ts");
    expect(workingHero).not.toMatch(/MonsterAvatar|workerPersona|jjdr-run-spinner|LIVE TELEMETRY/);
    // Stage 4 (pr) must strictly remain PR creation / draft — never feedback copy
    expect(workingHero).toContain("prWorkingMode?: FlowPrWorkingMode");
    expect(workingHero).toContain("resolveWorkingHeroCopy");
    expect(stageViewReg).toContain("finishing_create");

    const gateActionBar = readRepoFile("src/components/flow/FlowGateActionBar.tsx");
    expect(gateActionBar).not.toContain("jjdr-run-spinner");
    expect(gateActionBar).toContain("jjdr-dot-pulse");

    const leftShell = readRepoFile("src/components/flow/FlowLeftPaneShell.tsx");
    expect(leftShell).toContain("useFlowDispatchHandoff");
    expect(leftShell).toContain("useFlowStageDocSync");
    expect(leftShell).toContain("useFlowPrDetection");
    expect(leftShell).toContain("resolveFlowPaneMode");
    expect(leftShell).toContain("isFlowStageInterrupted");
    expect(leftShell).toContain("FlowCodeReviewWorkspace");
    expect(leftShell).toContain("FlowCleanupWorkspace");

    const decisionCard = readRepoFile("src/components/flow/FlowDecisionHeroCard.tsx");
    expect(decisionCard).toContain("resolveDecisionHeroCopy");
    expect(stageViewReg).toContain('flow.stages.build?.status === "awaiting_approval"');
    expect(stageViewReg).toContain('"detecting"');
    // Stage 4 decision card must NOT mount reviewer assignment / PR review panel
    expect(decisionCard).not.toContain("FlowPrReviewPanel");

    const codeReviewWs = readRepoFile("src/components/flow/FlowCodeReviewWorkspace.tsx");
    expect(codeReviewWs).toContain("FlowPrReviewPanel");
    expect(codeReviewWs).not.toContain("jjdr-run-spinner");

    const cleanupWs = readRepoFile("src/components/flow/FlowCleanupWorkspace.tsx");
    expect(cleanupWs).toContain("flowCompleteCleanup");
    expect(cleanupWs).not.toContain("jjdr-run-spinner");

    const prPanel = readRepoFile("src/components/flow/FlowPrReviewPanel.tsx");
    expect(prPanel).not.toContain("FlowQuickReviewerBanner");
    expect(prPanel).toContain("setReviewPickerTarget");
    expect(prPanel).toContain("FlowRerequestPanel");
    expect(prPanel).not.toContain("resolveReviewerTiersPayload(explicitIds, {}");
    const pickerModal = readRepoFile("src/components/team/ReviewerPickerModal.tsx");
    expect(pickerModal).toContain("flowRecordReviewEvent");
    const rereqPanel = readRepoFile("src/components/flow/FlowRerequestPanel.tsx");
    expect(rereqPanel).not.toContain("jjdr-run-spinner");
    expect(rereqPanel).toContain("buildRerequestReviewerCandidates");
    expect(rereqPanel).toContain("writeLastFlowReviewTier");
    expect(rereqPanel).toContain("ReviewerTierSegmentedControl");
    expect(rereqPanel).toContain("resolveRerequestTierMap");
  });

  it("F-INV-06 & F-INV-07 hardening: bounded PR URL last-match, overflow rejection, and positive prNumber merge guard", () => {
    expect(
      extractPrUrlFromPreviewLines([
        "First https://github.com/org/repo/pull/12 then https://github.com/org/repo/pull/456.",
      ])
    ).toEqual({
      prNumber: 456,
      prUrl: "https://github.com/org/repo/pull/456",
    });

    expect(
      extractPrUrlFromPreviewLines([
        "https://github.com/org/repo/pull/9999999999",
        "https://github.com/org/repo/pull/4294967296",
        "https://github.com/org/repo/pull/123abc",
      ])
    ).toBeNull();

    expect(
      extractPrUrlFromPreviewLines(["Created (https://github.com/org/repo/pull/789)"])
    ).toEqual({
      prNumber: 789,
      prUrl: "https://github.com/org/repo/pull/789",
    });

    // Soft-wrapped URL across box-bordered terminal lines + >25 lines above tail
    expect(
      extractPrUrlFromPreviewLines([
        "│ https://github.sec.samsung.net/team-org/very-long-repo-name/ │",
        "│ pull/4096                                                     │",
        ...Array.from({ length: 32 }, (_, i) => `summary line ${i}`),
      ])
    ).toEqual({
      prNumber: 4096,
      prUrl: "https://github.sec.samsung.net/team-org/very-long-repo-name/pull/4096",
    });

    expect(
      isEligibleForPassiveFlowMerge({ current_stage: "pr" }, 0, 0, true)
    ).toBe(false);
    expect(
      isEligibleForPassiveFlowMerge({ current_stage: "pr" }, -5, 0, true)
    ).toBe(false);
    // Stale `wt.is_merged = true` right after PR creation or while PR is still known open
    // must NEVER falsely jump `code_review` into `cleanup`
    expect(
      isEligibleForPassiveFlowMerge(
        {
          current_stage: "code_review",
          stages: {
            pr: { status: "done", completed_ms: 100_000, doc_revision: 0 },
            code_review: { status: "active", started_ms: 100_000, doc_revision: 0 },
          } as FlowState["stages"],
        },
        2,
        0,
        true,
        { hasOpenPrSignal: false, nowMs: 100_008 }
      )
    ).toBe(false);
    expect(
      isEligibleForPassiveFlowMerge(
        {
          current_stage: "code_review",
          stages: {
            pr: { status: "done", completed_ms: 100_000, doc_revision: 0 },
            code_review: { status: "active", started_ms: 100_000, doc_revision: 0 },
          } as FlowState["stages"],
        },
        2,
        0,
        true,
        { hasOpenPrSignal: true, nowMs: 200_000 }
      )
    ).toBe(false);
    expect(
      isEligibleForPassiveFlowMerge(
        {
          current_stage: "code_review",
          stages: {
            pr: { status: "done", completed_ms: 100_000, doc_revision: 0 },
            code_review: { status: "active", started_ms: 100_000, doc_revision: 0 },
          } as FlowState["stages"],
        },
        2,
        0,
        true,
        { hasOpenPrSignal: false, nowMs: 200_000 }
      )
    ).toBe(true);
  });

  it("F-INV-03 hardening: peekPlanDuringBuild enters loading_doc and docSyncResolved avoids infinite loading", () => {
    expect(
      resolveFlowPaneMode({
        needsGoalEntry: false,
        editingDoc: false,
        hasDocFilename: false,
        hasCodeDoc: false,
        hasMarkdownDoc: false,
        docSyncResolved: false,
        viewingStage: "build",
        viewingStatus: "awaiting_approval",
        viewingDocUpdatedMs: 0,
        isViewingCurrentStage: true,
        peekPlanDuringBuild: true,
        isAiRunning: false,
        dispatchPending: false,
        waitingForAnswer: false,
        hasLiveAiSession: true,
      })
    ).toBe("loading_doc");

    expect(
      resolveFlowPaneMode({
        needsGoalEntry: false,
        editingDoc: false,
        hasDocFilename: true,
        hasCodeDoc: false,
        hasMarkdownDoc: false,
        docSyncResolved: true,
        viewingStage: "plan",
        viewingStatus: "awaiting_approval",
        viewingDocUpdatedMs: 1234,
        isViewingCurrentStage: true,
        peekPlanDuringBuild: false,
        isAiRunning: false,
        dispatchPending: false,
        waitingForAnswer: false,
        hasLiveAiSession: true,
      })
    ).toBe("decision_hero");
  });

  it("F-INV-12 hardening: cleanupUiForRemovedWorktrees purges non-active Flow worktrees in batch teardown", () => {
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-active", mkFlow({ id: "a" }));
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-bg", mkFlow({ id: "b" }));
    useFlowStore.getState().upsertFlow("K:\\repo\\wt-keep", mkFlow({ id: "c" }));

    cleanupUiForRemovedWorktrees([
      { projectId: "p1", worktreePath: "K:\\repo\\wt-active" },
      { projectId: "p1", worktreePath: "K:\\repo\\wt-bg" },
    ]);

    expect(Object.keys(useFlowStore.getState().flowsByWorktree)).toEqual([
      "k:/repo/wt-keep",
    ]);
  });

  it("Documentation & guardrail cross-link integrity: spec, important guardrail, APP_MAP, flow map, and final-check skill", () => {
    const spec = readRepoFile("docs/FLOW_DEVELOPMENT_MODE_SPEC.md");
    const guardrail = readRepoFile("important/flow_guardrails.md");
    const appMap = readRepoFile("APP_MAP.md");
    const flowMap = readRepoFile("docs/app_map/flow.md");
    const finalCheckSkill = readRepoFile(".agents/skills/final-check/SKILL.md");

    expect(spec).toContain("F-INV-01");
    expect(spec).toContain("F-INV-16");
    expect(guardrail).toContain("docs/FLOW_DEVELOPMENT_MODE_SPEC.md");
    expect(guardrail).toContain("npm run check:flow");
    expect(appMap).toContain("docs/FLOW_DEVELOPMENT_MODE_SPEC.md");
    expect(appMap).toContain("important/flow_guardrails.md");
    expect(appMap).toContain("check:flow");
    expect(flowMap).toContain("FLOW_DEVELOPMENT_MODE_SPEC.md");
    expect(flowMap).toContain("flow_guardrails.md");
    expect(finalCheckSkill).toContain("npm run check:flow");
    expect(finalCheckSkill).toContain("important/flow_guardrails.md");
  });

  it("Pre-commit hardening: prevents code_review -> cleanup snap-back on stale feedback, cleans browseAllFiles Esc leak, and guards Zen Ctrl+Enter & cross-worktree liveness", () => {
    // 1. Stale `commented`/`changes_requested` before `code_review.completed_ms` must NOT bounce `cleanup` back to `code_review`
    const cleanupFlow = mkFlow({
      current_stage: "cleanup",
      stages: {
        ...mkFlow().stages,
        pr: { status: "done", completed_ms: 3_000, doc_file: "03-pr-draft.md", doc_revision: 1 },
        code_review: { status: "done", completed_ms: 5_000, doc_file: "04-pr-log.md", doc_revision: 1 },
        cleanup: { status: "active", started_ms: 5_000, doc_file: "05-summary.md", doc_revision: 0 },
      },
    });
    expect(
      resolvePassiveFlowReviewSignals(cleanupFlow, [
        { status: "commented", updated_ms: 4_000 },
        { status: "changes_requested", updated_ms: 5_000 },
      ])
    ).toEqual({ hasChangesRequested: false, allApproved: false });

    // Genuinely newer review feedback strictly after `code_review.completed_ms` DOES trigger `hasChangesRequested`
    expect(
      resolvePassiveFlowReviewSignals(cleanupFlow, [
        { status: "changes_requested", updated_ms: 5_001 },
      ])
    ).toEqual({ hasChangesRequested: true, allApproved: false });

    // 2. Exiting Alt+W via Esc while `browseAllFiles === true` must clear `activeFlowWorkspace` and return to Zen Inbox
    useUiStore.setState({ docTerminalSplitMode: true, viewMode: "radar", zenModeTab: "dispatch" });
    useFlowStore.setState({
      activeFlowWorkspace: {
        worktreePath: "K:\\repo-wt-browse",
        projectId: "p1",
        projectName: "jjdr",
        branch: "feat/browse",
        viewingStage: "plan",
        browseAllFiles: true,
        editingDoc: false,
        docVersionTick: 0,
        returnToZenInbox: true,
        openedAtMs: 1000,
      },
    });
    expect(handleDocSplitEscape()).toBe("exited_split");
    expect(useFlowStore.getState().activeFlowWorkspace).toBeNull();
    expect(useUiStore.getState().docTerminalSplitMode).toBe(false);
    expect(useUiStore.getState().viewMode).toBe("zen");
    expect(useUiStore.getState().zenModeTab).toBe("inbox");

    // 3. Static contracts: Zen Ctrl+Enter must not hijack Flow Alt+W / modals, and FlowLeftPaneShell must scope attached liveness to normWt
    const shortcuts = readRepoFile("src/hooks/useGlobalShortcuts.ts");
    expect(shortcuts).toMatch(
      /e\.key === "Enter" &&\s*ui\.viewMode === "zen" &&\s*!ui\.docTerminalSplitMode &&\s*!hasBlockingModalOpen\(ui\) &&\s*!inInput/
    );
    const leftShell = readRepoFile("src/components/flow/FlowLeftPaneShell.tsx");
    const flowLiveness = readRepoFile("src/utils/flowLiveness.ts");
    const docSyncHook = readRepoFile("src/hooks/useFlowStageDocSync.ts");
    expect(flowLiveness).toContain("terminalBelongsToWorktree(attached, normWt)");
    expect(leftShell).toContain("selectWorktreeAiLivenessMask(s.terminals");
    expect(docSyncHook).toContain("invalidateFlowDocSync()");

    // 4. Static contracts: Ctrl+Shift+D / Ctrl+Shift+R always exit Alt+W and useFlowSync cleans up Flow workspace on docSplit exit
    expect(shortcuts).toContain("ui.docTerminalSplitMode ||");
    expect(shortcuts).toContain("!ui.docTerminalSplitMode && ui.viewMode === \"reviews\"");
    const flowSync = readRepoFile("src/hooks/useFlowSync.ts");
    expect(flowSync).toContain("cleanupFlowWorkspaceOnDocSplitExit(state.viewMode, state.zenModeTab)");

    // 5. Static contracts: F-INV-09 read-only doc checks never pollute waiting_for_answer,
    //    FlowDecisionHeroCard exposes recovery & desync sync, and FlowStepperHeader offers Done sync
    const workspaceUtil = readRepoFile("src/utils/flowWorkspace.ts");
    expect(workspaceUtil).toContain("markWaitingIfMissing: false");
    expect(docSyncHook).toContain("markWaitingIfMissing: false");
    const decisionCard = readRepoFile("src/components/flow/FlowDecisionHeroCard.tsx");
    expect(decisionCard).toContain("onRequestSyncStageDoc");
    expect(decisionCard).toContain("onImportCandidateDoc");
    expect(decisionCard).toContain("좌/우 상태 불일치 감지");
    const stepperHeader = readRepoFile("src/components/flow/FlowStepperHeader.tsx");
    expect(stepperHeader).toContain("완료로 맞추고 이동");
    const chipComp = readRepoFile("src/components/flow/FlowStageChip.tsx");
    expect(chipComp).toContain("selectWorktreeAiLivenessMask");
    expect(chipComp).toContain("isAiRunning");
    expect(chipComp).toContain("hideSpinner?: boolean");
    expect(chipComp).toContain("effectiveAiRunning && !hideSpinner");
    expect(chipComp).toMatch(
      /resolveFlowChipSummary\(flow,\s*\{[\s\S]*?isAiRunning:\s*effectiveAiRunning[\s\S]*?\}\)/
    );
    const radarRow = readRepoFile("src/components/board/RadarWorktreeRow.tsx");
    expect(radarRow).toMatch(/<FlowStageChip[\s\S]*?hideSpinner[\s\S]*?\/>/);
    const zenWorking = readRepoFile("src/components/zen/ZenChillClassicWorking.tsx");
    expect(zenWorking).not.toContain("hideSpinner");
    const zenRunningCard = readRepoFile("src/components/zen/ZenRunningMissionCard.tsx");
    expect(zenRunningCard).not.toContain("hideSpinner");
    const headerPill = readRepoFile("src/components/flow/FlowHeaderPill.tsx");
    expect(headerPill).toContain("selectWorktreeAiLivenessMask");
    const glanceStrip = readRepoFile("src/components/flow/FlowGlanceStrip.tsx");
    expect(glanceStrip).toContain("selectWorktreeAiLivenessMask");
    expect(glanceStrip).toMatch(
      /resolveFlowChipSummary\(flow,\s*\{[\s\S]*?isAiRunning[\s\S]*?hasLiveAiSession[\s\S]*?\}\)/
    );
    const zenGateBanner = readRepoFile("src/components/flow/FlowZenGateBanner.tsx");
    expect(zenGateBanner).toContain("selectWorktreeAiLivenessMask");
    expect(zenGateBanner).toMatch(
      /resolveFlowChipSummary\(flow,\s*\{[\s\S]*?isAiRunning[\s\S]*?hasLiveAiSession[\s\S]*?\}\)/
    );

    // 6. Static contracts: Background Auto-Nudge must be zero-focus-steal (no dispatchFlowPromptToSession),
    //    guarded against editingDoc & Zen return bounces, clean pending timers on empty worktrees,
    //    and FlowLeftPaneShell must preserve candidateDocs referential equality
    expect(flowSync).not.toContain("dispatchFlowPromptToSession");
    expect(flowSync).toContain("withFlowPaneDispatchGuard");
    expect(flowSync).toContain("dispatchQuickReply(");
    expect(flowSync).toContain("isEditingThisWtDoc");
    expect(flowSync).toContain("pendingDocRecheckTimers.clear()");
    expect(leftShell).toContain("sameCandidateDocs(prev, found)");
  });

  it("F-INV-10: enforces strict 1-line Zen Flow cards with fixed-anchor stage progress rail and single left status dot", () => {
    // 1. Pure helper formats all 5 stage dot statuses cleanly for fixed progress rail tooltip
    expect(
      formatFlowPipelineDotsTooltip([
        { stage: "plan", label: "계획", status: "done", isCurrent: false },
        { stage: "build", label: "구현", status: "active", isCurrent: true },
        { stage: "self_review", label: "자체리뷰", status: "skipped", isCurrent: false },
        { stage: "pr", label: "PR", status: "awaiting_approval", isCurrent: false },
        { stage: "cleanup", label: "정리", status: "pending", isCurrent: false },
      ])
    ).toBe("계획 ✓ · 구현 ● · 자체리뷰 – · PR ! · 정리 ○");
    expect(formatFlowPipelineDotsTooltip([])).toBe("");

    // 2. Classic Zen Flow row: strict 1-line, fixed right stage rail & elapsed slot, muted inline LiveDigest, zero hover shift, no duplicate projectColor dot or Line 2
    const classicRow = readRepoFile("src/components/zen/ZenChillClassicFlowRow.tsx");
    expect(classicRow).toContain('data-flow-stage-col="true"');
    expect(classicRow).toContain("w-[154px]");
    expect(classicRow).toContain("w-[40px]");
    expect(classicRow).toContain("<FlowPipelineMiniDots");
    expect(classicRow).toContain("<ZenSessionLiveDigest");
    expect(classicRow).toContain('textClassName="text-[var(--text-muted)]"');
    expect(classicRow).not.toContain("item.projectColor");
    expect(classicRow).not.toContain("pl-[20px]");
    expect(classicRow).not.toContain("hidden group-hover:inline-flex");
    expect(classicRow).not.toContain("isQuietWaiting");
    expect(classicRow).not.toContain("zen-chill-row-waiting");

    // 2b. Default Classic Flows container: flat single hairline list (no '액션 필요'/'진행 · 대기' sub-groups, no header '액션 N', no waiting-row dimming, >=7 uncollapsed default)
    const classicFlows = readRepoFile("src/components/zen/ZenChillClassicFlows.tsx");
    expect(classicFlows).toContain("CHILL_CLASSIC_FLOW_VISIBLE_LIMIT = 8");
    expect(classicFlows).not.toContain("액션 필요");
    expect(classicFlows).not.toContain("진행 · 대기");
    expect(classicFlows).not.toContain("hasBothVisibleGroups");
    expect(classicFlows).not.toContain("isQuietWaiting");
    expect(classicFlows).not.toContain("summary.actionCount");

    // 3. Scenic Zen Flow card: strict 1-line, fixed right stage rail (including running), hoisted styles, zero hover shift, bottom GPU scaleX hairline, no duplicate projectColor dot
    const scenicCard = readRepoFile("src/components/zen/ZenScenicFlowCard.tsx");
    expect(scenicCard).toContain('data-flow-stage-col="true"');
    expect(scenicCard).toContain("SCENIC_STAGE_TONE_STYLE");
    expect(scenicCard).toContain("overflow-hidden isolate");
    expect(scenicCard).toContain("<FlowPipelineMiniDots");
    expect(scenicCard).toContain("compact");
    expect(scenicCard).toContain("<ZenSessionLiveDigest");
    expect(scenicCard).toContain("w-[30px]");
    expect(scenicCard).not.toContain("item.projectColor");
    expect(scenicCard).not.toContain("hidden group-hover:inline-flex");

    // 4. FlowPipelineMiniDots supports dynamic density, hoisted 0-alloc segment styles & tooltip export
    const miniDots = readRepoFile("src/components/zen/FlowPipelineMiniDots.tsx");
    expect(miniDots).toContain("export function formatFlowPipelineDotsTooltip");
    expect(miniDots).toContain("resolveDotDensityClasses");
    expect(miniDots).toContain("CLASSIC_DOT_STYLES");
    expect(miniDots).toContain("SCENIC_DOT_STYLES");
    expect(miniDots).toContain("CLASSIC_SEG_STYLES");
    expect(miniDots).toContain("flexGrow: 2.2");
  });

  it("Quiet Architectural Rail static contracts: shared FlowStepRail, FlowPresetLiveRail, editorial FlowGateActionBar, micro-bar FlowStageChip, scaleX FlowHeaderPill, and collapsible Cleanup", () => {
    const stepRail = readRepoFile("src/components/flow/FlowStepRail.tsx");
    expect(stepRail).toContain("data-flow-step-rail={variant}");
    expect(stepRail).toContain("jjdr-flow-beam");
    expect(stepRail).toContain("VIEWING_DIFFERENT_STYLE");
    expect(stepRail).not.toContain("jjdr-run-spinner");

    const stepperHeader = readRepoFile("src/components/flow/FlowStepperHeader.tsx");
    expect(stepperHeader).toContain("<FlowStepRail");
    expect(stepperHeader).toContain('variant="header"');
    expect(stepperHeader).toContain("jjdr-ghost-btn");

    const glanceStrip = readRepoFile("src/components/flow/FlowGlanceStrip.tsx");
    expect(glanceStrip).toContain("<FlowStepRail");
    expect(glanceStrip).toContain('variant="glance"');

    const presetRail = readRepoFile("src/components/flow/FlowPresetLiveRail.tsx");
    expect(presetRail).toContain('data-flow-preset-live-rail="true"');
    expect(presetRail).toContain("skip_in_hotfix");

    const planGoalCard = readRepoFile("src/components/flow/FlowPlanGoalCard.tsx");
    expect(planGoalCard).toContain("<FlowPresetLiveRail");
    expect(planGoalCard).toContain("rows={5}");
    expect(planGoalCard).toContain("<FlowAutopilotToggle");

    const registry = readRepoFile("src/utils/flowRegistry.ts");
    const headlineMatches = registry.match(/topBannerHeadline:\s*["`][^"`]+["`]/g) ?? [];
    expect(headlineMatches.length).toBeGreaterThanOrEqual(6);
    for (const line of headlineMatches) {
      expect(line).not.toMatch(/[📋📘🔍🚀💬✨📄]/u);
    }

    const gateBar = readRepoFile("src/components/flow/FlowGateActionBar.tsx");
    expect(gateBar).toContain("getStageNumberCode");
    expect(gateBar).toContain("viewingStage?: FlowStageId");
    expect(gateBar).toContain("overflow-visible");
    expect(gateBar).not.toContain("rounded-2xl overflow-hidden");
    expect(gateBar).toContain("isReferencePreview");
    expect(gateBar).toContain("jjdr-dot-pulse");
    expect(gateBar).not.toContain("jjdr-run-spinner");

    const workingHero = readRepoFile("src/components/flow/FlowWorkingHero.tsx");
    expect(workingHero).toContain("FlowWorkingLiveDigestBar");
    expect(workingHero).toContain("selectSessionLiveDigestFromState");
    expect(workingHero).toContain("if (!liveDigest) return null");
    expect(workingHero).not.toMatch(/MonsterAvatar|workerPersona|jjdr-run-spinner|LIVE TELEMETRY/);

    const stageChip = readRepoFile("src/components/flow/FlowStageChip.tsx");
    expect(stageChip).toContain('data-flow-chip-micro-bar="true"');
    expect(stageChip).toContain("MICRO_SEG_DONE");
    expect(stageChip).toContain("<Zap");

    const headerPill = readRepoFile("src/components/flow/FlowHeaderPill.tsx");
    expect(headerPill).toContain("scaleX(");
    expect(headerPill).toContain("<Zap");

    const classicRow = readRepoFile("src/components/zen/ZenChillClassicFlowRow.tsx");
    expect(classicRow).toContain("isAutopilotActive");
    const scenicCard = readRepoFile("src/components/zen/ZenScenicFlowCard.tsx");
    expect(scenicCard).toContain("isAutopilotActive");

    const cleanupOpts = readRepoFile("src/components/flow/FlowCleanupOptionsCard.tsx");
    expect(cleanupOpts).toContain('data-flow-cleanup-details-toggle="true"');
    expect(cleanupOpts).toContain('data-flow-cleanup-dirty-guard="true"');
    expect(cleanupOpts).toContain("setDetailsOpen(false)");
    expect(cleanupOpts).toContain("브랜치 삭제");
  });

  it("F-INV-02 & F-INV-10 & Radar narrow-pane contracts: non-intrusive Flow create auto-open, zero Zen stamp for Flow, and LiveDigest-first Radar shrinking", () => {
    const createModal = readRepoFile("src/components/modals/CreateWorktreeModal.tsx");
    expect(createModal).toContain("shouldAutoOpenCreatedFlowWorkspace");
    expect(createModal).toContain("Flow 열기");

    const zenMode = readRepoFile("src/components/zen/ZenModeView.tsx");
    expect(zenMode).toContain("partitionZenInboxSessions");
    expect(zenMode).toContain("quickNeedsYou");
    expect(zenMode).toContain("flowAttentionSessions");

    const leftShell = readRepoFile("src/components/flow/FlowLeftPaneShell.tsx");
    expect(leftShell).toContain("<FlowPermissionBanner");

    const permBanner = readRepoFile("src/components/flow/FlowPermissionBanner.tsx");
    expect(permBanner).toContain("selectWorktreePermissionTarget");
    expect(permBanner).toContain("approveTerminal");
    expect(permBanner).toContain("withFlowPaneDispatchGuard");
    expect(permBanner).toContain("mountedRef");
    expect(permBanner).toContain("approvingRef");

    const cleanupWs = readRepoFile("src/components/flow/FlowCleanupWorkspace.tsx");
    const ackIdx = cleanupWs.indexOf("acknowledgeWorktreeFlowSessions(worktreePath");
    const removeIdx = cleanupWs.indexOf("removeFlow(worktreePath)");
    expect(ackIdx).toBeGreaterThan(-1);
    expect(removeIdx).toBeGreaterThan(ackIdx);

    const radarRow = readRepoFile("src/components/board/RadarWorktreeRow.tsx");
    expect(radarRow).toContain("@container/wt-row");
    expect(radarRow).toContain("flex-[0_1_auto] min-w-0 text-[14px]");
    expect(radarRow).toContain('data-radar-live-digest="true"');
    expect(radarRow).toContain("flex-[1_1_0%] min-w-0 max-w-[200px] overflow-hidden");
    expect(radarRow).toContain("<RadarRowRightSlot");
  });
});
