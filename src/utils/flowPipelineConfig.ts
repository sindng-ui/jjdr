import type { ProjectConfig } from "../types/domain";
import type {
  BuiltinFlowStageId,
  CustomStageMode,
  FlowCustomStageSpec,
  FlowSkillChainMode,
  FlowStageId,
  RepoSkillInfo,
} from "../types/flow";
import { FLOW_STAGE_ORDER, isBuiltinFlowStage } from "./flowRegistry";

export const MAX_CUSTOM_FLOW_STAGES = 8;

export const LOCKED_ANCHOR_STAGES: readonly BuiltinFlowStageId[] = [
  "plan",
  "build",
  "pr",
  "cleanup",
];

export const OPTIONAL_BUILTIN_STAGES: readonly BuiltinFlowStageId[] = [
  "self_review",
  "code_review",
];

export interface CustomStageTemplate {
  key: string;
  label: string;
  shortLabel: string;
  mode: CustomStageMode;
  allowCodeEdits: boolean;
  skipInHotfix: boolean;
  insertAfter: BuiltinFlowStageId;
  promptHint: string;
}

export const CUSTOM_STAGE_TEMPLATES: readonly CustomStageTemplate[] = [
  {
    key: "design",
    label: "아키텍처 설계",
    shortLabel: "설계",
    mode: "doc_gate",
    allowCodeEdits: false,
    skipInHotfix: true,
    insertAfter: "plan",
    promptHint: "핵심 인터페이스, 데이터 모델, 모듈 경계 및 트레이드오프를 설계 문서로 정리하세요.",
  },
  {
    key: "qa_test",
    label: "단위·통합 테스트",
    shortLabel: "테스트",
    mode: "action_gate",
    allowCodeEdits: true,
    skipInHotfix: false,
    insertAfter: "build",
    promptHint: "변경된 기능과 엣지케이스에 대한 단위·통합 테스트를 작성하고 검증하세요.",
  },
  {
    key: "security_perf",
    label: "보안·성능 점검",
    shortLabel: "보안점검",
    mode: "doc_gate",
    allowCodeEdits: false,
    skipInHotfix: true,
    insertAfter: "self_review",
    promptHint: "보안 취약점, 권한 검증, 메모리·CPU 병목 및 회귀 위험을 점검 리포트로 작성하세요.",
  },
  {
    key: "release_note",
    label: "릴리즈 노트",
    shortLabel: "릴리즈노트",
    mode: "doc_gate",
    allowCodeEdits: false,
    skipInHotfix: true,
    insertAfter: "code_review",
    promptHint: "사용자/팀 공유용 변경 요약, 마이그레이션 주의사항 및 롤백 포인트를 정리하세요.",
  },
];

export interface ProjectFlowPipelineDraft {
  pipeline: FlowStageId[];
  customStages: FlowCustomStageSpec[];
  stageSkills: Record<string, string>;
  skillChainMode: FlowSkillChainMode;
}

const RESERVED_IDS = new Set([
  "plan",
  "build",
  "self_review",
  "pr",
  "code_review",
  "cleanup",
  "pr_fix",
  "merge",
]);

function toAsciiSlug(raw: string, sep: "_" | "-", maxLen: number): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, sep)
    .replace(new RegExp(`^${sep}+|${sep}+$`, "g"), "")
    .slice(0, maxLen)
    .replace(new RegExp(`${sep}+$`, "g"), "");
  return cleaned;
}

export function generateCustomStageId(
  label: string,
  existingIds: ReadonlySet<string>
): string {
  const slug = toAsciiSlug(label, "_", 28);
  const base = slug
    ? slug.startsWith("c_")
      ? slug
      : `c_${slug}`
    : "c_step";
  if (!RESERVED_IDS.has(base) && !existingIds.has(base)) {
    return base;
  }
  const prefix = base.slice(0, 32).replace(/_+$/, "");
  for (let i = 2; i <= 999; i += 1) {
    const candidate = `${prefix}_${i}`;
    if (!RESERVED_IDS.has(candidate) && !existingIds.has(candidate)) {
      return candidate;
    }
  }
  return `c_step_${Date.now() % 10000}`;
}

