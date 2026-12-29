import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, FileText, RefreshCw } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { openExternalUrl } from "../../services/tauriBridge";
import { pollGithubReviewsNow } from "../../services/tauriTeamBridge";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { formatCodeReviewAgeLabel } from "../../utils/flowCleanupSummary";
import {
  getFlowStageDocFile,
  getFlowStageRecord,
} from "../../utils/flowMachine";
import { getFlowStageDescriptor } from "../../utils/flowRegistry";
import {
  resolveCodeReviewLoopPhase,
  type CodeReviewLoopPhase,
} from "../../utils/flowCodeReviewLoop";
import { hasBlockingModalOpen } from "../../utils/modalGuard";
import { selectWorktreeAuthoredReview } from "../../utils/worktreeReviewStatus";
import type { FlowStageId, FlowState } from "../../types/flow";
import type { FlowPrReviewState } from "./FlowDecisionHeroCard";
import { FlowPrReviewPanel } from "./FlowPrReviewPanel";

interface FlowCodeReviewWorkspaceProps {
  flow: FlowState;
  worktreePath: string;
  projectId: string;
  branch: string;
  isViewingCurrentStage: boolean;
  isAiRunning: boolean;
  prReviewState: FlowPrReviewState;
  busy: boolean;
  completedDocStages: FlowStageId[];
  primaryAdvanceLabel?: string;
  onAdvanceToCleanup: () => void;
  onDispatchCodeReviewFix: (opts: {
    reviewers: string[];
    feedback?: string;
    prNumber?: number | null;
  }) => Promise<boolean>;
  onOpenPipelineConfig: () => void;
  onOpenPrLog: () => void;
  onSelectStage: (stage: FlowStageId) => void;
  onReturnToCurrentStage: () => void;
}

function resolveQuietReviewCopy(
  prNumber: number | null | undefined,
  phase: CodeReviewLoopPhase
): {
  tone: "ready" | "action" | "accent";
  headline: string;
  subtitle: string;
} {
  const numTag = prNumber != null ? `PR #${prNumber}` : "PR";
  switch (phase) {
    case "needs_fix":
      return {
        tone: "action",
        headline: "리뷰 피드백을 반영할 차례입니다",
        subtitle: "지적사항을 반영·푸시한 뒤 재리뷰를 요청하세요.",
      };
    case "ready_rerequest":
      return {
        tone: "ready",
        headline: "수정 커밋이 푸시되었습니다",
        subtitle: "리뷰어에게 재리뷰를 요청하세요.",
      };
    case "waiting_review":
      return {
        tone: "accent",
        headline: "리뷰를 기다리고 있습니다",
        subtitle: "피드백이 도착하면 바로 수정 단계로 안내합니다.",
      };
    case "approved":
      return {
        tone: "ready",
        headline: "리뷰가 승인되었습니다",
        subtitle: "머지하거나 정리 단계로 마무리하세요.",
      };
    default:
      return {
        tone: "accent",
        headline: "리뷰어를 지정해 주세요",
        subtitle: `${numTag}이 준비되었습니다.`,
      };
  }
}

const TONE_PALETTE = {
  ready: {
    fg: "var(--ready-fg)",
    soft: "var(--ready-soft)",
  },
  action: {
    fg: "var(--action-fg)",
    soft: "var(--action-soft)",
  },
  accent: {
    fg: "var(--accent)",
    soft: "var(--accent-soft)",
  },
} as const;

/**
 * Quiet-Luxury Stage 5 (`code_review`) single-card workspace aligned with
 * `FlowWorkingHero` / `FlowDecisionHeroCard` (`max-w-[480px]`, zero nested boxes,
 * zero loud buttons while waiting for reviews, 0% feature loss).
 * Zero-Blur, O(1) primitive Zustand selectors, `React.memo`.
 */
