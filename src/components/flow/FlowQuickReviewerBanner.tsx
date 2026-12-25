import React, { useEffect, useMemo, useRef, useState } from "react";
import { Send, Sparkles, Star } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import { flowRecordReviewEvent } from "../../services/tauriFlowBridge";
import {
  inspectPrForReviewRequest,
  listAuthoredTeamReviews,
  submitTeamReviewRequest,
} from "../../services/tauriTeamBridge";
import type { ReviewModelTier } from "../../types/domain";
import { DEFAULT_REVIEW_MODEL_TIER } from "../../utils/teamSettings";
import {
  collectQuickSuggestReviewers,
  collectRepoHistoryReviewerHandlesKey,
  extractRepoUrlFromPrUrl,
  formatReviewRequestOutcomeToast,
  normalizeGithubHandle,
  readFavoriteReviewers,
  readRecentReviewers,
  recordRecentReviewers,
  resolveReviewerTiersPayload,
  REVIEW_MODEL_TIER_META,
  REVIEW_MODEL_TIER_ORDER,
} from "../../utils/teamReviews";

interface FlowQuickReviewerBannerProps {
  projectId: string;
  worktreePath: string;
  prNumber: number;
  prUrl: string;
  busy: boolean;
  onBusyChange?: (busy: boolean) => void;
}

/**
 * 1-click post-PR reviewer quick-suggestion banner rendered inside `FlowPrReviewPanel`
 * when a PR has just been created and has 0 assigned reviewers yet.
 * Surfaces per-repo Favorites (★) -> Recent picks -> Past PR history with zero network calls,
 * and lets the user pick a model tier and request review in a single click.
 * Zero-Blur, O(1) primitive Zustand selectors, `React.memo`.
 */
