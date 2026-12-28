import type {
  BuildPolicy,
  FlowPromptKind,
  FlowStageId,
  FlowStageStatus,
  FlowState,
} from "../types/flow";
import {
  getEffectiveFlowPipeline,
  getFlowStageDescriptor,
  getImmediateNextStage,
  getNextActiveStage,
  getSkipTargetStage,
} from "./flowRegistry";

export interface FlowPrimaryActionSpec {
  id:
    | "approve_plan_to_build"
    | "start_self_review"
    | "apply_self_review_fixes"
    | "prepare_pr_draft"
    | "create_pr"
    | "advance_to_code_review"
    | "complete_code_review"
    | "open_teardown"
    | "advance_stage"
    | "start_custom_stage";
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

function getTerminalPipelineStage(flow: FlowState): FlowStageId {
  const pipeline = getEffectiveFlowPipeline(flow);
  return pipeline[pipeline.length - 1] ?? "cleanup";
}

function buildGenericGateActions(
  flow: FlowState,
  stage: FlowStageId,
  status: FlowStageStatus,
  isCiOnly: boolean,
  hasVerifyCmd: boolean
): FlowGateActionModel {
  const desc = getFlowStageDescriptor(stage, flow);
  const nextActive = getNextActiveStage(flow, stage);
  const nextDesc = nextActive ? getFlowStageDescriptor(nextActive, flow) : null;
  const skipTarget = getSkipTargetStage(flow, stage);
  const skipDesc = skipTarget ? getFlowStageDescriptor(skipTarget, flow) : null;
  const nextIsPr = nextActive === "pr";

  if (status === "pending" && desc.capabilities.enterPromptKind) {
    return {
      stage,
      status,
      primary: {
        id: "start_custom_stage",
        label: `${desc.label} 시작`,
        targetStage: stage,
        promptKind: desc.capabilities.enterPromptKind,
        supportsSessionPicker: Boolean(desc.capabilities.supportsSessionPickerOnAdvance),
        playStampSfx: true,
      },
      secondaryPrDraft: null,
      skip:
        nextActive && nextDesc
          ? {
              label: `${desc.shortLabel} 스킵 → ${nextDesc.shortLabel}`,
              targetStage: nextActive,
              markCurrent: "skipped",
            }
          : null,
      canRevise: false,
      revisePromptKind: null,
      canEditDoc: Boolean(desc.docFile),
      showLocalVerify: false,
      isCiOnly,
    };
  }

  return {
    stage,
    status,
    primary: nextActive && nextDesc
      ? nextIsPr
        ? {
            id: "create_pr",
            label: "PR 생성 (gh pr create)",
            targetStage: "pr",
            promptKind: "pr_create",
            markCurrent: "done",
            supportsSessionPicker: false,
            supportsDraftToggle: true,
            playStampSfx: true,
          }
        : {
            id: "advance_stage",
            label:
              desc.kind === "doc_gate"
                ? `승인 → ${nextDesc.label} 시작`
                : `${nextDesc.label} 시작`,
            targetStage: nextActive,
            promptKind: nextDesc.capabilities.enterPromptKind ?? undefined,
            markCurrent: "done",
            supportsSessionPicker: Boolean(desc.capabilities.supportsSessionPickerOnAdvance),
            playStampSfx: true,
          }
      : null,
    secondaryPrDraft: nextIsPr
      ? {
          id: "prepare_pr_draft",
          label: "PR 초안 먼저 작성",
          targetStage: "pr",
          promptKind: "pr_draft",
          markCurrent: "done",
          supportsSessionPicker: false,
        }
      : null,
    skip:
      desc.kind === "doc_gate" && nextActive && nextDesc
        ? {
            label: `${desc.shortLabel} 스킵 → ${nextDesc.shortLabel}`,
            targetStage: nextActive,
            markCurrent: "skipped",
          }
        : skipTarget && skipDesc
        ? {
            label: `${nextDesc?.shortLabel ?? "다음"} 스킵 → ${skipDesc.shortLabel}`,
            targetStage: skipTarget,
            promptKind: skipDesc.capabilities.enterPromptKind ?? undefined,
            markCurrent: "done",
          }
        : null,
    canRevise: Boolean(desc.capabilities.supportsRevise),
    revisePromptKind: desc.capabilities.revisePromptKind ?? null,
    canEditDoc: Boolean(desc.docFile),
    showLocalVerify: Boolean(desc.capabilities.supportsLocalVerify) && !isCiOnly && hasVerifyCmd,
    isCiOnly,
  };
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
  const desc = getFlowStageDescriptor(stage, flow);
  const rec = flow.stages?.[stage] ?? {
    status: "pending" as FlowStageStatus,
    doc_file: desc.docFile,
    doc_revision: 0,
  };
  const isCiOnly = (opts.buildPolicy ?? "").trim().toLowerCase() === "ci_only";
  const hasVerifyCmd = Boolean(opts.verifyCommand?.trim());
  const docFile = desc.docFile;

  switch (stage) {
    case "plan": {
      const nextStage = getNextActiveStage(flow, "plan") ?? "build";
      const nextDesc = getFlowStageDescriptor(nextStage, flow);
      return {
        stage,
        status: rec.status,
        primary: {
          id: "approve_plan_to_build",
          label:
            nextStage === "build"
              ? "승인 → 구현 시작"
              : `승인 → ${nextDesc.label} 시작`,
          targetStage: nextStage,
          promptKind: nextDesc.capabilities.enterPromptKind ?? "build",
          markCurrent: "done",
          supportsSessionPicker: true,
          playStampSfx: true,
        },
        skip: {
          label:
            nextStage === "build"
              ? "계획 스킵 → 구현"
              : `계획 스킵 → ${nextDesc.shortLabel}`,
          targetStage: nextStage,
          markCurrent: "skipped",
        },
        canRevise: true,
        revisePromptKind: "plan_revise",
        canEditDoc: Boolean(docFile),
        showLocalVerify: false,
        isCiOnly,
      };
    }

    case "build": {
      const isHotfix = flow.preset === "hotfix";
      const immediateNext = getImmediateNextStage(flow, "build");
      const nextActive = getNextActiveStage(flow, "build") ?? "self_review";
      const nextActiveDesc = getFlowStageDescriptor(nextActive, flow);
      const skipTarget = getSkipTargetStage(flow, "build") ?? "pr";
      const skipDesc = getFlowStageDescriptor(skipTarget, flow);
      const promoteHotfixPr = isHotfix && nextActive === "pr";

      return {
        stage,
        status: rec.status,
        primary: promoteHotfixPr
          ? {
              id: "create_pr",
              label: "PR 생성 (Hotfix)",
              targetStage: nextActive,
              promptKind: nextActiveDesc.capabilities.enterPromptKind ?? "pr_create",
              markCurrent: "done",
              supportsSessionPicker: true,
              supportsDraftToggle: true,
              playStampSfx: true,
            }
          : {
              id: nextActive === "self_review" ? "start_self_review" : "advance_stage",
              label:
                nextActive === "self_review"
                  ? "자체 리뷰 시작"
                  : `${nextActiveDesc.label} 시작`,
              targetStage: nextActive,
              promptKind: nextActiveDesc.capabilities.enterPromptKind ?? "self_review",
              markCurrent: "done",
              supportsSessionPicker: true,
              playStampSfx: true,
            },
        secondaryPrDraft: promoteHotfixPr
          ? {
              id: "prepare_pr_draft",
              label: "PR 초안 먼저 작성 (03-pr-draft.md)",
              targetStage: "pr",
              promptKind: "pr_draft",
              markCurrent: "done",
              supportsSessionPicker: false,
            }
          : null,
        skip: promoteHotfixPr
          ? immediateNext && immediateNext !== nextActive
            ? {
                label:
                  immediateNext === "self_review"
                    ? "자체 리뷰 진행하기"
                    : `${getFlowStageDescriptor(immediateNext, flow).label} 진행하기`,
                targetStage: immediateNext,
                promptKind:
                  getFlowStageDescriptor(immediateNext, flow).capabilities.enterPromptKind ??
                  undefined,
                markCurrent: "done",
              }
            : null
          : {
              label:
                skipTarget === "pr"
                  ? nextActive === "self_review"
                    ? "리뷰 스킵 → 바로 PR 생성"
                    : `${nextActiveDesc.shortLabel} 스킵 → 바로 PR 생성`
                  : `${nextActiveDesc.shortLabel} 스킵 → ${skipDesc.shortLabel}`,
              targetStage: skipTarget,
              promptKind: skipDesc.capabilities.enterPromptKind ?? "pr_create",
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
      const nextActive = getNextActiveStage(flow, "self_review") ?? "pr";
      const nextDesc = getFlowStageDescriptor(nextActive, flow);
      const terminal = getTerminalPipelineStage(flow);
      const nextIsPr = nextActive === "pr";
      const directPrAction: FlowPrimaryActionSpec = {
        id: "create_pr",
        label: "PR 생성 (gh pr create)",
        targetStage: nextActive,
        promptKind: "pr_create",
        markCurrent: "done",
        supportsSessionPicker: false,
        supportsDraftToggle: true,
        playStampSfx: true,
      };
      const draftPrAction: FlowPrimaryActionSpec = {
        id: "prepare_pr_draft",
        label: "PR 초안 먼저 작성",
        targetStage: nextActive,
        promptKind: "pr_draft",
        markCurrent: "done",
        supportsSessionPicker: false,
      };
      const nextCustomAction: FlowPrimaryActionSpec = {
        id: "advance_stage",
        label: `승인 → ${nextDesc.label} 시작`,
        targetStage: nextActive,
        promptKind: nextDesc.capabilities.enterPromptKind ?? "custom_stage",
        markCurrent: "done",
        supportsSessionPicker: true,
        playStampSfx: true,
      };
      const skipTarget = nextIsPr
        ? terminal
        : getSkipTargetStage(flow, "self_review") ?? terminal;
      const skipDesc = getFlowStageDescriptor(skipTarget, flow);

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
          : nextIsPr
          ? directPrAction
          : nextCustomAction,
        secondaryDirectPr: needsFix
          ? nextIsPr
            ? { ...directPrAction, label: "무시하고 바로 PR 생성" }
            : { ...nextCustomAction, label: `무시하고 ${nextDesc.label} 시작` }
          : null,
        secondaryPrDraft: needsFix || !nextIsPr ? null : draftPrAction,
        skip: nextIsPr
          ? {
              label: "PR 스킵 · 정리 단계로",
              targetStage: terminal,
              markCurrent: "done",
            }
          : {
              label: `${nextDesc.shortLabel} 스킵 → ${skipDesc.shortLabel}`,
              targetStage: skipTarget,
              promptKind: skipDesc.capabilities.enterPromptKind ?? undefined,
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
      const nextActive = getNextActiveStage(flow, "pr") ?? "code_review";
      const nextDesc = getFlowStageDescriptor(nextActive, flow);
      const terminal = getTerminalPipelineStage(flow);
      if (flow.pr_number != null) {
        return {
          stage,
          status: rec.status,
          primary: {
            id: "advance_to_code_review",
            label:
              nextActive === "code_review"
                ? "코드리뷰 단계로 이동"
                : `${nextDesc.label} 단계로 이동`,
            targetStage: nextActive,
            promptKind: nextDesc.capabilities.enterPromptKind ?? undefined,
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
          targetStage: terminal,
          markCurrent: "skipped",
        },
        canRevise: false,
        revisePromptKind: null,
        canEditDoc: Boolean(opts.prDraftExists && docFile),
        showLocalVerify: false,
        isCiOnly,
      };
    }

    case "code_review": {
      const nextActive = getNextActiveStage(flow, "code_review") ?? "cleanup";
      const nextDesc = getFlowStageDescriptor(nextActive, flow);
      return {
        stage,
        status: rec.status,
        primary: {
          id: "complete_code_review",
          label: opts.hasPrFeedback
            ? `리뷰 반영 완료 → ${nextDesc.shortLabel} 단계로`
            : `${nextDesc.shortLabel} 단계로 이동`,
          targetStage: nextActive,
          promptKind: nextDesc.capabilities.enterPromptKind ?? undefined,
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
    }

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

    default:
      return buildGenericGateActions(flow, stage, rec.status, isCiOnly, hasVerifyCmd);
  }
}
