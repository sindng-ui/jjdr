import React, { useEffect, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  ExternalLink,
  FileText,
  FlaskConical,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  SkipForward,
} from "lucide-react";
import type { FlowStageId, FlowState } from "../../types/flow";
import {
  FLOW_STAGE_META,
  getFlowStageDocFile,
  type FlowGateActionModel,
} from "../../utils/flowMachine";
import { openExternalUrl } from "../../services/tauriBridge";
import { useUiStore } from "../../store/useUiStore";
import { hasBlockingModalOpen } from "../../utils/modalGuard";
import {
  DEFAULT_SESSION_CHOICE,
  FlowSessionPicker,
  type FlowSessionChoice,
} from "./FlowSessionPicker";
import { resolveInterruptedResumeSpec } from "../../utils/flowViewState";

export type FlowPrReviewState = "none" | "waiting" | "feedback" | "approved";

interface FlowDecisionHeroCardProps {
  flow: FlowState;
  worktreePath: string;
  viewingStage: FlowStageId;
  isViewingCurrentStage: boolean;
  isInterrupted?: boolean;
  isAiRunning?: boolean;
  model: FlowGateActionModel;
  busy: boolean;
  hasApprovedPlanRef: boolean;
  completedDocStages: FlowStageId[];
  onRunPrimary: (choice: FlowSessionChoice, isDraftPr: boolean) => void;
  onRunSecondaryPrDraft?: () => void;
  onRunSkip: () => void;
  onRunLocalVerify: () => void;
  onStartPlanAgain: () => void;
  onResumeInterrupted?: () => void;
  onEditGoal: () => void;
  onManualDocCheck: () => void;
  onPeekPlan: () => void;
  onSelectStage: (stage: FlowStageId) => void;
  onSkipToPlan: () => void;
  onReturnToCurrentStage: () => void;
}

interface HeroTonePalette {
  fg: string;
  soft: string;
  border: string;
}

const TONE_MAP: Record<"ready" | "action" | "accent", HeroTonePalette> = {
  ready: {
    fg: "var(--ready-fg)",
    soft: "var(--ready-soft)",
    border: "var(--ready-border)",
  },
  action: {
    fg: "var(--action-fg)",
    soft: "var(--action-soft)",
    border: "var(--action-border)",
  },
  accent: {
    fg: "var(--accent)",
    soft: "var(--accent-soft)",
    border: "var(--accent-border)",
  },
};

