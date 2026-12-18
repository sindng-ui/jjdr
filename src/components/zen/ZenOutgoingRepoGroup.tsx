import React, { useMemo } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  GripVertical,
} from "lucide-react";
import type {
  ReviewModelTier,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import type { PendingAutoRerequest } from "../../utils/autoRerequest";
import type { OutgoingRepoGroup } from "../../utils/outgoingOpenPrs";
import {
  EMPTY_RUNNING_PR_WORKER_INDEX,
  findRunningWorkerForPr,
  type RunningPrWorkerIndex,
  type RunningPrWorktreeMatch,
} from "../../utils/prWorkingStatus";
import { PrWorkingSpinnerBadge } from "../shared/PrWorkingSpinnerBadge";
import { ZenMyOpenPrCard } from "./ZenMyOpenPrCard";
import { ZenOutgoingReviewCard } from "./ZenOutgoingReviewCard";

const EMPTY_PENDING_REREQUESTS: PendingAutoRerequest[] = [];

interface ZenOutgoingRepoGroupProps {
  group: OutgoingRepoGroup;
  index: number;
  totalRepos: number;
  isCollapsed: boolean;
  isDragging: boolean;
  isDropTarget: boolean;
  nowMs?: number;
  busyKey: string | null;
  pendingByPrKey: Record<string, PendingAutoRerequest[]>;
  forceOffersByPrKey?: Record<string, string[]>;
  runningPrWorkers?: RunningPrWorkerIndex;
  collapsedWorkingCount?: number;
  onOpenWorkingTerminal?: (match: RunningPrWorktreeMatch) => void;
  onToggleCollapse: (repoKey: string) => void;
  onMoveRepo: (repoKey: string, direction: "up" | "down") => void;
  onStartDrag: (repoKey: string, e: React.PointerEvent<HTMLElement>) => void;
  shouldSuppressClick: () => boolean;
  onReplaceOrAdd: (
    item: ReviewRequestWithAssignments,
    replaceReviewerId?: string,
    replaceRequestId?: string
  ) => void;
  onRerequest: (
    item: ReviewRequestWithAssignments,
    reviewerId: string,
    modelTier?: ReviewModelTier,
    force?: boolean
  ) => void;
  onRerequestAll?: (item: ReviewRequestWithAssignments, force?: boolean) => void;
  onCancel: (item: ReviewRequestWithAssignments, reviewerId: string) => void;
  onDismissCard: (item: ReviewRequestWithAssignments) => void;
  onRequestCommentFix: (item: ReviewRequestWithAssignments) => void;
  onFollowupPush?: (
    item: ReviewRequestWithAssignments,
    pending: PendingAutoRerequest
  ) => void;
  onCancelAutoRerequest?: (pendingId: string) => void;
}

export const ZenOutgoingRepoGroup = React.memo(function ZenOutgoingRepoGroup({
  group,
  index,
  totalRepos,
  isCollapsed,
  isDragging,
  isDropTarget,
  nowMs,
  busyKey,
  pendingByPrKey,
  forceOffersByPrKey,
  runningPrWorkers = EMPTY_RUNNING_PR_WORKER_INDEX,
  collapsedWorkingCount = 0,
  onOpenWorkingTerminal,
  onToggleCollapse,
  onMoveRepo,
  onStartDrag,
  shouldSuppressClick,
  onReplaceOrAdd,
  onRerequest,
  onRerequestAll,
  onCancel,
  onDismissCard,
  onRequestCommentFix,
  onFollowupPush,
  onCancelAutoRerequest,
}: ZenOutgoingRepoGroupProps) {
  const canReorder = totalRepos > 1;
  const { workingByPrKey, workingCount } = useMemo(() => {
    const map = new Map<string, RunningPrWorktreeMatch>();
    if (isCollapsed) {
      return { workingByPrKey: map, workingCount: collapsedWorkingCount };
    }
    if (runningPrWorkers.workers.length === 0) {
      return { workingByPrKey: map, workingCount: 0 };
    }
    for (const item of group.items) {
      const match =
        item.kind === "jjdr"
          ? findRunningWorkerForPr(runningPrWorkers, {
              repoUrl: item.repoUrl,
              prNumber: item.prNumber,
              headBranch: item.review.request.head_branch,
              projectIds: item.projectIds,
            })
          : findRunningWorkerForPr(runningPrWorkers, {
              repoUrl: item.repoUrl,
              prNumber: item.prNumber,
              headBranch: item.openPr.head_branch,
              projectIds: item.openPr.project_ids,
            });
      if (match) map.set(item.prKey, match);
    }
    return { workingByPrKey: map, workingCount: map.size };
  }, [collapsedWorkingCount, group.items, isCollapsed, runningPrWorkers]);

  const subParts: string[] = [];
  if (group.jjdrCount > 0) subParts.push(`리뷰중 ${group.jjdrCount}`);
  if (group.unrequestedCount > 0) subParts.push(`미요청 ${group.unrequestedCount}`);

  const handleHeaderClick = () => {
    if (shouldSuppressClick()) return;
    onToggleCollapse(group.repoKey);
  };

  const handleHeaderKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onToggleCollapse(group.repoKey);
    }
  };

  return (
    <div
      data-outgoing-repo-id={group.repoKey}
      className="rounded-2xl overflow-hidden transition-opacity"
      style={{
        background: "var(--card-bg)",
        border: `1px solid ${
          isDropTarget ? "var(--accent-border)" : "var(--card-border)"
        }`,
        opacity: isDragging ? 0.65 : 1,
      }}
    >
      <div
        onPointerDown={(e) => onStartDrag(group.repoKey, e)}
        className="px-3 py-2 flex items-center justify-between gap-2 select-none"
      >
        <div
          role="button"
          tabIndex={0}
          aria-expanded={!isCollapsed}
          onClick={handleHeaderClick}
          onKeyDown={handleHeaderKeyDown}
          title={`${group.ownerRepo} · 클릭하여 접기/펼치기${
            canReorder ? " · 드래그하여 순서 변경" : ""
          }`}
          className={`flex-1 min-w-0 flex items-center gap-1.5 text-left ${
            canReorder ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
          }`}
        >
          {canReorder && (
            <GripVertical
              className="w-3.5 h-3.5 shrink-0 opacity-50"
              style={{ color: "var(--text-muted)" }}
            />
          )}
          <span className="shrink-0" style={{ color: "var(--text-muted)" }}>
            {isCollapsed ? (
              <ChevronRight className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </span>
          {group.projectColor ? (
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ background: group.projectColor }}
            />
          ) : (
            <FolderGit2
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
          )}
          <span
            className="text-xs font-bold truncate"
            style={{ color: "var(--text-primary)" }}
          >
            {group.displayName}
          </span>
          <span
            className="text-[10.5px] font-mono-code px-1.5 py-0.2 rounded-full shrink-0"
            style={{
              background: "var(--pill-bg)",
              color: "var(--text-secondary)",
            }}
          >
            {group.items.length}
          </span>
          {workingCount > 0 && (
            <PrWorkingSpinnerBadge
              variant="repo_group"
              repoWorkingCount={workingCount}
            />
          )}
          {subParts.length > 0 && (
            <span
              className="text-[10px] font-mono-code truncate"
              style={{ color: "var(--text-faint)" }}
            >
              · {subParts.join(" · ")}
            </span>
          )}
        </div>

        {canReorder && (
          <div className="flex items-center gap-0.5 shrink-0" data-no-drag>
            <button
              type="button"
              data-no-drag
              disabled={index === 0}
              onClick={(e) => {
                e.stopPropagation();
                onMoveRepo(group.repoKey, "up");
              }}
              title="레포 위로 이동"
              className="p-1 rounded-full hover:bg-black/15 cursor-pointer disabled:opacity-25 disabled:cursor-default"
              style={{ color: "var(--text-muted)" }}
            >
              <ArrowUp className="w-3 h-3" />
            </button>
            <button
              type="button"
              data-no-drag
              disabled={index === totalRepos - 1}
              onClick={(e) => {
                e.stopPropagation();
                onMoveRepo(group.repoKey, "down");
              }}
              title="레포 아래로 이동"
              className="p-1 rounded-full hover:bg-black/15 cursor-pointer disabled:opacity-25 disabled:cursor-default"
              style={{ color: "var(--text-muted)" }}
            >
              <ArrowDown className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>

      {!isCollapsed && (
        <div
          className="p-2.5 space-y-2"
          style={{ borderTop: "1px solid var(--divider)" }}
        >
          {group.items.map((item) => {
            const workingMatch = workingByPrKey.get(item.prKey) ?? null;
            return item.kind === "jjdr" ? (
              <ZenOutgoingReviewCard
                key={item.prKey}
                item={item.review}
                nowMs={nowMs}
                hideRepoLabel
                hideDismissButton
                workingMatch={workingMatch}
                onOpenWorkingTerminal={onOpenWorkingTerminal}
                busyKey={
                  busyKey && busyKey.includes(item.review.request.request_id)
                    ? busyKey
                    : null
                }
                pendingRerequests={
                  pendingByPrKey[item.prKey] ?? EMPTY_PENDING_REREQUESTS
                }
                forceOfferReviewers={forceOffersByPrKey?.[item.prKey]}
                onReplaceOrAdd={onReplaceOrAdd}
                onRerequest={onRerequest}
                onRerequestAll={onRerequestAll}
                onCancel={onCancel}
                onDismissCard={onDismissCard}
                onRequestCommentFix={onRequestCommentFix}
                onFollowupPush={onFollowupPush}
                onCancelAutoRerequest={onCancelAutoRerequest}
              />
            ) : (
              <ZenMyOpenPrCard
                key={item.prKey}
                pr={item.openPr}
                nowMs={nowMs}
                workingMatch={workingMatch}
                onOpenWorkingTerminal={onOpenWorkingTerminal}
              />
            );
          })}
        </div>
      )}
    </div>
  );
});
