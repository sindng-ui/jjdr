import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MessageSquareCode, RefreshCw, Users, Zap } from "lucide-react";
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
import {
  buildReviewCommentFixPrompt,
  findActionableCommentReviewers,
} from "../../utils/prWorktreeActions";
import { formatSkillDirectSlashToken } from "../../utils/flowPipelineConfig";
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
  onDispatchPrompt: (prompt: string, label: string) => Promise<void>;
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
 * Self-contained in-pane PR Review panel rendered inside `Alt+W` once a PR
 * exists in Stage 4 (`pr`): 1-click Reviewer Picker -> Comment Fix -> `04-pr-log.md` -> `Re-req`.
 * Zero-Blur, O(1) `selectWorktreeAuthoredReview`, `React.memo`.
 */
export const FlowPrReviewPanel = React.memo(function FlowPrReviewPanel({
  flow,
  worktreePath,
  projectId,
  branch,
  busy,
  onDispatchPrompt,
}: FlowPrReviewPanelProps) {
  const project = useAppStore((s) => s.projects.find((p) => p.id === projectId));
  const teamEnabled = useAppStore((s) => s.settings.team?.enabled ?? false);
  const trackOutgoing = useAppStore(
    (s) => s.settings.team?.track_outgoing_prs !== false
  );
  const commentFixTemplate = useAppStore((s) => s.settings.team?.comment_fix_prompt_template);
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

  const handleOpenReviewerPicker = async () => {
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
  };

  const handleApplyComments = async () => {
    if (busy || applyBusyRef.current || !prNumber || !prUrl) return;
    applyBusyRef.current = true;
    if (mountedRef.current) setApplyBusy(true);
    try {
      const reviewerIds =
        actionable.length > 0
          ? actionable.map((a) => a.reviewer_id)
          : assignments.map((a) => a.reviewer_id);
      const basePrompt = buildReviewCommentFixPrompt(
        prNumber,
        prUrl,
        reviewerIds.length > 0 ? reviewerIds : "reviewer",
        {
          template: commentFixTemplate,
          prTitle: authoredReview?.request.pr_title,
          headBranch: authoredReview?.request.head_branch ?? branch,
          baseBranch: authoredReview?.request.base_branch ?? project?.default_branch,
          repoName: project?.name,
        }
      );
      const codeReviewSkill = project?.flow_stage_skills?.code_review?.trim() ?? "";
      const prompt = codeReviewSkill
        ? project?.flow_skill_chain_mode === "direct_slash"
          ? `${formatSkillDirectSlashToken(codeReviewSkill)} ${basePrompt}`
          : `Use project skill \`${codeReviewSkill}\` while addressing the review comments below. ${basePrompt}`
        : basePrompt;
      const reviewerSummary =
        reviewerIds.length > 0
          ? reviewerIds.map((r) => `@${r}`).join(", ")
          : "PR 코멘트";
      const curRound = Math.max(1, flow.review_tracker?.current_round ?? 1);
      try {
        const updated = await flowAppendPrLog(
          worktreePath,
          `[Round ${curRound}] PR #${prNumber} 리뷰 코멘트 반영 시작 (${reviewerSummary})`
        );
        if (updated) {
          useFlowStore.getState().upsertFlow(worktreePath, updated);
          useFlowStore.getState().bumpFlowDocVersion(worktreePath);
        }
        const tracked = await flowRecordReviewEvent({
          worktreePath,
          kind: "fix_dispatched",
          reviewers: reviewerIds,
          summary: `AI 코멘트 수정 반영 (${reviewerSummary})`,
          dedupeKey: `fix:${prNumber}:${Date.now()}`,
        }).catch(() => null);
        if (tracked) {
          useFlowStore.getState().upsertFlow(worktreePath, tracked);
        }
      } catch {
        // Non-fatal: still dispatch prompt to AI
      }
      await onDispatchPrompt(prompt, `PR #${prNumber} 코멘트 반영`);
    } finally {
      applyBusyRef.current = false;
      if (mountedRef.current) setApplyBusy(false);
    }
  };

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

  if (!authoredReview && !(prNumber && prUrl)) {
    return null;
  }

  const canPickReviewers = Boolean(prNumber && prUrl && teamEnabled && trackOutgoing);

  return (
    <div
      className="rounded-2xl p-3.5 flex flex-col gap-3"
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
          {assignments.length > 0 ? "PR REVIEW LOOP" : "PR REVIEW"}
        </span>
        <div className="flex items-center gap-2 shrink-0">
          {canPickReviewers && assignments.length > 0 && (
            <button
              type="button"
              disabled={busy || pickerBusy || applyBusy || rereqBusy}
              onClick={() => void handleOpenReviewerPicker()}
              className="inline-flex items-center gap-1 text-[10.5px] font-semibold cursor-pointer hover:underline disabled:opacity-40"
              style={{ color: "var(--text-secondary)" }}
            >
              <Users className="w-3 h-3 shrink-0" />
              <span>{pickerBusy ? "불러오는 중…" : "+ 리뷰어"}</span>
            </button>
          )}
          {prNumber && (
            <span
              className="font-mono-code text-[10.5px] font-semibold"
              style={{ color: "var(--accent)" }}
            >
              PR #{prNumber}
            </span>
          )}
        </div>
      </div>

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

      {canPickReviewers && assignments.length === 0 && prNumber && prUrl && (
        <FlowQuickReviewerBanner
          projectId={projectId}
          worktreePath={worktreePath}
          prNumber={prNumber}
          prUrl={prUrl}
          busy={busy || pickerBusy || applyBusy || rereqBusy}
          onBusyChange={handleQuickBusyChange}
        />
      )}

      <div className="flex items-center gap-2 flex-wrap">
        {canPickReviewers && assignments.length === 0 && (
          <button
            type="button"
            disabled={busy || pickerBusy || applyBusy || rereqBusy || quickBusy}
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

        {prNumber && prUrl && (
          <button
            type="button"
            disabled={busy || applyBusy || rereqBusy || pickerBusy || quickBusy}
            onClick={() => void handleApplyComments()}
            className="jjdr-pill flex-1 min-w-[155px] px-3 py-2 rounded-xl inline-flex items-center justify-center gap-1.5 text-[11.5px] font-bold cursor-pointer disabled:opacity-40"
            style={{ color: "var(--text-primary)" }}
          >
            <MessageSquareCode
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <span className="truncate">
              {applyBusy ? "전달 중…" : "코멘트 AI 반영 & 로그"}
            </span>
          </button>
        )}

        {authoredReview && assignments.length > 0 && (
          <button
            type="button"
            disabled={busy || applyBusy || rereqBusy || pickerBusy}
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
