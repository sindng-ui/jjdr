import React, { useCallback, useMemo, useRef, useState } from "react";
import { ArrowUpDown, ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import type {
  MyAuthoredOpenPr,
  ProjectConfig,
  ReviewModelTier,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import { usePointerReorder } from "../../hooks/usePointerReorder";
import type { PendingAutoRerequest } from "../../utils/autoRerequest";
import {
  capCollapsedRepos,
  groupOutgoingPrsByRepo,
  mergeManualRepoOrder,
  mergeOutgoingAndOpenPrs,
  moveRepoInOrder,
  OUTGOING_REPO_SORT_OPTIONS,
  readOutgoingPrsViewPrefs,
  sortOutgoingRepoGroups,
  writeOutgoingPrsViewPrefs,
  type OutgoingPrsViewPrefs,
  type OutgoingRepoSortMode,
} from "../../utils/outgoingOpenPrs";
import {
  EMPTY_RUNNING_PR_WORKER_INDEX,
  findRunningWorkerForPr,
  type RunningPrWorkerIndex,
  type RunningPrWorktreeMatch,
} from "../../utils/prWorkingStatus";
import { ZenOutgoingRepoGroup } from "./ZenOutgoingRepoGroup";

const EMPTY_PENDING_BY_PR_KEY: Record<string, PendingAutoRerequest[]> = {};
const EMPTY_FORCE_OFFERS_BY_PR: Record<string, string[]> = {};

interface ZenOutgoingAllPrsPanelProps {
  allAuthoredReviews: ReviewRequestWithAssignments[];
  myOpenPrs: MyAuthoredOpenPr[];
  projects: ProjectConfig[];
  nowMs?: number;
  busyKey: string | null;
  pendingByPrKey: Record<string, PendingAutoRerequest[]>;
  forceOffersByPrKey?: Record<string, string[]>;
  runningPrWorkers?: RunningPrWorkerIndex;
  onOpenWorkingTerminal?: (match: RunningPrWorktreeMatch) => void;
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

export const ZenOutgoingAllPrsPanel = React.memo(
  function ZenOutgoingAllPrsPanel({
    allAuthoredReviews,
    myOpenPrs,
    projects,
    nowMs,
    busyKey,
    pendingByPrKey,
    forceOffersByPrKey = EMPTY_FORCE_OFFERS_BY_PR,
    runningPrWorkers = EMPTY_RUNNING_PR_WORKER_INDEX,
    onOpenWorkingTerminal,
    onReplaceOrAdd,
    onRerequest,
    onRerequestAll,
    onCancel,
    onDismissCard,
    onRequestCommentFix,
    onFollowupPush,
    onCancelAutoRerequest,
  }: ZenOutgoingAllPrsPanelProps) {
    const [prefs, setPrefs] = useState<OutgoingPrsViewPrefs>(() =>
      readOutgoingPrsViewPrefs()
    );
    const prefsRef = useRef(prefs);
    prefsRef.current = prefs;
    const listRef = useRef<HTMLDivElement>(null);

    const updatePrefs = useCallback(
      (updater: (prev: OutgoingPrsViewPrefs) => OutgoingPrsViewPrefs) => {
        const next = updater(prefsRef.current);
        prefsRef.current = next;
        setPrefs(next);
        writeOutgoingPrsViewPrefs(next);
      },
      []
    );

    const mergedItems = useMemo(
      () => mergeOutgoingAndOpenPrs(allAuthoredReviews, myOpenPrs),
      [allAuthoredReviews, myOpenPrs]
    );

    const grouped = useMemo(
      () => groupOutgoingPrsByRepo(mergedItems, projects),
      [mergedItems, projects]
    );

    const sortedGroups = useMemo(
      () =>
        sortOutgoingRepoGroups(grouped, prefs.repoSort, prefs.manualRepoOrder),
      [grouped, prefs.repoSort, prefs.manualRepoOrder]
    );

    const repoKeys = useMemo(
      () => sortedGroups.map((g) => g.repoKey),
      [sortedGroups]
    );
    const repoKeysRef = useRef(repoKeys);
    repoKeysRef.current = repoKeys;

    const allCollapsed = useMemo(
      () =>
        sortedGroups.length > 0 &&
        sortedGroups.every((g) => Boolean(prefs.collapsedRepos[g.repoKey])),
      [sortedGroups, prefs.collapsedRepos]
    );

    const busyRepoKey = useMemo(() => {
      if (!busyKey) return null;
      for (const group of sortedGroups) {
        for (const item of group.items) {
          if (
            item.kind === "jjdr" &&
            busyKey.includes(item.review.request.request_id)
          ) {
            return group.repoKey;
          }
        }
      }
      return null;
    }, [busyKey, sortedGroups]);

    const handleReorderRepos = useCallback(
      (nextVisibleKeys: string[]) => {
        updatePrefs((prev) => ({
          ...prev,
          repoSort: "custom",
          manualRepoOrder: mergeManualRepoOrder(
            nextVisibleKeys,
            prev.manualRepoOrder
          ),
        }));
      },
      [updatePrefs]
    );

    const { draggingId, overId, startDrag, shouldSuppressClick } =
      usePointerReorder({
        ids: repoKeys,
        containerRef: listRef,
        onReorder: handleReorderRepos,
        disabled: sortedGroups.length <= 1,
        itemAttribute: "data-outgoing-repo-id",
        allowSelfButton: false,
      });

    const handleMoveRepo = useCallback(
      (repoKey: string, direction: "up" | "down") => {
        const nextVisible = moveRepoInOrder(
          repoKeysRef.current,
          repoKey,
          direction
        );
        handleReorderRepos(nextVisible);
      },
      [handleReorderRepos]
    );

    const handleChangeSort = useCallback(
      (e: React.ChangeEvent<HTMLSelectElement>) => {
        const nextSort = e.target.value as OutgoingRepoSortMode;
        updatePrefs((prev) => ({ ...prev, repoSort: nextSort }));
      },
      [updatePrefs]
    );

    const handleToggleCollapse = useCallback(
      (repoKey: string) => {
        updatePrefs((prev) => {
          const nextCollapsed = { ...prev.collapsedRepos };
          if (nextCollapsed[repoKey]) {
            delete nextCollapsed[repoKey];
          } else {
            nextCollapsed[repoKey] = true;
          }
          return {
            ...prev,
            collapsedRepos: capCollapsedRepos(nextCollapsed),
          };
        });
      },
      [updatePrefs]
    );

    const handleToggleCollapseAll = useCallback(() => {
      const visibleKeys = repoKeysRef.current;
      if (visibleKeys.length === 0) return;
      updatePrefs((prev) => {
        const everyCollapsed = visibleKeys.every((k) =>
          Boolean(prev.collapsedRepos[k])
        );
        const nextCollapsed = { ...prev.collapsedRepos };
        if (everyCollapsed) {
          for (const k of visibleKeys) delete nextCollapsed[k];
        } else {
          for (const k of visibleKeys) nextCollapsed[k] = true;
        }
        return {
          ...prev,
          collapsedRepos: capCollapsedRepos(nextCollapsed),
        };
      });
    }, [updatePrefs]);

    if (sortedGroups.length === 0) {
      return (
        <div className="py-10 px-4 text-center space-y-2.5">
          <p
            className="text-xs font-semibold"
            style={{ color: "var(--text-secondary)" }}
          >
            열려 있는 내 오픈 PR이 없습니다
          </p>
          <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
            GitHub ETag 폴링으로 감시 중인 레포에서 내가 만든 오픈 PR이 감지되면
            Repo별로 표시됩니다.
          </p>
        </div>
      );
    }

    return (
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap px-0.5">
          <span
            className="text-[11px] font-mono-code"
            style={{ color: "var(--text-muted)" }}
          >
            {sortedGroups.length}개 Repo · {mergedItems.length}개 PR
          </span>
          <div className="flex items-center gap-1.5">
            <label
              className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px]"
              style={{ color: "var(--text-secondary)" }}
              title="Repo 정렬 기준 선택 (드래그 또는 ↑↓ 버튼 이동 시 수동 순서로 자동 전환)"
            >
              <ArrowUpDown className="w-3 h-3 shrink-0" />
              <select
                value={prefs.repoSort}
                onChange={handleChangeSort}
                className="bg-transparent text-[10.5px] font-semibold focus:outline-none cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                {OUTGOING_REPO_SORT_OPTIONS.map((opt) => (
                  <option
                    key={opt.value}
                    value={opt.value}
                    style={{
                      background: "var(--card-bg)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={handleToggleCollapseAll}
              title={
                allCollapsed
                  ? "모든 Repo 그룹 펼치기"
                  : "모든 Repo 그룹 접기"
              }
              className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              {allCollapsed ? (
                <>
                  <ChevronsUpDown className="w-3 h-3" />
                  <span>모두 펼치기</span>
                </>
              ) : (
                <>
                  <ChevronsDownUp className="w-3 h-3" />
                  <span>모두 접기</span>
                </>
              )}
            </button>
          </div>
        </div>

        <div ref={listRef} className="space-y-2.5">
          {sortedGroups.map((group, idx) => {
            const isCollapsed = Boolean(prefs.collapsedRepos[group.repoKey]);
            let collapsedWorkingCount = 0;
            if (isCollapsed && runningPrWorkers.workers.length > 0) {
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
                if (match) collapsedWorkingCount += 1;
              }
            }
            return (
              <ZenOutgoingRepoGroup
                key={group.repoKey}
                group={group}
                index={idx}
                totalRepos={sortedGroups.length}
                isCollapsed={isCollapsed}
                isDragging={draggingId === group.repoKey}
                isDropTarget={
                  overId === group.repoKey &&
                  draggingId !== null &&
                  draggingId !== group.repoKey
                }
                nowMs={isCollapsed ? undefined : nowMs}
                busyKey={
                  !isCollapsed && busyRepoKey === group.repoKey ? busyKey : null
                }
                pendingByPrKey={
                  isCollapsed ? EMPTY_PENDING_BY_PR_KEY : pendingByPrKey
                }
                forceOffersByPrKey={
                  isCollapsed ? EMPTY_FORCE_OFFERS_BY_PR : forceOffersByPrKey
                }
                runningPrWorkers={
                  isCollapsed ? EMPTY_RUNNING_PR_WORKER_INDEX : runningPrWorkers
                }
                collapsedWorkingCount={isCollapsed ? collapsedWorkingCount : 0}
                onOpenWorkingTerminal={onOpenWorkingTerminal}
                onToggleCollapse={handleToggleCollapse}
                onMoveRepo={handleMoveRepo}
                onStartDrag={startDrag}
                shouldSuppressClick={shouldSuppressClick}
                onReplaceOrAdd={onReplaceOrAdd}
                onRerequest={onRerequest}
                onRerequestAll={onRerequestAll}
                onCancel={onCancel}
                onDismissCard={onDismissCard}
                onRequestCommentFix={onRequestCommentFix}
                onFollowupPush={onFollowupPush}
                onCancelAutoRerequest={onCancelAutoRerequest}
              />
            );
          })}
        </div>
      </div>
    );
  }
);
