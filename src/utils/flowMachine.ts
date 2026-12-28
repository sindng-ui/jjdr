import {
  FLOW_STAGE_NOTE_DRAFTING_PR,
  type FlowStageId,
  type FlowStageRecord,
  type FlowState,
} from "../types/flow";
import {
  detectSelfReviewNeedsFix,
  FLOW_PRESET_ORDER,
  FLOW_PRESET_REGISTRY,
  FLOW_STAGE_ORDER,
  FLOW_STAGE_REGISTRY,
  getFlowStageDescriptor,
  type FlowPresetMeta,
  type FlowStageMeta,
} from "./flowRegistry";
import {
  resolveFlowGateActions,
  type FlowGateActionModel,
  type FlowPrimaryActionSpec,
  type FlowSkipActionSpec,
} from "./flowGateResolver";

export {
  detectSelfReviewNeedsFix,
  FLOW_PRESET_ORDER,
  FLOW_PRESET_REGISTRY as FLOW_PRESET_META,
  FLOW_STAGE_ORDER,
  FLOW_STAGE_REGISTRY as FLOW_STAGE_META,
  resolveFlowGateActions,
  type FlowGateActionModel,
  type FlowPresetMeta,
  type FlowPrimaryActionSpec,
  type FlowSkipActionSpec,
  type FlowStageMeta,
};

export function getFlowStageDocFile(
  stage: FlowStageId,
  flow?: Pick<FlowState, "pr_number" | "custom_stages" | "stages"> | null
): string | null {
  const fromDesc = getFlowStageDescriptor(stage, flow).docFile;
  if (fromDesc) return fromDesc;
  return flow?.stages?.[stage]?.doc_file ?? null;
}

export function getFlowStageRecord(
  flow: FlowState,
  stage: FlowStageId
): FlowStageRecord {
  return (
    flow.stages?.[stage] ?? {
      status: "pending",
      doc_file: getFlowStageDocFile(stage, flow),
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

export function resolveFlowChipSummary(
  flow: FlowState,
  opts?: { isAiRunning?: boolean }
): FlowChipSummary {
  const stage = flow.current_stage;
  const desc = getFlowStageDescriptor(stage, flow);
  const rec = getFlowStageRecord(flow, stage);

  if (desc.capabilities.supportsGoalEntry && (!flow.goal.trim() || rec.status === "pending")) {
    return {
      label: "계획 시작",
      shortLabel: "계획 시작",
      tone: "action",
      needsApproval: true,
      tooltip: "Flow · 개발 목표를 입력하고 계획 수립을 시작하세요",
    };
  }

  if (
    desc.capabilities.supportsWaitingForAnswer &&
    flow.waiting_for_answer &&
    rec.status === "active" &&
    !opts?.isAiRunning
  ) {
    const docHint = desc.docFile ? `${desc.docFile}` : "문서";
    return {
      label: `${desc.shortLabel} 확인 필요`,
      shortLabel: `${desc.shortLabel} 확인`,
      tone: "action",
      needsApproval: false,
      tooltip: `Flow · ${desc.label}: AI가 응답을 마쳤으나 ${docHint}가 아직 생성되지 않았습니다 (질문 답변 또는 문서 저장 확인 필요)`,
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
    const suffix = desc.awaitingSuffix;
    return {
      label: `${desc.shortLabel} ${suffix}`,
      shortLabel: `${desc.shortLabel} ${suffix}`,
      tone: desc.docRole === "summary" ? "ready" : "action",
      needsApproval: true,
      tooltip: `Flow · ${desc.label} 결재 대기 — 클릭하여 Alt+W 문서·결재 열기`,
    };
  }

  if (rec.status === "active") {
    if (stage === "pr") {
      const label =
        rec.note === FLOW_STAGE_NOTE_DRAFTING_PR ? "PR 초안 중" : "PR 생성 중";
      return {
        label,
        shortLabel: desc.shortLabel,
        tone: "run",
        needsApproval: false,
        tooltip: `Flow · ${label} — 클릭하여 Alt+W Flow 열기`,
      };
    }
    return {
      label: `${desc.shortLabel} 중`,
      shortLabel: desc.shortLabel,
      tone: "run",
      needsApproval: false,
      tooltip: `Flow · ${desc.label} 진행 중 — 클릭하여 Alt+W Flow 열기`,
    };
  }

  if (rec.status === "done") {
    return {
      label: `${desc.shortLabel} 완료`,
      shortLabel: desc.shortLabel,
      tone: "ready",
      needsApproval: false,
      tooltip: `Flow · ${desc.label} 완료`,
    };
  }

  return {
    label: desc.shortLabel,
    shortLabel: desc.shortLabel,
    tone: "muted",
    needsApproval: false,
    tooltip: `Flow · ${desc.label}`,
  };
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
