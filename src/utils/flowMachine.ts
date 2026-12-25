import type {
  BuildPolicy,
  FlowPresetId,
  FlowPromptKind,
  FlowStageId,
  FlowStageRecord,
  FlowStageStatus,
  FlowState,
} from "../types/flow";

export interface FlowPresetMeta {
  id: FlowPresetId;
  label: string;
  badge: string;
  description: string;
}

export const FLOW_PRESET_ORDER: readonly FlowPresetId[] = [
  "full",
  "hotfix",
  "refactor_docs",
];

export const FLOW_PRESET_META: Record<FlowPresetId, FlowPresetMeta> = {
  full: {
    id: "full",
    label: "Full 6단계",
    badge: "FULL",
    description: "계획 → 구현 → 자체리뷰 → PR 생성 → 코드리뷰 → 정리 정석 절차",
  },
  hotfix: {
    id: "hotfix",
    label: "Hotfix 경량",
    badge: "HOTFIX",
    description: "간결한 원인/패치 계획 → 구현 → 자체리뷰 생략 후 바로 PR",
  },
  refactor_docs: {
    id: "refactor_docs",
    label: "문서·리팩토링",
    badge: "REFACTOR",
    description: "무동작 변경·공개 인터페이스 호환·문서/APP_MAP 정합성 중점",
  },
};

export const FLOW_STAGE_ORDER: readonly FlowStageId[] = [
  "plan",
  "build",
  "self_review",
  "pr",
  "code_review",
  "cleanup",
];

export interface FlowStageMeta {
  id: FlowStageId;
  label: string;
  shortLabel: string;
  docFile: string | null;
  description: string;
}

export const FLOW_STAGE_META: Record<FlowStageId, FlowStageMeta> = {
  plan: {
    id: "plan",
    label: "계획 수립",
    shortLabel: "계획",
    docFile: "01-plan.md",
    description: "코드 수정 전 구현 계획서 작성 및 승인",
  },
  build: {
    id: "build",
    label: "구현",
    shortLabel: "구현",
    docFile: null,
    description: "승인된 계획서에 따라 코드 구현",
  },
  self_review: {
    id: "self_review",
    label: "자체 리뷰",
    shortLabel: "자체리뷰",
    docFile: "02-self-review.md",
    description: "계획 대비 Diff 누락·버그·회귀 사전 검토",
  },
  pr: {
    id: "pr",
    label: "PR 생성",
    shortLabel: "PR",
    docFile: "03-pr-draft.md",
    description: "커밋·푸시 및 GitHub PR 생성 (초안 선택 가능)",
  },
  code_review: {
    id: "code_review",
    label: "코드 리뷰",
    shortLabel: "코드리뷰",
    docFile: "04-pr-log.md",
    description: "리뷰어 지정, 피드백 반영, 재리뷰 요청 반복 트래킹",
  },
  cleanup: {
    id: "cleanup",
    label: "정리",
    shortLabel: "정리",
    docFile: "05-summary.md",
    description: "PR 단위 산출물 폴더 저장, 영구 아카이브 및 Worktree 마무리",
  },
};

export function getFlowStageDocFile(
  stage: FlowStageId,
  _flow?: Pick<FlowState, "pr_number"> | null
): string | null {
  return FLOW_STAGE_META[stage].docFile;
}

export function getFlowStageRecord(
  flow: FlowState,
  stage: FlowStageId
): FlowStageRecord {
  return (
    flow.stages?.[stage] ?? {
      status: "pending",
      doc_file: getFlowStageDocFile(stage),
      doc_revision: 0,
    }
  );
}

export function isFlowGateWaiting(flow: FlowState): boolean {
  const cur = getFlowStageRecord(flow, flow.current_stage);
  return cur.status === "awaiting_approval";
}

export interface FlowChipSummary {
  label: string;
  shortLabel: string;
  tone: "action" | "ready" | "run" | "muted";
  needsApproval: boolean;
  tooltip: string;
}

