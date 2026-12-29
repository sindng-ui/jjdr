import {
  FLOW_STAGE_NOTE_CREATING_PR,
  FLOW_STAGE_NOTE_DRAFTING_PR,
  FLOW_STAGE_NOTE_NO_CHANGES,
  type FlowStageId,
  type FlowState,
} from "../../types/flow";
import {
  getFlowStageDescriptor,
  getStageNumberCode,
} from "../../utils/flowRegistry";
import { getFlowStageRecord } from "../../utils/flowMachine";

export type FlowPrWorkingMode =
  | "creating"
  | "detecting"
  | "drafting"
  | "finishing_create"
  | "feedback"
  | "general";

export interface FlowWorkingCopy {
  code: string;
  headline: string;
  subtitle: string;
}

export interface FlowDecisionCopy {
  code: string;
  tone: "ready" | "action" | "accent";
  headline: string;
  subtitle: string;
  primarySubtext: string;
}

/**
 * Resolves `FlowWorkingHero` header/copy dynamically from the Stage Registry while
 * preserving exact `F-INV-03` & `F-INV-07` Stage 4 (`pr`) / Stage 5 (`code_review`) semantics.
 */
export function resolveWorkingHeroCopy(
  flow: FlowState,
  stage: FlowStageId,
  prWorkingMode?: FlowPrWorkingMode
): FlowWorkingCopy {
  const desc = getFlowStageDescriptor(stage, flow);
  const stageRec = getFlowStageRecord(flow, stage);

  if (stage === "pr") {
    if (
      stageRec.note === FLOW_STAGE_NOTE_DRAFTING_PR ||
      prWorkingMode === "drafting"
    ) {
      return {
        code: getStageNumberCode(flow, "pr", "PR DRAFT"),
        headline: "PR 본문을 미리 작성하고 있습니다",
        subtitle: "03-pr-draft.md 작성이 끝나면 검토 후 일반 PR로 발행할 수 있습니다.",
      };
    }
    if (prWorkingMode === "detecting") {
      return {
        code: getStageNumberCode(flow, "pr", "DETECTING PR"),
        headline: "생성된 PR 정보를 가져오고 있습니다",
        subtitle:
          "GitHub에서 브랜치 PR을 확인하는 중입니다. 확인되면 자동으로 코드리뷰 단계로 이동합니다.",
      };
    }
    if (flow.pr_number != null) {
      return {
        code: getStageNumberCode(flow, "pr", `PR #${flow.pr_number}`),
        headline: `PR #${flow.pr_number} 생성을 마무리하고 있습니다`,
        subtitle: "GitHub PR이 생성되었습니다. 곧 코드리뷰 단계로 이어집니다.",
      };
    }
    return {
      code: getStageNumberCode(flow, "pr", "CREATING PR"),
      headline: desc.workingCopy.headline,
      subtitle: desc.workingCopy.subtitle,
    };
  }

  if (stage === "code_review") {
    if (prWorkingMode === "finishing_create") {
      return {
        code: getStageNumberCode(
          flow,
          "code_review",
          flow.pr_number ? `PR #${flow.pr_number}` : "CODE REVIEW"
        ),
        headline: flow.pr_number
          ? `PR #${flow.pr_number} 생성을 마무리하고 있습니다`
          : "PR 생성을 마무리하고 있습니다",
        subtitle:
          "GitHub PR이 생성되었습니다. AI 마무리 응답이 끝나면 코드리뷰 화면이 열립니다.",
      };
    }
    if (prWorkingMode === "feedback") {
      return {
        code: getStageNumberCode(
          flow,
          "code_review",
          flow.pr_number ? `PR #${flow.pr_number} · FEEDBACK` : "FEEDBACK"
        ),
        headline: flow.pr_number
          ? `PR #${flow.pr_number} 피드백을 반영하고 있습니다`
          : "PR 피드백을 반영하고 있습니다",
        subtitle: "수정이 끝나면 재리뷰 요청 또는 정리 단계로 진행할 수 있습니다.",
      };
    }
    return {
      code: getStageNumberCode(
        flow,
        "code_review",
        flow.pr_number ? `PR #${flow.pr_number} · REVIEW` : "CODE REVIEW"
      ),
      headline: flow.pr_number
        ? `PR #${flow.pr_number} 작업을 진행하고 있습니다`
        : desc.workingCopy.headline,
      subtitle: desc.workingCopy.subtitle,
    };
  }

  return {
    code: getStageNumberCode(flow, stage),
    headline: desc.workingCopy.headline,
    subtitle: desc.workingCopy.subtitle,
  };
}

/**
 * Resolves `FlowDecisionHeroCard` header/copy dynamically from the Stage Registry,
 * preserving exact `F-INV-03` Build `active` vs `awaiting_approval|done` distinction
 * and automatically supporting any future middle stage added to `FLOW_STAGE_REGISTRY`.
 */
