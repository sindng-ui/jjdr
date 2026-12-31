import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  MessageSquareCode,
  Plus,
  RefreshCw,
  Users,
  Zap,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import { flowAppendPrLog, flowRecordReviewEvent } from "../../services/tauriFlowBridge";
import { inspectPrForReviewRequest, listAuthoredTeamReviews, rerequestAuthoredTeamReviews } from "../../services/tauriTeamBridge";
import type { ReviewAssignmentStatus, ReviewAssignmentView, ReviewModelTier } from "../../types/domain";
import type { FlowReviewEvent, FlowReviewEventKind, FlowState } from "../../types/flow";
import { acknowledgeWorktreeFlowSessions } from "../../utils/zenFlowRouting";
import { formatElapsed } from "../../utils/format";
import { findActionableCommentReviewers } from "../../utils/prWorktreeActions";
import type { CodeReviewLoopPhase } from "../../utils/flowCodeReviewLoop";
import { formatRerequestTargetsWithTiers } from "../../utils/flowQuickReviewers";
import { getFlowStageDescriptor } from "../../utils/flowRegistry";
import {
  formatReviewRequestOutcomeToast,
  recordRecentReviewers,
  resolveReviewerTiersPayload,
  REVIEW_MODEL_TIER_META,
} from "../../utils/teamReviews";
import {
  getWorktreeReviewTonePalette,
  selectWorktreeAuthoredReview,
  type WorktreeReviewTone,
} from "../../utils/worktreeReviewStatus";
import { FlowRerequestPanel } from "./FlowRerequestPanel";

const EMPTY_ASSIGNMENTS: ReviewAssignmentView[] = [];

interface FlowPrReviewPanelProps {
  flow: FlowState;
  worktreePath: string;
  projectId: string;
  branch: string;
  busy: boolean;
  loopPhase: CodeReviewLoopPhase;
  awaitingPushAfterFix: boolean;
  isViewingCurrentStage: boolean;
  isApprovedPhase: boolean;
  primaryAdvanceLabel?: string;
  eventsDesc: readonly FlowReviewEvent[];
  hasPrLogDoc: boolean;
  nowMs: number;
  onAdvanceToCleanup: () => void;
  onReturnToCurrentStage: () => void;
  onOpenPrLog: () => void;
  onDispatchCodeReviewFix: (opts: {
    reviewers: string[];
    feedback?: string;
    prNumber?: number | null;
  }) => Promise<boolean>;
  onOpenPipelineConfig: () => void;
  onRegisterPrimaryTrigger?: (fn: (() => void) | null) => void;
}

const STATUS_BADGE_META: Record<
  ReviewAssignmentStatus,
  { label: string; tone: WorktreeReviewTone }
> = {
  changes_requested: { label: "수정 요청", tone: "action" },
  commented: { label: "코멘트", tone: "ready" },
  requested: { label: "대기", tone: "run" },
  approved: { label: "승인", tone: "ready" },
  dismissed: { label: "취소", tone: "warn" },
};

const EVENT_TONE: Record<FlowReviewEventKind, { fg: string; label: string }> = {
  requested: { fg: "var(--run-fg)", label: "요청" },
  feedback_received: { fg: "var(--action-fg)", label: "피드백" },
  fix_dispatched: { fg: "var(--accent)", label: "수정" },
  approved: { fg: "var(--ready-fg)", label: "승인" },
  merged: { fg: "var(--ready-fg)", label: "머지" },
};

/**
 * Unboxed Quiet-Luxury PR Review control layer rendered inside `FlowCodeReviewWorkspace`.
 * - Uses verified `ReviewerPickerModal` as the single reviewer-assignment path (per-reviewer tiers + ★ favorites).
 * - Surfaces at most ONE primary CTA when user action is needed, and ZERO loud buttons during `waiting_review`.
 * - Keeps all secondary actions (`AI 수정`, `재리뷰`, collapsible `이력`, `정리 단계로 →`) on one quiet hairline row.
 * Zero-Blur, O(1) `selectWorktreeAuthoredReview`, `React.memo`.
 */