export function resolveFlowChipSummary(flow: FlowState): FlowChipSummary {
  const stage = flow.current_stage;
  const meta = FLOW_STAGE_META[stage];
  const rec = getFlowStageRecord(flow, stage);

  if (stage === "plan" && (!flow.goal.trim() || rec.status === "pending")) {
    return {
      label: "계획 시작",
      shortLabel: "계획 시작",
      tone: "action",
      needsApproval: true,
      tooltip: "Flow · 개발 목표를 입력하고 계획 수립을 시작하세요",
    };
  }

  if (stage === "plan" && flow.waiting_for_answer && rec.status === "active") {
    return {
      label: `${meta.shortLabel} 질문`,
      shortLabel: `${meta.shortLabel}?`,
      tone: "action",
      needsApproval: false,
      tooltip: `Flow · ${meta.label}: AI가 질문 답변을 기다리고 있습니다`,
    };
  }

  if (stage === "code_review") {
    const round = flow.review_tracker?.current_round ?? 0;
    const prPrefix = flow.pr_number != null ? `PR #${flow.pr_number}` : "코드리뷰";
    if (rec.status === "done") {
      return {
        label: `${prPrefix} 완료`,
        shortLabel: prPrefix,
        tone: "ready",
        needsApproval: false,
        tooltip: `Flow · ${prPrefix} 코드 리뷰 완료`,
      };
    }
    const label = round > 0 ? `${prPrefix} · R${round}` : `${prPrefix} 리뷰`;
    return {
      label,
      shortLabel: round > 0 ? `R${round}` : prPrefix,
      tone: "run",
      needsApproval: false,
      tooltip: `Flow · ${prPrefix} 코드 리뷰 진행 중${
        round > 0 ? ` (Round ${round})` : ""
      } — 클릭하여 Alt+W Flow 열기`,
    };
  }

  if (stage === "pr" && flow.pr_number != null) {
    return {
      label: `PR #${flow.pr_number}`,
      shortLabel: `PR #${flow.pr_number}`,
      tone: "ready",
      needsApproval: false,
      tooltip: `Flow · PR #${flow.pr_number} 생성 완료`,
    };
  }

  if (rec.status === "awaiting_approval") {
    const suffix =
      stage === "plan"
        ? "결재"
        : stage === "build"
        ? "완료"
        : stage === "self_review"
        ? "확인"
        : stage === "pr"
        ? "발행"
        : stage === "cleanup"
        ? "대기"
        : "확인";
    return {
      label: `${meta.shortLabel} ${suffix}`,
      shortLabel: `${meta.shortLabel} ${suffix}`,
      tone: stage === "cleanup" ? "ready" : "action",
      needsApproval: true,
      tooltip: `Flow · ${meta.label} 결재 대기 — 클릭하여 Alt+W 문서·결재 열기`,
    };
  }

  if (rec.status === "active") {
    if (stage === "pr") {
      const label = rec.note === "drafting_pr" ? "PR 초안 중" : "PR 생성 중";
      return {
        label,
        shortLabel: meta.shortLabel,
        tone: "run",
        needsApproval: false,
        tooltip: `Flow · ${label} — 클릭하여 Alt+W Flow 열기`,
      };
    }
    return {
      label: `${meta.shortLabel} 중`,
      shortLabel: meta.shortLabel,
      tone: "run",
      needsApproval: false,
      tooltip: `Flow · ${meta.label} 진행 중 — 클릭하여 Alt+W Flow 열기`,
    };
  }

  if (rec.status === "done") {
    return {
      label: `${meta.shortLabel} 완료`,
      shortLabel: meta.shortLabel,
      tone: "ready",
      needsApproval: false,
      tooltip: `Flow · ${meta.label} 완료`,
    };
  }

  return {
    label: meta.shortLabel,
    shortLabel: meta.shortLabel,
    tone: "muted",
    needsApproval: false,
    tooltip: `Flow · ${meta.label}`,
  };
}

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

export interface FlowPrimaryActionSpec {
  id:
    | "approve_plan_to_build"
    | "start_self_review"
    | "apply_self_review_fixes"
    | "prepare_pr_draft"
    | "create_pr"
    | "advance_to_code_review"
    | "complete_code_review"
    | "open_teardown";
  label: string;
  targetStage?: FlowStageId;
  promptKind?: FlowPromptKind;
  markCurrent?: FlowStageStatus;
  supportsSessionPicker: boolean;
  supportsDraftToggle?: boolean;
  playStampSfx?: boolean;
}

export interface FlowSkipActionSpec {
  label: string;
  targetStage: FlowStageId;
  promptKind?: FlowPromptKind;
  markCurrent: FlowStageStatus;
}

