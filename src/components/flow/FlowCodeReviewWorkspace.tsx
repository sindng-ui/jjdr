import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  FileText,
  GitCommitHorizontal,
  RefreshCw,
  Repeat2,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { openExternalUrl } from "../../services/tauriBridge";
import { pollGithubReviewsNow } from "../../services/tauriTeamBridge";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { formatElapsed } from "../../utils/format";
import { formatCodeReviewAgeLabel } from "../../utils/flowCleanupSummary";
import {
  getFlowStageDocFile,
  getFlowStageRecord,
} from "../../utils/flowMachine";
import {
  getFlowStageDescriptor,
  getStageNumberCode,
} from "../../utils/flowRegistry";
import {
  resolveCodeReviewLoopPhase,
  type CodeReviewLoopPhase,
} from "../../utils/flowCodeReviewLoop";
import { hasBlockingModalOpen } from "../../utils/modalGuard";
import { selectWorktreeAuthoredReview } from "../../utils/worktreeReviewStatus";
import type { FlowReviewEventKind, FlowStageId, FlowState } from "../../types/flow";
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

const EVENT_TONE: Record<FlowReviewEventKind, { fg: string; label: string }> = {
  requested: { fg: "var(--run-fg)", label: "요청" },
  feedback_received: { fg: "var(--action-fg)", label: "피드백" },
  fix_dispatched: { fg: "var(--accent)", label: "수정" },
  approved: { fg: "var(--ready-fg)", label: "승인" },
  merged: { fg: "var(--ready-fg)", label: "머지" },
};

const LOOP_STEPS = [
  { step: 1 as const, label: "① 리뷰 요청" },
  { step: 2 as const, label: "② 지적사항 수정" },
  { step: 3 as const, label: "③ 재리뷰 요청" },
] as const;

function resolveLoopHeroCopy(
  prNumber: number | null | undefined,
  phase: CodeReviewLoopPhase,
  round: number
): {
  tone: "ready" | "action" | "accent";
  badge: string;
  headline: string;
  subtitle: string;
} {
  const numTag = prNumber != null ? `PR #${prNumber}` : "PR";
  const roundTag = round > 0 ? ` · R${round}` : "";
  switch (phase) {
    case "needs_fix":
      return {
        tone: "action",
        badge: `${numTag}${roundTag} · 지적사항 수정`,
        headline: `${numTag} 리뷰 지적사항을 수정할 차례입니다`,
        subtitle:
          "등록된 지적사항 수정 스킬로 코멘트를 반영·푸시한 뒤 재리뷰를 요청하세요. 승인될 때까지 반복할 수 있습니다.",
      };
    case "ready_rerequest":
      return {
        tone: "ready",
        badge: `${numTag}${roundTag} · 재리뷰 준비`,
        headline: `${numTag} 수정 커밋이 푸시되었습니다`,
        subtitle:
          "리뷰어에게 재리뷰를 요청해 다음 라운드를 진행하세요. 추가 수정이 필요하면 언제든 다시 AI 수정을 실행할 수 있습니다.",
      };
    case "waiting_review":
      return {
        tone: "accent",
        badge: `${numTag}${roundTag} · 리뷰 대기`,
        headline: `${numTag} 리뷰어 피드백을 기다리고 있습니다`,
        subtitle:
          "코멘트가 도착하면 바로 ② 지적사항 수정으로 이어집니다. 이미 코멘트가 있다면 지금 바로 수정을 실행할 수도 있습니다.",
      };
    case "approved":
      return {
        tone: "ready",
        badge: `${numTag}${roundTag} · APPROVED`,
        headline: `${numTag} 리뷰 승인이 완료되었습니다`,
        subtitle:
          "GitHub에서 PR을 머지하면 자동으로 정리 단계로 이동하며, 지금 바로 넘어갈 수도 있습니다.",
      };
    default:
      return {
        tone: "accent",
        badge: `${numTag} · 리뷰 시작`,
        headline: `${numTag} 코드 리뷰를 시작하세요`,
        subtitle:
          "① 리뷰 요청 → ② 지적사항 수정 → ③ 재리뷰 요청을 승인될 때까지 편하게 반복할 수 있습니다.",
      };
  }
}