export const FlowPrReviewPanel = React.memo(function FlowPrReviewPanel({
  flow,
  worktreePath,
  projectId,
  branch,
  busy,
  loopPhase,
  awaitingPushAfterFix,
  isViewingCurrentStage,
  isApprovedPhase,
  primaryAdvanceLabel,
  eventsDesc,
  hasPrLogDoc,
  nowMs,
  onAdvanceToCleanup,
  onReturnToCurrentStage,
  onOpenPrLog,
  onDispatchCodeReviewFix,
  onOpenPipelineConfig,
  onRegisterPrimaryTrigger,
}: FlowPrReviewPanelProps) {
  const project = useAppStore((s) => s.projects.find((p) => p.id === projectId));
  const teamEnabled = useAppStore((s) => s.settings.team?.enabled ?? false);
  const trackOutgoing = useAppStore(
    (s) => s.settings.team?.track_outgoing_prs !== false
  );
  const authoredReview = useAppStore((s) =>
    selectWorktreeAuthoredReview(s, {
      isMain: false,
      isAutoReview: false,
      project,
      branch,
      prNumber: flow.pr_number,
      prUrl: flow.pr_url,
    })
  );
  const showToast = useUiStore((s) => s.showToast);

  const [applyBusy, setApplyBusy] = useState(false);
  const [rereqBusy, setRereqBusy] = useState(false);
  const [rereqOpen, setRereqOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [extraNote, setExtraNote] = useState("");
  const extraNoteRef = useRef("");
  extraNoteRef.current = extraNote;
  const [pickerBusy, setPickerBusy] = useState(false);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [forceOffer, setForceOffer] = useState<{
    ids: string[];
    tierByReviewer: Record<string, ReviewModelTier>;
    fallbackTier: ReviewModelTier;
  } | null>(null);
  const forceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const applyBusyRef = useRef(false);
  const rereqBusyRef = useRef(false);
  const pickerBusyRef = useRef(false);
  const contextKeyRef = useRef("");

  const assignments = authoredReview?.assignments ?? EMPTY_ASSIGNMENTS;
  const actionable = useMemo(
    () => findActionableCommentReviewers(assignments),
    [assignments]
  );
  const actionableIds = useMemo(
    () => actionable.map((a) => a.reviewer_id),
    [actionable]
  );
  const prNumber = authoredReview?.request.pr_number ?? flow.pr_number ?? null;
  const prUrl = authoredReview?.request.pr_url ?? flow.pr_url ?? null;
  const fixSkill = project?.flow_stage_skills?.code_review?.trim() ?? "";
  const currentContextKey = `${worktreePath}::${prNumber ?? ""}`;
  contextKeyRef.current = currentContextKey;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (forceTimerRef.current !== null) {
        clearTimeout(forceTimerRef.current);
        forceTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (forceTimerRef.current !== null) {
      clearTimeout(forceTimerRef.current);
      forceTimerRef.current = null;
    }
    setForceOffer(null);
    setRereqOpen(false);
    setNoteOpen(false);
    setExtraNote("");
    setHistoryExpanded(false);
  }, [worktreePath, prNumber]);

  useEffect(() => {
    if (assignments.length === 0) {
      setRereqOpen(false);
      setForceOffer(null);
    }
  }, [assignments.length]);

  const handleCloseRereq = useCallback(() => {
    setRereqOpen(false);
  }, []);

  const handleOpenReviewerPicker = useCallback(async () => {
    if (!prNumber || !prUrl || busy || pickerBusyRef.current) return;
    pickerBusyRef.current = true;
    if (mountedRef.current) setPickerBusy(true);
    try {
      const candidate = await inspectPrForReviewRequest({
        projectId,
        worktreePath,
        prNumber,
        prUrlHint: prUrl,
        manual: true,
      });
      if (!mountedRef.current) return;
      if (!candidate.eligible_for_auto_prompt) {
        showToast(
          `PR #${prNumber} 리뷰 요청 불가 (${candidate.skip_reason ?? "열린 PR 아님"})`,
          "info",
          3600
        );
        return;
      }
      useUiStore.getState().setReviewPickerTarget({ candidate, maxReviewers: 4 });
    } catch (err) {
      showToast(`PR #${prNumber} 리뷰어 조회 실패: ${String(err)}`, "error", 4200);
    } finally {
      pickerBusyRef.current = false;
      if (mountedRef.current) setPickerBusy(false);
    }
  }, [prNumber, prUrl, busy, projectId, worktreePath, showToast]);

  const handleApplyComments = useCallback(async () => {
    if (busy || applyBusyRef.current || !prNumber || !prUrl) return;
    applyBusyRef.current = true;
    if (mountedRef.current) setApplyBusy(true);
    const noteToSend = extraNoteRef.current.trim();
    try {
      const reviewerIds =
        actionable.length > 0
          ? actionable.map((a) => a.reviewer_id)
          : assignments.map((a) => a.reviewer_id);
      const dispatched = await onDispatchCodeReviewFix({
        reviewers: reviewerIds,
        feedback: noteToSend || undefined,
        prNumber,
      });
      if (!dispatched) return;
      if (mountedRef.current && noteToSend) {
        setExtraNote("");
        setNoteOpen(false);
      }
      const reviewerSummary =
        reviewerIds.length > 0
          ? reviewerIds.map((r) => `@${r}`).join(", ")
          : "PR 코멘트";
      const curRound = Math.max(1, flow.review_tracker?.current_round ?? 1);
      const skillTag = fixSkill ? ` · 스킬 ${fixSkill}` : "";
      try {
        const updated = await flowAppendPrLog(
          worktreePath,
          `[Round ${curRound}] PR #${prNumber} 지적사항 AI 수정 시작 (${reviewerSummary}${skillTag})`
        );
        if (updated) {
          useFlowStore.getState().upsertFlow(worktreePath, updated);
          useFlowStore.getState().bumpFlowDocVersion(worktreePath);
        }
        const tracked = await flowRecordReviewEvent({
          worktreePath,
          kind: "fix_dispatched",
          reviewers: reviewerIds,
          summary: `지적사항 AI 수정 (${reviewerSummary}${skillTag})`,
          dedupeKey: `fix:${prNumber}:${Date.now()}`,
        }).catch(() => null);
        if (tracked) {
          useFlowStore.getState().upsertFlow(worktreePath, tracked);
        }
      } catch {
        // Non-fatal: prompt was already dispatched cleanly
      }
    } finally {
      applyBusyRef.current = false;
      if (mountedRef.current) setApplyBusy(false);
    }
  }, [
    busy,
    prNumber,
    prUrl,
    actionable,
    assignments,
    flow.review_tracker?.current_round,
    fixSkill,
    worktreePath,
    onDispatchCodeReviewFix,
  ]);

  const currentRound = flow.review_tracker?.current_round ?? 0;

  const handleRerequest = useCallback(
    async (
      force: boolean,
      explicitIds: string[],
      tierByReviewer: Record<string, ReviewModelTier>,
      fallbackTier: ReviewModelTier
    ) => {
      if (
        !authoredReview ||
        rereqBusyRef.current ||
        busy ||
        applyBusyRef.current
      ) {
        return;
      }
      if (explicitIds.length === 0) return;

      const reqContextKey = `${worktreePath}::${authoredReview.request.pr_number}`;
      const tierMap = resolveReviewerTiersPayload(
        explicitIds,
        tierByReviewer,
        fallbackTier
      );

      rereqBusyRef.current = true;
      if (mountedRef.current) setRereqBusy(true);
      try {
        const res = await rerequestAuthoredTeamReviews(
          authoredReview.request.repo_url,
          authoredReview.request.pr_number,
          explicitIds,
          tierMap,
          force
        );
        const canForceHint =
          !force &&
          res.reviewers_sent.length === 0 &&
          res.skipped_reviewers.length > 0;
        const toast = formatReviewRequestOutcomeToast(
          authoredReview.request.pr_number,
          res.reviewers_sent,
          res.skipped_reviewers,
          {
            headShaShort: res.head_sha_short,
            isRerequest: true,
            tierByReviewer: tierMap,
            fallbackTier,
            failedIds: res.failed_reviewers,
            warning: res.warning,
            canForceHint,
          }
        );
        showToast(toast.message, toast.tone, toast.durationMs);

        const isSameContext =
          mountedRef.current && contextKeyRef.current === reqContextKey;
        if (res.reviewers_sent.length > 0) {
          acknowledgeWorktreeFlowSessions(worktreePath, { includeNonPermNeedsYou: true });
          recordRecentReviewers(
            authoredReview.request.repo_url,
            res.reviewers_sent
          );
          if (isSameContext) {
            setForceOffer(null);
            setRereqOpen(false);
          }
          const formatted = formatRerequestTargetsWithTiers(
            res.reviewers_sent,
            tierMap,
            fallbackTier
          );
          const nextRound = currentRound + 1;
          const tracked = await flowRecordReviewEvent({
            worktreePath,
            kind: "requested",
            reviewers: res.reviewers_sent,
            summary: `${formatted.targets} 재리뷰 요청${formatted.tierSuffix}${
              force ? " (강제)" : ""
            }`,
            dedupeKey: `rereq:${authoredReview.request.pr_number}:${Date.now()}`,
          }).catch(() => null);
          if (tracked) {
            useFlowStore.getState().upsertFlow(worktreePath, tracked);
          }
          const updated = await flowAppendPrLog(
            worktreePath,
            `[Round ${nextRound}] PR #${authoredReview.request.pr_number} 재리뷰 요청${formatted.tierSuffix}${
              force ? " (강제)" : ""
            }: ${formatted.targets}`
          ).catch(() => null);
          if (updated) {
            useFlowStore.getState().upsertFlow(worktreePath, updated);
            useFlowStore.getState().bumpFlowDocVersion(worktreePath);
          }
          void listAuthoredTeamReviews()
            .then((rows) => useAppStore.getState().setAuthoredReviews(rows))
            .catch(() => {});
        } else if (canForceHint && isSameContext) {
          if (forceTimerRef.current !== null) clearTimeout(forceTimerRef.current);
          const skippedTierMap = resolveReviewerTiersPayload(
            res.skipped_reviewers,
            tierMap,
            fallbackTier
          );
          setForceOffer({
            ids: res.skipped_reviewers,
            tierByReviewer: skippedTierMap,
            fallbackTier,
          });
          forceTimerRef.current = setTimeout(() => {
            forceTimerRef.current = null;
            if (mountedRef.current && contextKeyRef.current === reqContextKey) {
              setForceOffer(null);
            }
          }, 15_000);
        }
      } catch (err) {
        showToast(String(err), "error", 4800);
      } finally {
        rereqBusyRef.current = false;
        if (mountedRef.current) setRereqBusy(false);
      }
    },
    [authoredReview, busy, currentRound, showToast, worktreePath]
  );

  const handleRerequestSubmit = useCallback(
    async (
      reviewerIds: string[],
      tierByReviewer: Record<string, ReviewModelTier>,
      fallbackTier: ReviewModelTier
    ) => {
      await handleRerequest(false, reviewerIds, tierByReviewer, fallbackTier);
    },
    [handleRerequest]
  );

  // Register Ctrl+Enter primary action handler with parent workspace
  useEffect(() => {
    if (!onRegisterPrimaryTrigger) return;
    if (loopPhase === "needs_fix" && prNumber && prUrl) {
      onRegisterPrimaryTrigger(() => void handleApplyComments());
    } else if (
      loopPhase === "ready_rerequest" &&
      authoredReview &&
      assignments.length > 0 &&
      !rereqOpen
    ) {
      onRegisterPrimaryTrigger(() => setRereqOpen(true));
    } else if (
      loopPhase === "request_review" &&
      prNumber &&
      prUrl &&
      teamEnabled &&
      trackOutgoing
    ) {
      onRegisterPrimaryTrigger(() => void handleOpenReviewerPicker());
    } else {
      onRegisterPrimaryTrigger(null);
    }
    return () => onRegisterPrimaryTrigger(null);
  }, [
    onRegisterPrimaryTrigger,
    loopPhase,
    prNumber,
    prUrl,
    authoredReview,
    assignments.length,
    rereqOpen,
    teamEnabled,
    trackOutgoing,
    handleApplyComments,
    handleOpenReviewerPicker,
  ]);

  const canPickReviewers = Boolean(
    prNumber && prUrl && teamEnabled && trackOutgoing
  );
  const isFixPrimary = isViewingCurrentStage && loopPhase === "needs_fix";
  const isRereqPrimary =
    isViewingCurrentStage && loopPhase === "ready_rerequest";
  const isPickPrimary =
    isViewingCurrentStage &&
    loopPhase === "request_review" &&
    canPickReviewers &&
    assignments.length === 0;
  const anyBusy = busy || applyBusy || rereqBusy || pickerBusy;

  return (
    <div className="flex flex-col gap-4">
      {/* Clean Single-Line Reviewer Chips + Compact Add Button */}
      {assignments.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {assignments.map((a) => {
            const meta = STATUS_BADGE_META[a.status] ?? {
              label: a.status,
              tone: "warn" as WorktreeReviewTone,
            };
            const palette = getWorktreeReviewTonePalette(meta.tone);
            const tierLabel = a.requested_tier
              ? REVIEW_MODEL_TIER_META[a.requested_tier]?.label
              : null;
            return (
              <span
                key={a.reviewer_id}
                title={
                  tierLabel
                    ? `@${a.reviewer_id} · ${meta.label} (${tierLabel})`
                    : `@${a.reviewer_id} · ${meta.label}`
                }
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold"
                style={{
                  background: palette.bg,
                  border: `1px solid ${palette.border}`,
                  color: palette.fg,
                }}
              >
                <span>@{a.reviewer_id}</span>
                <span className="opacity-75">
                  · {meta.label}
                  {tierLabel ? ` · ${tierLabel}` : ""}
                </span>
              </span>
            );
          })}
          {canPickReviewers && (
            <button
              type="button"
              disabled={anyBusy}
              onClick={() => void handleOpenReviewerPicker()}
              title="리뷰어 추가 지정"
              aria-label="리뷰어 추가 지정"
              className="inline-flex items-center justify-center w-6 h-6 rounded-full cursor-pointer transition-opacity hover:opacity-85 disabled:opacity-40"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--divider)",
                color: "var(--text-muted)",
              }}
            >
              <Plus className="w-3 h-3" />
            </button>
          )}
        </div>
      )}

      {/* Single Focus Primary CTA (0 loud buttons while waiting for reviews!) */}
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
      ) : isPickPrimary ? (
        <button
          type="button"
          disabled={anyBusy}
          onClick={() => void handleOpenReviewerPicker()}
          className="jjdr-primary-btn w-full px-4 py-3.5 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer disabled:opacity-40"
        >
          <span className="text-[13.5px] font-extrabold inline-flex items-center gap-2 min-w-0">
            <Users className="w-4 h-4 shrink-0" />
            <span className="truncate">
              {pickerBusy ? "리뷰어 조회 중…" : "리뷰어 지정하기"}
            </span>
          </span>
          <div className="inline-flex items-center gap-1.5 shrink-0">
            <span className="px-2 py-0.5 rounded-md text-[10px] font-mono-code font-semibold bg-black/20">
              Ctrl+Enter
            </span>
            <ArrowRight className="w-4 h-4 shrink-0" />
          </div>
        </button>
      ) : isFixPrimary && prNumber && prUrl ? (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            disabled={anyBusy}
            onClick={() => void handleApplyComments()}
            className="jjdr-primary-btn w-full px-4 py-3.5 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer disabled:opacity-40"
          >
            <span className="text-[13.5px] font-extrabold inline-flex items-center gap-2 min-w-0">
              <MessageSquareCode className="w-4 h-4 shrink-0" />
              <span className="truncate">
                {applyBusy
                  ? "수정 지시 전달 중…"
                  : fixSkill
                  ? `지적사항 AI 수정 시작 (${fixSkill})`
                  : "지적사항 AI 수정 시작"}
              </span>
            </span>
            <div className="inline-flex items-center gap-1.5 shrink-0">
              <span className="px-2 py-0.5 rounded-md text-[10px] font-mono-code font-semibold bg-black/20">
                Ctrl+Enter
              </span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </div>
          </button>

          {awaitingPushAfterFix && (
            <p className="text-[11px] font-medium" style={{ color: "var(--accent)" }}>
              수정 지시를 전달했습니다 · 푸시 후 재리뷰를 요청하세요.
            </p>
          )}

          {/* Quiet 1-line Fix Skill + Optional Note Meta (only shown during needs_fix) */}
          <div
            className="flex items-center gap-2 flex-wrap text-[11px]"
            style={{ color: "var(--text-muted)" }}
          >
            <span>
              스킬:{" "}
              <strong style={{ color: "var(--text-secondary)" }}>
                {fixSkill || "기본"}
              </strong>
            </span>
            <button
              type="button"
              onClick={onOpenPipelineConfig}
              className="cursor-pointer hover:underline font-medium"
              style={{ color: "var(--accent)" }}
            >
              변경
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              disabled={anyBusy}
              onClick={() => setNoteOpen((v) => !v)}
              className="cursor-pointer hover:underline font-medium disabled:opacity-40"
              style={{ color: "var(--text-secondary)" }}
            >
              {noteOpen ? "메모 닫기" : "+ 메모"}
            </button>
          </div>

          {noteOpen && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleApplyComments();
              }}
              className="flex items-center gap-1.5"
            >
              <input
                type="text"
                autoFocus
                value={extraNote}
                onChange={(e) => setExtraNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) {
                    if (e.key === "Enter") e.preventDefault();
                    return;
                  }
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    void handleApplyComments();
                    return;
                  }
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setNoteOpen(false);
                  }
                }}
                placeholder="추가 지시 메모 (예: 2번 코멘트는 유지)…"
                className="jjdr-input flex-1 min-w-0 px-3 py-1.5 rounded-full text-[11px]"
              />
            </form>
          )}
        </div>
      ) : isRereqPrimary && authoredReview && assignments.length > 0 && !rereqOpen ? (
        <button
          type="button"
          disabled={anyBusy}
          onClick={() => setRereqOpen(true)}
          className="jjdr-primary-btn w-full px-4 py-3.5 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer disabled:opacity-40"
        >
          <span className="text-[13.5px] font-extrabold inline-flex items-center gap-2">
            <RefreshCw className="w-4 h-4 shrink-0" />
            <span>{rereqBusy ? "재리뷰 요청 중…" : "재리뷰 요청하기"}</span>
          </span>
          <div className="inline-flex items-center gap-1.5 shrink-0">
            <span className="px-2 py-0.5 rounded-md text-[10px] font-mono-code font-semibold bg-black/20">
              Ctrl+Enter
            </span>
            <ArrowRight className="w-4 h-4 shrink-0" />
          </div>
        </button>
      ) : isApprovedPhase ? (
        <button
          type="button"
          disabled={anyBusy}
          onClick={onAdvanceToCleanup}
          className="jjdr-primary-btn w-full px-4 py-3.5 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer disabled:opacity-40"
        >
          <span className="text-[13.5px] font-extrabold inline-flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            <span>{busy ? "이동 중…" : primaryAdvanceLabel || "정리 단계로 이동"}</span>
          </span>
          <div className="inline-flex items-center gap-1.5 shrink-0">
            <span className="px-2 py-0.5 rounded-md text-[10px] font-mono-code font-semibold bg-black/20">
              Ctrl+Enter
            </span>
            <ArrowRight className="w-4 h-4 shrink-0" />
          </div>
        </button>
      ) : null}

      {/* Inline Re-request Selector (0-DOM until clicked) */}
      {authoredReview && assignments.length > 0 && rereqOpen && (
        <FlowRerequestPanel
          repoUrl={authoredReview.request.repo_url}
          prNumber={authoredReview.request.pr_number}
          assignments={assignments}
          actionableIds={actionableIds}
          busy={busy || pickerBusy || applyBusy}
          submitting={rereqBusy}
          onSubmit={handleRerequestSubmit}
          onCancel={handleCloseRereq}
        />
      )}

      {forceOffer && forceOffer.ids.length > 0 && (
        <button
          type="button"
          disabled={busy || applyBusy || rereqBusy}
          onClick={() =>
            void handleRerequest(
              true,
              forceOffer.ids,
              forceOffer.tierByReviewer,
              forceOffer.fallbackTier
            )
          }
          className="w-full px-3 py-1.5 rounded-xl inline-flex items-center justify-center gap-1.5 text-[11px] font-bold cursor-pointer disabled:opacity-40"
          style={{
            background: "var(--action-soft)",
            border: "1px solid var(--action-border)",
            color: "var(--action-fg)",
          }}
        >
          <Zap className="w-3 h-3 shrink-0" />
          <span className="truncate">
            동일 커밋 강제 재요청 (
            {
              formatRerequestTargetsWithTiers(
                forceOffer.ids,
                forceOffer.tierByReviewer,
                forceOffer.fallbackTier
              ).compactLabel
            }
            )
          </span>
        </button>
      )}

      {/* Single Quiet Hairline Utility Row */}
      <div
        className="pt-3.5 flex items-center justify-between gap-2 flex-wrap text-[11.5px]"
        style={{ borderTop: "1px solid var(--divider)" }}
      >
        <div
          className="flex items-center gap-2.5 flex-wrap"
          style={{ color: "var(--text-muted)" }}
        >
          {!isFixPrimary && prNumber && prUrl && (
            <button
              type="button"
              disabled={anyBusy}
              onClick={() => void handleApplyComments()}
              title={
                fixSkill
                  ? `지적사항 AI 수정 실행 (스킬: ${fixSkill})`
                  : "PR 리뷰 코멘트를 확인하고 AI 수정 실행"
              }
              className="font-medium cursor-pointer hover:underline disabled:opacity-40"
              style={{ color: "var(--text-secondary)" }}
            >
              {applyBusy ? "전달 중…" : "AI 수정"}
            </button>
          )}
          {authoredReview &&
            assignments.length > 0 &&
            (!isRereqPrimary || rereqOpen) && (
              <button
                type="button"
                disabled={anyBusy}
                onClick={() => setRereqOpen((v) => !v)}
                aria-expanded={rereqOpen}
                className="font-medium cursor-pointer hover:underline disabled:opacity-40"
                style={{ color: rereqOpen ? "var(--accent)" : "var(--text-secondary)" }}
              >
                {rereqBusy ? "요청 중…" : rereqOpen ? "재리뷰 닫기" : "재리뷰"}
              </button>
            )}
          {eventsDesc.length > 0 && (
            <button
              type="button"
              onClick={() => setHistoryExpanded((v) => !v)}
              className="inline-flex items-center gap-0.5 font-medium cursor-pointer hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              <span>이력 {eventsDesc.length}</span>
              {historyExpanded ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </button>
          )}
          {hasPrLogDoc && (
            <button
              type="button"
              onClick={onOpenPrLog}
              className="font-mono-code text-[10.5px] cursor-pointer hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              04-pr-log.md
            </button>
          )}
        </div>

        {isViewingCurrentStage && !isApprovedPhase && (
          <button
            type="button"
            disabled={anyBusy}
            onClick={onAdvanceToCleanup}
            className="inline-flex items-center gap-1 font-medium cursor-pointer hover:underline disabled:opacity-40 shrink-0"
            style={{ color: "var(--text-muted)" }}
          >
            <span>{busy ? "이동 중…" : "정리 단계로"}</span>
            <ArrowRight className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Collapsible Compact Timeline (0-DOM by default) */}
      {historyExpanded && eventsDesc.length > 0 && (
        <div className="flex flex-col gap-1.5 pt-1">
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
                    style={{ color: "var(--text-secondary)" }}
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
  );
});
