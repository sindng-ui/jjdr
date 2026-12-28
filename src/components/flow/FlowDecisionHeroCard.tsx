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
import {
  FLOW_STAGE_NOTE_DRAFTING_PR,
  type FlowStageId,
  type FlowState,
} from "../../types/flow";
import {
  getFlowStageDocFile,
  type FlowGateActionModel,
} from "../../utils/flowMachine";
import { getFlowStageDescriptor } from "../../utils/flowRegistry";
import { resolveDecisionHeroCopy } from "./stageViewRegistry";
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
  onRunCurrentStagePrompt?: () => void;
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
  onRunCurrentStagePrompt,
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

  const viewingDesc = getFlowStageDescriptor(viewingStage, flow);
  const copy = resolveDecisionHeroCopy(flow, viewingStage, isViewingCurrentStage);
  const palette = TONE_MAP[copy.tone];
  const docFile = getFlowStageDocFile(viewingStage, flow);
  const showDocCheckBtn =
    Boolean(docFile) &&
    (viewingDesc.docRole !== "optional_draft" ||
      (flow.pr_number == null &&
        flow.stages[viewingStage]?.note === FLOW_STAGE_NOTE_DRAFTING_PR));
  const showInterruptedResume =
    Boolean(isInterrupted && isViewingCurrentStage && onResumeInterrupted);
  const resumeSpec = showInterruptedResume
    ? resolveInterruptedResumeSpec(viewingStage, {
        prNumber: flow.pr_number,
        stageNote: flow.stages?.[viewingStage]?.note,
        customStages: flow.custom_stages,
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
    if (
      !isPlanRecovery &&
      !showInterruptedResume &&
      model.primary?.id !== "start_custom_stage" &&
      viewingDesc.capabilities.enterPromptKind === "custom_stage" &&
      onRunCurrentStagePrompt
    ) {
      secondaryRows.push({
        key: "run_custom_stage",
        label: `${viewingDesc.label} 지시 보내기 / 다시 실행`,
        icon: <Play className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent)" }} />,
        onClick: onRunCurrentStagePrompt,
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
    if (viewingDesc.capabilities.canPeekApprovedPlan && hasApprovedPlanRef) {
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
              {viewingDesc.capabilities.supportsLocalVerify && model.isCiOnly && (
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
                  현재 단계({getFlowStageDescriptor(flow.current_stage, flow).label})로 돌아가기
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
                    title={`${getFlowStageDescriptor(s, flow).label} 문서 열기`}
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
