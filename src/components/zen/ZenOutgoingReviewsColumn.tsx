import React, { useCallback, useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Plus,
  Send,
  Trash2,
} from "lucide-react";
import type {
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
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  normalizeRepoKey,
  REVIEW_MODEL_TIER_META,
} from "../../utils/teamReviews";
import {
  buildReviewCommentFixPrompt,
  findLatestActionableCommentReviewer,
  findWorktreeMatchForPr,
} from "../../utils/prWorktreeActions";
import {
  buildManualPushFollowupPrompt,
  type PendingAutoRerequest,
} from "../../utils/autoRerequest";
import { ZenOutgoingReviewCard } from "./ZenOutgoingReviewCard";

const EMPTY_PENDING_REREQUESTS: PendingAutoRerequest[] = [];

interface ZenOutgoingReviewsColumnProps {
  activeReviews: ReviewRequestWithAssignments[];
  completedReviews: ReviewRequestWithAssignments[];
  completedTodayCount: number;
  historyOpen: boolean;
  onToggleHistory: () => void;
  projects: ProjectConfig[];
  onOpenManualModal: () => void;
}

function findProjectForReview(
  item: ReviewRequestWithAssignments,
  projects: ProjectConfig[]
): ProjectConfig | null {
  const normRepo = normalizeRepoKey(item.request.repo_url);
  const repoLeaf = normRepo.split("/").pop() ?? "";
  if (!repoLeaf) return null;
  return (
    projects.find(
      (p) =>
        p.name.toLowerCase() === repoLeaf ||
        p.repo_path.toLowerCase().endsWith(`/${repoLeaf}`) ||
        p.repo_path.toLowerCase().endsWith(`\\${repoLeaf}`)
    ) ?? null
  );
}

