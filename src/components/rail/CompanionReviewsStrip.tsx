import React, { useCallback, useMemo, useState } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  ExternalLink,
  FileText,
  GitPullRequest,
} from "lucide-react";
import type {
  AutoReviewJob,
  ReviewModelTier,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  ackAutoReviewJob,
  listAuthoredTeamReviews,
  openExternalUrl,
} from "../../services/tauriBridge";
import { rerequestAuthoredTeamReviews } from "../../services/tauriTeamBridge";
import { toggleCompanionWindowMode } from "../../services/tauriCompanionBridge";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { useRunningPrWorkers } from "../../hooks/useRunningPrWorkers";
import { useForceRerequestOffers } from "../../hooks/useForceRerequestOffers";
import { formatCompactElapsed } from "../../utils/format";
import { sortOutgoingReviews } from "../../utils/zenReviews";
import {
  formatReviewRequestOutcomeToast,
  normalizeRepoKey,
  normalizeReviewModelTier,
  REVIEW_MODEL_TIER_META,
} from "../../utils/teamReviews";
import { buildReviewFixQuickDispatchTargetFromPr } from "../../utils/prWorktreeActions";
import {
  findRunningWorkerForPr,
  type RunningPrWorktreeMatch,
} from "../../utils/prWorkingStatus";
import { CompanionOutgoingReviewRow } from "./CompanionOutgoingReviewRow";

const EMPTY_AUTHORED_REVIEWS: ReviewRequestWithAssignments[] = [];
const EMPTY_AUTO_REVIEW_JOBS: AutoReviewJob[] = [];

interface CompanionReviewsStripProps {
  expanded?: boolean;
  onOpenTerminal?: (cardKey: string, address: string) => void;
}

/**
 * Bottom slot of Companion Rail: always-visible compact strip for outgoing PRs
 * (2-line traffic-light cards with #PR + status summary + elapsed + reviewer chips)
 * and incoming auto-reviews when Team Orchestration is enabled.
 * Expands to fill available height when 0 AI workers are running.
 */