export interface FlowGateActionModel {
  stage: FlowStageId;
  status: FlowStageStatus;
  primary: FlowPrimaryActionSpec | null;
  secondaryDirectPr?: FlowPrimaryActionSpec | null;
  secondaryPrDraft?: FlowPrimaryActionSpec | null;
  skip: FlowSkipActionSpec | null;
  canRevise: boolean;
  revisePromptKind: FlowPromptKind | null;
  canEditDoc: boolean;
  showLocalVerify: boolean;
  isCiOnly: boolean;
}

export function resolveFlowGateActions(
  flow: FlowState,
  opts: {
    buildPolicy?: BuildPolicy | string | null;
    verifyCommand?: string | null;
    selfReviewNeedsFix?: boolean;
    prDraftExists?: boolean;
    hasPrFeedback?: boolean;
  } = {}
): FlowGateActionModel {
  const stage = flow.current_stage;
  const rec = getFlowStageRecord(flow, stage);
  const isCiOnly = (opts.buildPolicy ?? "").trim().toLowerCase() === "ci_only";
  const hasVerifyCmd = Boolean(opts.verifyCommand?.trim());
  const docFile = getFlowStageDocFile(stage, flow);

  switch (stage) {
    case "plan":
      return {
        stage,
        status: rec.status,
        primary: {
          id: "approve_plan_to_build",
          label: "승인 → 구현 시작",
          targetStage: "build",
          promptKind: "build",
          markCurrent: "done",
          supportsSessionPicker: true,
          playStampSfx: true,
        },
        skip: {
          label: "계획 스킵 → 구현",
          targetStage: "build",
          markCurrent: "skipped",
        },
        canRevise: true,
        revisePromptKind: "plan_revise",
        canEditDoc: Boolean(docFile),
        showLocalVerify: false,
        isCiOnly,
      };

    case "build": {
      const isHotfix = flow.preset === "hotfix";
      return {
        stage,
        status: rec.status,
        primary: isHotfix
          ? {
              id: "create_pr",
              label: "PR 생성 (Hotfix)",
              targetStage: "pr",
              promptKind: "pr_create",
              markCurrent: "done",
              supportsSessionPicker: true,
              supportsDraftToggle: true,
              playStampSfx: true,
            }
          : {
              id: "start_self_review",
              label: "자체 리뷰 시작",
              targetStage: "self_review",
              promptKind: "self_review",
              markCurrent: "done",
              supportsSessionPicker: true,
              playStampSfx: true,
            },
        secondaryPrDraft: isHotfix
          ? {
              id: "prepare_pr_draft",
              label: "PR 초안 먼저 작성 (03-pr-draft.md)",
              targetStage: "pr",
              promptKind: "pr_draft",
              markCurrent: "done",
              supportsSessionPicker: false,
            }
          : null,
        skip: isHotfix
          ? {
              label: "자체 리뷰 진행하기",
              targetStage: "self_review",
              promptKind: "self_review",
              markCurrent: "done",
            }
          : {
              label: "리뷰 스킵 → 바로 PR 생성",
              targetStage: "pr",
              promptKind: "pr_create",
              markCurrent: "done",
            },
        canRevise: false,
        revisePromptKind: null,
        canEditDoc: false,
        showLocalVerify: !isCiOnly && hasVerifyCmd,
        isCiOnly,
      };
    }

    case "self_review": {
      const needsFix = Boolean(opts.selfReviewNeedsFix);
      const directPrAction: FlowPrimaryActionSpec = {
        id: "create_pr",
        label: "PR 생성 (gh pr create)",
        targetStage: "pr",
        promptKind: "pr_create",
        markCurrent: "done",
        supportsSessionPicker: false,
        supportsDraftToggle: true,
        playStampSfx: true,
      };
      const draftPrAction: FlowPrimaryActionSpec = {
        id: "prepare_pr_draft",
        label: "PR 초안 먼저 작성",
        targetStage: "pr",
        promptKind: "pr_draft",
        markCurrent: "done",
        supportsSessionPicker: false,
      };
      return {
        stage,
        status: rec.status,
        primary: needsFix
          ? {
              id: "apply_self_review_fixes",
              label: "지적 사항 반영하기",
              promptKind: "self_review_fix",
              supportsSessionPicker: true,
            }
          : directPrAction,
        secondaryDirectPr: needsFix
          ? { ...directPrAction, label: "무시하고 바로 PR 생성" }
          : null,
        secondaryPrDraft: needsFix ? null : draftPrAction,
        skip: {
          label: "PR 스킵 · 정리 단계로",
          targetStage: "cleanup",
          markCurrent: "done",
        },
        canRevise: true,
        revisePromptKind: "self_review_fix",
        canEditDoc: Boolean(docFile),
        showLocalVerify: false,
        isCiOnly,
      };
    }

    case "pr": {
      if (flow.pr_number != null) {
        return {
          stage,
          status: rec.status,
          primary: {
            id: "advance_to_code_review",
            label: "코드리뷰 단계로 이동",
            targetStage: "code_review",
            markCurrent: "done",
            supportsSessionPicker: false,
            playStampSfx: true,
          },
          skip: null,
          canRevise: false,
          revisePromptKind: null,
          canEditDoc: Boolean(opts.prDraftExists && docFile),
          showLocalVerify: false,
          isCiOnly,
        };
      }
      return {
        stage,
        status: rec.status,
        primary: {
          id: "create_pr",
          label: "PR 생성 (gh pr create)",
          promptKind: "pr_create",
          supportsSessionPicker: false,
          supportsDraftToggle: true,
          playStampSfx: true,
        },
        secondaryPrDraft: opts.prDraftExists
          ? null
          : {
              id: "prepare_pr_draft",
              label: "PR 초안 먼저 작성 (03-pr-draft.md)",
              promptKind: "pr_draft",
              supportsSessionPicker: false,
            },
        skip: {
          label: "PR 스킵 · 정리 단계로",
          targetStage: "cleanup",
          markCurrent: "skipped",
        },
        canRevise: false,
        revisePromptKind: null,
        canEditDoc: Boolean(opts.prDraftExists && docFile),
        showLocalVerify: false,
        isCiOnly,
      };
    }

    case "code_review":
      return {
        stage,
        status: rec.status,
        primary: {
          id: "complete_code_review",
          label: opts.hasPrFeedback
            ? "리뷰 반영 완료 → 정리 단계로"
            : "정리 단계로 이동",
          targetStage: "cleanup",
          markCurrent: "done",
          supportsSessionPicker: false,
          playStampSfx: true,
        },
        skip: null,
        canRevise: false,
        revisePromptKind: null,
        canEditDoc: false,
        showLocalVerify: false,
        isCiOnly,
      };

    case "cleanup":
      return {
        stage,
        status: rec.status,
        primary: {
          id: "open_teardown",
          label: "아카이브 & Worktree 정리",
          supportsSessionPicker: false,
          playStampSfx: true,
        },
        skip: null,
        canRevise: false,
        revisePromptKind: null,
        canEditDoc: false,
        showLocalVerify: false,
        isCiOnly,
      };
  }
}

