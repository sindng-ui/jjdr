import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Plus,
  Send,
} from "lucide-react";
import type {
  MyAuthoredOpenPr,
  ProjectConfig,
  ReviewModelTier,
  ReviewRequestWithAssignments,
} from "../../types/domain";
import {
  cancelAuthoredTeamReview,
  inspectPrForReviewRequest,
  listAuthoredTeamReviews,
  rerequestAuthoredTeamReview,
  sendTerminalKeys,
  sendTerminalText,
} from "../../services/tauriBridge";
import { rerequestAuthoredTeamReviews } from "../../services/tauriTeamBridge";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { useForceRerequestOffers } from "../../hooks/useForceRerequestOffers";
import {
  formatReviewRequestOutcomeToast,
  normalizeRepoKey,
} from "../../utils/teamReviews";
import {
  buildReviewFixQuickDispatchTargetFromPr,
  findActionableCommentReviewers,
  findWorktreeMatchForPr,
} from "../../utils/prWorktreeActions";
import {
  buildManualPushFollowupPrompt,
  type PendingAutoRerequest,
} from "../../utils/autoRerequest";
import {
  countMergedAllOpenPrs,
  matchProjectForRepo,
  type OutgoingPrScope,
} from "../../utils/outgoingOpenPrs";
import { useRunningPrWorkers } from "../../hooks/useRunningPrWorkers";
import {
  findRunningWorkerForPr,
  type RunningPrWorktreeMatch,
} from "../../utils/prWorkingStatus";
import {
  SlidingPillTabs,
  type SlidingPillOption,
} from "../shared/SlidingPillTabs";
import {
  groupOutgoingReviewsByStage,
  readOutgoingGroupsCollapsed,
  writeOutgoingGroupsCollapsed,
  type OutgoingGroupsCollapsedState,
  type OutgoingReviewGroupKey,
} from "../../utils/zenReviews";
import { ZenOutgoingAllPrsPanel } from "./ZenOutgoingAllPrsPanel";
import { ZenOutgoingReviewCard } from "./ZenOutgoingReviewCard";

const EMPTY_PENDING_REREQUESTS: PendingAutoRerequest[] = [];
const EMPTY_MY_OPEN_PRS: MyAuthoredOpenPr[] = [];
const EMPTY_FORCE_OFFERS_BY_PR: Record<string, string[]> = {};
let sessionOutgoingScope: OutgoingPrScope = "requested";

interface ZenOutgoingReviewsColumnProps {
  reviews: ReviewRequestWithAssignments[];
  allAuthoredReviews?: ReviewRequestWithAssignments[];
  myOpenPrs?: MyAuthoredOpenPr[];
  hiddenCount?: number;
  nowMs?: number;
  projects: ProjectConfig[];
  onOpenManualModal: () => void;
}

