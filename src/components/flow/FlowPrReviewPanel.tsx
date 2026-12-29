import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  MessageSquareCode,
  MessageSquarePlus,
  RefreshCw,
  Settings2,
  Sparkles,
  Users,
  Zap,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import {
  flowAppendPrLog,
  flowRecordReviewEvent,
} from "../../services/tauriFlowBridge";
import {
  inspectPrForReviewRequest,
  listAuthoredTeamReviews,
  rerequestAuthoredTeamReviews,
} from "../../services/tauriTeamBridge";
import type {
  ReviewAssignmentStatus,
  ReviewAssignmentView,
  ReviewModelTier,
} from "../../types/domain";
import type { FlowState } from "../../types/flow";
import { findActionableCommentReviewers } from "../../utils/prWorktreeActions";
import type { CodeReviewLoopPhase } from "../../utils/flowCodeReviewLoop";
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
import { FlowQuickReviewerBanner } from "./FlowQuickReviewerBanner";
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

/**
 * Iterative PR Review Loop action card inside Stage 5 (`code_review`).
 * - Always displays the configured '지적사항 수정 스킬' badge with 1-click config shortcut.
 * - Promotes the active loop step (`needs_fix` -> AI Fix, `ready_rerequest` -> Re-request) to primary CTA.
 * - Dispatches fixes via formal `FlowPromptKind::CodeReviewFix` (`.jjdr-flow/prompt-latest.md` + ASCII `#revN`).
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
  const [quickBusy, setQuickBusy] = useState(false);
  const [forceOffer, setForceOffer] = useState<{
    ids: string[];
    tier: ReviewModelTier;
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
    setQuickBusy(false);
  }, [worktreePath, prNumber]);

  useEffect(() => {
    if (assignments.length === 0) {
      setRereqOpen(false);
      setForceOffer(null);
    }
  }, [assignments.length]);

  const handleQuickBusyChange = useCallback((nextBusy: boolean) => {
    if (mountedRef.current) setQuickBusy(nextBusy);
  }, []);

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
      if (!dispatched) {
        return;
      }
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
      tierOverride: ReviewModelTier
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
      const tierMap = resolveReviewerTiersPayload(explicitIds, {}, tierOverride);
      const tierLabel = REVIEW_MODEL_TIER_META[tierOverride].label;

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
            fallbackTier: tierOverride,
            failedIds: res.failed_reviewers,
            warning: res.warning,
            canForceHint,
          }
        );
        showToast(toast.message, toast.tone, toast.durationMs);

        const isSameContext =
          mountedRef.current && contextKeyRef.current === reqContextKey;
        if (res.reviewers_sent.length > 0) {
          recordRecentReviewers(
            authoredReview.request.repo_url,
            res.reviewers_sent
          );
          if (isSameContext) {
            setForceOffer(null);
            setRereqOpen(false);
          }
          const sentText = res.reviewers_sent.map((r) => `@${r}`).join(", ");
          const nextRound = currentRound + 1;
          const tracked = await flowRecordReviewEvent({
            worktreePath,
            kind: "requested",
            reviewers: res.reviewers_sent,
            summary: `${sentText} 재리뷰 요청 (${tierLabel})${
              force ? " (강제)" : ""
            }`,
            dedupeKey: `rereq:${authoredReview.request.pr_number}:${Date.now()}`,
          }).catch(() => null);
          if (tracked) {
            useFlowStore.getState().upsertFlow(worktreePath, tracked);
          }
          const updated = await flowAppendPrLog(
            worktreePath,
            `[Round ${nextRound}] PR #${authoredReview.request.pr_number} 재리뷰 요청 (${tierLabel})${
              force ? " (강제)" : ""
            }: ${sentText}`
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
          setForceOffer({ ids: res.skipped_reviewers, tier: tierOverride });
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
    async (reviewerIds: string[], tier: ReviewModelTier) => {
      await handleRerequest(false, reviewerIds, tier);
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

  if (!authoredReview && !(prNumber && prUrl)) {
    return null;
  }

  const canPickReviewers = Boolean(prNumber && prUrl && teamEnabled && trackOutgoing);
  const isFixPrimary = loopPhase === "needs_fix";
  const isRereqPrimary = loopPhase === "ready_rerequest";
  const anyBusy = busy || applyBusy || rereqBusy || pickerBusy || quickBusy;

  return (
    <div
      className="rounded-2xl p-3.5 flex flex-col gap-3"
      style={{
        background: "var(--input-bg)",
        border: "1px solid var(--divider)",
      }}
    >
      {/* Header + Active Fix Skill Pill */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="inline-flex items-center gap-1.5 min-w-0">
          <Sparkles className="w-3 h-3 shrink-0" style={{ color: "var(--accent)" }} />
          <span
            className="text-[11px] font-semibold truncate"
            style={{ color: "var(--text-secondary)" }}
          >
            지적사항 수정 스킬:
          </span>
          {fixSkill ? (
            <span
              className="px-2 py-0.5 rounded-full font-mono-code text-[10.5px] font-bold truncate"
              style={{
                background: "var(--accent-soft)",
                border: "1px solid var(--accent-border)",
                color: "var(--accent)",
              }}
              title={`지적사항 AI 수정 실행 시 '${fixSkill}' 스킬이 동작합니다`}
            >
              {fixSkill}
            </span>
          ) : (
            <span
              className="text-[10.5px] font-medium"
              style={{ color: "var(--text-muted)" }}
            >
              기본 프롬프트
            </span>
          )}
          <button
            type="button"
            onClick={onOpenPipelineConfig}
            className="inline-flex items-center gap-0.5 text-[10.5px] font-semibold cursor-pointer hover:underline shrink-0"
            style={{ color: "var(--accent)" }}
            title="코드 리뷰 단계에서 실행할 지적사항 수정 스킬 설정"
          >
            <Settings2 className="w-2.5 h-2.5 shrink-0" />
            <span>{fixSkill ? "변경" : "스킬 등록"}</span>
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {canPickReviewers && assignments.length > 0 && (
            <button
              type="button"
              disabled={anyBusy}
              onClick={() => void handleOpenReviewerPicker()}
              className="inline-flex items-center gap-1 text-[10.5px] font-semibold cursor-pointer hover:underline disabled:opacity-40"
              style={{ color: "var(--text-secondary)" }}
            >
              <Users className="w-3 h-3 shrink-0" />
              <span>{pickerBusy ? "조회…" : "+ 리뷰어"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Reviewer Assignment Status Chips */}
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
                    ? `@${a.reviewer_id} · ${meta.label} (요청 등급: ${tierLabel})`
                    : `@${a.reviewer_id} · ${meta.label}`
                }
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold"
                style={{
                  background: palette.bg,
                  border: `1px solid ${palette.border}`,
                  color: palette.fg,
                }}
              >
                <span>@{a.reviewer_id}</span>
                <span className="opacity-80">· {meta.label}</span>
              </span>
            );
          })}
        </div>
      )}

      {/* Awaiting Push Nudge after AI Fix Dispatched */}
      {isFixPrimary && awaitingPushAfterFix && (
        <div
          className="px-2.5 py-1.5 rounded-xl text-[11px] font-medium"
          style={{
            background: "var(--accent-soft)",
            border: "1px solid var(--accent-border)",
            color: "var(--accent)",
          }}
        >
          방금 AI 수정 지시를 전달했습니다 · 커밋·푸시가 끝나면 ③ 재리뷰를 요청하세요.
        </div>
      )}

      {/* Step 1: Quick Reviewer Suggestion Banner when 0 reviewers assigned */}
      {canPickReviewers && assignments.length === 0 && prNumber && prUrl && (
        <FlowQuickReviewerBanner
          projectId={projectId}
          worktreePath={worktreePath}
          prNumber={prNumber}
          prUrl={prUrl}
          busy={anyBusy}
          onBusyChange={handleQuickBusyChange}
        />
      )}

      {/* Step 3: Inline Re-request Panel */}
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

      {/* Promoted Primary Action for Step 2 (needs_fix) or Step 3 (ready_rerequest) */}
      {isFixPrimary && prNumber && prUrl && (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            disabled={anyBusy}
            onClick={() => void handleApplyComments()}
            className="jjdr-primary-btn w-full px-4 py-3 rounded-xl flex items-center justify-between gap-2 text-left cursor-pointer disabled:opacity-40"
          >
            <div className="flex flex-col gap-0.5 min-w-0">
              <span className="text-[13px] font-extrabold inline-flex items-center gap-1.5">
                <MessageSquareCode className="w-4 h-4 shrink-0" />
                <span className="truncate">
                  {applyBusy
                    ? "수정 지시 전달 중…"
                    : fixSkill
                    ? `지적사항 AI 수정 시작 (${fixSkill})`
                    : "지적사항 AI 수정 시작"}
                </span>
              </span>
              <span className="text-[10.5px] opacity-85 truncate">
                {actionableIds.length > 0
                  ? `${actionableIds.map((id) => `@${id}`).join(", ")} 코멘트를 반영·푸시합니다`
                  : "PR 리뷰 코멘트를 확인하고 코드를 수정·푸시합니다"}
              </span>
            </div>
            <div className="inline-flex items-center gap-1.5 shrink-0">
              <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono-code font-semibold bg-black/20">
                Ctrl+Enter
              </span>
              <ArrowRight className="w-3.5 h-3.5 shrink-0" />
            </div>
          </button>

          {/* Optional Collapsed 1-line Extra Note for Iterative Fixes */}
          {noteOpen ? (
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
                placeholder="추가 지시 메모 (예: 2번 코멘트는 유지하고 나머지만 수정)…"
                className="jjdr-input flex-1 min-w-0 px-3 py-1.5 rounded-full text-[11px]"
              />
              <button
                type="button"
                onClick={() => {
                  setNoteOpen(false);
                  setExtraNote("");
                }}
                className="text-[10.5px] font-semibold px-2 py-1 cursor-pointer shrink-0"
                style={{ color: "var(--text-muted)" }}
              >
                닫기
              </button>
            </form>
          ) : (
            <button
              type="button"
              disabled={anyBusy}
              onClick={() => setNoteOpen(true)}
              className="inline-flex items-center gap-1 text-[10.5px] font-semibold cursor-pointer hover:underline self-start disabled:opacity-40"
              style={{ color: "var(--text-muted)" }}
            >
              <MessageSquarePlus className="w-3 h-3 shrink-0" />
              <span>추가 메모 남기고 수정하기 (선택)</span>
            </button>
          )}
        </div>
      )}

      {isRereqPrimary && authoredReview && assignments.length > 0 && !rereqOpen && (
        <button
          type="button"
          disabled={anyBusy}
          onClick={() => setRereqOpen(true)}
          className="jjdr-primary-btn w-full px-4 py-3 rounded-xl flex items-center justify-between gap-2 text-left cursor-pointer disabled:opacity-40"
        >
          <div className="flex flex-col gap-0.5 min-w-0">
            <span className="text-[13px] font-extrabold inline-flex items-center gap-1.5">
              <RefreshCw className="w-4 h-4 shrink-0" />
              <span>{rereqBusy ? "재리뷰 요청 중…" : "재리뷰 요청하기 (Re-req)"}</span>
            </span>
            <span className="text-[10.5px] opacity-85 truncate">
              푸시된 수정 커밋으로 다음 리뷰 라운드를 시작합니다
            </span>
          </div>
          <div className="inline-flex items-center gap-1.5 shrink-0">
            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono-code font-semibold bg-black/20">
              Ctrl+Enter
            </span>
            <ArrowRight className="w-3.5 h-3.5 shrink-0" />
          </div>
        </button>
      )}

      {/* Secondary / Companion Loop Action Row */}
      <div className="flex items-center gap-2 flex-wrap">
        {canPickReviewers && assignments.length === 0 && (
          <button
            type="button"
            disabled={anyBusy}
            onClick={() => void handleOpenReviewerPicker()}
            className="jjdr-pill flex-1 min-w-[140px] px-3 py-2 rounded-xl inline-flex items-center justify-center gap-1.5 text-[11.5px] font-bold cursor-pointer disabled:opacity-40"
            style={{
              background: "var(--accent-soft)",
              borderColor: "var(--accent-border)",
              color: "var(--accent)",
            }}
          >
            <Users className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {pickerBusy ? "조회 중…" : "리뷰어 지정"}
            </span>
          </button>
        )}

        {!isFixPrimary && prNumber && prUrl && (
          <button
            type="button"
            disabled={anyBusy}
            onClick={() => void handleApplyComments()}
            className="jjdr-pill flex-1 min-w-[155px] px-3 py-2 rounded-xl inline-flex items-center justify-center gap-1.5 text-[11.5px] font-bold cursor-pointer disabled:opacity-40"
            style={{ color: "var(--text-primary)" }}
          >
            <MessageSquareCode
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <span className="truncate">
              {applyBusy
                ? "전달 중…"
                : fixSkill
                ? `지적사항 AI 수정 (${fixSkill})`
                : "지적사항 AI 수정"}
            </span>
          </button>
        )}

        {authoredReview && assignments.length > 0 && (!isRereqPrimary || rereqOpen) && (
          <button
            type="button"
            disabled={anyBusy}
            onClick={() => setRereqOpen((v) => !v)}
            aria-expanded={rereqOpen}
            className="jjdr-pill flex-1 min-w-[140px] px-3 py-2 rounded-xl inline-flex items-center justify-center gap-1.5 text-[11.5px] font-bold cursor-pointer disabled:opacity-40"
            style={
              rereqOpen
                ? {
                    background: "var(--accent-soft)",
                    borderColor: "var(--accent-border)",
                    color: "var(--accent)",
                  }
                : { color: "var(--ready-fg)" }
            }
          >
            <RefreshCw className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {rereqBusy
                ? "요청 중…"
                : rereqOpen
                ? "재리뷰 선택 닫기"
                : "재리뷰 요청 (Re-req)"}
            </span>
          </button>
        )}
      </div>

      {forceOffer && forceOffer.ids.length > 0 && (
        <button
          type="button"
          disabled={busy || applyBusy || rereqBusy}
          onClick={() =>
            void handleRerequest(true, forceOffer.ids, forceOffer.tier)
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
            동일 커밋 강제 재요청 ({forceOffer.ids.map((r) => `@${r}`).join(", ")} ·{" "}
            {REVIEW_MODEL_TIER_META[forceOffer.tier].label})
          </span>
        </button>
      )}
    </div>
  );
});