export function generateCustomDocFilename(
  stageId: string,
  existingDocs: ReadonlySet<string>
): string {
  const stripped = stageId.replace(/^c[_-]/i, "");
  const stem = toAsciiSlug(stripped, "-", 34) || "stage";
  const base = `c-${stem}.md`;
  if (!existingDocs.has(base)) return base;
  const shortStem = stem.slice(0, 28).replace(/-+$/, "") || "stage";
  for (let i = 2; i <= 999; i += 1) {
    const candidate = `c-${shortStem}-${i}.md`;
    if (!existingDocs.has(candidate)) return candidate;
  }
  return `c-stage-${Date.now() % 10000}.md`;
}

export function buildDefaultStageSkillsFromProject(
  project?: Pick<
    ProjectConfig,
    "flow_stage_skills" | "flow_plan_skill" | "flow_review_skill" | "flow_custom_stages"
  > | null
): Record<string, string> {
  const out: Record<string, string> = {};
  if (project?.flow_plan_skill?.trim()) {
    out.plan = project.flow_plan_skill.trim();
  }
  if (project?.flow_review_skill?.trim()) {
    out.self_review = project.flow_review_skill.trim();
  }
  for (const c of project?.flow_custom_stages ?? []) {
    if (c.id && c.skill?.trim()) {
      out[c.id] = c.skill.trim();
    }
  }
  for (const [k, v] of Object.entries(project?.flow_stage_skills ?? {})) {
    const trimmed = v.trim();
    if (trimmed) out[k] = trimmed;
  }
  return out;
}

export function buildInitialPipelineDraft(
  project?: Pick<
    ProjectConfig,
    | "flow_pipeline"
    | "flow_custom_stages"
    | "flow_stage_skills"
    | "flow_plan_skill"
    | "flow_review_skill"
    | "flow_skill_chain_mode"
  > | null
): ProjectFlowPipelineDraft {
  const customStages: FlowCustomStageSpec[] = (project?.flow_custom_stages ?? [])
    .slice(0, MAX_CUSTOM_FLOW_STAGES)
    .map((c) => ({ ...c }));
  const customSet = new Set(customStages.map((c) => c.id));
  const rawPipeline = project?.flow_pipeline ?? [];

  let pipeline: FlowStageId[];
  if (rawPipeline.length === 0) {
    pipeline = [...FLOW_STAGE_ORDER];
    if (customStages.length > 0) {
      const cleanupIdx = pipeline.indexOf("cleanup");
      pipeline.splice(cleanupIdx, 0, ...customStages.map((c) => c.id));
    }
  } else {
    const seen = new Set<string>();
    const filtered: FlowStageId[] = [];
    for (const s of rawPipeline) {
      if ((isBuiltinFlowStage(s) || customSet.has(s)) && !seen.has(s)) {
        seen.add(s);
        filtered.push(s);
      }
    }
    pipeline = enforcePipelineAnchors(filtered, customStages);
  }

  return {
    pipeline,
    customStages,
    stageSkills: buildDefaultStageSkillsFromProject(project),
    skillChainMode:
      project?.flow_skill_chain_mode === "direct_slash" ? "direct_slash" : "prompt",
  };
}

export function enforcePipelineAnchors(
  raw: readonly FlowStageId[],
  customStages: readonly FlowCustomStageSpec[]
): FlowStageId[] {
  const validCustom = new Set(customStages.map((c) => c.id));
  const middle: FlowStageId[] = [];
  const seen = new Set<string>();
  for (const s of raw) {
    if (s === "plan" || s === "cleanup") continue;
    if (!isBuiltinFlowStage(s) && !validCustom.has(s)) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    middle.push(s);
  }
  if (!middle.includes("build")) middle.unshift("build");
  if (!middle.includes("pr")) {
    const crIdx = middle.indexOf("code_review");
    if (crIdx >= 0) middle.splice(crIdx, 0, "pr");
    else middle.push("pr");
  }
  const buildIdx = middle.indexOf("build");
  const prIdx = middle.indexOf("pr");
  if (prIdx < buildIdx) {
    middle.splice(prIdx, 1);
    middle.splice(middle.indexOf("build") + 1, 0, "pr");
  }
  const crIdx = middle.indexOf("code_review");
  if (crIdx >= 0 && crIdx < middle.indexOf("pr")) {
    middle.splice(crIdx, 1);
    middle.splice(middle.indexOf("pr") + 1, 0, "code_review");
  }
  for (const c of customStages) {
    if (!middle.includes(c.id)) middle.push(c.id);
  }
  return ["plan", ...middle, "cleanup"];
}

/**
 * Moves a custom stage up (-1) or down (+1) while keeping `plan` locked at index 0
 * and `cleanup` locked at the final index.
 */