const TONE_PALETTE = {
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
} as const;

/**
 * Dedicated Stage 5 (`code_review`) iterative multi-round review/fix workspace.
 * Organizes the repeating 3-step loop (`① 리뷰 요청 → ② 지적사항 수정 → ③ 재리뷰 요청 ↻`),
 * promotes the single active next step to the primary `Ctrl+Enter` CTA, surfaces the active
 * fix skill clearly, and folds round history into a compact collapsible bar.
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
    const [historyExpanded, setHistoryExpanded] = useState(false);
    const panelPrimaryTriggerRef = useRef<(() => void) | null>(null);

    const nowTick = useRelativeTimeTick(true, 60_000);
    const nowMs = nowTick > 0 ? nowTick : Date.now();

    useEffect(() => {
      setHistoryExpanded(false);
    }, [worktreePath, flow.id]);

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

    // Ctrl+Enter executes the single active next step in the loop (fix / re-req / cleanup when approved)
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

    const copy = resolveLoopHeroCopy(flow.pr_number, loopInfo.phase, currentRound);
    const palette = TONE_PALETTE[copy.tone];

    return (
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-6 flex items-start justify-center">
        <div
          className="relative w-full max-w-[540px] rounded-[22px] overflow-visible flex flex-col my-auto"
          style={{
            background: `radial-gradient(65% 55% at 0% 0%, ${palette.soft} 0%, transparent 72%), var(--card-bg)`,
            border: "1px solid var(--card-border)",
            boxShadow: "var(--card-shadow)",
          }}
        >
          <div
            className="h-[2px] w-full shrink-0 rounded-t-[22px]"
            style={{
              background: `linear-gradient(90deg, transparent 0%, ${palette.fg} 48%, transparent 100%)`,
            }}
          />

          <div className="p-6 flex flex-col gap-4">
            {/* Top Telemetry Row */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="inline-flex items-center gap-2 min-w-0">
                <span
                  className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ background: palette.fg }}
                />
                <span
                  className="font-mono-code text-[10.5px] font-bold tracking-[0.14em] uppercase truncate"
                  style={{ color: palette.fg }}
                >
                  {getStageNumberCode(flow, "code_review", copy.badge)}
                </span>
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono-code font-semibold shrink-0"
                  style={{
                    background: "var(--input-bg)",
                    border: "1px solid var(--divider)",
                    color: "var(--text-muted)",
                  }}
                >
                  <Clock className="w-2.5 h-2.5 shrink-0" />
                  <span>{ageLabel}</span>
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {teamEnabled && (
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={() => void handleSyncReviews()}
                    className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer hover:underline disabled:opacity-40"
                    style={{ color: "var(--text-muted)" }}
                    title="GitHub PR 리뷰 최신 상태 즉시 확인 (ETag 304)"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>{syncing ? "동기화…" : "동기화"}</span>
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

            {/* Title Block */}
            <div className="flex flex-col gap-1 text-left">
              <h2
                className="text-[19px] font-extrabold tracking-tight leading-snug"
                style={{ color: "var(--text-primary)" }}
              >
                {copy.headline}
              </h2>
              <p
                className="text-[12px] leading-relaxed"
                style={{ color: "var(--text-secondary)" }}
              >
                {copy.subtitle}
              </p>
            </div>

            {/* Effortless 3-Step Repeating Loop Indicator */}
            <div
              className="px-3 py-2 rounded-xl flex items-center justify-between gap-2 flex-wrap"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--divider)",
              }}
            >
              <div className="flex items-center gap-1.5 flex-wrap">
                {LOOP_STEPS.map((item, idx) => {
                  const isActive = loopInfo.activeStep === item.step;
                  const isCompleted = isApprovedPhase;
                  return (
                    <React.Fragment key={item.step}>
                      {idx > 0 && (
                        <span
                          className="text-[10px] opacity-45"
                          style={{ color: "var(--text-muted)" }}
                        >
                          →
                        </span>
                      )}
                      <span
                        className="px-2 py-0.5 rounded-full text-[10.5px] font-bold transition-colors"
                        style={
                          isActive
                            ? {
                                background: palette.soft,
                                border: `1px solid ${palette.border}`,
                                color: palette.fg,
                              }
                            : isCompleted
                            ? {
                                background: "var(--ready-soft)",
                                border: "1px solid var(--ready-border)",
                                color: "var(--ready-fg)",
                              }
                            : {
                                color: "var(--text-muted)",
                              }
                        }
                      >
                        {item.label}
                      </span>
                    </React.Fragment>
                  );
                })}
              </div>
              <span
                className="inline-flex items-center gap-1 text-[10px] font-mono-code font-bold shrink-0"
                style={{ color: isApprovedPhase ? "var(--ready-fg)" : "var(--text-faint)" }}
                title="리뷰 승인까지 ①→②→③ 라운드를 자유롭게 반복할 수 있습니다"
              >
                <Repeat2 className="w-3 h-3 shrink-0" />
                <span>{isApprovedPhase ? "승인 완료" : `R${Math.max(1, currentRound)} 반복`}</span>
              </span>
            </div>

            {/* New unrequested commit reminder */}
            {hasUnrequestedNewCommit && (
              <div
                className="px-3 py-2 rounded-xl flex items-center gap-2 text-[11.5px] font-semibold"
                style={{
                  background: "var(--ready-soft)",
                  border: "1px solid var(--ready-border)",
                  color: "var(--ready-fg)",
                }}
              >
                <GitCommitHorizontal className="w-3.5 h-3.5 shrink-0" />
                <span>수정 커밋이 푸시되었습니다 · ③ 재리뷰 요청을 보내 다음 라운드를 진행하세요.</span>
              </div>
            )}

            {/* Main Iterative Action Card (Reviewer Assignment / Active Fix Skill / AI Fix / Re-req) */}
            <FlowPrReviewPanel
              flow={flow}
              worktreePath={worktreePath}
              projectId={projectId}
              branch={branch}
              busy={actionsDisabled}
              loopPhase={loopInfo.phase}
              awaitingPushAfterFix={loopInfo.awaitingPushAfterFix}
              onDispatchCodeReviewFix={onDispatchCodeReviewFix}
              onOpenPipelineConfig={onOpenPipelineConfig}
              onRegisterPrimaryTrigger={registerPanelPrimaryTrigger}
            />

            {/* Unified Compact Collapsible Round Summary & History Bar */}
            <div
              className="rounded-xl px-3.5 py-2.5 flex flex-col gap-2"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--divider)",
              }}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setHistoryExpanded((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-[11px] font-semibold cursor-pointer hover:opacity-85 min-w-0"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span className="font-mono-code text-[10.5px] font-bold" style={{ color: "var(--text-primary)" }}>
                    R{currentRound}
                  </span>
                  <span style={{ color: "var(--text-muted)" }}>
                    · 요청 {tracker?.request_count ?? 0} · 피드백 {tracker?.feedback_count ?? 0} · 수정 {tracker?.fix_count ?? 0}
                  </span>
                  {eventsDesc.length > 0 && (
                    <span
                      className="inline-flex items-center gap-0.5 text-[10.5px] font-semibold"
                      style={{ color: "var(--accent)" }}
                    >
                      {historyExpanded ? (
                        <>
                          <ChevronUp className="w-3 h-3" />
                          <span>이력 접기</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3 h-3" />
                          <span>이력 ({eventsDesc.length})</span>
                        </>
                      )}
                    </span>
                  )}
                </button>

                {hasPrLogDoc && (
                  <button
                    type="button"
                    onClick={onOpenPrLog}
                    className="inline-flex items-center gap-1 text-[10.5px] font-semibold cursor-pointer hover:underline shrink-0"
                    style={{ color: "var(--accent)" }}
                  >
                    <FileText className="w-3 h-3" />
                    <span>04-pr-log.md</span>
                  </button>
                )}
              </div>

              {historyExpanded && eventsDesc.length > 0 && (
                <div
                  className="pt-2 flex flex-col gap-1.5"
                  style={{ borderTop: "1px solid var(--divider)" }}
                >
                  {eventsDesc.map((ev) => {
                    const meta = EVENT_TONE[ev.kind] ?? {
                      fg: "var(--text-muted)",
                      label: ev.kind,
                    };
                    const elapsed = formatElapsed(Math.max(0, nowMs - ev.ts_ms));
                    return (
                      <div
                        key={ev.id}
                        className="flex items-center justify-between gap-2 text-[11px] min-w-0"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="w-1.5 h-1.5 rounded-full shrink-0"
                            style={{ background: meta.fg }}
                          />
                          <span
                            className="font-mono-code text-[10px] font-bold shrink-0"
                            style={{ color: meta.fg }}
                          >
                            R{ev.round}
                          </span>
                          <span
                            className="truncate"
                            style={{ color: "var(--text-primary)" }}
                            title={ev.summary}
                          >
                            {ev.summary || meta.label}
                          </span>
                        </div>
                        <span
                          className="font-mono-code text-[10px] tabular-nums shrink-0"
                          style={{ color: "var(--text-faint)" }}
                        >
                          {elapsed} 전
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Stage Exit CTA: Primary ONLY when approved; quiet secondary footer while review rounds are active */}
            {!isViewingCurrentStage ? (
              <button
                type="button"
                onClick={onReturnToCurrentStage}
                className="jjdr-primary-btn w-full px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer"
              >
                <span className="text-[13px] font-extrabold">
                  현재 단계({getFlowStageDescriptor(flow.current_stage, flow).label})로 돌아가기
                </span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </button>
            ) : isApprovedPhase ? (
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={onAdvanceToCleanup}
                className="jjdr-primary-btn w-full px-4 py-3.5 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer disabled:opacity-40"
              >
                <div className="flex flex-col gap-0.5 min-w-0">
                  <span className="text-[13.5px] font-extrabold inline-flex items-center gap-1.5">
                    <Check className="w-4 h-4 shrink-0" />
                    <span>{busy ? "이동 중…" : primaryAdvanceLabel || "정리 단계로 이동"}</span>
                  </span>
                  <span className="text-[11px] opacity-80">
                    리뷰 승인이 완료되었습니다. 지금 정리 단계로 이동해 마무리하세요.
                  </span>
                </div>
                <div className="inline-flex items-center gap-1.5 shrink-0">
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-mono-code font-semibold bg-black/20">
                    Ctrl+Enter
                  </span>
                  <ArrowRight className="w-4 h-4 opacity-90 shrink-0" />
                </div>
              </button>
            ) : (
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={onAdvanceToCleanup}
                className="w-full px-3.5 py-2 rounded-xl flex items-center justify-between gap-2 text-left text-[11.5px] font-semibold cursor-pointer hover:opacity-90 disabled:opacity-40 transition-colors"
                style={{
                  background: "var(--input-bg)",
                  border: "1px solid var(--divider)",
                  color: "var(--text-muted)",
                }}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {busy ? "이동 중…" : "리뷰 마무리 · 정리 단계로 이동"}
                  </span>
                </span>
                <ArrowRight className="w-3.5 h-3.5 shrink-0 opacity-60" />
              </button>
            )}

            {/* Quiet Footer: Previous Stage Docs */}
            {completedDocStages.length > 0 && (
              <div
                className="pt-3 flex items-center gap-2.5 flex-wrap"
                style={{ borderTop: "1px solid var(--divider)" }}
              >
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
            )}
          </div>
        </div>
      </div>
    );
  }
);