export function suggestBranchNameFromGoal(
  goal: string,
  defaultPrefix = "feat/"
): string {
  const trimmed = goal.trim();
  if (!trimmed) return "";

  const lower = trimmed.toLowerCase();
  const prefix =
    /\b(fix|bug|error|crash|hotfix)\b|버그|오류|수정|고치/.test(lower)
      ? "fix/"
      : /\b(refactor|cleanup|clean)\b|리팩토링|정리/.test(lower)
      ? "refactor/"
      : /\b(chore|docs|ci|build)\b|문서|설정/.test(lower)
      ? "chore/"
      : defaultPrefix;

  const asciiWords = lower
    .replace(/[^a-z0-9\s/-]+/g, " ")
    .split(/[\s/]+/)
    .map((w) => w.replace(/^-+|-+$/g, ""))
    .filter((w) => w.length >= 2)
    .slice(0, 5);

  if (asciiWords.length === 0) {
    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    return `${prefix}item-${mm}${dd}`;
  }
  const slug = asciiWords.join("-").slice(0, 36).replace(/^-+|-+$/g, "");
  if (!slug) {
    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    return `${prefix}item-${mm}${dd}`;
  }
  return `${prefix}${slug}`;
}

export function buildFlowDocAbsPath(
  worktreePath: string,
  filename: string
): string {
  const sep = worktreePath.includes("\\") ? "\\" : "/";
  const base = worktreePath.replace(/[\\/]+$/, "");
  return `${base}${sep}.jjdr-flow${sep}${filename}`;
}
