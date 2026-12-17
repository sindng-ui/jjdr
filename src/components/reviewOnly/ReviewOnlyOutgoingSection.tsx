import React, { useCallback, useMemo, useState } from "react";
import { GitPullRequest, Plus } from "lucide-react";
import type { ReviewRequestWithAssignments } from "../../types/domain";
import { ReviewOnlyOutgoingRow } from "./ReviewOnlyOutgoingRow";

interface ReviewOnlyOutgoingSectionProps {
  reviews: ReviewRequestWithAssignments[];
  hiddenCount: number;
  nowMs: number;
  onOpenManualReview: () => void;
  onRestoreHidden: () => void;
}

export const ReviewOnlyOutgoingSection = React.memo(
  function ReviewOnlyOutgoingSection({
    reviews,
    hiddenCount,
    nowMs,
    onOpenManualReview,
    onRestoreHidden,
  }: ReviewOnlyOutgoingSectionProps) {
    const [expandedId, setExpandedId] = useState<string | null>(null);

    const handleToggleExpand = useCallback((requestId: string) => {
      setExpandedId((prev) => (prev === requestId ? null : requestId));
    }, []);

    const hasMultipleRepos = useMemo(() => {
      const repos = new Set<string>();
      for (const item of reviews) {
        repos.add(item.request.repo_url.toLowerCase());
        if (repos.size > 1) return true;
      }
      return false;
    }, [reviews]);

    return (
      <section className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 px-1">
          <div
            className="inline-flex items-center gap-1.5 text-[11px] font-bold"
            style={{ color: "var(--text-muted)" }}
          >
            <GitPullRequest
              className="w-3.5 h-3.5"
              style={{ color: "var(--accent)" }}
            />
            <span>요청한 리뷰</span>
            <span
              className="font-mono-code text-[10.5px] tabular-nums"
              style={{ color: "var(--text-faint)" }}
            >
              {reviews.length}
            </span>
          </div>
          <div className="flex items-center gap-2 text-[10.5px]">
            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={onRestoreHidden}
                className="cursor-pointer hover:underline"
                style={{ color: "var(--text-faint)" }}
              >
                숨김 {hiddenCount}건 복원
              </button>
            )}
            <button
              type="button"
              onClick={onOpenManualReview}
              className="inline-flex items-center gap-0.5 font-semibold cursor-pointer hover:opacity-85"
              style={{ color: "var(--accent)" }}
            >
              <Plus className="w-3 h-3" />
              <span>요청</span>
            </button>
          </div>
        </div>

        {reviews.length === 0 ? (
          <div
            className="rounded-2xl px-3.5 py-3 text-[11.5px] flex items-center justify-between gap-2"
            style={{
              background: "var(--card-idle-bg)",
              border: "1px solid var(--divider)",
              color: "var(--text-muted)",
            }}
          >
            <span>진행 중인 내 오픈 PR 리뷰 요청이 없습니다.</span>
            <button
              type="button"
              onClick={onOpenManualReview}
              className="jjdr-pill px-2.5 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer shrink-0"
              style={{ color: "var(--accent)" }}
            >
              + 요청하기
            </button>
          </div>
        ) : (
          <div
            className="rounded-2xl overflow-hidden"
            style={{
              background: "var(--card-bg)",
              border: "1px solid var(--card-border)",
            }}
          >
            {reviews.map((item, idx) => (
              <ReviewOnlyOutgoingRow
                key={item.request.request_id}
                item={item}
                nowMs={nowMs}
                hasMultipleRepos={hasMultipleRepos}
                isExpanded={expandedId === item.request.request_id}
                hasTopDivider={idx > 0}
                onToggleExpand={handleToggleExpand}
              />
            ))}
          </div>
        )}
      </section>
    );
  }
);
