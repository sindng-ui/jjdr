import React from "react";
import { BookOpen, Play, RefreshCw, SkipForward } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { formatElapsed } from "../../utils/format";
import { normalizePath } from "../../workers/dashboardLogic";
import type { FlowStageId, FlowState } from "../../types/flow";
import { getFlowStageDocFile, getFlowStageRecord } from "../../utils/flowMachine";

export type FlowPrWorkingMode =
  | "creating"
  | "drafting"
  | "finishing_create"
  | "feedback"
  | "general";

const STAGE_WORKING_COPY: Record<
  FlowStageId,
  { code: string; headline: string; subtitle: string }
> = {
  plan: {
    code: "STAGE 01 · PLAN",
    headline: "계획서를 작성하고 있습니다",
    subtitle: "완료되면 결재 화면이 자동으로 열립니다.",
  },
  build: {
    code: "STAGE 02 · BUILD",
    headline: "구현을 진행하고 있습니다",
    subtitle: "작업이 완료되면 다음 선택지가 자동으로 열립니다.",
  },
  self_review: {
    code: "STAGE 03 · SELF-REVIEW",
    headline: "자체 리뷰를 진행하고 있습니다",
    subtitle: "리포트 작성이 끝나면 검토 화면이 자동으로 열립니다.",
  },
  pr: {
    code: "STAGE 04 · CREATING PR",
    headline: "PR을 생성하고 있습니다",
    subtitle: "커밋·푸시 및 GitHub PR 생성이 완료되면 코드리뷰 단계로 이어집니다.",
  },
  code_review: {
    code: "STAGE 05 · CODE REVIEW",
    headline: "코드 리뷰 작업을 진행하고 있습니다",
    subtitle: "우측 AI 작업이 끝나면 코드리뷰 화면으로 이어집니다.",
  },
  cleanup: {
    code: "STAGE 06 · CLEANUP",
    headline: "PR 회고 요약을 작성하고 있습니다",
    subtitle: "05-summary.md 작성이 끝나면 정리 화면에서 확인·저장할 수 있습니다.",
  },
};

interface FlowWorkingHeroProps {
  flow: FlowState;
  worktreePath?: string;
  stage: FlowStageId;
  prWorkingMode?: FlowPrWorkingMode;
  attachedAddress: string | null;
  hasApprovedPlanRef: boolean;
  isAiRunning?: boolean;
  skipLabel?: string | null;
  busy?: boolean;
  onManualDocCheck: () => void;
  onPeekPlan?: () => void;
  onRetryPrompt?: () => void;
  onForceSkip?: () => void;
}

/**
 * Distilled, luxury-minimal architectural card shown across ALL Flow stages
 * while the right-pane AI CLI is actively working.
 * Zero-Blur, zero redundant pipeline tracks or terminal telemetry mirrors,
 * O(1) narrow terminal selector, and GPU-composited `.jjdr-flow-beam` sweep.
 */