export const ZenOutgoingReviewsColumn = React.memo(
  function ZenOutgoingReviewsColumn({
    reviews,
    allAuthoredReviews,
    myOpenPrs = EMPTY_MY_OPEN_PRS,
    hiddenCount = 0,
    nowMs,
    projects,
    onOpenManualModal,
  }: ZenOutgoingReviewsColumnProps) {
    const showToast = useUiStore((s) => s.showToast);
    const setReviewPickerTarget = useUiStore((s) => s.setReviewPickerTarget);
    const dismissAuthoredReview = useUiStore((s) => s.dismissAuthoredReview);
    const clearDismissedAuthoredReviews = useUiStore(
      (s) => s.clearDismissedAuthoredReviews
    );
    const pendingAutoRerequests = useUiStore((s) => s.pendingAutoRerequests);
    const removePendingAutoRerequest = useUiStore(
      (s) => s.removePendingAutoRerequest
    );
    const updatePendingAutoRerequest = useUiStore(
      (s) => s.updatePendingAutoRerequest
    );
    const setAuthoredReviews = useAppStore((s) => s.setAuthoredReviews);
    const runningPrWorkers = useRunningPrWorkers(true);
    const {
      offers: forceOffers,
      markOffers: markForceOffers,
      clearOffers: clearForceOffers,
    } = useForceRerequestOffers();
    const [busyKey, setBusyKey] = useState<string | null>(null);
    const [scope, setScope] = useState<OutgoingPrScope>(
      () => sessionOutgoingScope
    );
    const [collapsedGroups, setCollapsedGroups] =
      useState<OutgoingGroupsCollapsedState>(() => readOutgoingGroupsCollapsed());
    const collapsedGroupsRef = useRef(collapsedGroups);
    collapsedGroupsRef.current = collapsedGroups;

    const handleChangeScope = useCallback((next: OutgoingPrScope) => {
      sessionOutgoingScope = next;
      setScope(next);
    }, []);

    const handleToggleGroup = useCallback((key: OutgoingReviewGroupKey) => {
      const prev = collapsedGroupsRef.current;
      const next = { ...prev, [key]: !prev[key] };
      collapsedGroupsRef.current = next;
      setCollapsedGroups(next);
      writeOutgoingGroupsCollapsed(next);
    }, []);

    const groupedReviews = useMemo(
      () => groupOutgoingReviewsByStage(reviews),
      [reviews]
    );

    const effectiveAllAuthored = allAuthoredReviews ?? reviews;
    const allOpenPrCount = useMemo(
      () => countMergedAllOpenPrs(effectiveAllAuthored, myOpenPrs),
      [effectiveAllAuthored, myOpenPrs]
    );

    const scopeOptions = useMemo<ReadonlyArray<SlidingPillOption<OutgoingPrScope>>>(
      () => [
        {
          value: "requested",
          label: (
            <span className="inline-flex items-center gap-1">
              <span>요청한 PR</span>
              <span className="font-mono-code text-[10px] opacity-75">{reviews.length}</span>
            </span>
          ),
          title: "jjdr로 리뷰 요청한 내 PR만 보기 (기본)",
        },
        {
          value: "all",
          label: (
            <span className="inline-flex items-center gap-1">
              <span>전체</span>
              <span className="font-mono-code text-[10px] opacity-75">{allOpenPrCount}</span>
            </span>
          ),
          title: "내가 만든 전체 오픈 PR을 Repo별로 묶어 보기",
        },
      ],
      [reviews.length, allOpenPrCount]
    );

    const pendingByPrKey = useMemo(() => {
      const grouped: Record<string, PendingAutoRerequest[]> = {};
      for (const item of Object.values(pendingAutoRerequests)) {
        const key = `${normalizeRepoKey(item.repoUrl)}#${item.prNumber}`;
        (grouped[key] ??= []).push(item);
      }
      return grouped;
    }, [pendingAutoRerequests]);

    const forceOffersByPrKey = useMemo(() => {
      const keys = Object.keys(forceOffers);
      if (keys.length === 0) return EMPTY_FORCE_OFFERS_BY_PR;
      const grouped: Record<string, string[]> = {};
      for (const k of keys) {
        const sep = k.lastIndexOf(":");
        if (sep <= 0) continue;
        const prKey = k.slice(0, sep);
        const rev = k.slice(sep + 1);
        if (rev) (grouped[prKey] ??= []).push(rev);
      }
      return grouped;
    }, [forceOffers]);

    const handleCancel = useCallback(
      async (item: ReviewRequestWithAssignments, reviewerId: string) => {
        const key = `cancel:${item.request.request_id}:${reviewerId}`;
        setBusyKey(key);
        try {
          await cancelAuthoredTeamReview(
            item.request.repo_url,
            item.request.pr_number,
            reviewerId
          );
          const refreshed = await listAuthoredTeamReviews();
          setAuthoredReviews(refreshed);
          showToast(
            `GitHub에서 @${reviewerId} 리뷰 요청을 제거했습니다`,
            "info",
            1800
          );
        } catch (err) {
          showToast(`제거 실패: ${String(err)}`, "error");
        } finally {
          setBusyKey(null);
        }
      },
      [setAuthoredReviews, showToast]
    );

    const handleRerequest = useCallback(
      async (
        item: ReviewRequestWithAssignments,
        reviewerId: string,
        modelTier?: ReviewModelTier,
        force = false
      ) => {
        const key = `rereq:${item.request.request_id}:${reviewerId}`;
        const prKey = `${normalizeRepoKey(item.request.repo_url)}#${item.request.pr_number}`;
        setBusyKey(key);
        try {
          const res = await rerequestAuthoredTeamReview(
            item.request.repo_url,
            item.request.pr_number,
            reviewerId,
            modelTier ?? null,
            force
          );
          if (res.reviewers_sent.length > 0) {
            clearForceOffers([
              ...res.reviewers_sent.map((r) => `${prKey}:${r.toLowerCase()}`),
              `${prKey}:__all__`,
            ]);
            useUiStore
              .getState()
              .undismissAuthoredReviewByPr(
                item.request.repo_url,
                item.request.pr_number
              );
            const refreshed = await listAuthoredTeamReviews();
            setAuthoredReviews(refreshed);
          }
          if (!force && res.skipped_reviewers.length > 0) {
            markForceOffers(
              res.skipped_reviewers.map((r) => `${prKey}:${r.toLowerCase()}`)
            );
          }
          const toast = formatReviewRequestOutcomeToast(
            item.request.pr_number,
            res.reviewers_sent,
            res.skipped_reviewers,
            {
              headShaShort: res.head_sha_short,
              isRerequest: true,
              tierByReviewer: modelTier ? { [reviewerId]: modelTier } : undefined,
              failedIds: res.failed_reviewers,
              warning: res.warning,
              canForceHint: !force && res.skipped_reviewers.length > 0,
            }
          );
          showToast(toast.message, toast.tone, toast.durationMs);
        } catch (err) {
          showToast(`재요청 실패: ${String(err)}`, "error", 3200);
        } finally {
          setBusyKey(null);
        }
      },
      [clearForceOffers, markForceOffers, setAuthoredReviews, showToast]
    );

    const handleRerequestAll = useCallback(
      async (item: ReviewRequestWithAssignments, force = false) => {
        if (item.assignments.length === 0) return;
        const key = `rereq-all:${item.request.request_id}`;
        const prKey = `${normalizeRepoKey(item.request.repo_url)}#${item.request.pr_number}`;
        setBusyKey(key);
        try {
          const reviewerIds = item.assignments.map((a) => a.reviewer_id);
          const tiers: Record<string, ReviewModelTier> = {};
          for (const a of item.assignments) {
            if (a.requested_tier) tiers[a.reviewer_id] = a.requested_tier;
          }
          const res = await rerequestAuthoredTeamReviews(
            item.request.repo_url,
            item.request.pr_number,
            reviewerIds,
            Object.keys(tiers).length > 0 ? tiers : null,
            force
          );
          if (res.reviewers_sent.length > 0) {
            clearForceOffers([
              ...res.reviewers_sent.map((r) => `${prKey}:${r.toLowerCase()}`),
              `${prKey}:__all__`,
            ]);
            useUiStore
              .getState()
              .undismissAuthoredReviewByPr(
                item.request.repo_url,
                item.request.pr_number
              );
            const refreshed = await listAuthoredTeamReviews();
            setAuthoredReviews(refreshed);
          }
          if (!force && res.skipped_reviewers.length > 0) {
            markForceOffers([
              ...res.skipped_reviewers.map((r) => `${prKey}:${r.toLowerCase()}`),
              `${prKey}:__all__`,
            ]);
          }
          const toast = formatReviewRequestOutcomeToast(
            item.request.pr_number,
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
          showToast(`전원 재요청 실패: ${String(err)}`, "error", 3200);
        } finally {
          setBusyKey(null);
        }
      },
      [clearForceOffers, markForceOffers, setAuthoredReviews, showToast]
    );

    const handleDismissCard = useCallback(
      (item: ReviewRequestWithAssignments) => {
        dismissAuthoredReview(item.request.request_id);
        showToast(
          `PR #${item.request.pr_number} 카드를 목록에서 숨겼습니다`,
          "info",
          1800
        );
      },
      [dismissAuthoredReview, showToast]
    );

    const handleReplaceOrAdd = useCallback(
      async (
        item: ReviewRequestWithAssignments,
        replaceReviewerId?: string,
        replaceRequestId?: string
      ) => {
        const project = matchProjectForRepo(item.request.repo_url, [], projects);
        const key = `pick:${item.request.request_id}:${replaceReviewerId ?? "add"}`;
        setBusyKey(key);
        try {
          const candidate = await inspectPrForReviewRequest({
            projectId: project?.id ?? "",
            worktreePath: project?.repo_path ?? "",
            prNumber: item.request.pr_number,
            prUrlHint: item.request.pr_url,
            manual: true,
          });
          setReviewPickerTarget({
            candidate,
            replaceRequestId: replaceReviewerId
              ? replaceRequestId ?? item.request.request_id
              : undefined,
            replaceReviewerId,
            maxReviewers: replaceReviewerId ? 1 : 4,
          });
        } catch (err) {
          showToast(`PR 조회 실패: ${String(err)}`, "error");
        } finally {
          setBusyKey(null);
        }
      },
      [projects, setReviewPickerTarget, showToast]
    );

    const handleRequestCommentFix = useCallback(
      (item: ReviewRequestWithAssignments) => {
        if (findActionableCommentReviewers(item.assignments).length === 0) return;
        const { computed, settings } = useAppStore.getState();
        const { target } = buildReviewFixQuickDispatchTargetFromPr(
          item,
          projects,
          computed.matrixLanes,
          computed.allSessions,
          settings.team?.comment_fix_prompt_template
        );
        useUiStore.getState().openQuickDispatch(target);
      },
      [projects]
    );

    const handleOpenWorkingTerminal = useCallback(
      (match: RunningPrWorktreeMatch) => {
        const ui = useUiStore.getState();
        if (
          ui.selectedProjectId &&
          match.projectId &&
          ui.selectedProjectId !== match.projectId
        ) {
          ui.setSelectedProjectId(null);
        }
        if (ui.searchQuery) ui.setSearchQuery("");
        if (ui.activeGroup !== "All") ui.setActiveGroup("All");
        ui.setViewMode("radar");
        ui.selectCardAndAttach({
          cardKey: match.cardKey,
          address: match.session.address,
          attach: true,
          remember: true,
          focusTerminal: true,
        });
      },
      []
    );

    const handleCancelAutoRerequest = useCallback(
      (pendingId: string) => {
        removePendingAutoRerequest(pendingId);
        showToast("Push 후 자동 재리뷰 예약을 취소했습니다", "info", 1800);
      },
      [removePendingAutoRerequest, showToast]
    );

    const handleFollowupPush = useCallback(
      async (
        item: ReviewRequestWithAssignments,
        pending: PendingAutoRerequest
      ) => {
        const followupPrompt = buildManualPushFollowupPrompt(
          item.request.head_branch,
          item.request.pr_number
        );
        const { computed } = useAppStore.getState();
        const match = findWorktreeMatchForPr(
          item.request.repo_url,
          item.request.head_branch,
          computed.matrixLanes,
          computed.allSessions
        );
        if (match?.session) {
          try {
            await sendTerminalText(match.session.address, followupPrompt, true);
            await new Promise<void>((resolve) => setTimeout(resolve, 90));
            await sendTerminalKeys(match.session.address, ["enter"]);
            useUiStore.getState().recordTerminalSubmit(match.session.address);
            updatePendingAutoRerequest(pending.id, {
              state: "waiting",
              terminalAddress: match.session.address,
              worktreePath: match.worktreePath,
              statusDetail: null,
            });
            showToast(
              `PR #${item.request.pr_number} · ${match.session.agentLabel || "AI"}에게 commit & push 재요청을 보냈습니다`,
              "success",
              2600
            );
            return;
          } catch (err) {
            showToast(`Push 재요청 실패: ${String(err)}`, "error", 3000);
          }
        }
        const project = match?.projectId
          ? projects.find((p) => p.id === match.projectId) ?? null
          : matchProjectForRepo(item.request.repo_url, [], projects);
        useUiStore.getState().openQuickDispatch({
          projectId: project?.id ?? undefined,
          worktreePath: pending.worktreePath ?? match?.worktreePath ?? undefined,
          initialPrompt: followupPrompt,
          heading: `PR #${item.request.pr_number} Push 완료 요청 (@${pending.reviewerId})`,
        });
      },
      [projects, showToast, updatePendingAutoRerequest]
    );

    return (
      <section className="flex flex-col min-h-0 rounded-2xl overflow-hidden jjdr-tray">
        <div
          className="px-4 py-2.5 flex items-center justify-between gap-2 flex-wrap shrink-0"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Send
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="text-xs font-bold truncate"
              style={{ color: "var(--text-primary)" }}
            >
              My Open PRs
            </span>
            <SlidingPillTabs
              size="xs"
              className="shrink-0"
              options={scopeOptions}
              value={scope}
              onChange={handleChangeScope}
            />
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {scope === "requested" && hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  clearDismissedAuthoredReviews();
                  showToast(
                    `숨겨둔 PR ${hiddenCount}건을 다시 표시합니다`,
                    "info",
                    1800
                  );
                }}
                title="목록에서 숨긴(Dismiss) 내 오픈 PR 카드를 모두 복원"
                className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer"
                style={{ color: "var(--warn-fg)" }}
              >
                <span>숨김 {hiddenCount}건 복구</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenManualModal}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{ color: "var(--accent)" }}
            >
              <Plus className="w-3 h-3" />
              <span>Request</span>
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5">
          {scope === "all" ? (
            <ZenOutgoingAllPrsPanel
              allAuthoredReviews={effectiveAllAuthored}
              myOpenPrs={myOpenPrs}
              projects={projects}
              nowMs={nowMs}
              busyKey={busyKey}
              pendingByPrKey={pendingByPrKey}
              forceOffersByPrKey={forceOffersByPrKey}
              runningPrWorkers={runningPrWorkers}
              onOpenWorkingTerminal={handleOpenWorkingTerminal}
              onReplaceOrAdd={handleReplaceOrAdd}
              onRerequest={handleRerequest}
              onRerequestAll={handleRerequestAll}
              onCancel={handleCancel}
              onDismissCard={handleDismissCard}
              onRequestCommentFix={handleRequestCommentFix}
              onFollowupPush={handleFollowupPush}
              onCancelAutoRerequest={handleCancelAutoRerequest}
            />
          ) : reviews.length === 0 ? (
            <div className="py-10 px-4 text-center space-y-2.5">
              <p
                className="text-xs font-semibold"
                style={{ color: "var(--text-secondary)" }}
              >
                jjdr로 리뷰 요청한 내 PR이 없습니다
              </p>
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                상단 [+ Request Review] 버튼으로 내 오픈 PR 중 원하는 PR을
                선택해 리뷰를 요청할 수 있습니다.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {groupedReviews.map((group) => {
                const isCollapsed = collapsedGroups[group.key];
                const toneColor =
                  group.tone === "action"
                    ? "var(--action-fg)"
                    : group.tone === "run"
                    ? "var(--run-fg)"
                    : "var(--ready-fg)";
                const toneSoft =
                  group.tone === "action"
                    ? "var(--action-soft)"
                    : group.tone === "run"
                    ? "var(--run-soft)"
                    : "var(--ready-soft)";
                const toneBorder =
                  group.tone === "action"
                    ? "var(--action-border)"
                    : group.tone === "run"
                    ? "var(--run-border)"
                    : "var(--ready-border)";
                const stageSubtitle =
                  group.key === "waiting"
                    ? "리뷰어 응답 대기"
                    : group.key === "action_needed"
                    ? "코멘트·수정 요청 도착"
                    : "승인 완료 · 대기 없음";
                const StageIcon =
                  group.key === "waiting"
                    ? Clock
                    : group.key === "action_needed"
                    ? AlertCircle
                    : CheckCircle2;
                return (
                  <section
                    key={group.key}
                    className="rounded-2xl overflow-hidden"
                    style={{
                      background: "var(--card-idle-bg)",
                      border: `1px solid ${toneBorder}`,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleGroup(group.key)}
                      title={group.description}
                      className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left transition-colors cursor-pointer"
                      style={{
                        background: toneSoft,
                        borderBottom: !isCollapsed
                          ? `1px solid ${toneBorder}`
                          : undefined,
                      }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {isCollapsed ? (
                          <ChevronRight
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: toneColor }}
                          />
                        ) : (
                          <ChevronDown
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: toneColor }}
                          />
                        )}
                        <span
                          className="w-5 h-5 rounded-full inline-flex items-center justify-center shrink-0"
                          style={{
                            background: "var(--modal-bg)",
                            border: `1px solid ${toneBorder}`,
                            color: toneColor,
                          }}
                        >
                          <StageIcon className="w-3 h-3" />
                        </span>
                        <span
                          className="text-xs font-extrabold tracking-tight shrink-0"
                          style={{ color: toneColor }}
                        >
                          {group.label}
                        </span>
                        <span
                          className="text-[10.5px] truncate hidden sm:inline"
                          style={{ color: "var(--text-muted)" }}
                        >
                          · {stageSubtitle}
                        </span>
                      </div>
                      <span
                        className="px-2 py-0.5 rounded-full text-[11px] font-mono-code font-bold shrink-0 tabular-nums"
                        style={{
                          background: "var(--modal-bg)",
                          border: `1px solid ${toneBorder}`,
                          color: toneColor,
                        }}
                      >
                        {group.items.length}
                      </span>
                    </button>

                    {!isCollapsed && (
                      <div className="p-2.5 space-y-2.5">
                        {group.items.map((item) => {
                          const prKey = `${normalizeRepoKey(item.request.repo_url)}#${item.request.pr_number}`;
                          const workingMatch = findRunningWorkerForPr(
                            runningPrWorkers,
                            {
                              repoUrl: item.request.repo_url,
                              prNumber: item.request.pr_number,
                              headBranch: item.request.head_branch,
                            }
                          );
                          return (
                            <ZenOutgoingReviewCard
                              key={item.request.request_id}
                              item={item}
                              nowMs={nowMs}
                              busyKey={
                                busyKey &&
                                busyKey.includes(item.request.request_id)
                                  ? busyKey
                                  : null
                              }
                              workingMatch={workingMatch}
                              onOpenWorkingTerminal={handleOpenWorkingTerminal}
                              pendingRerequests={
                                pendingByPrKey[prKey] ?? EMPTY_PENDING_REREQUESTS
                              }
                              forceOfferReviewers={forceOffersByPrKey[prKey]}
                              onReplaceOrAdd={handleReplaceOrAdd}
                              onRerequest={handleRerequest}
                              onRerequestAll={handleRerequestAll}
                              onCancel={handleCancel}
                              onDismissCard={handleDismissCard}
                              onRequestCommentFix={handleRequestCommentFix}
                              onFollowupPush={handleFollowupPush}
                              onCancelAutoRerequest={handleCancelAutoRerequest}
                            />
                          );
                        })}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      </section>
    );
  }
);
