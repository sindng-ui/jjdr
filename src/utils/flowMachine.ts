import {
  FLOW_STAGE_NOTE_DRAFTING_PR,
  FLOW_STAGE_NOTE_NO_CHANGES,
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
  tone: "action" | "ready" | "run" | "warn" | "muted";
  needsApproval: boolean;
  tooltip: string;
}

function appendGoalToTooltip(base: string, goal: string): string {
  const compact = goal.replace(/\s+/g, " ").trim();
  if (!compact) return base;
  const snippet = compact.length > 80 ? `${compact.slice(0, 79)}…` : compact;
  return `${base} · ${snippet}`;
}

function isCodeReviewFixingFeedback(
  flow: FlowState,
  hasReviewFeedback?: boolean
): boolean {
  if (hasReviewFeedback) return true;
  const tracker = flow.review_tracker;
  if (!tracker) return false;
  const events = tracker.events;
  if (events && events.length > 0) {
    const lastKind = events[events.length - 1]?.kind;
    if (
      lastKind === "fix_dispatched" ||
      lastKind === "feedback_received"
    ) {
      return true;
    }
  }
  return (tracker.fix_count ?? 0) > 0 && (tracker.feedback_count ?? 0) > 0;
}

export function resolveFlowWorkingFallbackText(
  flow: FlowState,
  opts?: {
    hasReviewFeedback?: boolean;
    prNumber?: number | null;
  }
): string {
  const stage = flow.current_stage;
  const desc = getFlowStageDescriptor(stage, flow);
  const rec = getFlowStageRecord(flow, stage);
  const prNum = opts?.prNumber ?? flow.pr_number ?? null;

  if (stage === "plan") {
    return rec.doc_revision > 0
      ? "01-plan.md 계획서 수정 반영 중..."
      : "01-plan.md 계획서 작성 중...";
  }
  if (stage === "build") {
    return "승인된 계획에 따라 코드 구현 중...";
  }
  if (stage === "self_review") {
    return rec.doc_revision > 0
      ? "자체 리뷰 지적사항 반영 중..."
      : "02-self-review.md 자체 리뷰 작성 중...";
  }
  if (stage === "pr") {
    if (prNum != null) {
      return `PR #${prNum} 생성 마무리 중...`;
    }
    return rec.note === FLOW_STAGE_NOTE_DRAFTING_PR
      ? "03-pr-draft.md PR 본문 작성 중..."
      : "커밋·푸시 및 PR 생성 중...";
  }
  if (stage === "code_review") {
    const prPrefix = prNum != null ? `PR #${prNum} ` : "";
    return isCodeReviewFixingFeedback(flow, opts?.hasReviewFeedback)
      ? `${prPrefix}리뷰 지적사항 수정 중...`
      : `${prPrefix}코드리뷰 작업 중...`;
  }
  if (stage === "cleanup") {
    return "05-summary.md 회고 요약 · 정리 작업 중...";
  }
  return `${desc.label} 단계 진행 중...`;
}

