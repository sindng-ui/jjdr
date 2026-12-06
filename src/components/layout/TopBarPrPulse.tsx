import React, { useMemo, useState } from "react";
import { ExternalLink, FileText, GitPullRequest, X } from "lucide-react";
import type {
  AutoReviewJob,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { openExternalUrl } from "../../services/tauriBridge";

const EMPTY_AUTHORED_REVIEWS: ReviewRequestWithAssignments[] = [];
const EMPTY_AUTO_REVIEW_JOBS: AutoReviewJob[] = [];

/**
 * Slim live PR Review Pulse pill in Full-mode TopStatusBar.
 * Eliminates the need to stay camped inside the Zen Reviews tab.
 */
export const TopBarPrPulse = React.memo(function TopBarPrPulse() {
  const teamEnabled = useAppStore((s) => s.settings.team?.enabled ?? false);
  const authoredReviews = useAppStore((s) =>
    teamEnabled ? s.authoredReviews : EMPTY_AUTHORED_REVIEWS
  );
  const autoReviewJobs = useAppStore((s) =>
    teamEnabled ? s.autoReviewJobs : EMPTY_AUTO_REVIEW_JOBS
  );
  const openZenReviews = useUiStore((s) => s.openZenReviews);
  const setMarkdownViewerTarget = useUiStore((s) => s.setMarkdownViewerTarget);

  const [open, setOpen] = useState(false);

  const activeIncoming = useMemo(
    () =>
      autoReviewJobs.filter(
        (j) => j.phase !== "acked" && j.phase !== "cleaning_up"
      ),
    [autoReviewJobs]
  );

  const hasAttention = useMemo(
    () =>
      activeIncoming.some((j) => j.phase === "ready_for_ack") ||
      authoredReviews.some((r) =>
        r.assignments.some(
          (a) => a.status === "changes_requested" || a.status === "commented"
        )
      ),
    [activeIncoming, authoredReviews]
  );

  if (!teamEnabled) return null;

  const outCount = authoredReviews.length;
  const inCount = activeIncoming.length;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="실시간 PR 리뷰 현황 (클릭하여 미리보기)"
        className="jjdr-pill inline-flex items-center gap-1.5 h-8 px-2.5 rounded-full text-[11px] font-mono-code font-semibold cursor-pointer shrink-0 transition-colors"
        style={{
          color: hasAttention ? "var(--accent)" : "var(--text-secondary)",
          borderColor: hasAttention ? "var(--accent-border)" : undefined,
        }}
      >
        <GitPullRequest className="w-3.5 h-3.5" />
        <span>
          📤 {outCount} · 📥 {inCount}
        </span>
        {hasAttention && (
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{ backgroundColor: "var(--accent)" }}
          />
        )}
      </button>

      {open && (
        <div
          className="absolute right-0 top-10 z-50 w-80 rounded-[18px] p-3 space-y-2.5 shadow-xl"
          style={{
            background: "var(--modal-bg)",
            border: "1px solid var(--modal-border)",
          }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-xs font-extrabold"
              style={{ color: "var(--text-primary)" }}
            >
              Live PR Reviews
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  openZenReviews();
                }}
                className="text-[11px] font-bold px-2 py-0.5 rounded-full cursor-pointer"
                style={{
                  background: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                전체 보기 →
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
                style={{ color: "var(--text-muted)" }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {outCount === 0 && inCount === 0 ? (
            <div
              className="text-xs py-3 text-center"
              style={{ color: "var(--text-muted)" }}
            >
              진행 중인 PR 리뷰가 없습니다.
            </div>
          ) : (
            <div className="space-y-1.5 max-h-64 overflow-y-auto">
              {authoredReviews.slice(0, 4).map((req) => (
                <button
                  key={`${req.request.repo_url}#${req.request.pr_number}`}
                  type="button"
                  onClick={() => void openExternalUrl(req.request.pr_url)}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-left text-xs hover:bg-white/[0.04] cursor-pointer"
                  style={{ background: "var(--input-bg)" }}
                >
                  <span
                    className="font-mono-code font-bold shrink-0"
                    style={{ color: "var(--accent)" }}
                  >
                    📤 #{req.request.pr_number}
                  </span>
                  <span
                    className="truncate flex-1"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {req.request.pr_title}
                  </span>
                  <ExternalLink
                    className="w-3 h-3 shrink-0"
                    style={{ color: "var(--text-muted)" }}
                  />
                </button>
              ))}

              {activeIncoming.slice(0, 4).map((job) => (
                <div
                  key={job.request_id}
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-xs"
                  style={{ background: "var(--input-bg)" }}
                >
                  <span
                    className="font-mono-code font-bold shrink-0"
                    style={{ color: "var(--ready-fg)" }}
                  >
                    📥 #{job.pr_number}
                  </span>
                  <span
                    className="truncate flex-1"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {job.pr_title}
                  </span>
                  {job.report_path ? (
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        setMarkdownViewerTarget({
                          absolutePath: job.report_path!,
                          relativePath: `PR-${job.pr_number}-review.md`,
                          projectName: job.project_name || "Review",
                          rootPath: job.worktree_path || "",
                        });
                      }}
                      className="inline-flex items-center gap-0.5 text-[11px] font-bold cursor-pointer shrink-0"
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
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
