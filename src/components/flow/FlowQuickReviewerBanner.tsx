import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Send, Sparkles, Star } from "lucide-react";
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
import {
  MAX_QUICK_SELECT_REVIEWERS,
  pruneSubmittedQuickReviewers,
  readLastFlowReviewTier,
  reconcileQuickSelectedReviewers,
  resolveQuickSuggestLimit,
  toggleAllQuickSelectedReviewers,
  toggleQuickSelectedReviewer,
  writeLastFlowReviewTier,
} from "../../utils/flowQuickReviewers";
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
 * Compact multi-select post-PR reviewer quick-request banner rendered inside `FlowPrReviewPanel`
 * when a PR has just been created and has 0 assigned reviewers yet.
 * Surfaces per-repo Favorites (★) -> Recent picks -> Past PR history with zero network calls,
 * lets the user toggle multiple reviewers + pick a remembered model tier, and submit in one batch.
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

    const [selectedTier, setSelectedTier] = useState<ReviewModelTier>(() =>
      readLastFlowReviewTier()
    );
    const [selectedHandles, setSelectedHandles] = useState<string[]>([]);
    const [isSubmitting, setIsSubmitting] = useState(false);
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
      setSelectedTier(readLastFlowReviewTier());
      setSelectedHandles([]);
      setIsSubmitting(false);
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
        maxCount: resolveQuickSuggestLimit(favoriteHandles.length),
      });
    }, [repoUrl, myGithubId, historyHandlesKey, reviewPickerOpen]);

    const suggestionHandles = useMemo(
      () => suggestions.map((item) => item.handle),
      [suggestions]
    );

    const effectiveSelected = useMemo(
      () =>
        reconcileQuickSelectedReviewers(
          selectedHandles,
          suggestionHandles,
          MAX_QUICK_SELECT_REVIEWERS
        ),
      [selectedHandles, suggestionHandles]
    );

    const selectedSet = useMemo(
      () => new Set(effectiveSelected),
      [effectiveSelected]
    );

    const handleSelectTier = useCallback((tier: ReviewModelTier) => {
      setSelectedTier(tier);
      writeLastFlowReviewTier(tier);
    }, []);

    const handleToggleHandle = useCallback(
      (handle: string) => {
        setSelectedHandles((prev) =>
          toggleQuickSelectedReviewer(
            reconcileQuickSelectedReviewers(
              prev,
              suggestionHandles,
              MAX_QUICK_SELECT_REVIEWERS
            ),
            handle,
            MAX_QUICK_SELECT_REVIEWERS
          )
        );
      },
      [suggestionHandles]
    );

    const handleToggleAll = useCallback(() => {
      setSelectedHandles((prev) =>
        toggleAllQuickSelectedReviewers(
          reconcileQuickSelectedReviewers(
            prev,
            suggestionHandles,
            MAX_QUICK_SELECT_REVIEWERS
          ),
          suggestionHandles,
          MAX_QUICK_SELECT_REVIEWERS
        )
      );
    }, [suggestionHandles]);

    if (suggestions.length === 0) {
      return null;
    }

    const controlsDisabled = busy || isSubmitting;
    const targetCapCount = Math.min(
      suggestionHandles.length,
      MAX_QUICK_SELECT_REVIEWERS
    );
    const allTargetSelected =
      targetCapCount > 0 &&
      suggestionHandles.slice(0, targetCapCount).every((h) => selectedSet.has(h));
    const activeTierLabel = REVIEW_MODEL_TIER_META[selectedTier].label;

    const handleBatchRequest = async () => {
      const requestedHandles = [...effectiveSelected];
      if (busy || busyRef.current || requestedHandles.length === 0) return;
      const reqContextKey = currentContextKey;
      const tierToUse = selectedTier;
      writeLastFlowReviewTier(tierToUse);
      busyRef.current = true;
      onBusyChange?.(true);
      if (mountedRef.current) setIsSubmitting(true);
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
        const targetHandles = requestedHandles.filter((h) => {
          const norm = normalizeGithubHandle(h);
          return Boolean(norm) && norm !== prAuthor && !alreadySet.has(norm);
        });
        if (targetHandles.length === 0) {
          showToast(
            `PR #${prNumber}에 선택한 리뷰어가 이미 지정되어 있거나 요청 불가합니다.`,
            "info",
            3600
          );
          const removable = [
            ...alreadySet,
            ...(prAuthor ? [prAuthor] : []),
          ];
          if (mountedRef.current && contextKeyRef.current === reqContextKey) {
            setSelectedHandles((prev) =>
              pruneSubmittedQuickReviewers(prev, removable)
            );
          }
          void listAuthoredTeamReviews()
            .then((rows) => useAppStore.getState().setAuthoredReviews(rows))
            .catch(() => {});
          return;
        }

        const reviewerTiersPayload = resolveReviewerTiersPayload(
          targetHandles,
          {},
          tierToUse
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
          if (mountedRef.current && contextKeyRef.current === reqContextKey) {
            setSelectedHandles((prev) =>
              pruneSubmittedQuickReviewers(prev, [
                ...res.reviewers_sent,
                ...alreadySet,
              ])
            );
          }
          const sentText = res.reviewers_sent.map((r) => `@${r}`).join(", ");
          const tierLabel = REVIEW_MODEL_TIER_META[tierToUse].label;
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
            fallbackTier: tierToUse,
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
          setIsSubmitting(false);
        }
      }
    };

    const hasSelection = effectiveSelected.length > 0;

    return (
      <div
        className="rounded-xl px-3 py-2.5 flex flex-col gap-2"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        {/* Row 1: Header + Select All/Clear + Remembered 3-Tier Control */}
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
              추천 리뷰어 빠른 요청
            </span>
            {suggestions.length >= 2 && (
              <button
                type="button"
                disabled={controlsDisabled}
                onClick={handleToggleAll}
                className="text-[10px] font-semibold cursor-pointer hover:underline disabled:opacity-40 shrink-0 ml-0.5"
                style={{ color: "var(--accent)" }}
              >
                {allTargetSelected ? "선택 해제" : "전체 선택"}
              </button>
            )}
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
                  onClick={() => handleSelectTier(tier)}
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

        {/* Row 2: Multi-Select Toggle Chips */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {suggestions.map((item) => {
            const isSelected = selectedSet.has(item.handle);
            const isFav = item.source === "favorite";
            const atCap =
              !isSelected &&
              effectiveSelected.length >= MAX_QUICK_SELECT_REVIEWERS;
            return (
              <button
                key={item.handle}
                type="button"
                aria-pressed={isSelected}
                disabled={controlsDisabled || atCap}
                onClick={() => handleToggleHandle(item.handle)}
                title={
                  atCap
                    ? `최대 ${MAX_QUICK_SELECT_REVIEWERS}명까지 선택할 수 있습니다`
                    : isSelected
                    ? `@${item.handle} 선택 해제`
                    : `@${item.handle} 선택 (선택 후 아래 요청 버튼으로 한 번에 전송)`
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                style={
                  isSelected
                    ? {
                        background: "var(--accent)",
                        border: "1px solid var(--accent-border)",
                        color: "#ffffff",
                      }
                    : isFav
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
                {isSelected ? (
                  <Check className="w-2.5 h-2.5 shrink-0" />
                ) : isFav ? (
                  <Star className="w-2.5 h-2.5 shrink-0 fill-current" />
                ) : null}
                <span>@{item.handle}</span>
              </button>
            );
          })}
        </div>

        {/* Row 3: Single Compact Batch Request CTA */}
        <button
          type="button"
          disabled={controlsDisabled || !hasSelection}
          onClick={() => void handleBatchRequest()}
          className="w-full px-3 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[11px] font-bold cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
          style={
            hasSelection
              ? {
                  background: "var(--accent)",
                  border: "1px solid var(--accent-border)",
                  color: "#ffffff",
                }
              : {
                  background: "var(--input-bg)",
                  border: "1px solid var(--divider)",
                  color: "var(--text-muted)",
                }
          }
        >
          <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
            {isSubmitting ? (
              <span
                className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse shrink-0"
                style={{ background: "#ffffff" }}
              />
            ) : (
              <Send className="w-3 h-3 shrink-0" />
            )}
            <span className="truncate">
              {isSubmitting
                ? `${effectiveSelected.length}명에게 리뷰 요청 중…`
                : hasSelection
                ? `리뷰 요청하기 (${effectiveSelected.length}명 · ${activeTierLabel})`
                : "리뷰어를 선택하세요"}
            </span>
          </span>
          <span
            className="font-mono-code text-[10px] font-bold px-1.5 py-0.5 rounded-md shrink-0"
            style={
              hasSelection
                ? { background: "rgba(0, 0, 0, 0.2)", color: "#ffffff" }
                : { color: "var(--text-faint)" }
            }
          >
            {hasSelection
              ? `${effectiveSelected.length}/${MAX_QUICK_SELECT_REVIEWERS}`
              : `0/${MAX_QUICK_SELECT_REVIEWERS} · ${activeTierLabel}`}
          </span>
        </button>
      </div>
    );
  }
);