export const FlowWorkingHero = React.memo(function FlowWorkingHero({
  flow,
  worktreePath,
  stage,
  prWorkingMode,
  attachedAddress,
  hasApprovedPlanRef,
  isAiRunning = true,
  skipLabel,
  busy = false,
  onManualDocCheck,
  onPeekPlan,
  onRetryPrompt,
  onForceSkip,
}: FlowWorkingHeroProps) {
  const normWt = worktreePath ? normalizePath(worktreePath) : "";
  // Narrow O(1) primitive selectors for elapsed & agent label scoped strictly to this worktree
  const termStatusMs = useAppStore((s) => {
    if (!attachedAddress) return 0;
    const t = s.terminals[attachedAddress];
    if (!t) return 0;
    if (normWt) {
      const labelWt = t.labels?.["jjdr.worktree"]
        ? normalizePath(t.labels["jjdr.worktree"])
        : "";
      const cwdWt = t.cwd ? normalizePath(t.cwd) : "";
      if (labelWt !== normWt && cwdWt !== normWt) return 0;
    }
    return t.status_ms ?? 0;
  });
  const agentName = useAppStore((s) => {
    if (!attachedAddress) return "AI";
    const t = s.terminals[attachedAddress];
    if (!t) return "AI";
    if (normWt) {
      const labelWt = t.labels?.["jjdr.worktree"]
        ? normalizePath(t.labels["jjdr.worktree"])
        : "";
      const cwdWt = t.cwd ? normalizePath(t.cwd) : "";
      if (labelWt !== normWt && cwdWt !== normWt) return "AI";
    }
    return t.labels?.["jjdr.agent"] || t.argv?.[0] || "AI";
  });

  const nowTick = useRelativeTimeTick(true, 10_000);
  const nowMs = nowTick > 0 ? nowTick : Date.now();

  const stageRec = getFlowStageRecord(flow, stage);
  const startedMs =
    Math.max(termStatusMs, stageRec.started_ms ?? 0) || flow.updated_ms || nowMs;
  const elapsedMs = Math.max(0, nowMs - startedMs);

  const copy =
    stage === "pr"
      ? stageRec.note === "drafting_pr" || prWorkingMode === "drafting"
        ? {
            code: "STAGE 04 · PR DRAFT",
            headline: "PR 초안을 작성하고 있습니다",
            subtitle: "03-pr-draft.md 작성이 끝나면 검토 및 발행 화면이 자동으로 열립니다.",
          }
        : flow.pr_number != null
        ? {
            code: `STAGE 04 · PR #${flow.pr_number}`,
            headline: `PR #${flow.pr_number} 생성을 마무리하고 있습니다`,
            subtitle: "GitHub PR이 생성되었습니다. 곧 코드리뷰 단계로 이어집니다.",
          }
        : STAGE_WORKING_COPY.pr
      : stage === "code_review"
      ? prWorkingMode === "finishing_create"
        ? {
            code: flow.pr_number
              ? `STAGE 05 · PR #${flow.pr_number}`
              : "STAGE 05 · CODE REVIEW",
            headline: flow.pr_number
              ? `PR #${flow.pr_number} 생성을 마무리하고 있습니다`
              : "PR 생성을 마무리하고 있습니다",
            subtitle:
              "GitHub PR이 생성되었습니다. AI 마무리 응답이 끝나면 코드리뷰 화면이 열립니다.",
          }
        : prWorkingMode === "feedback"
        ? {
            code: flow.pr_number
              ? `STAGE 05 · PR #${flow.pr_number} · FEEDBACK`
              : "STAGE 05 · FEEDBACK",
            headline: flow.pr_number
              ? `PR #${flow.pr_number} 피드백을 반영하고 있습니다`
              : "PR 피드백을 반영하고 있습니다",
            subtitle: "수정이 끝나면 재리뷰 요청 또는 정리 단계로 진행할 수 있습니다.",
          }
        : {
            code: flow.pr_number
              ? `STAGE 05 · PR #${flow.pr_number} · REVIEW`
              : "STAGE 05 · CODE REVIEW",
            headline: flow.pr_number
              ? `PR #${flow.pr_number} 작업을 진행하고 있습니다`
              : "코드 리뷰 작업을 진행하고 있습니다",
            subtitle: "우측 AI 작업이 끝나면 코드리뷰 화면으로 이어집니다.",
          }
      : STAGE_WORKING_COPY[stage];
  const docFile = getFlowStageDocFile(stage, flow);
  const showDocCheckBtn =
    Boolean(docFile) &&
    stage !== "code_review" &&
    stage !== "cleanup" &&
    !(stage === "pr" && stageRec.note !== "drafting_pr");

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-6 py-8 flex items-center justify-center">
      <div
        className="relative w-full max-w-[480px] rounded-[22px] overflow-hidden flex flex-col"
        style={{
          background:
            "radial-gradient(65% 55% at 0% 0%, var(--run-soft) 0%, transparent 72%), var(--card-bg)",
          border: "1px solid var(--card-border)",
          boxShadow: "var(--card-shadow)",
        }}
      >
        {/* Crisp 2px architectural top accent hairline */}
        <div
          className="h-[2px] w-full shrink-0"
          style={{
            background:
              "linear-gradient(90deg, transparent 0%, var(--run-fg) 48%, transparent 100%)",
          }}
        />

        <div className="p-7 flex flex-col gap-6">
          {/* Top Telemetry Row */}
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-2 min-w-0">
              <span
                className="jjdr-dot-pulse inline-block w-1.5 h-1.5 rounded-full shrink-0"
                style={{ background: "var(--run-fg)" }}
              />
              <span
                className="font-mono-code text-[10.5px] font-bold tracking-[0.14em] uppercase truncate"
                style={{ color: "var(--run-fg)" }}
              >
                {copy.code}
              </span>
            </div>

            <div
              className="inline-flex items-center gap-1.5 font-mono-code text-[11px] tabular-nums shrink-0"
              style={{ color: "var(--text-muted)" }}
            >
              <span
                className="truncate max-w-[120px]"
                style={{ color: "var(--text-secondary)" }}
                title={agentName}
              >
                {agentName}
              </span>
              <span aria-hidden="true">·</span>
              <span>{formatElapsed(elapsedMs)}</span>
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

          {/* Single Razor-Thin 2px Sweeping Precision Hairline */}
          <div
            className="relative h-[2px] w-full rounded-full overflow-hidden"
            style={{ background: "var(--divider)" }}
          >
            <div
              className="jjdr-flow-beam absolute inset-y-0 left-0 w-1/3 rounded-full"
              style={{
                background:
                  "linear-gradient(90deg, transparent 0%, var(--run-fg) 50%, transparent 100%)",
              }}
            />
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

          {/* Quiet Utility Footer */}
          <div
            className="pt-4 flex items-center justify-between gap-2 flex-wrap"
            style={{ borderTop: "1px solid var(--divider)" }}
          >
            <div className="flex items-center gap-1.5 flex-wrap">
              {showDocCheckBtn && docFile && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onManualDocCheck}
                  className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                  style={{ color: "var(--text-secondary)" }}
                  title={`${docFile} 생성 여부 즉시 확인`}
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>문서 확인</span>
                </button>
              )}
              {stage === "build" && hasApprovedPlanRef && onPeekPlan && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onPeekPlan}
                  className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                  style={{ color: "var(--accent)" }}
                >
                  <BookOpen className="w-3 h-3" />
                  <span>계획서 보기</span>
                </button>
              )}
              {!isAiRunning && onRetryPrompt && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onRetryPrompt}
                  className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                  style={{ color: "var(--action-fg)" }}
                  title="AI가 응답을 시작하지 않은 경우 지시를 다시 전송합니다"
                >
                  <Play className="w-3 h-3" />
                  <span>지시 다시 보내기</span>
                </button>
              )}
            </div>

            {skipLabel && onForceSkip && (
              <button
                type="button"
                disabled={busy}
                onClick={onForceSkip}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium cursor-pointer hover:underline disabled:opacity-40"
                style={{ color: "var(--text-faint)" }}
                title="AI 완료를 기다리지 않고 지금 강제로 다음 단계로 건너뜁니다"
              >
                <SkipForward className="w-3 h-3" />
                <span>강제 스킵 · {skipLabel}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
