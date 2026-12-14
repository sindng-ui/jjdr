import React, { useMemo } from "react";
import { ChevronDown, ChevronRight, GitPullRequest } from "lucide-react";
import { useUiStore } from "../../store/useUiStore";
import { RadarWorktreeRow } from "./RadarWorktreeRow";
import {
  AUTO_REVIEW_NEST_ID,
  type RadarAutoReviewItem,
} from "../../utils/radarAutoReview";

interface RadarAutoReviewNestProps {
  items: RadarAutoReviewItem[];
}

/**
 * Dedicated top-level Radar container for incoming PR auto-review worktrees requested by teammates.
 * Renders nothing when empty (`items.length === 0`).
 */
export const RadarAutoReviewNest = React.memo(function RadarAutoReviewNest({
  items,
}: RadarAutoReviewNestProps) {
  const collapsed = useUiStore(
    (s) => Boolean(s.collapsedProjects[AUTO_REVIEW_NEST_ID])
  );
  const toggleProjectCollapsed = useUiStore((s) => s.toggleProjectCollapsed);

  const counts = useMemo(() => {
    let needs = 0;
    let ready = 0;
    let running = 0;
    for (const item of items) {
      for (const s of item.cell.sessions) {
        if (s.bucket === "needs_you") needs++;
        else if (s.bucket === "ready") ready++;
        else if (s.bucket === "running") running++;
      }
    }
    return { needs, ready, running };
  }, [items]);

  if (items.length === 0) return null;

  return (
    <section
      className="jjdr-tray rounded-[20px] p-3 flex flex-col gap-1.5"
      style={{
        border: "1px solid var(--accent-border)",
      }}
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <button
          type="button"
          onClick={() => toggleProjectCollapsed(AUTO_REVIEW_NEST_ID)}
          className="flex items-center gap-2 min-w-0 cursor-pointer text-left"
        >
          {collapsed ? (
            <ChevronRight
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent-fg)" }}
            />
          ) : (
            <ChevronDown
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent-fg)" }}
            />
          )}
          <GitPullRequest
            className="w-4 h-4 shrink-0"
            style={{ color: "var(--accent-fg)" }}
          />
          <span
            className="text-[14px] font-bold tracking-tight truncate"
            style={{ color: "var(--text-primary)" }}
          >
            PR Auto-Reviews
          </span>
          <span
            className="text-[11px] font-mono-code px-1.5 py-0.5 rounded-full"
            style={{
              background: "var(--accent-soft)",
              color: "var(--accent-fg)",
            }}
          >
            {items.length}
          </span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0 text-[10px] font-mono-code">
          {counts.needs > 0 && (
            <span
              className="px-1.5 py-0.5 rounded-full font-bold"
              style={{
                background: "var(--action-soft)",
                color: "var(--action-fg)",
              }}
            >
              {counts.needs} 승인
            </span>
          )}
          {counts.ready > 0 && (
            <span
              className="px-1.5 py-0.5 rounded-full font-bold"
              style={{
                background: "var(--ready-soft)",
                color: "var(--ready-fg)",
              }}
            >
              {counts.ready} 완료
            </span>
          )}
          {counts.running > 0 && (
            <span
              className="px-1.5 py-0.5 rounded-full font-semibold"
              style={{
                background: "var(--run-soft)",
                color: "var(--run-fg)",
              }}
            >
              {counts.running} 진행
            </span>
          )}
        </div>
      </div>

      {!collapsed && (
        <div className="flex flex-col gap-1 pl-1">
          {items.map((item) => (
            <RadarWorktreeRow
              key={`${item.project.id}::${item.cell.worktree.path}`}
              project={item.project}
              worktree={item.cell.worktree}
              sessions={item.cell.sessions}
              autoReviewJob={item.job}
              showProjectBadge
              unreorderable
            />
          ))}
        </div>
      )}
    </section>
  );
});