export function movePipelineStage(
  pipeline: readonly FlowStageId[],
  index: number,
  delta: -1 | 1
): FlowStageId[] {
  const stage = pipeline[index];
  if (!stage || isBuiltinFlowStage(stage)) return [...pipeline];
  const target = index + delta;
  if (target <= 0 || target >= pipeline.length - 1) return [...pipeline];
  const next = [...pipeline];
  next.splice(index, 1);
  next.splice(target, 0, stage);
  return next;
}

/**
 * Inserts a new stage right after `insertAfterStageId` (or just before `cleanup`).
 */
export function insertStageIntoPipeline(
  pipeline: readonly FlowStageId[],
  stageId: FlowStageId,
  insertAfterStageId?: FlowStageId | null
): FlowStageId[] {
  if (pipeline.includes(stageId)) return [...pipeline];
  const next = [...pipeline];
  const cleanupIdx = next.indexOf("cleanup");
  const afterIdx = insertAfterStageId ? next.indexOf(insertAfterStageId) : -1;
  if (afterIdx >= 0 && afterIdx < (cleanupIdx >= 0 ? cleanupIdx : next.length)) {
    next.splice(afterIdx + 1, 0, stageId);
  } else if (cleanupIdx >= 0) {
    next.splice(cleanupIdx, 0, stageId);
  } else {
    next.push(stageId);
  }
  return next;
}

/**
 * Toggles an optional built-in stage (`self_review` or `code_review`) ON or OFF
 * at its canonical anchor position.
 */
export function toggleOptionalBuiltinStage(
  pipeline: readonly FlowStageId[],
  stageId: "self_review" | "code_review"
): FlowStageId[] {
  if (pipeline.includes(stageId)) {
    return pipeline.filter((s) => s !== stageId);
  }
  const next = [...pipeline];
  if (stageId === "self_review") {
    const prIdx = next.indexOf("pr");
    next.splice(prIdx >= 0 ? prIdx : Math.max(1, next.length - 1), 0, "self_review");
  } else {
    const prIdx = next.indexOf("pr");
    next.splice(prIdx >= 0 ? prIdx + 1 : Math.max(1, next.length - 1), 0, "code_review");
  }
  return next;
}

/**
 * Creates a ready-to-add custom stage specification directly from a discovered repo skill.
 */
export function createCustomStageFromRepoSkill(
  skill: RepoSkillInfo,
  existingIds: ReadonlySet<string>,
  existingDocs: ReadonlySet<string>
): FlowCustomStageSpec {
  const cleanName = skill.name.replace(/^[/\\$]+/, "").trim() || "skill";
  const label = cleanName.slice(0, 32);
  const id = generateCustomStageId(cleanName, existingIds);
  const docFile = generateCustomDocFilename(id, existingDocs);
  return {
    id,
    label,
    short_label: label.length <= 12 ? label : `${label.slice(0, 11)}…`,
    mode: "doc_gate",
    doc_file: docFile,
    skill: skill.invoke_token,
    prompt_hint: skill.description || null,
    allow_code_edits: false,
    skip_in_hotfix: true,
  };
}

export function formatProjectFlowSummary(
  project?: Pick<
    ProjectConfig,
    | "flow_pipeline"
    | "flow_custom_stages"
    | "flow_stage_skills"
    | "flow_plan_skill"
    | "flow_review_skill"
  > | null
): string {
  const draft = buildInitialPipelineDraft(project);
  const customCount = draft.customStages.length;
  const skillCount = Object.values(draft.stageSkills).filter((v) => v.trim()).length;
  const isDefaultSix =
    customCount === 0 &&
    draft.pipeline.length === FLOW_STAGE_ORDER.length &&
    draft.pipeline.every((s, i) => s === FLOW_STAGE_ORDER[i]);

  const stagePart = isDefaultSix
    ? "기본 6단계"
    : customCount > 0
    ? `${draft.pipeline.length}단계 (커스텀 +${customCount})`
    : `${draft.pipeline.length}단계 (커스텀 구성)`;

  return skillCount > 0 ? `${stagePart} · 스킬 ${skillCount}개` : stagePart;
}

export function formatSkillDirectSlashToken(skill: string): string {
  const trimmed = skill.trim();
  if (!trimmed) return "";
  return trimmed.startsWith("/") || trimmed.startsWith("$")
    ? trimmed
    : `/${trimmed}`;
}
