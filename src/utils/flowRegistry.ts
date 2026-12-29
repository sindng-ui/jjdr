import type {
  BuiltinFlowStageId,
  FlowCustomStageSpec,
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

export const FLOW_STAGE_ORDER: readonly BuiltinFlowStageId[] = [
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

export const FLOW_STAGE_REGISTRY: Record<BuiltinFlowStageId, FlowStageDescriptor> = {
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
      supportsWaitingForAnswer: true,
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
    docLabel: "PR 본문 초안",
    docRole: "optional_draft",
    kind: "external_action",
    description: "커밋·푸시 및 일반 GitHub PR 생성 (본문 미리 작성 가능)",
    awaitingSuffix: "발행",
    topBannerHeadline: "🚀 PR 본문이 준비되었습니다 — 확인 후 일반 PR로 발행하세요",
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

export function isBuiltinFlowStage(
  stage: FlowStageId
): stage is BuiltinFlowStageId {
  return stage in FLOW_STAGE_REGISTRY;
}

function defaultCustomDocFile(stageId: string): string {
  const stripped = stageId.replace(/^c[_-]/i, "");
  const slug = stripped
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
    .replace(/-+$/g, "");
  return `c-${slug || "stage"}.md`;
}

function clampShortLabel(label: string, maxLen = 12): string {
  const trimmed = label.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

function buildCustomStageDescriptor(spec: FlowCustomStageSpec): FlowStageDescriptor {
  const label = spec.label.trim() || spec.id;
  const shortLabel = spec.short_label?.trim() || clampShortLabel(label, 12);
  const codeTag =
    spec.id
      .replace(/^c[_-]/i, "")
      .replace(/[_-]+/g, " ")
      .toUpperCase()
      .slice(0, 18) || label.toUpperCase();
  const isDocGate = spec.mode === "doc_gate";
  const docFile = isDocGate
    ? spec.doc_file?.trim() || defaultCustomDocFile(spec.id)
    : null;
  const description =
    spec.prompt_hint?.trim() ||
    (spec.skill?.trim() ? `스킬 ${spec.skill.trim()} 실행` : `${label} 단계`);

  if (isDocGate) {
    return {
      id: spec.id,
      label,
      shortLabel,
      codeTag,
      docFile,
      docLabel: label,
      docRole: "gate",
      kind: "doc_gate",
      description,
      awaitingSuffix: "결재",
      topBannerHeadline: `📄 ${label} 문서가 준비되었습니다 — 검토 후 승인하세요`,
      workingCopy: {
        headline: `${label} 단계를 진행하고 있습니다`,
        subtitle: "완료되면 문서 검토 및 결재 화면이 자동으로 열립니다.",
      },
      capabilities: {
        awaitsDocCreationWhileActive: true,
        supportsDocCheckOnAiIdle: true,
        autoOpenDocOnComplete: true,
        supportsRevise: true,
        revisePromptKind: "custom_stage_revise",
        enterPromptKind: "custom_stage",
        supportsSessionPickerOnAdvance: true,
      },
    };
  }

  return {
    id: spec.id,
    label,
    shortLabel,
    codeTag,
    docFile: null,
    docRole: "none",
    kind: "action_gate",
    description,
    awaitingSuffix: "완료",
    topBannerHeadline: `📘 승인된 계획서 참고 중 — ${label} 완료 후 다음 단계를 선택하세요`,
    workingCopy: {
      headline: `${label} 단계를 진행하고 있습니다`,
      subtitle: "작업이 완료되면 다음 단계 선택지가 자동으로 열립니다.",
    },
    capabilities: {
      supportsWaitingForAnswer: true,
      requiresLiveAiForCompletion: true,
      supportsDocCheckOnAiIdle: true,
      supportsLocalVerify: true,
      enterPromptKind: "custom_stage",
      supportsSessionPickerOnAdvance: true,
      canPeekApprovedPlan: true,
    },
  };
}

function buildFallbackDescriptor(stage: FlowStageId): FlowStageDescriptor {
  const cleanLabel = String(stage || "custom").replace(/^c[_-]/i, "");
  return {
    id: stage,
    label: cleanLabel,
    shortLabel: clampShortLabel(cleanLabel, 12),
    codeTag: cleanLabel.toUpperCase().slice(0, 18),
    docFile: null,
    docRole: "none",
    kind: "action_gate",
    description: `${cleanLabel} 단계`,
    awaitingSuffix: "완료",
    topBannerHeadline: `${cleanLabel} 단계를 검토하고 진행하세요`,
    workingCopy: {
      headline: `${cleanLabel} 단계를 진행하고 있습니다`,
      subtitle: "작업이 완료되면 다음 단계 선택지가 자동으로 열립니다.",
    },
    capabilities: {
      supportsWaitingForAnswer: true,
      requiresLiveAiForCompletion: true,
      supportsDocCheckOnAiIdle: true,
      enterPromptKind: "custom_stage",
      supportsSessionPickerOnAdvance: true,
      canPeekApprovedPlan: true,
    },
  };
}

const customDescriptorCache = new WeakMap<
  readonly FlowCustomStageSpec[],
  Map<string, FlowStageDescriptor>
>();

function getCustomDescriptorMap(
  customStages?: readonly FlowCustomStageSpec[] | null
): Map<string, FlowStageDescriptor> | null {
  if (!customStages || customStages.length === 0) return null;
  let map = customDescriptorCache.get(customStages);
  if (!map) {
    map = new Map<string, FlowStageDescriptor>();
    for (const spec of customStages) {
      if (spec?.id && !isBuiltinFlowStage(spec.id)) {
        map.set(spec.id, buildCustomStageDescriptor(spec));
      }
    }
    customDescriptorCache.set(customStages, map);
  }
  return map;
}

export type FlowCustomStagesRef = {
  custom_stages?: readonly FlowCustomStageSpec[] | null;
};

export function getFlowStageDescriptor(
  stage: FlowStageId,
  flow?: FlowCustomStagesRef | null
): FlowStageDescriptor {
  if (isBuiltinFlowStage(stage)) {
    return FLOW_STAGE_REGISTRY[stage];
  }
  const customMap = getCustomDescriptorMap(flow?.custom_stages);
  const found = customMap?.get(stage);
  if (found) return found;
  return buildFallbackDescriptor(stage);
}

export function getFlowPresetDescriptor(
  preset?: FlowPresetId | null
): FlowPresetDescriptor {
  return FLOW_PRESET_REGISTRY[preset ?? "full"] ?? FLOW_PRESET_REGISTRY.full;
}

const effectivePipelineCache = new WeakMap<
  readonly FlowStageId[],
  { customRef: readonly FlowCustomStageSpec[] | null | undefined; resolved: readonly FlowStageId[] }
>();

/**
 * Returns the deduplicated effective stage pipeline for a Flow (or canonical default order).
 * Supports both built-in stages and project-defined custom stages; caches O(1) via WeakMap.
 */
export function getEffectiveFlowPipeline(
  flow?: Pick<FlowState, "pipeline" | "custom_stages"> | null
): readonly FlowStageId[] {
  const raw = flow?.pipeline;
  if (!raw || raw.length === 0) return FLOW_STAGE_ORDER;
  const customRef = flow?.custom_stages;
  const cached = effectivePipelineCache.get(raw);
  if (cached && cached.customRef === customRef) return cached.resolved;

  const customMap = getCustomDescriptorMap(customRef);
  const seen = new Set<FlowStageId>();
  const out: FlowStageId[] = [];
  for (const s of raw) {
    const valid = isBuiltinFlowStage(s) || Boolean(customMap?.has(s));
    if (valid && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  const resolved = out.length > 0 ? out : FLOW_STAGE_ORDER;
  effectivePipelineCache.set(raw, { customRef, resolved });
  return resolved;
}

/**
 * Computes a dynamic stage code badge (e.g. `STAGE 01 · PLAN`) from pipeline index,
 * removing hardcoded stage sequence numbers when middle stages are inserted.
 */
export function getStageNumberCode(
  flow: Pick<FlowState, "pipeline" | "custom_stages"> | null | undefined,
  stage: FlowStageId,
  overrideTag?: string
): string {
  const pipeline = getEffectiveFlowPipeline(flow);
  const idx = pipeline.indexOf(stage);
  const fallbackIdx = isBuiltinFlowStage(stage)
    ? FLOW_STAGE_ORDER.indexOf(stage)
    : pipeline.length;
  const num = String((idx >= 0 ? idx : fallbackIdx) + 1).padStart(2, "0");
  const desc = getFlowStageDescriptor(stage, flow);
  const tag = overrideTag ?? desc.codeTag;
  return `STAGE ${num} · ${tag}`;
}

/**
 * Returns the next active stage after `fromStage` in the effective pipeline,
 * automatically bypassing stages skipped by the active preset (including custom
 * stages with `skip_in_hotfix: true`, unless already `done`).
 */
export function getNextActiveStage(
  flow: Pick<FlowState, "pipeline" | "custom_stages" | "preset" | "stages">,
  fromStage: FlowStageId
): FlowStageId | null {
  const pipeline = getEffectiveFlowPipeline(flow);
  const idx = pipeline.indexOf(fromStage);
  if (idx < 0) return null;
  const skippedByPreset = getFlowPresetDescriptor(flow.preset).skippedStages;
  const isHotfix = flow.preset === "hotfix";
  for (let i = idx + 1; i < pipeline.length; i += 1) {
    const candidate = pipeline[i];
    const rec = flow.stages?.[candidate];
    const customSpec = isHotfix
      ? flow.custom_stages?.find((c) => c.id === candidate)
      : undefined;
    const skippedCustom = Boolean(customSpec && customSpec.skip_in_hotfix !== false);
    if ((skippedByPreset.includes(candidate) || skippedCustom) && rec?.status !== "done") {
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
  flow: Pick<FlowState, "pipeline" | "custom_stages">,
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
  flow: Pick<FlowState, "pipeline" | "custom_stages" | "preset" | "stages">,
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
 * Dynamically derives PR bundle export candidates in pipeline order from the Stage Registry
 * (including user-defined custom DocGate stages).
 */
export function getBundleDocCandidates(
  flow?: Pick<FlowState, "pipeline" | "custom_stages"> | null
): FlowBundleDocCandidate[] {
  const pipeline = getEffectiveFlowPipeline(flow);
  const out: FlowBundleDocCandidate[] = [];
  for (const stage of pipeline) {
    const desc = getFlowStageDescriptor(stage, flow);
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
  markdown: string | null,
  flow?: FlowCustomStagesRef | null
): FlowStageDocInspection {
  const desc = getFlowStageDescriptor(stage, flow);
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
  const desc = getFlowStageDescriptor(stage, flow);
  if (desc.formatStepperLabel) {
    return desc.formatStepperLabel(flow);
  }
  return desc.shortLabel;
}
