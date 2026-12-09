import React, { useCallback, useMemo } from "react";
import {
  ArrowUpRight,
  ExternalLink,
  FileText,
  GitPullRequest,
  MessageSquareText,
} from "lucide-react";
import type {
  AutoReviewJob,
  ReviewAssignmentStatus,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { openExternalUrl } from "../../services/tauriBridge";
import { toggleCompanionWindowMode } from "../../services/tauriCompanionBridge";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { formatCompactElapsed } from "../../utils/format";
import { sortOutgoingReviews } from "../../utils/zenReviews";
import {
  formatAssignmentChip,
  resolveAssignmentRequestedMs,
  resolvePrLatestRequestedMs,
  summarizeOutgoingPrStatus,
} from "../../utils/teamReviews";
import { buildReviewFixQuickDispatchTargetFromPr } from "../../utils/prWorktreeActions";

const EMPTY_AUTHORED_REVIEWS: ReviewRequestWithAssignments[] = [];
const EMPTY_AUTO_REVIEW_JOBS: AutoReviewJob[] = [];

const TONE_PALETTE: Record<
  "action" | "run" | "ready" | "warn" | "muted",
  { bg: string; border: string; fg: string }
> = {
  action: {
    bg: "var(--action-soft)",
    border: "var(--action-border)",
    fg: "var(--action-fg)",
  },
  run: {
    bg: "var(--run-soft)",
    border: "var(--run-border)",
    fg: "var(--run-fg)",
  },
  ready: {
    bg: "var(--ready-soft)",
    border: "var(--ready-border)",
    fg: "var(--ready-fg)",
  },
  warn: {
    bg: "var(--warn-soft)",
    border: "var(--warn-border)",
    fg: "var(--warn-fg)",
  },
  muted: {
    bg: "var(--pill-bg)",
    border: "var(--pill-border)",
    fg: "var(--text-muted)",
  },
};

function reviewerKoLabel(status: ReviewAssignmentStatus): string {
  switch (status) {
    case "requested":
      return "대기";
    case "approved":
      return "승인";
    case "changes_requested":
      return "수정요청";
    case "commented":
      return "코멘트";
    default:
      return "해제";
  }
}

/**
 * Bottom slot of Companion Rail: always-visible compact strip for outgoing PRs
 * (2-line traffic-light cards with #PR + status summary + elapsed + reviewer chips)
 * and incoming auto-reviews when Team Orchestration is enabled.
 */
export const CompanionReviewsStrip = React.memo(function CompanionReviewsStrip() {
  const teamEnabled = useAppStore((s) => s.settings.team?.enabled ?? false);
  const authoredReviews = useAppStore((s) =>
    teamEnabled ? s.authoredReviews : EMPTY_AUTHORED_REVIEWS
  );
  const autoReviewJobs = useAppStore((s) =>
    teamEnabled ? s.autoReviewJobs : EMPTY_AUTO_REVIEW_JOBS
  );
  const dismissedAuthoredReviewIds = useUiStore(
    (s) => s.dismissedAuthoredReviewIds
  );
  const setMarkdownViewerTarget = useUiStore((s) => s.setMarkdownViewerTarget);
  const setManualReviewModalOpen = useUiStore(
    (s) => s.setManualReviewModalOpen
  );

  const handleOpenFullReviews = useCallback(() => {
    useUiStore.getState().openZenReviews();
    void toggleCompanionWindowMode(false).catch(() => {});
  }, []);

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

  const activeOutgoing = useMemo(
    () =>
      sortOutgoingReviews(
        authoredReviews.filter(
          (item) => !dismissedAuthoredReviewIds[item.request.request_id]
        )
      ),
    [authoredReviews, dismissedAuthoredReviewIds]
  );

  const activeIncoming = useMemo(
    () =>
      autoReviewJobs
        .filter((j) => j.phase !== "acked" && j.phase !== "cleaning_up")
        .slice(0, 4),
    [autoReviewJobs]
  );

  const nowMs = useRelativeTimeTick(
    teamEnabled && (activeOutgoing.length > 0 || activeIncoming.length > 0)
  );

  if (!teamEnabled) return null;

  return (
    <section
      className="rounded-[16px] p-2.5 space-y-1.5 shrink-0"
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
        <div className="space-y-1.5 max-h-[220px] overflow-y-auto pr-0.5">
          {activeOutgoing.length > 0 && (
            <div className="space-y-1">
              <div
                className="px-1 text-[10px] font-bold tracking-tight"
                style={{ color: "var(--accent)" }}
              >
                보낸 요청 · {activeOutgoing.length}
              </div>
              {activeOutgoing.map((req) => {
                const statusSummary = summarizeOutgoingPrStatus(req.assignments);
                const summaryPalette = TONE_PALETTE[statusSummary.tone];
                const prReqMs = resolvePrLatestRequestedMs(req);
                const prElapsed =
                  prReqMs > 0 ? formatCompactElapsed(nowMs - prReqMs) : "";
                return (
                  <div
                    key={`${req.request.repo_url}#${req.request.pr_number}`}
                    onClick={() => void openExternalUrl(req.request.pr_url)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        void openExternalUrl(req.request.pr_url);
                      }
                    }}
                    className="w-full px-2 py-1.5 rounded-lg text-left text-[11px] hover:bg-white/[0.04] cursor-pointer space-y-1"
                    style={{
                      background: "var(--input-bg)",
                      borderLeft: `2.5px solid ${summaryPalette.fg}`,
                    }}
                    title={`PR #${req.request.pr_number} · ${req.request.pr_title}${prElapsed ? ` · 요청 ${prElapsed} 전` : ""}`}
                  >
                    {/* Line 1: #PR + Traffic-light status + Title + Elapsed + Quick Actions */}
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="font-mono-code font-bold shrink-0"
                        style={{ color: "var(--accent)" }}
                      >
                        #{req.request.pr_number}
                      </span>
                      <span
                        className="text-[9.5px] font-bold px-1.5 py-0.2 rounded-full shrink-0"
                        style={{
                          background: summaryPalette.bg,
                          border: `1px solid ${summaryPalette.border}`,
                          color: summaryPalette.fg,
                        }}
                      >
                        {statusSummary.shortLabel}
                      </span>
                      <span
                        className="truncate flex-1"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {req.request.pr_title}
                      </span>
                      {prElapsed && (
                        <span
                          className="text-[10px] font-mono-code shrink-0"
                          style={{ color: "var(--text-faint)" }}
                        >
                          {prElapsed}
                        </span>
                      )}
                      {statusSummary.hasActionableComment && (
                        <button
                          type="button"
                          onClick={(e) => handleRequestCommentFix(e, req)}
                          title="AI 코멘트 반영 Quick Dispatch 열기"
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[9.5px] font-bold cursor-pointer shrink-0 hover:opacity-85"
                          style={{
                            background: "var(--accent-soft)",
                            border: "1px solid var(--accent-border)",
                            color: "var(--accent)",
                          }}
                        >
                          <MessageSquareText className="w-2.5 h-2.5" />
                          <span>AI반영</span>
                        </button>
                      )}
                      <ExternalLink
                        className="w-3 h-3 shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      />
                    </div>

                    {/* Line 2: Compact per-reviewer status chips */}
                    {req.assignments.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 pl-0.5">
                        {req.assignments.map((a) => {
                          const chip = formatAssignmentChip(a);
                          const palette = TONE_PALETTE[chip.tone];
                          const aReqMs = resolveAssignmentRequestedMs(
                            a,
                            req.request.updated_ms ?? req.request.created_ms
                          );
                          const aElapsed =
                            aReqMs > 0
                              ? formatCompactElapsed(nowMs - aReqMs)
                              : "";
                          return (
                            <span
                              key={a.reviewer_id}
                              title={`${chip.tooltip}${aElapsed ? ` · 요청 ${aElapsed} 전` : ""}`}
                              className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full text-[9.5px] font-mono-code"
                              style={{
                                background: palette.bg,
                                border: `1px solid ${palette.border}`,
                                color: palette.fg,
                              }}
                            >
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{ background: palette.fg }}
                              />
                              <span className="font-semibold">
                                @{a.reviewer_id}
                              </span>
                              <span className="font-sans font-semibold">
                                {reviewerKoLabel(a.status)}
                              </span>
                              {a.status === "requested" && aElapsed && (
                                <span className="opacity-75">{aElapsed}</span>
                              )}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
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
                받은 리뷰 ·{" "}
                {
                  autoReviewJobs.filter(
                    (j) => j.phase !== "acked" && j.phase !== "cleaning_up"
                  ).length
                }
              </div>
              {activeIncoming.map((job) => {
                const jobReqMs =
                  job.requested_at_ms && job.requested_at_ms > 0
                    ? job.requested_at_ms
                    : job.created_ms;
                const jobElapsed =
                  jobReqMs > 0 ? formatCompactElapsed(nowMs - jobReqMs) : "";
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