export const ZenOutgoingReviewsColumn = React.memo(
  function ZenOutgoingReviewsColumn({
    activeReviews,
    completedReviews,
    completedTodayCount,
    historyOpen,
    onToggleHistory,
    projects,
    onOpenManualModal,
  }: ZenOutgoingReviewsColumnProps) {
    const showToast = useUiStore((s) => s.showToast);
    const setReviewPickerTarget = useUiStore((s) => s.setReviewPickerTarget);
    const dismissAuthoredReview = useUiStore((s) => s.dismissAuthoredReview);
    const pendingAutoRerequests = useUiStore((s) => s.pendingAutoRerequests);
    const removePendingAutoRerequest = useUiStore(
      (s) => s.removePendingAutoRerequest
    );
    const updatePendingAutoRerequest = useUiStore(
      (s) => s.updatePendingAutoRerequest
    );
    const setAuthoredReviews = useAppStore((s) => s.setAuthoredReviews);
    const [busyKey, setBusyKey] = useState<string | null>(null);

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
          await rerequestAuthoredTeamReview(
            item.request.repo_url,
            item.request.pr_number,
            reviewerId,
            modelTier ?? null
          );
          useUiStore
            .getState()
            .undismissAuthoredReviewByPr(
              item.request.repo_url,
              item.request.pr_number
            );
          const refreshed = await listAuthoredTeamReviews();
          setAuthoredReviews(refreshed);
          const tierLabel = modelTier
            ? ` (${REVIEW_MODEL_TIER_META[modelTier].label})`
            : "";
          showToast(
            `PR #${item.request.pr_number} · @${reviewerId}${tierLabel} 리뷰 재요청 완료`,
            "success",
            2200
          );
        } catch (err) {
          showToast(`재요청 실패: ${String(err)}`, "error", 3200);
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

    const handleClearCompleted = (e: React.MouseEvent) => {
      e.stopPropagation();
      if (completedReviews.length === 0) return;
      const ids = completedReviews.map((item) => item.request.request_id);
      dismissAuthoredReview(ids);
      showToast(
        `완료된 PR 리뷰 카드 ${ids.length}건을 숨겼습니다`,
        "info",
        1800
      );
    };

    const handleReplaceOrAdd = useCallback(
      async (
        item: ReviewRequestWithAssignments,
        replaceReviewerId?: string,
        replaceRequestId?: string
      ) => {
        const project = findProjectForReview(item, projects);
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
        const reviewer = findLatestActionableCommentReviewer(item.assignments);
        if (!reviewer) return;
        const { computed } = useAppStore.getState();
        const match = findWorktreeMatchForPr(
          item.request.repo_url,
          item.request.head_branch,
          computed.matrixLanes,
          computed.allSessions
        );
        const project = match?.projectId
          ? projects.find((p) => p.id === match.projectId) ?? null
          : findProjectForReview(item, projects);
        const commentFixTemplate =
          useAppStore.getState().settings.team?.comment_fix_prompt_template;
        const repoName =
          project?.name ??
          (item.request.repo_url.split("/").pop() || item.request.repo_url);
        const prompt = buildReviewCommentFixPrompt(
          item.request.pr_number,
          item.request.pr_url,
          reviewer.reviewer_id,
          {
            template: commentFixTemplate,
            prTitle: item.request.pr_title,
            headBranch: item.request.head_branch,
            baseBranch: item.request.base_branch,
            repoName,
          }
        );
        useUiStore.getState().openQuickDispatch({
          projectId: project?.id ?? undefined,
          worktreePath: match?.worktreePath ?? undefined,
          initialPrompt: prompt,
          heading: `PR #${item.request.pr_number} 리뷰 코멘트 반영 (@${reviewer.reviewer_id})`,
          reviewFixContext: {
            repoUrl: item.request.repo_url,
            prNumber: item.request.pr_number,
            prUrl: item.request.pr_url,
            headBranch: item.request.head_branch,
            baseHeadSha: item.request.head_sha,
            reviewerId: reviewer.reviewer_id,
            modelTier: reviewer.requested_tier ?? undefined,
          },
        });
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
          : findProjectForReview(item, projects);
        useUiStore.getState().openQuickDispatch({
          projectId: project?.id ?? undefined,
          worktreePath: pending.worktreePath ?? match?.worktreePath ?? undefined,
          initialPrompt: followupPrompt,
          heading: `PR #${item.request.pr_number} Push 완료 요청 (@${pending.reviewerId})`,
        });
      },
      [projects, showToast, updatePendingAutoRerequest]
    );

    const totalCount = activeReviews.length + completedReviews.length;

    return (
      <section className="flex flex-col min-h-0 rounded-2xl overflow-hidden jjdr-tray">
        <div
          className="px-4 py-2.5 flex items-center justify-between gap-2 shrink-0"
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
              My Open PRs (내가 올린 PR 리뷰 현황)
            </span>
            <span
              className="text-[10.5px] font-mono-code px-1.5 py-0.5 rounded-full"
              style={{
                background: "var(--pill-bg)",
                color: "var(--text-muted)",
              }}
            >
              {activeReviews.length}
            </span>
          </div>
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

        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5">
          {totalCount === 0 ? (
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
            <>
              {activeReviews.length === 0 ? (
                <div
                  className="rounded-xl px-3.5 py-3 flex items-center gap-2 text-xs"
                  style={{
                    background: "var(--card-bg)",
                    border: "1px solid var(--card-border)",
                    color: "var(--text-muted)",
                  }}
                >
                  <CheckCircle2
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: "var(--ready-fg)" }}
                  />
                  <span>대기 중인 내 PR 리뷰가 없습니다</span>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {activeReviews.map((item) => {
                    const prKey = `${normalizeRepoKey(item.request.repo_url)}#${item.request.pr_number}`;
                    return (
                      <ZenOutgoingReviewCard
                        key={item.request.request_id}
                        item={item}
                        isCompleted={false}
                        busyKey={
                          busyKey &&
                          busyKey.includes(item.request.request_id)
                            ? busyKey
                            : null
                        }
                        pendingRerequests={
                          pendingByPrKey[prKey] ?? EMPTY_PENDING_REREQUESTS
                        }
                        onReplaceOrAdd={handleReplaceOrAdd}
                        onRerequest={handleRerequest}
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

              {completedReviews.length > 0 && (
                <div
                  className="pt-2.5 mt-1"
                  style={{ borderTop: "1px solid var(--divider)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={onToggleHistory}
                      aria-expanded={historyOpen}
                      className="flex-1 min-w-0 inline-flex items-center gap-1.5 py-1 px-2 rounded-lg text-left cursor-pointer hover:bg-white/5 transition-colors"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {historyOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className="text-[11px] font-bold">Reviewed</span>
                      <span
                        className="text-[10.5px] font-mono-code truncate"
                        style={{ color: "var(--text-faint)" }}
                      >
                        Today {completedTodayCount} · Total{" "}
                        {completedReviews.length}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={handleClearCompleted}
                      title="완료된 리뷰 카드 숨기기"
                      className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-40 shrink-0"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                      <span>Clear</span>
                    </button>
                  </div>

                  {historyOpen && (
                    <div className="space-y-2 pt-2">
                      {completedReviews.map((item) => {
                        const prKey = `${normalizeRepoKey(item.request.repo_url)}#${item.request.pr_number}`;
                        return (
                          <ZenOutgoingReviewCard
                            key={item.request.request_id}
                            item={item}
                            isCompleted={true}
                            busyKey={busyKey}
                            pendingRerequests={
                              pendingByPrKey[prKey] ?? EMPTY_PENDING_REREQUESTS
                            }
                            onReplaceOrAdd={handleReplaceOrAdd}
                            onRerequest={handleRerequest}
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
              )}
            </>
          )}
        </div>
      </section>
    );
  }
);