export const CompanionReviewsStrip = React.memo(function CompanionReviewsStrip({
  expanded = false,
  onOpenTerminal,
}: CompanionReviewsStripProps) {
  const teamEnabled = useAppStore((s) => s.settings.team?.enabled ?? false);
  const trackOutgoing = useAppStore(
    (s) => s.settings.team?.track_outgoing_prs !== false
  );
  const runningPrWorkers = useRunningPrWorkers(teamEnabled && trackOutgoing);
  const authoredReviews = useAppStore((s) =>
    teamEnabled ? s.authoredReviews : EMPTY_AUTHORED_REVIEWS
  );
  const autoReviewJobs = useAppStore((s) =>
    teamEnabled ? s.autoReviewJobs : EMPTY_AUTO_REVIEW_JOBS
  );
  const setAuthoredReviews = useAppStore((s) => s.setAuthoredReviews);
  const dismissedAuthoredReviewIds = useUiStore(
    (s) => s.dismissedAuthoredReviewIds
  );
  const setMarkdownViewerTarget = useUiStore((s) => s.setMarkdownViewerTarget);
  const setManualReviewModalOpen = useUiStore(
    (s) => s.setManualReviewModalOpen
  );
  const showToast = useUiStore((s) => s.showToast);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const {
    offers: forceOffers,
    markOffers: markForceOffers,
    clearOffers: clearForceOffers,
  } = useForceRerequestOffers();

  const handleOpenFullReviews = useCallback(() => {
    useUiStore.getState().openZenReviews();
    void toggleCompanionWindowMode(false).catch(() => {});
  }, []);

  const handleOpenWorkingTerminal = useCallback(
    (match: RunningPrWorktreeMatch) => {
      onOpenTerminal?.(match.cardKey, match.session.address);
    },
    [onOpenTerminal]
  );

  const handleRequestCommentFix = useCallback(
    (e: React.MouseEvent, req: ReviewRequestWithAssignments) => {
      e.stopPropagation();
      const app = useAppStore.getState();
      const { target } = buildReviewFixQuickDispatchTargetFromPr(
        req,
        app.projects,
        app.computed.matrixLanes,
        app.computed.allSessions,
        app.settings.team?.comment_fix_prompt_template
      );
      useUiStore.getState().openQuickDispatch(target);
    },
    []
  );

  const handleRerequestPr = useCallback(
    async (
      e: React.MouseEvent,
      req: ReviewRequestWithAssignments,
      force = false
    ) => {
      e.stopPropagation();
      if (req.assignments.length === 0) return;
      const key = `rereq:${req.request.request_id}`;
      const prKey = `${normalizeRepoKey(req.request.repo_url)}#${req.request.pr_number}`;
      setBusyKey(key);
      try {
        const reviewerIds = req.assignments.map((a) => a.reviewer_id);
        const tiers: Record<string, ReviewModelTier> = {};
        for (const a of req.assignments) {
          if (a.requested_tier) {
            tiers[a.reviewer_id] = normalizeReviewModelTier(a.requested_tier);
          }
        }
        const res = await rerequestAuthoredTeamReviews(
          req.request.repo_url,
          req.request.pr_number,
          reviewerIds,
          Object.keys(tiers).length > 0 ? tiers : null,
          force
        );
        if (res.reviewers_sent.length > 0) {
          clearForceOffers([prKey]);
          useUiStore
            .getState()
            .undismissAuthoredReviewByPr(
              req.request.repo_url,
              req.request.pr_number
            );
          const refreshed = await listAuthoredTeamReviews();
          setAuthoredReviews(refreshed);
        }
        if (!force && res.skipped_reviewers.length > 0) {
          markForceOffers([prKey]);
        }
        const toast = formatReviewRequestOutcomeToast(
          req.request.pr_number,
          res.reviewers_sent,
          res.skipped_reviewers,
          {
            headShaShort: res.head_sha_short,
            isRerequest: true,
            failedIds: res.failed_reviewers,
            warning: res.warning,
            canForceHint: !force && res.skipped_reviewers.length > 0,
          }
        );
        showToast(toast.message, toast.tone, toast.durationMs);
      } catch (err) {
        showToast(`재요청 실패: ${String(err)}`, "error", 2800);
      } finally {
        setBusyKey(null);
      }
    },
    [clearForceOffers, markForceOffers, setAuthoredReviews, showToast]
  );

  const handleAckIncoming = useCallback(
    async (e: React.MouseEvent, job: AutoReviewJob) => {
      e.stopPropagation();
      const key = `ack:${job.request_id}`;
      setBusyKey(key);
      try {
        await ackAutoReviewJob(job.request_id);
        showToast(`PR #${job.pr_number} 리뷰 확인 완료 · 워크트리 정리 중`, "success", 1800);
      } catch (err) {
        showToast(`확인 처리 실패: ${String(err)}`, "error", 2800);
      } finally {
        setBusyKey(null);
      }
    },
    [showToast]
  );

  const activeOutgoing = useMemo(
    () =>
      sortOutgoingReviews(
        authoredReviews.filter(
          (item) => !dismissedAuthoredReviewIds[item.request.request_id]
        )
      ),
    [authoredReviews, dismissedAuthoredReviewIds]
  );

  const { activeIncoming, activeIncomingCount } = useMemo(() => {
    const active = autoReviewJobs.filter(
      (j) => j.phase !== "acked" && j.phase !== "cleaning_up"
    );
    return {
      activeIncoming: expanded ? active : active.slice(0, 4),
      activeIncomingCount: active.length,
    };
  }, [autoReviewJobs, expanded]);

  const nowMs = useRelativeTimeTick(
    teamEnabled && (activeOutgoing.length > 0 || activeIncoming.length > 0)
  );

  if (!teamEnabled) return null;

  return (
    <section
      className={
        expanded
          ? "flex-1 min-h-0 flex flex-col rounded-[16px] p-2.5 space-y-2 overflow-hidden"
          : "rounded-[16px] p-2.5 space-y-1.5 shrink-0"
      }
      style={{
        background: "var(--card-bg)",
        border: "1px solid var(--card-border)",
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 min-w-0">
          <GitPullRequest
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: "var(--accent)" }}
          />
          <span
            className="text-[11px] font-extrabold uppercase tracking-wider"
            style={{ color: "var(--text-muted)" }}
          >
            Reviews
          </span>
          <button
            type="button"
            onClick={handleOpenFullReviews}
            title="큰 화면으로 Reviews 탭 열기 (Ctrl+4)"
            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold cursor-pointer hover:bg-white/[0.08] transition-colors"
            style={{
              background: "var(--pill-bg)",
              border: "1px solid var(--pill-border)",
              color: "var(--text-secondary)",
            }}
          >
            <span>전체</span>
            <ArrowUpRight className="w-2.5 h-2.5" />
          </button>
        </div>
        <button
          type="button"
          onClick={() => setManualReviewModalOpen(true)}
          className="text-[10px] font-bold px-2 py-0.5 rounded-full cursor-pointer hover:bg-black/10 shrink-0"
          style={{ color: "var(--accent)" }}
        >
          + 요청
        </button>
      </div>

      {activeOutgoing.length === 0 && activeIncoming.length === 0 ? (
        <div
          className="text-[11px] px-1"
          style={{ color: "var(--text-muted)" }}
        >
          진행 중인 PR 리뷰가 없습니다.
        </div>
      ) : (
        <div
          className={
            expanded
              ? "flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5"
              : "space-y-1.5 max-h-[220px] overflow-y-auto pr-0.5"
          }
        >
          {activeOutgoing.length > 0 && (
            <div className="space-y-1">
              <div
                className="px-1 text-[10px] font-bold tracking-tight"
                style={{ color: "var(--accent)" }}
              >
                보낸 요청 · {activeOutgoing.length}
              </div>
              {activeOutgoing.map((req) => {
                const prKey = `${normalizeRepoKey(req.request.repo_url)}#${req.request.pr_number}`;
                const workingMatch = findRunningWorkerForPr(runningPrWorkers, {
                  repoUrl: req.request.repo_url,
                  prNumber: req.request.pr_number,
                  headBranch: req.request.head_branch,
                });
                return (
                  <CompanionOutgoingReviewRow
                    key={`${req.request.repo_url}#${req.request.pr_number}`}
                    req={req}
                    expanded={expanded}
                    nowMs={nowMs}
                    isBusy={expanded && busyKey !== null}
                    isRerequesting={
                      busyKey === `rereq:${req.request.request_id}`
                    }
                    isForceOffered={expanded && Boolean(forceOffers[prKey])}
                    workingMatch={workingMatch}
                    onRequestCommentFix={handleRequestCommentFix}
                    onRerequestPr={handleRerequestPr}
                    onOpenWorkingTerminal={
                      onOpenTerminal ? handleOpenWorkingTerminal : undefined
                    }
                  />
                );
              })}
            </div>
          )}

          {activeOutgoing.length > 0 && activeIncoming.length > 0 && (
            <div
              className="mx-1"
              style={{ borderTop: "1px solid var(--divider)" }}
            />
          )}

          {activeIncoming.length > 0 && (
            <div className="space-y-0.5">
              <div
                className="px-1 text-[10px] font-bold tracking-tight"
                style={{ color: "var(--ready-fg)" }}
              >
                받은 리뷰 · {activeIncomingCount}
              </div>
              {activeIncoming.map((job) => {
                const jobReqMs =
                  job.requested_at_ms && job.requested_at_ms > 0
                    ? job.requested_at_ms
                    : job.created_ms;
                const jobElapsed =
                  jobReqMs > 0 ? formatCompactElapsed(nowMs - jobReqMs) : "";
                const tierMeta =
                  REVIEW_MODEL_TIER_META[
                    normalizeReviewModelTier(
                      job.actual_tier ??
                        (job.fallback_used ? "low" : job.requested_tier)
                    )
                  ];
                const isReadyForAck = job.phase === "ready_for_ack";
                const isAckBusy = busyKey === `ack:${job.request_id}`;

                if (expanded) {
                  return (
                    <div
                      key={job.request_id}
                      className="px-2 py-1.5 rounded-lg text-[11px] space-y-1"
                      style={{
                        background: "var(--input-bg)",
                        borderLeft: `2.5px solid ${
                          isReadyForAck
                            ? "var(--ready-fg)"
                            : job.phase === "failed"
                            ? "var(--action-fg)"
                            : "var(--run-fg)"
                        }`,
                      }}
                      title={`나에게 온 리뷰 요청 · ${job.pr_title}`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="text-[9.5px] font-bold px-1.5 py-0.2 rounded-full shrink-0"
                          style={{
                            background: isReadyForAck
                              ? "var(--ready-soft)"
                              : job.phase === "failed"
                              ? "var(--action-soft)"
                              : "var(--run-soft)",
                            color: isReadyForAck
                              ? "var(--ready-fg)"
                              : job.phase === "failed"
                              ? "var(--action-fg)"
                              : "var(--run-fg)",
                          }}
                        >
                          {isReadyForAck
                            ? "Ready"
                            : job.phase === "reviewing"
                            ? "Reviewing"
                            : job.phase === "failed"
                            ? "Failed"
                            : "Queued"}
                        </span>
                        <span
                          className="font-mono-code font-bold shrink-0"
                          style={{ color: "var(--ready-fg)" }}
                        >
                          #{job.pr_number}
                        </span>
                        <span
                          className="truncate flex-1"
                          style={{ color: "var(--text-primary)" }}
                          title={job.pr_title}
                        >
                          {job.pr_title}
                        </span>
                        {jobElapsed && (
                          <span
                            className="text-[10px] font-mono-code shrink-0"
                            style={{ color: "var(--text-faint)" }}
                          >
                            {jobElapsed}
                          </span>
                        )}
                        {job.pr_url && (
                          <button
                            type="button"
                            onClick={() => void openExternalUrl(job.pr_url)}
                            title="GitHub에서 PR 열기"
                            className="p-0.5 rounded cursor-pointer hover:bg-white/10 shrink-0"
                            style={{ color: "var(--text-muted)" }}
                          >
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-1.5 pl-0.5">
                        <div className="flex items-center gap-1.5 min-w-0 text-[10px] font-mono-code">
                          <span
                            className="truncate"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {job.project_name} · @{job.author_id}
                          </span>
                          <span
                            className="px-1.5 py-0.2 rounded-full text-[9px] font-sans font-bold shrink-0"
                            style={{
                              background: tierMeta.bg,
                              color: tierMeta.fg,
                            }}
                          >
                            {tierMeta.label}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {job.report_path && (
                            <button
                              type="button"
                              onClick={() => {
                                setMarkdownViewerTarget({
                                  absolutePath: job.report_path!,
                                  relativePath: `PR-${job.pr_number}-review.md`,
                                  projectName: job.project_name || "Review",
                                  rootPath: job.worktree_path || "",
                                });
                                void toggleCompanionWindowMode(false).catch(
                                  () => {}
                                );
                              }}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold cursor-pointer hover:opacity-85"
                              style={{
                                background: "var(--pill-bg)",
                                border: "1px solid var(--pill-border)",
                                color: "var(--accent)",
                              }}
                            >
                              <FileText className="w-2.5 h-2.5" />
                              <span>MD</span>
                            </button>
                          )}
                          {isReadyForAck && (
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={(e) => void handleAckIncoming(e, job)}
                              title="리뷰 확인 완료 및 임시 워크트리 정리"
                              className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold cursor-pointer hover:opacity-90 disabled:opacity-40"
                              style={{
                                background: "var(--ready-soft)",
                                border: "1px solid var(--ready-border)",
                                color: "var(--ready-fg)",
                              }}
                            >
                              <CheckCircle2 className="w-2.5 h-2.5" />
                              <span>{isAckBusy ? "..." : "확인"}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                }

                return (
                  <div
                    key={job.request_id}
                    className="flex items-center justify-between gap-1.5 px-2 py-1 rounded-lg text-[11px]"
                    style={{
                      background: "var(--input-bg)",
                      borderLeft: "2px solid var(--ready-fg)",
                    }}
                    title={`나에게 온 리뷰 요청 · ${job.pr_title}`}
                  >
                    <span
                      className="text-[9.5px] font-bold px-1 rounded shrink-0"
                      style={{
                        background: "var(--ready-soft)",
                        color: "var(--ready-fg)",
                      }}
                    >
                      수신
                    </span>
                    <span
                      className="font-mono-code font-bold shrink-0"
                      style={{ color: "var(--ready-fg)" }}
                    >
                      #{job.pr_number}
                    </span>
                    <span
                      className="truncate flex-1"
                      style={{ color: "var(--text-secondary)" }}
                      title={job.pr_title}
                    >
                      {job.pr_title}
                    </span>
                    {jobElapsed && (
                      <span
                        className="text-[10px] font-mono-code shrink-0"
                        style={{ color: "var(--text-faint)" }}
                      >
                        {jobElapsed}
                      </span>
                    )}
                    {job.report_path ? (
                      <button
                        type="button"
                        onClick={() => {
                          setMarkdownViewerTarget({
                            absolutePath: job.report_path!,
                            relativePath: `PR-${job.pr_number}-review.md`,
                            projectName: job.project_name || "Review",
                            rootPath: job.worktree_path || "",
                          });
                          void toggleCompanionWindowMode(false).catch(() => {});
                        }}
                        className="inline-flex items-center gap-0.5 font-bold cursor-pointer shrink-0"
                        style={{ color: "var(--accent)" }}
                      >
                        <FileText className="w-3 h-3" />
                        <span>MD</span>
                      </button>
                    ) : (
                      <span
                        className="text-[10px] font-mono-code shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {job.phase}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
});
