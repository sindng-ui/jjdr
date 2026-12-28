import React, { useEffect, useState } from "react";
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
  onDispatchPrFixPrompt: (prompt: string, label: string) => Promise<void>;
  onOpenPrLog: () => void;
  onSelectStage: (stage: FlowStageId) => void;
  onReturnToCurrentStage: () => void;
}

const EVENT_TONE: Record<FlowReviewEventKind, { fg: string; label: string }> = {
  requested: { fg: "var(--run-fg)", label: "요청" },
  feedback_received: { fg: "var(--action-fg)", label: "피드백" },
  fix_dispatched: { fg: "var(--accent)", label: "반영" },
  approved: { fg: "var(--ready-fg)", label: "승인" },
  merged: { fg: "var(--ready-fg)", label: "머지" },
};

function resolveReviewHeroCopy(
  prNumber: number | null | undefined,
  state: FlowPrReviewState
): {
  tone: "ready" | "action" | "accent";
  badge: string;
  headline: string;
  subtitle: string;
} {
  const numTag = prNumber != null ? `PR #${prNumber}` : "PR";
  switch (state) {
    case "feedback":
      return {
        tone: "action",
        badge: `${numTag} · FEEDBACK`,
        headline: `${numTag} 리뷰 피드백이 도착했습니다`,
        subtitle:
          "코멘트를 AI로 반영하고 푸시한 뒤 재리뷰를 요청하세요. 라운드별 이력이 자동 누적됩니다.",
      };
    case "waiting":
      return {
        tone: "accent",
        badge: `${numTag} · IN REVIEW`,
        headline: `${numTag} 코드 리뷰 대기 중입니다`,
        subtitle:
          "리뷰어 피드백이 도착하면 여기서 바로 AI 수정 및 재요청을 이어갈 수 있습니다.",
      };
    case "approved":
      return {
        tone: "ready",
        badge: `${numTag} · APPROVED`,
        headline: `${numTag} 리뷰 승인이 완료되었습니다`,
        subtitle:
          "GitHub에서 PR을 머지하면 자동으로 정리 단계로 이동하며, 지금 바로 넘어갈 수도 있습니다.",
      };
    default:
      return {
        tone: "ready",
        badge: `${numTag} · CODE REVIEW`,
        headline: `${numTag} 코드 리뷰를 시작하세요`,
        subtitle:
          "추천 리뷰어 1클릭 요청 또는 리뷰어 지정으로 리뷰를 시작하고, 반복 라운드를 한눈에 추적합니다.",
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
 * Dedicated Stage 5 (`code_review`) long-running iterative code review workspace.
 * Surfaces concise round counters, 1-click reviewer assignment/suggestion, new-commit re-request
 * hints, and a compact expandable timeline without clutter.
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
    onDispatchPrFixPrompt,
    onOpenPrLog,
    onSelectStage,
    onReturnToCurrentStage,
  }: FlowCodeReviewWorkspaceProps) {
    const project = useAppStore((s) => s.projects.find((p) => p.id === projectId));
    const hasUnrequestedNewCommit = useAppStore((s) => {
      if (flow.pr_number == null) return false;
      const rev = selectWorktreeAuthoredReview(s, {
        isMain: false,
        isAutoReview: false,
        project,
        branch,
        prNumber: flow.pr_number,
        prUrl: flow.pr_url,
      });
      return Boolean(rev?.request.has_unrequested_new_commit);
    });
    const teamEnabled = useAppStore((s) => s.settings.team?.enabled ?? false);
    const showToast = useUiStore((s) => s.showToast);

    const [syncing, setSyncing] = useState(false);
    const [showAllTimeline, setShowAllTimeline] = useState(false);

    const nowTick = useRelativeTimeTick(true, 60_000);
    const nowMs = nowTick > 0 ? nowTick : Date.now();

    useEffect(() => {
      setShowAllTimeline(false);
    }, [worktreePath, flow.id]);

    const actionsDisabled = busy || isAiRunning;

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
        if (!actionsDisabled) onAdvanceToCleanup();
      };
      window.addEventListener("keydown", onKeyDown);
      return () => window.removeEventListener("keydown", onKeyDown);
    }, [isViewingCurrentStage, isAiRunning, actionsDisabled, onAdvanceToCleanup]);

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
    const tracker = flow.review_tracker;
    const eventsDesc = [...(tracker?.events ?? [])].reverse();
    const visibleEvents = showAllTimeline ? eventsDesc : eventsDesc.slice(0, 3);
    const hasPrLogDoc = Boolean(stageRec.doc_updated_ms);

    const copy = resolveReviewHeroCopy(flow.pr_number, prReviewState);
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

            {/* New unrequested commit reminder */}
            {hasUnrequestedNewCommit && (
              <div
                className="px-3 py-2 rounded-xl flex items-center gap-2 text-[11.5px] font-semibold"
                style={{
                  background: "var(--warn-soft)",
                  border: "1px solid var(--warn-border)",
                  color: "var(--warn-fg)",
                }}
              >
                <GitCommitHorizontal className="w-3.5 h-3.5 shrink-0" />
                <span>새 커밋이 푸시되었습니다 · 재리뷰 요청(Re-req)을 보내주세요.</span>
              </div>
            )}

            {/* Compact 1-Line Round Metrics Strip */}
            <div
              className="grid grid-cols-4 divide-x rounded-xl py-2 px-1 text-center"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--divider)",
                borderColor: "var(--divider)",
              }}
            >
              {[
                { label: "라운드", value: `R${tracker?.current_round ?? 0}` },
                { label: "요청", value: `${tracker?.request_count ?? 0}회` },
                { label: "피드백", value: `${tracker?.feedback_count ?? 0}건` },
                { label: "반영", value: `${tracker?.fix_count ?? 0}회` },
              ].map((m) => (
                <div key={m.label} className="flex flex-col items-center gap-0.5 px-1">
                  <span
                    className="text-[10px] font-medium"
                    style={{ color: "var(--text-faint)" }}
                  >
                    {m.label}
                  </span>
                  <span
                    className="font-mono-code text-xs font-extrabold tabular-nums"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {m.value}
                  </span>
                </div>
              ))}
            </div>

            {/* Reviewer Suggestion / Assignment / Comment Fix / Re-req Panel */}
            <FlowPrReviewPanel
              flow={flow}
              worktreePath={worktreePath}
              projectId={projectId}
              branch={branch}
              busy={actionsDisabled}
              onDispatchPrompt={onDispatchPrFixPrompt}
            />

            {/* Compact Expandable Round Timeline */}
            <div
              className="rounded-2xl px-3.5 py-3 flex flex-col gap-2"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--divider)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className="font-mono-code text-[10px] font-bold tracking-[0.14em] uppercase"
                  style={{ color: "var(--text-muted)" }}
                >
                  REVIEW TIMELINE {eventsDesc.length > 0 ? `(${eventsDesc.length})` : ""}
                </span>
                {hasPrLogDoc && (
                  <button
                    type="button"
                    onClick={onOpenPrLog}
                    className="inline-flex items-center gap-1 text-[10.5px] font-semibold cursor-pointer hover:underline"
                    style={{ color: "var(--accent)" }}
                  >
                    <FileText className="w-3 h-3" />
                    <span>상세 로그 (04-pr-log.md)</span>
                  </button>
                )}
              </div>

              {visibleEvents.length === 0 ? (
                <p
                  className="text-[11px] leading-relaxed"
                  style={{ color: "var(--text-faint)" }}
                >
                  리뷰어를 지정하면 요청·피드백·수정 이력이 라운드별로 자동 기록됩니다.
                </p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {visibleEvents.map((ev) => {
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

                  {eventsDesc.length > 3 && (
                    <button
                      type="button"
                      onClick={() => setShowAllTimeline((v) => !v)}
                      className="mt-0.5 inline-flex items-center gap-1 text-[10.5px] font-semibold cursor-pointer hover:underline self-start"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {showAllTimeline ? (
                        <>
                          <ChevronUp className="w-3 h-3" />
                          <span>접기</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3 h-3" />
                          <span>전체 이력 보기 ({eventsDesc.length}건)</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Primary CTA */}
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
            ) : (
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={onAdvanceToCleanup}
                className="jjdr-primary-btn w-full px-4 py-3.5 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer disabled:opacity-40"
              >
                <div className="flex flex-col gap-0.5 min-w-0">
                  <span className="text-[13.5px] font-extrabold inline-flex items-center gap-1.5">
                    <Check className="w-4 h-4 shrink-0" />
                    <span>
                      {busy
                        ? "이동 중…"
                        : primaryAdvanceLabel ||
                          (prReviewState === "feedback"
                            ? "리뷰 반영 완료 → 정리 단계로"
                            : "정리 단계로 이동")}
                    </span>
                  </span>
                  <span className="text-[11px] opacity-80">
                    GitHub에서 머지되면 자동 이동하며, 지금 바로 마무리 단계로 갈 수 있습니다.
                  </span>
                </div>
                <div className="inline-flex items-center gap-1.5 shrink-0">
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-mono-code font-semibold bg-black/20">
                    Ctrl+Enter
                  </span>
                  <ArrowRight className="w-4 h-4 opacity-90 shrink-0" />
                </div>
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
