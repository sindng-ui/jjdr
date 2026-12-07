import React, { useCallback, useMemo } from "react";
import { ArrowUpRight, ExternalLink, FileText, GitPullRequest } from "lucide-react";
import type {
  AutoReviewJob,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { openExternalUrl } from "../../services/tauriBridge";
import { readSavedFullWindowSize } from "../../utils/companionLayout";
import { windowToggleCompanionSize } from "../../services/tauriCompanionBridge";

const EMPTY_AUTHORED_REVIEWS: ReviewRequestWithAssignments[] = [];
const EMPTY_AUTO_REVIEW_JOBS: AutoReviewJob[] = [];

/**
 * Bottom slot of Companion Rail: always-visible compact strip for outgoing PRs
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
  const setMarkdownViewerTarget = useUiStore((s) => s.setMarkdownViewerTarget);
  const setManualReviewModalOpen = useUiStore(
    (s) => s.setManualReviewModalOpen
  );

  const handleOpenFullReviews = useCallback(() => {
    useUiStore.getState().openZenReviews();
    const saved = readSavedFullWindowSize();
    void windowToggleCompanionSize(false, saved.width, saved.height).catch(
      () => {}
    );
  }, []);

  const activeOutgoing = useMemo(
    () => authoredReviews.slice(0, 3),
    [authoredReviews]
  );

  const activeIncoming = useMemo(
    () =>
      autoReviewJobs
        .filter((j) => j.phase !== "acked" && j.phase !== "cleaning_up")
        .slice(0, 3),
    [autoReviewJobs]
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
        <div className="space-y-1.5">
          {activeOutgoing.length > 0 && (
            <div className="space-y-0.5">
              <div
                className="px-1 text-[10px] font-bold tracking-tight"
                style={{ color: "var(--accent)" }}
              >
                보낸 요청 · {authoredReviews.length}
              </div>
              {activeOutgoing.map((req) => (
                <button
                  key={`${req.request.repo_url}#${req.request.pr_number}`}
                  type="button"
                  onClick={() => void openExternalUrl(req.request.pr_url)}
                  className="w-full flex items-center justify-between gap-1.5 px-2 py-1 rounded-lg text-left text-[11px] hover:bg-white/[0.04] cursor-pointer"
                  style={{ borderLeft: "2px solid var(--accent)" }}
                  title={`내가 리뷰 요청한 PR · ${req.request.pr_title}`}
                >
                  <span
                    className="text-[9.5px] font-bold px-1 rounded shrink-0"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                    }}
                  >
                    요청
                  </span>
                  <span
                    className="font-mono-code font-bold shrink-0"
                    style={{ color: "var(--accent)" }}
                  >
                    #{req.request.pr_number}
                  </span>
                  <span
                    className="truncate flex-1"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {req.request.pr_title}
                  </span>
                  <ExternalLink
                    className="w-3 h-3 shrink-0"
                    style={{ color: "var(--text-muted)" }}
                  />
                </button>
              ))}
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
                받은 리뷰 · {autoReviewJobs.filter((j) => j.phase !== "acked" && j.phase !== "cleaning_up").length}
              </div>
              {activeIncoming.map((job) => (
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
                  {job.report_path ? (
                    <button
                      type="button"
                      onClick={() =>
                        setMarkdownViewerTarget({
                          absolutePath: job.report_path!,
                          relativePath: `PR-${job.pr_number}-review.md`,
                          projectName: job.project_name || "Review",
                          rootPath: job.worktree_path || "",
                        })
                      }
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
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
});