function resolveHeroCopy(
  flow: FlowState,
  stage: FlowStageId,
  isViewingCurrentStage: boolean
): {
  code: string;
  tone: "ready" | "action" | "accent";
  headline: string;
  subtitle: string;
  primarySubtext: string;
} {
  if (!isViewingCurrentStage) {
    return {
      code: FLOW_STAGE_META[stage].label,
      tone: "accent",
      headline: `${FLOW_STAGE_META[stage].label} 단계 기록`,
      subtitle: "작성된 문서가 없는 단계입니다. 현재 활성 단계로 돌아가 이어서 진행하세요.",
      primarySubtext: "현재 진행 중인 단계로 이동합니다.",
    };
  }

  switch (stage) {
    case "plan":
      return {
        code: flow.waiting_for_answer ? "STAGE 01 · WAITING" : "STAGE 01 · PLAN",
        tone: "action",
        headline: flow.waiting_for_answer
          ? "AI가 확인을 기다리고 있습니다"
          : "계획서 작성 준비가 되었습니다",
        subtitle: flow.waiting_for_answer
          ? "우측 터미널에서 답변하거나 계획서 작성을 다시 요청하세요."
          : "우측 AI에게 01-plan.md 계획서 작성을 다시 요청할 수 있습니다.",
        primarySubtext: "01-plan.md 작성 지시를 AI에게 전달합니다.",
      };

    case "build": {
      const buildFinished =
        flow.stages.build?.status === "awaiting_approval" ||
        flow.stages.build?.status === "done";
      const buildPrimarySubtext =
        flow.preset === "hotfix"
          ? "변경사항을 커밋·푸시하고 GitHub PR을 바로 생성합니다."
          : "계획서와 변경 Diff를 대조해 02-self-review.md를 작성합니다.";
      if (!buildFinished) {
        return {
          code: "STAGE 02 · BUILD",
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
        code: "STAGE 02 · READY",
        tone: "ready",
        headline: "구현이 완료되었습니다",
        subtitle:
          flow.preset === "hotfix"
            ? "핫픽스 구현이 완료되었습니다. 바로 GitHub PR을 생성하거나 초안을 먼저 작성하세요."
            : "자체 리뷰로 Diff를 점검하거나, 리뷰를 생략하고 바로 PR을 생성할 수 있습니다.",
        primarySubtext: buildPrimarySubtext,
      };
    }

    case "self_review":
      return {
        code: "STAGE 03 · SELF-REVIEW",
        tone: "accent",
        headline: "자체 리뷰 문서를 찾지 못했습니다",
        subtitle:
          "문서를 다시 확인하거나, 리뷰를 생략하고 바로 PR 생성으로 이동할 수 있습니다.",
        primarySubtext: "변경사항을 커밋·푸시하고 GitHub PR을 바로 생성합니다.",
      };

    case "pr": {
      if (flow.pr_number != null) {
        return {
          code: `STAGE 04 · PR #${flow.pr_number}`,
          tone: "ready",
          headline: `PR #${flow.pr_number} 생성이 완료되었습니다`,
          subtitle:
            "PR 생성이 완료되었습니다. 코드리뷰 단계로 이동해 리뷰어를 지정하고 리뷰 라운드를 관리하세요.",
          primarySubtext: "5단계 코드리뷰 워크스페이스로 이동합니다.",
        };
      }
      if (flow.stages.pr?.note === "creating_pr") {
        return {
          code: "STAGE 04 · PULL REQUEST",
          tone: "accent",
          headline: "PR 생성 결과를 확인해 주세요",
          subtitle:
            "우측 터미널에서 PR이 생성되었다면 곧 자동으로 코드리뷰 단계로 이어집니다. 실패했다면 다시 생성하거나 초안을 먼저 작성하세요.",
          primarySubtext: "변경사항을 커밋·푸시하고 GitHub PR을 생성합니다.",
        };
      }
      return {
        code: "STAGE 04 · PULL REQUEST",
        tone: "accent",
        headline: "PR을 생성할 준비가 되었습니다",
        subtitle:
          "1클릭으로 커밋·푸시 및 GitHub PR을 바로 생성하거나, 초안(03-pr-draft.md)을 먼저 작성해 검토할 수 있습니다.",
        primarySubtext: "변경사항을 커밋·푸시하고 GitHub PR을 바로 생성합니다.",
      };
    }

    case "code_review":
      return {
        code: flow.pr_number ? `STAGE 05 · PR #${flow.pr_number}` : "STAGE 05 · CODE REVIEW",
        tone: "accent",
        headline: "코드 리뷰 단계입니다",
        subtitle: "코드리뷰 워크스페이스에서 리뷰어 지정 및 피드백 라운드를 관리하세요.",
        primarySubtext: "정리 단계로 이동합니다.",
      };

    case "cleanup":
      return {
        code: flow.pr_number ? `STAGE 06 · PR #${flow.pr_number}` : "STAGE 06 · CLEANUP",
        tone: "ready",
        headline: "작업 마무리를 진행하세요",
        subtitle:
          "PR 단위 산출물 폴더 저장, 영구 아카이브, Worktree 정리를 선택해 마무리할 수 있습니다.",
        primarySubtext: "정리 워크스페이스를 진행합니다.",
      };
  }
}

interface SecondaryRowAction {
  key: string;
  label: string;
  icon: React.ReactNode;
  accent?: boolean;
  external?: boolean;
  onClick: () => void;
}

/**
 * Luxury minimal architectural decision card harmonized 1:1 with `FlowWorkingHero`.
 * Rendered centered when AI is idle/done on stages without a rendered Markdown doc.
 */
export const FlowDecisionHeroCard = React.memo(function FlowDecisionHeroCard({
  flow,
  worktreePath,
  viewingStage,
  isViewingCurrentStage,
  isInterrupted = false,
  isAiRunning = false,
  model,
  busy,
  hasApprovedPlanRef,
  completedDocStages,
  onRunPrimary,
  onRunSecondaryPrDraft,
  onRunSkip,
  onRunLocalVerify,
  onStartPlanAgain,
  onResumeInterrupted,
  onEditGoal,
  onManualDocCheck,
  onPeekPlan,
  onSelectStage,
  onSkipToPlan,
  onReturnToCurrentStage,
}: FlowDecisionHeroCardProps) {
  const [sessionChoice, setSessionChoice] = useState<FlowSessionChoice>(
    DEFAULT_SESSION_CHOICE
  );
  const [draftPr, setDraftPr] = useState(false);
  const actionsDisabled = busy || isAiRunning;

  useEffect(() => {
    setSessionChoice(DEFAULT_SESSION_CHOICE);
    setDraftPr(false);
  }, [viewingStage, worktreePath]);

  const isPlanRecovery = viewingStage === "plan" && isViewingCurrentStage;
  const canRunGatePrimary =
    isViewingCurrentStage && !isPlanRecovery && Boolean(model.primary);

  useEffect(() => {
    if ((!canRunGatePrimary && !isPlanRecovery) || isAiRunning) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.repeat || e.defaultPrevented) {
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key !== "Enter") {
        return;
      }
      if (hasBlockingModalOpen(useUiStore.getState())) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === "TEXTAREA" ||
          active.tagName === "INPUT" ||
          active.tagName === "SELECT" ||
          active.isContentEditable ||
          active.closest(".xterm"))
      ) {
        return;
      }
      e.preventDefault();
      if (actionsDisabled) return;
      if (isPlanRecovery) {
        if (flow.goal.trim()) onStartPlanAgain();
      } else {
        onRunPrimary(sessionChoice, draftPr);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    canRunGatePrimary,
    isPlanRecovery,
    isAiRunning,
    actionsDisabled,
    flow.goal,
    onStartPlanAgain,
    onRunPrimary,
    sessionChoice,
    draftPr,
  ]);

  const copy = resolveHeroCopy(flow, viewingStage, isViewingCurrentStage);
  const palette = TONE_MAP[copy.tone];
  const docFile = getFlowStageDocFile(viewingStage, flow);
  const showDocCheckBtn =
    Boolean(docFile) &&
    (viewingStage !== "pr" ||
      (flow.pr_number == null && flow.stages.pr?.note === "drafting_pr"));
  const showInterruptedResume =
    Boolean(isInterrupted && isViewingCurrentStage && onResumeInterrupted);
  const resumeSpec = showInterruptedResume
    ? resolveInterruptedResumeSpec(viewingStage, {
        prNumber: flow.pr_number,
        stageNote: flow.stages?.[viewingStage]?.note,
      })
    : null;

  const secondaryRows: SecondaryRowAction[] = [];
  if (isViewingCurrentStage) {
    if (viewingStage === "pr" && flow.pr_url) {
      secondaryRows.push({
        key: "open_pr",
        label: flow.pr_number
          ? `GitHub에서 PR #${flow.pr_number} 열기`
          : "GitHub에서 PR 열기",
        icon: <ExternalLink className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent)" }} />,
        external: true,
        onClick: () => {
          if (flow.pr_url) void openExternalUrl(flow.pr_url);
        },
      });
    }
    if (model.secondaryPrDraft && onRunSecondaryPrDraft) {
      secondaryRows.push({
        key: "pr_draft",
        label: model.secondaryPrDraft.label,
        icon: <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent)" }} />,
        onClick: onRunSecondaryPrDraft,
      });
    }
    if (model.skip) {
      secondaryRows.push({
        key: "skip",
        label: model.skip.label,
        icon: <SkipForward className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />,
        onClick: onRunSkip,
      });
    }
    if (model.showLocalVerify) {
      secondaryRows.push({
        key: "verify",
        label: "로컬 검증 실행",
        icon: <FlaskConical className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--ready-fg)" }} />,
        accent: true,
        onClick: onRunLocalVerify,
      });
    }
    if (viewingStage === "build" && hasApprovedPlanRef) {
      secondaryRows.push({
        key: "peek_plan",
        label: "승인된 계획서 보기 (01-plan.md)",
        icon: <BookOpen className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent)" }} />,
        onClick: onPeekPlan,
      });
    }
    if (isPlanRecovery) {
      secondaryRows.push({
        key: "edit_goal",
        label: "목표 수정",
        icon: <Pencil className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />,
        onClick: onEditGoal,
      });
    }
    if (viewingStage === "cleanup") {
      secondaryRows.push({
        key: "back_plan",
        label: "계획 단계로 돌아가기",
        icon: <RotateCcw className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />,
        onClick: onSkipToPlan,
      });
    }
  }

  const showSessionPicker =
    isViewingCurrentStage &&
    !isPlanRecovery &&
    Boolean(model.primary?.supportsSessionPicker);
  const showDraftToggle =
    isViewingCurrentStage &&
    !isPlanRecovery &&
    Boolean(model.primary?.supportsDraftToggle);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-6 py-8 flex items-center justify-center">
      <div
        className="relative w-full max-w-[480px] rounded-[22px] overflow-visible flex flex-col"
        style={{
          background: `radial-gradient(65% 55% at 0% 0%, ${palette.soft} 0%, transparent 72%), var(--card-bg)`,
          border: "1px solid var(--card-border)",
          boxShadow: "var(--card-shadow)",
        }}
      >
        {/* Crisp 2px top gradient hairline matching FlowWorkingHero */}
        <div
          className="h-[2px] w-full shrink-0 rounded-t-[22px]"
          style={{
            background: `linear-gradient(90deg, transparent 0%, ${palette.fg} 48%, transparent 100%)`,
          }}
        />

        <div className="p-7 flex flex-col gap-5">
          {/* Top Telemetry Row */}
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-2 min-w-0">
              <span
                className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                style={{ background: palette.fg }}
              />
              <span
                className="font-mono-code text-[10.5px] font-bold tracking-[0.14em] uppercase truncate"
                style={{ color: palette.fg }}
              >
                {copy.code}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {viewingStage === "build" && model.isCiOnly && (
                <span
                  className="font-mono-code text-[10px] font-semibold tracking-wider uppercase px-2 py-0.5 rounded-md"
                  style={{
                    background: "var(--warn-soft)",
                    border: "1px solid var(--warn-border)",
                    color: "var(--warn-fg)",
                  }}
                >
                  CI ONLY
                </span>
              )}
              {showDocCheckBtn && docFile && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onManualDocCheck}
                  className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer hover:underline disabled:opacity-40"
                  style={{ color: "var(--text-muted)" }}
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>문서 확인</span>
                </button>
              )}
            </div>
          </div>

          {/* Editorial Title Block */}
          <div className="flex flex-col gap-1.5 text-left">
            <h2
              className="text-[20px] font-extrabold tracking-tight leading-snug"
              style={{ color: "var(--text-primary)" }}
            >
              {copy.headline}
            </h2>
            <p
              className="text-[12.5px] leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.subtitle}
            </p>
          </div>

          {/* Editorial Goal Quote Block */}
          {flow.goal.trim() && (
            <div
              className="pl-3.5 py-0.5 flex flex-col gap-0.5 text-left"
              style={{ borderLeft: "2px solid var(--accent-border)" }}
            >
              <span
                className="font-mono-code text-[9.5px] font-bold tracking-[0.14em] uppercase"
                style={{ color: "var(--text-faint)" }}
              >
                GOAL
              </span>
              <span
                className="text-xs leading-relaxed line-clamp-2 break-words"
                style={{ color: "var(--text-primary)" }}
              >
                {flow.goal}
              </span>
            </div>
          )}

          {/* Interrupted Active Stage Recovery Strip */}
          {showInterruptedResume && resumeSpec && onResumeInterrupted && (
            <div
              className="rounded-2xl p-3.5 flex flex-col gap-2.5"
              style={{
                background: "var(--warn-soft)",
                border: "1px solid var(--warn-border)",
              }}
            >
              <div className="flex flex-col gap-0.5 text-left">
                <span
                  className="font-mono-code text-[10px] font-bold tracking-[0.12em] uppercase"
                  style={{ color: "var(--warn-fg)" }}
                >
                  SESSION INTERRUPTED
                </span>
                <span
                  className="text-xs leading-relaxed"
                  style={{ color: "var(--text-primary)" }}
                >
                  이전 AI 세션이 종료되어 진행 중이던 단계가 멈춰 있습니다. 새 세션으로 바로 이어갈 수 있습니다.
                </span>
              </div>
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={onResumeInterrupted}
                className="jjdr-primary-btn w-full px-3.5 py-2.5 rounded-xl flex items-center justify-between gap-2 text-left cursor-pointer disabled:opacity-40"
              >
                <span className="text-xs font-extrabold inline-flex items-center gap-1.5">
                  <Play className="w-3.5 h-3.5 shrink-0" />
                  <span>{busy ? "재연결 중…" : resumeSpec.label}</span>
                </span>
                <ArrowRight className="w-3.5 h-3.5 shrink-0" />
              </button>
            </div>
          )}

          {/* Authoritative Primary CTA */}
          {!isViewingCurrentStage ? (
            <button
              type="button"
              onClick={onReturnToCurrentStage}
              className="jjdr-primary-btn w-full px-4 py-3.5 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer"
            >
              <div className="flex flex-col gap-0.5 min-w-0">
                <span className="text-[13.5px] font-extrabold">
                  현재 단계({FLOW_STAGE_META[flow.current_stage].label})로 돌아가기
                </span>
                <span className="text-[11px] opacity-80">{copy.primarySubtext}</span>
              </div>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          ) : isPlanRecovery ? (
            !showInterruptedResume && (
              <button
                type="button"
                disabled={actionsDisabled || !flow.goal.trim()}
                onClick={onStartPlanAgain}
                className="jjdr-primary-btn w-full px-4 py-3.5 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer disabled:opacity-40"
              >
                <div className="flex flex-col gap-0.5 min-w-0">
                  <span className="text-[13.5px] font-extrabold inline-flex items-center gap-1.5">
                    <Play className="w-3.5 h-3.5 shrink-0" />
                    <span>{busy ? "전달 중…" : "계획서 작성 다시 요청"}</span>
                  </span>
                  <span className="text-[11px] opacity-80">{copy.primarySubtext}</span>
                </div>
                <span className="px-2 py-0.5 rounded-md text-[10px] font-mono-code font-semibold bg-black/20 shrink-0">
                  Ctrl+Enter
                </span>
              </button>
            )
          ) : (
            model.primary && (
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={() => onRunPrimary(sessionChoice, draftPr)}
                className="jjdr-primary-btn w-full px-4 py-3.5 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer disabled:opacity-40"
              >
                <div className="flex flex-col gap-0.5 min-w-0">
                  <span className="text-[13.5px] font-extrabold inline-flex items-center gap-1.5">
                    <Check className="w-4 h-4 shrink-0" />
                    <span>{busy ? "전달 중…" : model.primary.label}</span>
                  </span>
                  <span className="text-[11px] opacity-80">
                    {copy.primarySubtext}
                  </span>
                </div>
                <div className="inline-flex items-center gap-1.5 shrink-0">
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-mono-code font-semibold bg-black/20">
                    Ctrl+Enter
                  </span>
                  <ArrowRight className="w-4 h-4 opacity-90 shrink-0" />
                </div>
              </button>
            )
          )}

          {/* Unified Hairline-Separated Secondary Action List (Zero jagged grid gaps) */}
          {secondaryRows.length > 0 && (
            <div
              className="rounded-2xl overflow-hidden flex flex-col"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--divider)",
              }}
            >
              {secondaryRows.map((row, idx) => (
                <button
                  key={row.key}
                  type="button"
                  disabled={actionsDisabled}
                  onClick={row.onClick}
                  className="w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left text-xs font-semibold cursor-pointer transition-colors hover:bg-white/[0.04] disabled:opacity-40"
                  style={{
                    borderTop: idx > 0 ? "1px solid var(--divider)" : undefined,
                    color: row.accent ? "var(--ready-fg)" : "var(--text-primary)",
                  }}
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    {row.icon}
                    <span className="truncate">{row.label}</span>
                  </span>
                  {row.external ? (
                    <ExternalLink
                      className="w-3.5 h-3.5 shrink-0 opacity-60"
                      style={{ color: "var(--text-muted)" }}
                    />
                  ) : (
                    <ChevronRight
                      className="w-3.5 h-3.5 shrink-0 opacity-50"
                      style={{ color: "var(--text-muted)" }}
                    />
                  )}
                </button>
              ))}
            </div>
          )}

          {/* Quiet Footer: Completed Doc Links (left) + Draft PR / Session Picker (right) */}
          {(completedDocStages.length > 0 || showSessionPicker || showDraftToggle) && (
            <div
              className="pt-4 flex items-center justify-between gap-3 flex-wrap"
              style={{ borderTop: "1px solid var(--divider)" }}
            >
              <div className="flex items-center gap-2 flex-wrap min-w-0">
                {completedDocStages.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => onSelectStage(s)}
                    className="inline-flex items-center gap-1 text-[11px] font-mono-code font-medium cursor-pointer hover:underline"
                    style={{ color: "var(--text-muted)" }}
                    title={`${FLOW_STAGE_META[s].label} 문서 열기`}
                  >
                    <FileText
                      className="w-3 h-3 shrink-0"
                      style={{ color: "var(--accent)" }}
                    />
                    <span>{getFlowStageDocFile(s, flow)}</span>
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {showDraftToggle && (
                  <label
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer"
                    style={{
                      background: "var(--pill-bg)",
                      border: "1px solid var(--pill-border)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={draftPr}
                      onChange={(e) => setDraftPr(e.target.checked)}
                    />
                    <span>Draft PR</span>
                  </label>
                )}

                {showSessionPicker && (
                  <FlowSessionPicker
                    value={sessionChoice}
                    onChange={setSessionChoice}
                    disabled={actionsDisabled}
                    direction="up"
                    align="right"
                    prefixLabel="세션"
                    title="다음 단계 실행 세션 방식"
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
