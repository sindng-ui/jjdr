import type {
  FlowDocRole,
  FlowPresetId,
  FlowPromptKind,
  FlowStageDocInspection,
  FlowStageId,
  FlowStageKind,
  FlowState,
} from "../types/flow";

const VERDICT_LINE_RE =
  /^[ \t]*(?:#{1,4}[ \t]+)?[*`_]*[ \t]*Verdict[*`_]*[ \t]*:[ \t]*[*`_]*[ \t]*(NEEDS_FIX|CLEAN)\b/gim;
const FALLBACK_CRITICAL_RE = /\b(?:critical|blocker)\b/i;
const NEGATED_CRITICAL_RE =
  /\b(?:no|zero|0|none|without)\s+(?:remaining\s+)?(?:critical|blocker)\b|\b(?:critical|blocker)\s*(?::|—|-)\s*(?:none|0|n\/a|없음)\b|\b(?:critical|blocker)\s+checks?\s+passed\b/i;

export function detectSelfReviewNeedsFix(markdownContent: string | null): boolean {
  if (!markdownContent) return false;
  VERDICT_LINE_RE.lastIndex = 0;
  let lastVerdict: string | null = null;
  let match: RegExpExecArray | null;
  while ((match = VERDICT_LINE_RE.exec(markdownContent)) !== null) {
    lastVerdict = match[1].toUpperCase();
  }
  if (lastVerdict === "NEEDS_FIX") return true;
  if (lastVerdict === "CLEAN") return false;
  for (const rawLine of markdownContent.split(/\r?\n/)) {
    if (FALLBACK_CRITICAL_RE.test(rawLine) && !NEGATED_CRITICAL_RE.test(rawLine)) {
      return true;
    }
  }
  return false;
}

export interface FlowStageCapabilities {
  supportsGoalEntry?: boolean;
  supportsWaitingForAnswer?: boolean;
  awaitsDocCreationWhileActive?: boolean;
  requiresLiveAiForCompletion?: boolean;
  supportsDocCheckOnAiIdle?: boolean;
  autoOpenDocOnComplete?: boolean;
  usesDedicatedWorkspace?: boolean;
  suppressInterruptedWarning?: boolean;
  supportsLocalVerify?: boolean;
  supportsRevise?: boolean;
  revisePromptKind?: FlowPromptKind | null;
  enterPromptKind?: FlowPromptKind | null;
  supportsSessionPickerOnAdvance?: boolean;
  passiveMergeEligible?: boolean;
  canPeekApprovedPlan?: boolean;
}

export interface FlowStageDescriptor {
  id: FlowStageId;
  label: string;
  shortLabel: string;
  codeTag: string;
  docFile: string | null;
  docLabel?: string;
  docRole: FlowDocRole;
  kind: FlowStageKind;
  description: string;
  awaitingSuffix: string;
  topBannerHeadline: string;
  workingCopy: {
    headline: string;
    subtitle: string;
  };
  capabilities: FlowStageCapabilities;
  inspectDoc?: (markdown: string | null) => FlowStageDocInspection;
  formatStepperLabel?: (flow: FlowState) => string;
}

export type FlowStageMeta = FlowStageDescriptor;

export interface FlowPresetDescriptor {
  id: FlowPresetId;
  label: string;
  badge: string;
  description: string;
  skippedStages: readonly FlowStageId[];
}

export type FlowPresetMeta = FlowPresetDescriptor;

export const FLOW_STAGE_ORDER: readonly FlowStageId[] = [
  "plan",
  "build",
  "self_review",
  "pr",
  "code_review",
  "cleanup",
];

export const FLOW_PRESET_ORDER: readonly FlowPresetId[] = [
  "full",
  "hotfix",
  "refactor_docs",
];

export const FLOW_PRESET_REGISTRY: Record<FlowPresetId, FlowPresetDescriptor> = {
  full: {
    id: "full",
    label: "Full 6단계",
    badge: "FULL",
    description: "계획 → 구현 → 자체리뷰 → PR 생성 → 코드리뷰 → 정리 정석 절차",
    skippedStages: [],
  },
  hotfix: {
    id: "hotfix",
    label: "Hotfix 경량",
    badge: "HOTFIX",
    description: "간결한 원인/패치 계획 → 구현 → 자체리뷰 생략 후 바로 PR",
    skippedStages: ["self_review"],
  },
  refactor_docs: {
    id: "refactor_docs",
    label: "문서·리팩토링",
    badge: "REFACTOR",
    description: "무동작 변경·공개 인터페이스 호환·문서/APP_MAP 정합성 중점",
    skippedStages: [],
  },
};

export const FLOW_STAGE_REGISTRY: Record<FlowStageId, FlowStageDescriptor> = {
  plan: {
    id: "plan",
    label: "계획 수립",
    shortLabel: "계획",
    codeTag: "PLAN",
    docFile: "01-plan.md",
    docLabel: "계획서",
    docRole: "gate",
    kind: "doc_gate",
    description: "코드 수정 전 구현 계획서 작성 및 승인",
    awaitingSuffix: "결재",
    topBannerHeadline: "📋 계획서가 준비되었습니다 — 검토 후 승인하세요",
    workingCopy: {
      headline: "계획서를 작성하고 있습니다",
      subtitle: "완료되면 결재 화면이 자동으로 열립니다.",
    },
    capabilities: {
      supportsGoalEntry: true,
      supportsWaitingForAnswer: true,
      awaitsDocCreationWhileActive: true,
      supportsDocCheckOnAiIdle: true,
      autoOpenDocOnComplete: true,
      supportsRevise: true,
      revisePromptKind: "plan_revise",
      enterPromptKind: "plan",
      supportsSessionPickerOnAdvance: true,
    },
  },
  build: {
    id: "build",
    label: "구현",
    shortLabel: "구현",
    codeTag: "BUILD",
    docFile: null,
    docRole: "none",
    kind: "action_gate",
    description: "승인된 계획서에 따라 코드 구현",
    awaitingSuffix: "완료",
    topBannerHeadline: "📘 승인된 계획서 참고 중 — 구현 완료 후 다음 단계를 선택하세요",
    workingCopy: {
      headline: "구현을 진행하고 있습니다",
      subtitle: "작업이 완료되면 다음 선택지가 자동으로 열립니다.",
    },
    capabilities: {
      requiresLiveAiForCompletion: true,
      supportsDocCheckOnAiIdle: true,
      supportsLocalVerify: true,
      enterPromptKind: "build",
      supportsSessionPickerOnAdvance: true,
      canPeekApprovedPlan: true,
    },
  },
  self_review: {
    id: "self_review",
    label: "자체 리뷰",
    shortLabel: "자체리뷰",
    codeTag: "SELF-REVIEW",
    docFile: "02-self-review.md",
    docLabel: "자체리뷰",
    docRole: "gate",
    kind: "doc_gate",
    description: "계획 대비 Diff 누락·버그·회귀 사전 검토",
    awaitingSuffix: "확인",
    topBannerHeadline: "🔍 자체 리뷰 리포트가 준비되었습니다 — 결과를 확인하세요",
    workingCopy: {
      headline: "자체 리뷰를 진행하고 있습니다",
      subtitle: "리포트 작성이 끝나면 검토 화면이 자동으로 열립니다.",
    },
    capabilities: {
      awaitsDocCreationWhileActive: true,
      supportsDocCheckOnAiIdle: true,
      autoOpenDocOnComplete: true,
      supportsRevise: true,
      revisePromptKind: "self_review_fix",
      enterPromptKind: "self_review",
    },
    inspectDoc: (markdown) => ({
      needsFix: detectSelfReviewNeedsFix(markdown),
    }),
  },
  pr: {
    id: "pr",
    label: "PR 생성",
    shortLabel: "PR",
    codeTag: "PULL REQUEST",
    docFile: "03-pr-draft.md",
    docLabel: "PR 초안",
    docRole: "optional_draft",
    kind: "external_action",
    description: "커밋·푸시 및 GitHub PR 생성 (초안 선택 가능)",
    awaitingSuffix: "발행",
    topBannerHeadline: "🚀 PR 초안이 준비되었습니다 — 확인 후 발행하세요",
    workingCopy: {
      headline: "PR을 생성하고 있습니다",
      subtitle: "커밋·푸시 및 GitHub PR 생성이 완료되면 코드리뷰 단계로 이어집니다.",
    },
    capabilities: {
      supportsDocCheckOnAiIdle: true,
      autoOpenDocOnComplete: true,
      enterPromptKind: "pr_create",
      passiveMergeEligible: true,
    },
    formatStepperLabel: (flow) =>
      flow.pr_number ? `PR #${flow.pr_number}` : "PR",
  },
  code_review: {
    id: "code_review",
    label: "코드 리뷰",
    shortLabel: "코드리뷰",
    codeTag: "CODE REVIEW",
    docFile: "04-pr-log.md",
    docLabel: "리뷰 로그",
    docRole: "append_log",
    kind: "workspace",
    description: "리뷰어 지정, 피드백 반영, 재리뷰 요청 반복 트래킹",
    awaitingSuffix: "확인",
    topBannerHeadline: "💬 코드 리뷰 상세 로그(04-pr-log.md)를 열람 중입니다",
    workingCopy: {
      headline: "코드 리뷰 작업을 진행하고 있습니다",
      subtitle: "우측 AI 작업이 끝나면 코드리뷰 화면으로 이어집니다.",
    },
    capabilities: {
      usesDedicatedWorkspace: true,
      suppressInterruptedWarning: true,
      passiveMergeEligible: true,
    },
    formatStepperLabel: (flow) => {
      const round = flow.review_tracker?.current_round ?? 0;
      return round > 0 ? `코드리뷰 R${round}` : "코드리뷰";
    },
  },
  cleanup: {
    id: "cleanup",
    label: "정리",
    shortLabel: "정리",
    codeTag: "CLEANUP",
    docFile: "05-summary.md",
    docLabel: "AI 회고 요약",
    docRole: "summary",
    kind: "workspace",
    description: "PR 단위 산출물 폴더 저장, 영구 아카이브 및 Worktree 마무리",
    awaitingSuffix: "대기",
    topBannerHeadline: "✨ PR 회고 요약(05-summary.md)을 열람 중입니다",
    workingCopy: {
      headline: "PR 회고 요약을 작성하고 있습니다",
      subtitle: "05-summary.md 작성이 끝나면 정리 화면에서 확인·저장할 수 있습니다.",
    },
    capabilities: {
      supportsDocCheckOnAiIdle: true,
      usesDedicatedWorkspace: true,
      suppressInterruptedWarning: true,
      passiveMergeEligible: true,
    },
  },
};

export function getFlowStageDescriptor(stage: FlowStageId): FlowStageDescriptor {
  return FLOW_STAGE_REGISTRY[stage];
}

export function getFlowPresetDescriptor(
  preset?: FlowPresetId | null
): FlowPresetDescriptor {
  return FLOW_PRESET_REGISTRY[preset ?? "full"] ?? FLOW_PRESET_REGISTRY.full;
}

const effectivePipelineCache = new WeakMap<
  readonly FlowStageId[],
  readonly FlowStageId[]
>();

/**
 * Returns the deduplicated effective stage pipeline for a Flow (or canonical default order).
 * Caches sanitized custom pipelines in a WeakMap keyed by array reference for O(1) reuse.
 */
export function getEffectiveFlowPipeline(
  flow?: Pick<FlowState, "pipeline"> | null
): readonly FlowStageId[] {
  const raw = flow?.pipeline;
  if (!raw || raw.length === 0) return FLOW_STAGE_ORDER;
  const cached = effectivePipelineCache.get(raw);
  if (cached) return cached;
  const seen = new Set<FlowStageId>();
  const out: FlowStageId[] = [];
  for (const s of raw) {
    if (s in FLOW_STAGE_REGISTRY && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  const resolved = out.length > 0 ? out : FLOW_STAGE_ORDER;
  effectivePipelineCache.set(raw, resolved);
  return resolved;
}

/**
 * Computes a dynamic stage code badge (e.g. `STAGE 01 · PLAN`) from pipeline index,
 * removing hardcoded stage sequence numbers when middle stages are inserted.
 */
export function getStageNumberCode(
  flow: Pick<FlowState, "pipeline"> | null | undefined,
  stage: FlowStageId,
  overrideTag?: string
): string {
  const pipeline = getEffectiveFlowPipeline(flow);
  const idx = pipeline.indexOf(stage);
  const num = String(idx >= 0 ? idx + 1 : FLOW_STAGE_ORDER.indexOf(stage) + 1).padStart(
    2,
    "0"
  );
  const tag = overrideTag ?? FLOW_STAGE_REGISTRY[stage].codeTag;
  return `STAGE ${num} · ${tag}`;
}

/**
 * Returns the next active stage after `fromStage` in the effective pipeline,
 * automatically bypassing stages skipped by the active preset (unless already `done`).
 */
export function getNextActiveStage(
  flow: Pick<FlowState, "pipeline" | "preset" | "stages">,
  fromStage: FlowStageId
): FlowStageId | null {
  const pipeline = getEffectiveFlowPipeline(flow);
  const idx = pipeline.indexOf(fromStage);
  if (idx < 0) return null;
  const skippedByPreset = getFlowPresetDescriptor(flow.preset).skippedStages;
  for (let i = idx + 1; i < pipeline.length; i += 1) {
    const candidate = pipeline[i];
    const rec = flow.stages?.[candidate];
    if (skippedByPreset.includes(candidate) && rec?.status !== "done") {
      continue;
    }
    return candidate;
  }
  return pipeline[idx + 1] ?? null;
}

/**
 * Returns the immediate next stage in the effective pipeline (ignoring preset skips).
 */
export function getImmediateNextStage(
  flow: Pick<FlowState, "pipeline">,
  fromStage: FlowStageId
): FlowStageId | null {
  const pipeline = getEffectiveFlowPipeline(flow);
  const idx = pipeline.indexOf(fromStage);
  if (idx < 0 || idx + 1 >= pipeline.length) return null;
  return pipeline[idx + 1];
}

/**
 * Returns the stage to jump to when skipping past the immediate next stage.
 */
export function getSkipTargetStage(
  flow: Pick<FlowState, "pipeline" | "preset" | "stages">,
  fromStage: FlowStageId
): FlowStageId | null {
  const pipeline = getEffectiveFlowPipeline(flow);
  const idx = pipeline.indexOf(fromStage);
  if (idx < 0) return null;
  const nextActive = getNextActiveStage(flow, fromStage);
  if (!nextActive) return null;
  const nextIdx = pipeline.indexOf(nextActive);
  if (nextIdx >= 0 && nextIdx + 1 < pipeline.length) {
    return pipeline[nextIdx + 1];
  }
  return pipeline[pipeline.length - 1] !== fromStage
    ? pipeline[pipeline.length - 1]
    : null;
}

export interface FlowBundleDocCandidate {
  file: string;
  stage: FlowStageId;
  label: string;
}

/**
 * Dynamically derives PR bundle export candidates in pipeline order from the Stage Registry.
 */
export function getBundleDocCandidates(
  flow?: Pick<FlowState, "pipeline"> | null
): FlowBundleDocCandidate[] {
  const pipeline = getEffectiveFlowPipeline(flow);
  const out: FlowBundleDocCandidate[] = [];
  for (const stage of pipeline) {
    const desc = FLOW_STAGE_REGISTRY[stage];
    if (!desc.docFile) continue;
    out.push({
      file: desc.docFile,
      stage,
      label: desc.docLabel ? `${desc.docFile} (${desc.docLabel})` : desc.docFile,
    });
  }
  return out;
}

/**
 * Standard extensible markdown inspection hook for doc-gate stages.
 */
export function inspectFlowStageDoc(
  stage: FlowStageId,
  markdown: string | null
): FlowStageDocInspection {
  const desc = FLOW_STAGE_REGISTRY[stage];
  if (desc.inspectDoc) {
    return desc.inspectDoc(markdown);
  }
  return { needsFix: false };
}

/**
 * Shared stepper badge label formatter used by `FlowStepperHeader` and `FlowGlanceStrip`.
 */
export function formatFlowStepperStageLabel(
  flow: FlowState,
  stage: FlowStageId
): string {
  const desc = FLOW_STAGE_REGISTRY[stage];
  if (desc.formatStepperLabel) {
    return desc.formatStepperLabel(flow);
  }
  return desc.shortLabel;
}