export const FlowCodeReviewWorkspace = React.memo(
  function FlowCodeReviewWorkspace({
    flow,
    worktreePath,
    projectId,
    branch,
    isViewingCurrentStage,
    isAiRunning,
    prReviewState,
    busy,
    completedDocStages,
    primaryAdvanceLabel,
    onAdvanceToCleanup,
    onDispatchCodeReviewFix,
    onOpenPipelineConfig,
    onOpenPrLog,
    onSelectStage,
    onReturnToCurrentStage,
  }: FlowCodeReviewWorkspaceProps) {
    const project = useAppStore((s) => s.projects.find((p) => p.id === projectId));
    const reviewSummary = useAppStore((s) => {
      if (flow.pr_number == null) return "0:0";
      const rev = selectWorktreeAuthoredReview(s, {
        isMain: false,
        isAutoReview: false,
        project,
        branch,
        prNumber: flow.pr_number,
        prUrl: flow.pr_url,
      });
      const count = rev?.assignments.length ?? 0;
      const newCommit = rev?.request.has_unrequested_new_commit ? 1 : 0;
      return `${count}:${newCommit}`;
    });
    const [assignmentCountStr, newCommitStr] = reviewSummary.split(":");
    const assignmentCount = Number(assignmentCountStr) || 0;
    const hasUnrequestedNewCommit = newCommitStr === "1";

    const teamEnabled = useAppStore((s) => s.settings.team?.enabled ?? false);
    const showToast = useUiStore((s) => s.showToast);

    const [syncing, setSyncing] = useState(false);
    const panelPrimaryTriggerRef = useRef<(() => void) | null>(null);

    const nowTick = useRelativeTimeTick(true, 60_000);
    const nowMs = nowTick > 0 ? nowTick : Date.now();

    const actionsDisabled = busy || isAiRunning;
    const tracker = flow.review_tracker;
    const loopInfo = resolveCodeReviewLoopPhase({
      assignmentCount,
      prReviewState,
      hasUnrequestedNewCommit,
      events: tracker?.events,
    });
    const isApprovedPhase = loopInfo.phase === "approved";

    const registerPanelPrimaryTrigger = useCallback(
      (fn: (() => void) | null) => {
        panelPrimaryTriggerRef.current = fn;
      },
      []
    );

    // Ctrl+Enter executes the single active next step (pick reviewers / fix / re-req / cleanup when approved)
    useEffect(() => {
      if (!isViewingCurrentStage || isAiRunning) return;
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
        if (isApprovedPhase) {
          onAdvanceToCleanup();
        } else if (panelPrimaryTriggerRef.current) {
          panelPrimaryTriggerRef.current();
        }
      };
      window.addEventListener("keydown", onKeyDown);
      return () => window.removeEventListener("keydown", onKeyDown);
    }, [
      isViewingCurrentStage,
      isAiRunning,
      actionsDisabled,
      isApprovedPhase,
      onAdvanceToCleanup,
    ]);

    const handleSyncReviews = async () => {
      if (syncing || !teamEnabled) return;
      setSyncing(true);
      try {
        await pollGithubReviewsNow(false);
        showToast("GitHub PR 리뷰 상태를 동기화했습니다.", "info", 2000);
      } catch (err) {
        showToast(`동기화 실패: ${String(err)}`, "error", 3600);
      } finally {
        setSyncing(false);
      }
    };

    const stageRec = getFlowStageRecord(flow, "code_review");
    const startedMs = stageRec.started_ms ?? flow.created_ms;
    const ageLabel = formatCodeReviewAgeLabel(startedMs, nowMs);
    const eventsDesc = useMemo(
      () => [...(tracker?.events ?? [])].reverse(),
      [tracker?.events]
    );
    const hasPrLogDoc = Boolean(stageRec.doc_updated_ms);
    const currentRound = tracker?.current_round ?? 0;

    const copy = resolveQuietReviewCopy(flow.pr_number, loopInfo.phase);
    const palette = TONE_PALETTE[copy.tone];
    const prBadgeText =
      flow.pr_number != null
        ? `PR #${flow.pr_number}${currentRound > 0 ? ` · R${currentRound}` : ""}`
        : "CODE REVIEW";

    return (
      <div className="flex-1 min-h-0 overflow-y-auto px-6 py-8 flex items-center justify-center">
        <div
          className="relative w-full max-w-[480px] rounded-[22px] overflow-visible flex flex-col my-auto"
          style={{
            background: `radial-gradient(65% 55% at 0% 0%, ${palette.soft} 0%, transparent 72%), var(--card-bg)`,
            border: "1px solid var(--card-border)",
            boxShadow: "var(--card-shadow)",
          }}
        >
          {/* Crisp 2px top gradient hairline matching FlowWorkingHero / FlowDecisionHeroCard */}
          <div
            className="h-[2px] w-full shrink-0 rounded-t-[22px]"
            style={{
              background: `linear-gradient(90deg, transparent 0%, ${palette.fg} 48%, transparent 100%)`,
            }}
          />

          <div className="p-7 flex flex-col gap-5">
            {/* Slim Single-Line Telemetry Row */}
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 min-w-0">
                <span
                  className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ background: palette.fg }}
                />
                <span
                  className="font-mono-code text-[10.5px] font-bold tracking-[0.14em] uppercase truncate"
                  style={{ color: palette.fg }}
                >
                  {prBadgeText}
                </span>
                <span
                  className="font-mono-code text-[10.5px] tabular-nums shrink-0"
                  style={{ color: "var(--text-faint)" }}
                >
                  · {ageLabel}
                </span>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                {teamEnabled && (
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={() => void handleSyncReviews()}
                    className="p-1 rounded-full cursor-pointer hover:opacity-85 disabled:opacity-40"
                    style={{ color: "var(--text-muted)" }}
                    title="GitHub PR 리뷰 상태 동기화 (ETag 304)"
                    aria-label="GitHub PR 리뷰 상태 동기화"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`}
                    />
                  </button>
                )}
                {flow.pr_url && (
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(flow.pr_url!)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold cursor-pointer hover:underline"
                    style={{ color: "var(--accent)" }}
                  >
                    <span>GitHub</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            {/* Calm Editorial Title Block */}
            <div className="flex flex-col gap-1 text-left">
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

            {/* Flat Unboxed Review Controls, Single Focus CTA & Quiet Utility Row */}
            <FlowPrReviewPanel
              flow={flow}
              worktreePath={worktreePath}
              projectId={projectId}
              branch={branch}
              busy={actionsDisabled}
              loopPhase={loopInfo.phase}
              awaitingPushAfterFix={loopInfo.awaitingPushAfterFix}
              isViewingCurrentStage={isViewingCurrentStage}
              isApprovedPhase={isApprovedPhase}
              primaryAdvanceLabel={primaryAdvanceLabel}
              eventsDesc={eventsDesc}
              hasPrLogDoc={hasPrLogDoc}
              nowMs={nowMs}
              onAdvanceToCleanup={onAdvanceToCleanup}
              onReturnToCurrentStage={onReturnToCurrentStage}
              onOpenPrLog={onOpenPrLog}
              onDispatchCodeReviewFix={onDispatchCodeReviewFix}
              onOpenPipelineConfig={onOpenPipelineConfig}
              onRegisterPrimaryTrigger={registerPanelPrimaryTrigger}
            />

            {/* Ultra-Quiet Previous Stage Docs Footer */}
            {completedDocStages.length > 0 && (
              <div className="flex items-center gap-3 flex-wrap">
                {completedDocStages.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => onSelectStage(s)}
                    className="inline-flex items-center gap-1 text-[10.5px] font-mono-code font-medium cursor-pointer hover:underline"
                    style={{ color: "var(--text-faint)" }}
                    title={`${getFlowStageDescriptor(s, flow).label} 문서 열기`}
                  >
                    <FileText className="w-2.5 h-2.5 shrink-0 opacity-75" />
                    <span>{getFlowStageDocFile(s, flow)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }
);
