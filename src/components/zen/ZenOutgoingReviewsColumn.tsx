import React, { useCallback, useMemo, useState } from "react";
import { Plus, Send } from "lucide-react";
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
import {
  SlidingPillTabs,
  type SlidingPillOption,
} from "../shared/SlidingPillTabs";
import { ZenOutgoingAllPrsPanel } from "./ZenOutgoingAllPrsPanel";
import { ZenOutgoingReviewCard } from "./ZenOutgoingReviewCard";

const EMPTY_PENDING_REREQUESTS: PendingAutoRerequest[] = [];
const EMPTY_MY_OPEN_PRS: MyAuthoredOpenPr[] = [];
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
    const [busyKey, setBusyKey] = useState<string | null>(null);
    const [scope, setScope] = useState<OutgoingPrScope>(
      () => sessionOutgoingScope
    );

    const handleChangeScope = useCallback((next: OutgoingPrScope) => {
      sessionOutgoingScope = next;
      setScope(next);
    }, []);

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
        modelTier?: ReviewModelTier
      ) => {
        const key = `rereq:${item.request.request_id}:${reviewerId}`;
        setBusyKey(key);
        try {
          const res = await rerequestAuthoredTeamReview(
            item.request.repo_url,
            item.request.pr_number,
            reviewerId,
            modelTier ?? null
          );
          if (res.reviewers_sent.length > 0) {
            useUiStore
              .getState()
              .undismissAuthoredReviewByPr(
                item.request.repo_url,
                item.request.pr_number
              );
            const refreshed = await listAuthoredTeamReviews();
            setAuthoredReviews(refreshed);
          }
          const toast = formatReviewRequestOutcomeToast(
            item.request.pr_number,
            res.reviewers_sent,
            res.skipped_reviewers,
            {
              headShaShort: res.head_sha_short,
              isRerequest: true,
              tierByReviewer: modelTier ? { [reviewerId]: modelTier } : undefined,
            }
          );
          showToast(toast.message, toast.tone, toast.durationMs);
        } catch (err) {
          showToast(`재요청 실패: ${String(err)}`, "error", 3200);
        } finally {
          setBusyKey(null);
        }
      },
      [setAuthoredReviews, showToast]
    );

    const handleRerequestAll = useCallback(
      async (item: ReviewRequestWithAssignments) => {
        if (item.assignments.length === 0) return;
        const key = `rereq-all:${item.request.request_id}`;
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
            Object.keys(tiers).length > 0 ? tiers : null
          );
          if (res.reviewers_sent.length > 0) {
            useUiStore
              .getState()
              .undismissAuthoredReviewByPr(
                item.request.repo_url,
                item.request.pr_number
              );
            const refreshed = await listAuthoredTeamReviews();
            setAuthoredReviews(refreshed);
          }
          const toast = formatReviewRequestOutcomeToast(
            item.request.pr_number,
            res.reviewers_sent,
            res.skipped_reviewers,
            {
              headShaShort: res.head_sha_short,
              isRerequest: true,
            }
          );
          showToast(toast.message, toast.tone, toast.durationMs);
        } catch (err) {
          showToast(`전원 재요청 실패: ${String(err)}`, "error", 3200);
        } finally {
          setBusyKey(null);
        }
      },
      [setAuthoredReviews, showToast]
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
            <div className="space-y-2.5">
              {reviews.map((item) => {
                const prKey = `${normalizeRepoKey(item.request.repo_url)}#${item.request.pr_number}`;
                return (
                  <ZenOutgoingReviewCard
                    key={item.request.request_id}
                    item={item}
                    nowMs={nowMs}
                    busyKey={
                      busyKey && busyKey.includes(item.request.request_id)
                        ? busyKey
                        : null
                    }
                    pendingRerequests={
                      pendingByPrKey[prKey] ?? EMPTY_PENDING_REREQUESTS
                    }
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
        </div>
      </section>
    );
  }
);