export function resolveFlowChipSummary(
  flow: FlowState,
  opts?: {
    isAiRunning?: boolean;
    hasLiveAiSession?: boolean;
    omitPrPrefix?: boolean;
    hasReviewFeedback?: boolean;
  }
): FlowChipSummary {
  const stage = flow.current_stage;
  const desc = getFlowStageDescriptor(stage, flow);
  const rec = getFlowStageRecord(flow, stage);
  const withGoal = (base: string) => {
    const apTag =
      flow.autopilot?.enabled && flow.autopilot.status === "running"
        ? " · ⚡ 자동 진행"
        : flow.autopilot?.enabled && flow.autopilot.status === "paused"
        ? ` · ⏸ 자동 정지(${flow.autopilot.pause_detail || flow.autopilot.pause_reason || "확인 필요"})`
        : "";
    return appendGoalToTooltip(`${base}${apTag}`, flow.goal);
  };

  if (
    desc.capabilities.supportsGoalEntry &&
    (!flow.goal.trim() || (rec.status === "pending" && !opts?.isAiRunning))
  ) {
    return {
      label: "계획 시작",
      shortLabel: "계획 시작",
      tone: "action",
      needsApproval: true,
      tooltip: withGoal("Flow · 개발 목표를 입력하고 계획 수립을 시작하세요"),
    };
  }

  // Active AI work ALWAYS takes precedence over stale `awaiting_approval` or `waiting_for_answer`
  // so Zen/Radar/Header/Glance never show "구현 완료" while the AI is still implementing.
  if (opts?.isAiRunning) {
    if (stage === "code_review") {
      const round = flow.review_tracker?.current_round ?? 0;
      const omitPr = Boolean(opts.omitPrPrefix);
      const fixing = isCodeReviewFixingFeedback(flow, opts.hasReviewFeedback);
      const showPr = !omitPr && flow.pr_number != null;
      const prPrefix = showPr ? `PR #${flow.pr_number}` : "코드리뷰";
      const label = fixing
        ? showPr
          ? round > 0
            ? `PR #${flow.pr_number} 수정 중 · R${round}`
            : `PR #${flow.pr_number} 수정 중`
          : round > 0
          ? `리뷰 수정 중 · R${round}`
          : "리뷰 수정 중"
        : showPr
        ? round > 0
          ? `PR #${flow.pr_number} 작업 중 · R${round}`
          : `PR #${flow.pr_number} 작업 중`
        : round > 0
        ? `리뷰 작업 중 · R${round}`
        : "리뷰 작업 중";
      const shortLabel = fixing
        ? round > 0
          ? `수정 중 · R${round}`
          : "리뷰 수정 중"
        : round > 0
        ? `작업 중 · R${round}`
        : "리뷰 작업 중";
      return {
        label,
        shortLabel,
        tone: "run",
        needsApproval: false,
        tooltip: withGoal(
          `Flow · ${prPrefix} ${
            fixing ? "리뷰 지적사항 수정 중" : "코드 리뷰 작업 중"
          }${round > 0 ? ` (Round ${round})` : ""} — 클릭하여 Alt+W Flow 열기`
        ),
      };
    }
    if (stage === "pr") {
      if (flow.pr_number != null) {
        const label = opts.omitPrPrefix
          ? "PR 마무리 중"
          : `PR #${flow.pr_number} 마무리 중`;
        return {
          label,
          shortLabel: "PR 마무리 중",
          tone: "run",
          needsApproval: false,
          tooltip: withGoal(`Flow · ${label} — 클릭하여 Alt+W Flow 열기`),
        };
      }
      const label =
        rec.note === FLOW_STAGE_NOTE_DRAFTING_PR ? "PR 초안 중" : "PR 생성 중";
      return {
        label,
        shortLabel: label,
        tone: "run",
        needsApproval: false,
        tooltip: withGoal(`Flow · ${label} — 클릭하여 Alt+W Flow 열기`),
      };
    }
    if (stage === "cleanup") {
      return {
        label: "정리 작업 중",
        shortLabel: "정리 작업 중",
        tone: "run",
        needsApproval: false,
        tooltip: withGoal(
          "Flow · PR 회고 요약 및 정리 작업 중 — 클릭하여 Alt+W Flow 열기"
        ),
      };
    }
    if (stage === "plan") {
      const isRevising = rec.doc_revision > 0;
      const label = isRevising ? "계획 수정 중" : "계획 중";
      return {
        label,
        shortLabel: label,
        tone: "run",
        needsApproval: false,
        tooltip: withGoal(
          `Flow · ${isRevising ? "계획서 수정 반영 중" : "계획 수립 진행 중"} — 클릭하여 Alt+W Flow 열기`
        ),
      };
    }
    if (stage === "self_review") {
      const isRevising = rec.doc_revision > 0;
      return {
        label: isRevising ? "자체리뷰 수정 중" : "자체리뷰 중",
        shortLabel: isRevising ? "리뷰 수정 중" : "자체리뷰 중",
        tone: "run",
        needsApproval: false,
        tooltip: withGoal(
          `Flow · ${isRevising ? "자체 리뷰 지적사항 반영 중" : "자체 리뷰 진행 중"} — 클릭하여 Alt+W Flow 열기`
        ),
      };
    }
    if (stage === "build") {
      return {
        label: "구현 중",
        shortLabel: "구현 중",
        tone: "run",
        needsApproval: false,
        tooltip: withGoal("Flow · 코드 구현 진행 중 — 클릭하여 Alt+W Flow 열기"),
      };
    }
    const isRevisingCustom = desc.kind === "doc_gate" && rec.doc_revision > 0;
    const customLabel = isRevisingCustom
      ? `${desc.shortLabel} 수정 중`
      : `${desc.shortLabel} 중`;
    return {
      label: customLabel,
      shortLabel: customLabel,
      tone: "run",
      needsApproval: false,
      tooltip: withGoal(`Flow · ${desc.label} 진행 중 — 클릭하여 Alt+W Flow 열기`),
    };
  }

  if (
    !opts?.isAiRunning &&
    flow.autopilot?.enabled &&
    flow.autopilot.status === "paused"
  ) {
    return {
      label: `${desc.shortLabel} 자동 정지`,
      shortLabel: `${desc.shortLabel} 정지`,
      tone: "action",
      needsApproval: true,
      tooltip: withGoal(`Flow · ${desc.label} 자동 진행 정지`),
    };
  }

  if (
    desc.capabilities.supportsWaitingForAnswer &&
    flow.waiting_for_answer &&
    rec.status === "active"
  ) {
    const tooltipMsg = desc.docFile
      ? `Flow · ${desc.label}: AI가 응답을 마쳤으나 ${desc.docFile}가 아직 생성되지 않았습니다 (질문 답변 또는 문서 저장 확인 필요)`
      : rec.note === FLOW_STAGE_NOTE_NO_CHANGES
      ? `Flow · ${desc.label}: 아직 코드 변경이 감지되지 않았습니다 (터미널 확인 필요)`
      : `Flow · ${desc.label}: AI가 확인 또는 질문 답변을 기다리며 멈춰 있습니다`;
    return {
      label: `${desc.shortLabel} 확인 필요`,
      shortLabel: `${desc.shortLabel} 확인`,
      tone: "action",
      needsApproval: false,
      tooltip: withGoal(tooltipMsg),
    };
  }

  if (stage === "code_review") {
    const round = flow.review_tracker?.current_round ?? 0;
    const omitPr = Boolean(opts?.omitPrPrefix);
    const prPrefix =
      !omitPr && flow.pr_number != null ? `PR #${flow.pr_number}` : "코드리뷰";
    if (rec.status === "done") {
      const doneLabel = omitPr ? "리뷰 완료" : `${prPrefix} 완료`;
      return {
        label: doneLabel,
        shortLabel: omitPr ? "리뷰 완료" : prPrefix,
        tone: "ready",
        needsApproval: false,
        tooltip: withGoal(`Flow · ${prPrefix} 코드 리뷰 완료`),
      };
    }
    const label = omitPr
      ? round > 0
        ? `코드리뷰 · R${round}`
        : "코드리뷰"
      : round > 0
      ? `${prPrefix} · R${round}`
      : `${prPrefix} 리뷰`;
    return {
      label,
      shortLabel: round > 0 ? (omitPr ? `리뷰 · R${round}` : `R${round}`) : prPrefix,
      tone: "muted",
      needsApproval: false,
      tooltip: withGoal(
        `Flow · ${prPrefix} 코드 리뷰 진행 중${
          round > 0 ? ` (Round ${round})` : ""
        } — 클릭하여 Alt+W Flow 열기`
      ),
    };
  }

  if (stage === "pr" && flow.pr_number != null) {
    const omitPr = Boolean(opts?.omitPrPrefix);
    const isDone = rec.status === "done";
    const label = omitPr
      ? isDone
        ? "PR 완료"
        : "PR 생성됨"
      : isDone
      ? `PR #${flow.pr_number} 완료`
      : `PR #${flow.pr_number}`;
    const shortLabel = omitPr
      ? isDone
        ? "PR 완료"
        : "PR 생성됨"
      : `PR #${flow.pr_number}`;
    return {
      label,
      shortLabel,
      tone: "ready",
      needsApproval: false,
      tooltip: withGoal(`Flow · PR #${flow.pr_number} 생성 완료`),
    };
  }

  if (rec.status === "awaiting_approval") {
    const suffix = desc.awaitingSuffix;
    return {
      label: `${desc.shortLabel} ${suffix}`,
      shortLabel: `${desc.shortLabel} ${suffix}`,
      tone: desc.docRole === "summary" ? "ready" : "action",
      needsApproval: true,
      tooltip: withGoal(
        `Flow · ${desc.label} 결재 대기 — 클릭하여 Alt+W 문서·결재 열기`
      ),
    };
  }

  if (
    opts?.hasLiveAiSession === false &&
    rec.status === "active" &&
    !desc.capabilities.suppressInterruptedWarning
  ) {
    return {
      label: `${desc.shortLabel} 중단`,
      shortLabel: `${desc.shortLabel} 중단`,
      tone: "warn",
      needsApproval: false,
      tooltip: withGoal(
        `Flow · ${desc.label} 세션 중단 — 클릭하여 Alt+W에서 이어서 진행하세요`
      ),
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
        tooltip: withGoal(`Flow · ${label} — 클릭하여 Alt+W Flow 열기`),
      };
    }
    return {
      label: `${desc.shortLabel} 중`,
      shortLabel: desc.shortLabel,
      tone: "run",
      needsApproval: false,
      tooltip: withGoal(`Flow · ${desc.label} 진행 중 — 클릭하여 Alt+W Flow 열기`),
    };
  }

  if (rec.status === "done") {
    return {
      label: `${desc.shortLabel} 완료`,
      shortLabel: desc.shortLabel,
      tone: "ready",
      needsApproval: false,
      tooltip: withGoal(`Flow · ${desc.label} 완료`),
    };
  }

  return {
    label: desc.shortLabel,
    shortLabel: desc.shortLabel,
    tone: "muted",
    needsApproval: false,
    tooltip: withGoal(`Flow · ${desc.label}`),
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