export function resolveDecisionHeroCopy(
  flow: FlowState,
  stage: FlowStageId,
  isViewingCurrentStage: boolean
): FlowDecisionCopy {
  const desc = getFlowStageDescriptor(stage, flow);
  if (!isViewingCurrentStage) {
    return {
      code: desc.label,
      tone: "accent",
      headline: `${desc.label} 단계 기록`,
      subtitle: "작성된 문서가 없는 단계입니다. 현재 활성 단계로 돌아가 이어서 진행하세요.",
      primarySubtext: "현재 진행 중인 단계로 이동합니다.",
    };
  }

  switch (stage) {
    case "plan":
      return {
        code: getStageNumberCode(
          flow,
          "plan",
          flow.waiting_for_answer ? "PLAN CHECK" : "PLAN"
        ),
        tone: "action",
        headline: flow.waiting_for_answer
          ? "계획서(01-plan.md)를 확인해 주세요"
          : "계획서 작성 준비가 되었습니다",
        subtitle: flow.waiting_for_answer
          ? "AI가 질문을 남겼거나 터미널에만 계획을 출력했을 수 있습니다. 우측에서 답변하거나 방금 세운 계획을 문서로 저장 요청하세요."
          : "우측 AI에게 01-plan.md 계획서 작성을 다시 요청할 수 있습니다.",
        primarySubtext: flow.waiting_for_answer
          ? "재분석 없이 우측 터미널의 계획을 01-plan.md로 저장합니다."
          : "01-plan.md 작성 지시를 AI에게 전달합니다.",
      };

    case "build": {
      const buildFinished =
        flow.stages.build?.status === "awaiting_approval" ||
        flow.stages.build?.status === "done";
      const buildPrimarySubtext =
        flow.preset === "hotfix"
          ? "변경사항을 커밋·푸시하고 GitHub PR을 바로 생성합니다."
          : "계획서와 변경 Diff를 대조해 02-self-review.md를 작성합니다.";
      if (!buildFinished && flow.waiting_for_answer) {
        if (flow.stages.build?.note === FLOW_STAGE_NOTE_NO_CHANGES) {
          return {
            code: getStageNumberCode(flow, "build", "BUILD CHECK"),
            tone: "action",
            headline: "아직 코드 변경이 감지되지 않았습니다",
            subtitle:
              "AI가 질문을 남겼거나 코드 수정 없이 응답을 마쳤습니다. 우측 터미널을 확인해 답변하거나 계속 구현을 지시해 주세요.",
            primarySubtext: buildPrimarySubtext,
          };
        }
        return {
          code: getStageNumberCode(flow, "build", "BUILD CHECK"),
          tone: "action",
          headline: "AI가 확인을 요청하며 멈춰 있습니다",
          subtitle:
            "구현 도중 AI가 질문이나 확인을 기다리고 있습니다. 우측 터미널에서 답변하면 구현이 이어집니다.",
          primarySubtext: buildPrimarySubtext,
        };
      }
      if (!buildFinished) {
        return {
          code: getStageNumberCode(flow, "build"),
          tone: "accent",
          headline: "구현을 진행할 준비가 되었습니다",
          subtitle:
            flow.preset === "hotfix"
              ? "우측 AI 터미널에서 핫픽스를 진행하세요. 완료되면 바로 PR을 생성할 수 있습니다."
              : "우측 AI 터미널에서 작업을 진행하세요. 완료되면 자체 리뷰나 PR 생성으로 넘어갈 수 있습니다.",
          primarySubtext: buildPrimarySubtext,
        };
      }
      return {
        code: getStageNumberCode(flow, "build", "READY"),
        tone: "ready",
        headline: "구현이 완료되었습니다",
        subtitle:
          flow.preset === "hotfix"
            ? "핫픽스 구현이 완료되었습니다. 바로 일반 GitHub PR을 생성하거나 본문을 미리 작성하세요."
            : "자체 리뷰로 Diff를 점검하거나, 리뷰를 생략하고 바로 PR을 생성할 수 있습니다.",
        primarySubtext: buildPrimarySubtext,
      };
    }

    case "self_review":
      return {
        code: getStageNumberCode(flow, "self_review"),
        tone: "accent",
        headline: "자체 리뷰 문서를 찾지 못했습니다",
        subtitle:
          "문서를 다시 확인하거나, 리뷰를 생략하고 바로 PR 생성으로 이동할 수 있습니다.",
        primarySubtext: "변경사항을 커밋·푸시하고 GitHub PR을 바로 생성합니다.",
      };

    case "pr": {
      if (flow.pr_number != null) {
        return {
          code: getStageNumberCode(flow, "pr", `PR #${flow.pr_number}`),
          tone: "ready",
          headline: `PR #${flow.pr_number} 생성이 완료되었습니다`,
          subtitle:
            "PR 생성이 완료되었습니다. 코드리뷰 단계로 이동해 리뷰어를 지정하고 리뷰 라운드를 관리하세요.",
          primarySubtext: "코드리뷰 워크스페이스로 이동합니다.",
        };
      }
      if (flow.stages.pr?.note === FLOW_STAGE_NOTE_CREATING_PR) {
        return {
          code: getStageNumberCode(flow, "pr"),
          tone: "accent",
          headline: "PR 생성 결과를 확인해 주세요",
          subtitle:
            "열린 PR을 찾지 못했습니다. 방금 생성되었다면 [생성된 PR 다시 확인]을 누르거나 다시 생성하세요.",
          primarySubtext: "변경사항을 커밋·푸시하고 일반 GitHub PR을 다시 생성합니다.",
        };
      }
      return {
        code: getStageNumberCode(flow, "pr"),
        tone: "accent",
        headline: "PR을 생성할 준비가 되었습니다",
        subtitle:
          "1클릭으로 커밋·푸시 및 일반 GitHub PR을 바로 생성하거나, 본문(03-pr-draft.md)을 미리 작성해 검토할 수 있습니다.",
        primarySubtext: "변경사항을 커밋·푸시하고 일반 GitHub PR을 바로 생성합니다.",
      };
    }

    case "code_review":
      return {
        code: getStageNumberCode(
          flow,
          "code_review",
          flow.pr_number ? `PR #${flow.pr_number}` : "CODE REVIEW"
        ),
        tone: "accent",
        headline: "코드 리뷰 단계입니다",
        subtitle: "코드리뷰 워크스페이스에서 리뷰어 지정 및 피드백 라운드를 관리하세요.",
        primarySubtext: "정리 단계로 이동합니다.",
      };

    case "cleanup":
      return {
        code: getStageNumberCode(
          flow,
          "cleanup",
          flow.pr_number ? `PR #${flow.pr_number}` : "CLEANUP"
        ),
        tone: "ready",
        headline: "작업 마무리를 진행하세요",
        subtitle:
          "PR 단위 산출물 폴더 저장, 영구 아카이브, Worktree 정리를 선택해 마무리할 수 있습니다.",
        primarySubtext: "정리 워크스페이스를 진행합니다.",
      };

    default: {
      const stageRec = getFlowStageRecord(flow, stage);
      const isReady =
        stageRec.status === "awaiting_approval" || stageRec.status === "done";
      if (desc.kind === "doc_gate") {
        if (stageRec.status === "pending") {
          return {
            code: getStageNumberCode(flow, stage),
            tone: "accent",
            headline: `${desc.label} 단계를 시작할 준비가 되었습니다`,
            subtitle: desc.description,
            primarySubtext: "AI에게 이 단계 지시를 전달합니다.",
          };
        }
        return {
          code: getStageNumberCode(flow, stage),
          tone: "accent",
          headline: `${desc.label} 문서를 찾지 못했습니다`,
          subtitle:
            "AI에게 이 단계 문서 작성을 요청하거나, 문서를 다시 확인하거나, 다음 단계로 건너뛸 수 있습니다.",
          primarySubtext: desc.description,
        };
      }
      if (!isReady && flow.waiting_for_answer) {
        const isNoChanges = stageRec.note === FLOW_STAGE_NOTE_NO_CHANGES;
        return {
          code: getStageNumberCode(flow, stage, `${desc.codeTag} CHECK`),
          tone: "action",
          headline: isNoChanges
            ? "아직 코드 변경이 감지되지 않았습니다"
            : "AI가 확인을 요청하며 멈춰 있습니다",
          subtitle: isNoChanges
            ? "AI가 코드 수정 없이 응답을 마쳤습니다. 우측 터미널을 확인해 계속 진행해 주세요."
            : "진행 도중 AI가 질문이나 확인을 기다리고 있습니다. 우측 터미널에서 답변하면 이어집니다.",
          primarySubtext: "다음 단계로 진행합니다.",
        };
      }
      return {
        code: getStageNumberCode(flow, stage, isReady ? "READY" : undefined),
        tone: isReady ? "ready" : "accent",
        headline: isReady
          ? `${desc.label} 단계가 완료되었습니다`
          : `${desc.label} 단계를 진행할 준비가 되었습니다`,
        subtitle: isReady
          ? "작업이 완료되었습니다. 다음 단계로 진행하거나 필요 시 로컬 검증을 실행하세요."
          : desc.description,
        primarySubtext: "다음 단계로 진행합니다.",
      };
    }
  }
}