export const FlowQuickReviewerBanner = React.memo(
  function FlowQuickReviewerBanner({
    projectId,
    worktreePath,
    prNumber,
    prUrl,
    busy,
    onBusyChange,
  }: FlowQuickReviewerBannerProps) {
    const snapshotGithubId = useAppStore((s) => s.teamSnapshot?.github_id ?? null);
    const overrideGithubId = useAppStore(
      (s) => s.settings.team?.github_id_override ?? null
    );
    const reviewPickerOpen = useUiStore((s) => s.reviewPickerTarget !== null);
    const showToast = useUiStore((s) => s.showToast);

    const myGithubId =
      overrideGithubId?.trim() || snapshotGithubId?.trim() || null;
    const repoUrl = extractRepoUrlFromPrUrl(prUrl);

    const historyHandlesKey = useAppStore((s) =>
      repoUrl
        ? collectRepoHistoryReviewerHandlesKey(
            s.authoredReviews,
            repoUrl,
            myGithubId
          )
        : ""
    );

    const [selectedTier, setSelectedTier] = useState<ReviewModelTier>(
      DEFAULT_REVIEW_MODEL_TIER
    );
    const [sendingKey, setSendingKey] = useState<string | null>(null);
    const busyRef = useRef(false);
    const mountedRef = useRef(true);
    const contextKeyRef = useRef("");
    const currentContextKey = `${worktreePath}::${prNumber}`;
    contextKeyRef.current = currentContextKey;

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
      };
    }, []);

    useEffect(() => {
      setSelectedTier(DEFAULT_REVIEW_MODEL_TIER);
      setSendingKey(null);
    }, [worktreePath, prNumber]);

    const suggestions = useMemo(() => {
      if (!repoUrl) return [];
      const favoriteHandles = readFavoriteReviewers(repoUrl);
      const recentHandles = readRecentReviewers(repoUrl);
      const historyHandles = historyHandlesKey
        ? historyHandlesKey.split(",")
        : [];
      return collectQuickSuggestReviewers({
        favoriteHandles,
        recentHandles,
        historyHandles,
        myGithubId,
        maxCount: 4,
      });
    }, [repoUrl, myGithubId, historyHandlesKey, reviewPickerOpen]);

    if (suggestions.length === 0) {
      return null;
    }

    const isSubmitting = sendingKey !== null;
    const controlsDisabled = busy || isSubmitting;

    const handleQuickRequest = async (handles: string[], key: string) => {
      if (busy || busyRef.current || handles.length === 0) return;
      const reqContextKey = currentContextKey;
      busyRef.current = true;
      onBusyChange?.(true);
      if (mountedRef.current) setSendingKey(key);
      try {
        const candidate = await inspectPrForReviewRequest({
          projectId,
          worktreePath,
          prNumber,
          prUrlHint: prUrl,
          manual: true,
        });
        if (!mountedRef.current || contextKeyRef.current !== reqContextKey) {
          return;
        }

        if (candidate.is_draft) {
          showToast(
            `Draft PR #${prNumber}은 Ready for Review 전환 후 리뷰를 요청할 수 있습니다.`,
            "info",
            4200
          );
          return;
        }
        if (!candidate.eligible_for_auto_prompt) {
          showToast(
            `PR #${prNumber} 리뷰 요청 불가 (${
              candidate.skip_reason ?? "열린 PR 아님"
            })`,
            "info",
            3600
          );
          return;
        }

        const prAuthor = normalizeGithubHandle(candidate.author_id);
        const alreadySet = new Set(
          (candidate.already_requested_reviewers ?? []).map(normalizeGithubHandle)
        );
        const targetHandles = handles.filter((h) => {
          const norm = normalizeGithubHandle(h);
          return Boolean(norm) && norm !== prAuthor && !alreadySet.has(norm);
        });
        if (targetHandles.length === 0) {
          showToast(
            `PR #${prNumber}에 선택한 리뷰어가 이미 지정되어 있거나 요청 불가합니다.`,
            "info",
            3600
          );
          void listAuthoredTeamReviews()
            .then((rows) => useAppStore.getState().setAuthoredReviews(rows))
            .catch(() => {});
          return;
        }

        const reviewerTiersPayload = resolveReviewerTiersPayload(
          targetHandles,
          {},
          selectedTier
        );
        const res = await submitTeamReviewRequest({
          project_id: candidate.project_id,
          worktree_path: candidate.worktree_path,
          repo_url: candidate.repo_url,
          pr_number: candidate.pr_number,
          pr_url: candidate.pr_url,
          pr_title: candidate.pr_title,
          base_branch: candidate.base_branch,
          head_branch: candidate.head_branch,
          head_sha: candidate.head_sha,
          reviewer_ids: targetHandles,
          reviewer_tiers: reviewerTiersPayload,
        });

        if (res.reviewers_sent.length > 0) {
          recordRecentReviewers(candidate.repo_url, res.reviewers_sent);
          useUiStore
            .getState()
            .undismissAuthoredReviewByPr(
              candidate.repo_url,
              candidate.pr_number
            );
          const sentText = res.reviewers_sent.map((r) => `@${r}`).join(", ");
          const tierLabel = REVIEW_MODEL_TIER_META[selectedTier].label;
          void flowRecordReviewEvent({
            worktreePath,
            kind: "requested",
            reviewers: res.reviewers_sent,
            summary: `${sentText} 리뷰 요청 (${tierLabel})`,
            dedupeKey: `req:${candidate.pr_number}:${Date.now()}`,
          })
            .then((tracked) => {
              if (tracked) {
                useFlowStore.getState().upsertFlow(worktreePath, tracked);
              }
            })
            .catch(() => {});
          void listAuthoredTeamReviews()
            .then((rows) => useAppStore.getState().setAuthoredReviews(rows))
            .catch(() => {});
        }

        const failed = res.failed_reviewers ?? [];
        const toast = formatReviewRequestOutcomeToast(
          candidate.pr_number,
          res.reviewers_sent,
          res.skipped_reviewers ?? [],
          {
            headShaShort: candidate.head_sha.slice(0, 7),
            isRerequest: false,
            tierByReviewer: reviewerTiersPayload,
            fallbackTier: selectedTier,
            failedIds: failed,
            warning: res.gh_error,
          }
        );
        if (failed.length > 0 && !res.gh_error) {
          showToast(
            `${toast.message} · 권한 없음/지정 불가: ${failed.map((r) => `@${r}`).join(", ")}`,
            "info",
            5600
          );
        } else {
          showToast(toast.message, toast.tone, toast.durationMs);
        }
      } catch (err) {
        showToast(`PR #${prNumber} 리뷰 요청 실패: ${String(err)}`, "error", 4600);
      } finally {
        busyRef.current = false;
        onBusyChange?.(false);
        if (mountedRef.current && contextKeyRef.current === reqContextKey) {
          setSendingKey(null);
        }
      }
    };

    const activeTierLabel = REVIEW_MODEL_TIER_META[selectedTier].label;

    return (
      <div
        className="rounded-xl px-3 py-2.5 flex flex-col gap-2"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 min-w-0">
            <Sparkles
              className="w-3 h-3 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="text-[10.5px] font-bold tracking-tight truncate"
              style={{ color: "var(--text-secondary)" }}
            >
              추천 리뷰어 바로 요청
            </span>
          </div>

          <div
            className="inline-flex items-center rounded-lg p-0.5 shrink-0"
            style={{
              background: "var(--input-bg)",
              border: "1px solid var(--divider)",
            }}
            role="group"
            aria-label="리뷰 AI 모델 등급"
          >
            {REVIEW_MODEL_TIER_ORDER.map((tier) => {
              const meta = REVIEW_MODEL_TIER_META[tier];
              const active = selectedTier === tier;
              return (
                <button
                  key={tier}
                  type="button"
                  disabled={controlsDisabled}
                  onClick={() => setSelectedTier(tier)}
                  title={`${meta.label} (${meta.enLabel}): ${meta.desc}`}
                  className="px-1.5 py-0.5 rounded-md text-[10px] font-bold cursor-pointer transition-colors disabled:opacity-40"
                  style={
                    active
                      ? {
                          background: meta.bg,
                          color: meta.fg,
                          border: `1px solid ${meta.border}`,
                        }
                      : {
                          color: "var(--text-muted)",
                          border: "1px solid transparent",
                        }
                  }
                >
                  {meta.shortLabel}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {suggestions.map((item) => {
            const isThisSending = sendingKey === item.handle;
            const isFav = item.source === "favorite";
            return (
              <button
                key={item.handle}
                type="button"
                disabled={controlsDisabled}
                onClick={() => void handleQuickRequest([item.handle], item.handle)}
                title={`클릭 시 PR #${prNumber}에 @${item.handle} 리뷰를 즉시 요청합니다 (모델 등급: ${activeTierLabel})`}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors disabled:opacity-45"
                style={
                  isFav
                    ? {
                        background: "var(--warn-soft)",
                        border: "1px solid var(--warn-border)",
                        color: "var(--warn-fg)",
                      }
                    : {
                        background: "var(--input-bg)",
                        border: "1px solid var(--divider)",
                        color: "var(--text-primary)",
                      }
                }
              >
                {isThisSending ? (
                  <span
                    className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse shrink-0"
                    style={{ background: "var(--accent)" }}
                  />
                ) : isFav ? (
                  <Star className="w-2.5 h-2.5 shrink-0 fill-current" />
                ) : null}
                <span>@{item.handle}</span>
                {isThisSending ? (
                  <span className="text-[10px] opacity-80">요청 중…</span>
                ) : (
                  <Send className="w-2.5 h-2.5 shrink-0 opacity-60" />
                )}
              </button>
            );
          })}

          {suggestions.length >= 2 && (
            <button
              type="button"
              disabled={controlsDisabled}
              onClick={() =>
                void handleQuickRequest(
                  suggestions.map((s) => s.handle),
                  "__all__"
                )
              }
              title={`추천 리뷰어 ${suggestions.length}명 전원에게 PR #${prNumber} 리뷰를 한 번에 요청합니다 (${activeTierLabel})`}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-bold cursor-pointer transition-colors disabled:opacity-45"
              style={{
                background: "var(--accent-soft)",
                border: "1px solid var(--accent-border)",
                color: "var(--accent)",
              }}
            >
              {sendingKey === "__all__" ? (
                <>
                  <span
                    className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse shrink-0"
                    style={{ background: "var(--accent)" }}
                  />
                  <span>전체 요청 중…</span>
                </>
              ) : (
                <>
                  <Send className="w-2.5 h-2.5 shrink-0" />
                  <span>전체 요청 ({suggestions.length}명)</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    );
  }
);
