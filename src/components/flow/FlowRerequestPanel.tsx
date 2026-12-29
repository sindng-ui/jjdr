import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Check, RefreshCw, Star, X } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import type {
  ReviewAssignmentStatus,
  ReviewAssignmentView,
  ReviewModelTier,
} from "../../types/domain";
import {
  applyBulkRerequestTier,
  buildRerequestReviewerCandidates,
  formatRerequestCtaTierSummary,
  getUniformRerequestTier,
  MAX_QUICK_SELECT_REVIEWERS,
  pruneRerequestTierOverrides,
  readStoredFlowReviewTier,
  reconcileQuickSelectedReviewers,
  resolveDefaultRerequestSelection,
  resolveInitialRerequestTier,
  resolveRerequestTierMap,
  setRerequestReviewerTier,
  toggleAllQuickSelectedReviewers,
  toggleQuickSelectedReviewer,
  writeLastFlowReviewTier,
} from "../../utils/flowQuickReviewers";
import {
  collectRepoHistoryReviewerHandlesKey,
  readFavoriteReviewers,
  readRecentReviewers,
  REVIEW_MODEL_TIER_META,
  REVIEW_MODEL_TIER_ORDER,
} from "../../utils/teamReviews";
import { ReviewerTierSegmentedControl } from "../team/ReviewerTierSegmentedControl";

interface FlowRerequestPanelProps {
  repoUrl: string;
  prNumber: number;
  assignments: ReviewAssignmentView[];
  actionableIds: string[];
  busy: boolean;
  submitting: boolean;
  onSubmit: (
    reviewerIds: string[],
    tierByReviewer: Record<string, ReviewModelTier>,
    fallbackTier: ReviewModelTier
  ) => Promise<void>;
  onCancel: () => void;
}

const SHORT_STATUS_LABEL: Record<ReviewAssignmentStatus, string> = {
  changes_requested: "수정",
  commented: "코멘트",
  requested: "대기",
  approved: "승인",
  dismissed: "취소",
};

/**
 * Compact inline re-review selector rendered inside `FlowPrReviewPanel` when the user
 * clicks `[재리뷰 요청 (Re-req)]`. Lets the user toggle existing or favorite reviewers
 * and switch the remembered model tier (`high`/`medium`/`low`) before submitting.
 * Zero-Blur, O(1) primitive Zustand selectors, `React.memo`.
 */
export const FlowRerequestPanel = React.memo(function FlowRerequestPanel({
  repoUrl,
  prNumber,
  assignments,
  actionableIds,
  busy,
  submitting,
  onSubmit,
  onCancel,
}: FlowRerequestPanelProps) {
  const snapshotGithubId = useAppStore((s) => s.teamSnapshot?.github_id ?? null);
  const overrideGithubId = useAppStore(
    (s) => s.settings.team?.github_id_override ?? null
  );
  const reviewPickerOpen = useUiStore((s) => s.reviewPickerTarget !== null);

  const myGithubId =
    overrideGithubId?.trim() || snapshotGithubId?.trim() || null;

  const historyHandlesKey = useAppStore((s) =>
    repoUrl
      ? collectRepoHistoryReviewerHandlesKey(
          s.authoredReviews,
          repoUrl,
          myGithubId
        )
      : ""
  );

  const [selectedHandles, setSelectedHandles] = useState<string[]>(() =>
    resolveDefaultRerequestSelection(
      assignments,
      actionableIds,
      MAX_QUICK_SELECT_REVIEWERS
    )
  );
  const [defaultTier, setDefaultTier] = useState<ReviewModelTier>(() => {
    const initialIds = resolveDefaultRerequestSelection(
      assignments,
      actionableIds,
      MAX_QUICK_SELECT_REVIEWERS
    );
    return resolveInitialRerequestTier(
      readStoredFlowReviewTier(),
      assignments,
      initialIds
    );
  });
  const [tierOverrides, setTierOverrides] = useState<
    Record<string, ReviewModelTier>
  >({});

  useEffect(() => {
    const defaults = resolveDefaultRerequestSelection(
      assignments,
      actionableIds,
      MAX_QUICK_SELECT_REVIEWERS
    );
    setSelectedHandles(defaults);
    setDefaultTier(
      resolveInitialRerequestTier(
        readStoredFlowReviewTier(),
        assignments,
        defaults
      )
    );
    setTierOverrides({});
    // Re-seed only when target PR changes while panel remains mounted
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoUrl, prNumber]);

  const candidates = useMemo(() => {
    const favoriteHandles = repoUrl ? readFavoriteReviewers(repoUrl) : [];
    const recentHandles = repoUrl ? readRecentReviewers(repoUrl) : [];
    const historyHandles = historyHandlesKey
      ? historyHandlesKey.split(",")
      : [];
    return buildRerequestReviewerCandidates({
      assignments,
      favoriteHandles,
      recentHandles,
      historyHandles,
      myGithubId,
    });
  }, [assignments, repoUrl, myGithubId, historyHandlesKey, reviewPickerOpen]);

  const candidateHandles = useMemo(
    () => candidates.map((c) => c.handle),
    [candidates]
  );

  const effectiveSelected = useMemo(
    () =>
      reconcileQuickSelectedReviewers(
        selectedHandles,
        candidateHandles,
        MAX_QUICK_SELECT_REVIEWERS
      ),
    [selectedHandles, candidateHandles]
  );

  const selectedSet = useMemo(
    () => new Set(effectiveSelected),
    [effectiveSelected]
  );

  const candidateByHandle = useMemo(() => {
    const map = new Map<string, (typeof candidates)[number]>();
    for (const c of candidates) {
      map.set(c.handle, c);
    }
    return map;
  }, [candidates]);

  const resolvedTierMap = useMemo(
    () =>
      resolveRerequestTierMap(
        effectiveSelected,
        tierOverrides,
        assignments,
        defaultTier
      ),
    [effectiveSelected, tierOverrides, assignments, defaultTier]
  );

  const uniformTier = useMemo(
    () => getUniformRerequestTier(effectiveSelected, resolvedTierMap, defaultTier),
    [effectiveSelected, resolvedTierMap, defaultTier]
  );

  const ctaTierSummary = useMemo(
    () =>
      formatRerequestCtaTierSummary(
        effectiveSelected,
        resolvedTierMap,
        defaultTier
      ),
    [effectiveSelected, resolvedTierMap, defaultTier]
  );

  const handleBulkSelectTier = useCallback(
    (tier: ReviewModelTier) => {
      setDefaultTier(tier);
      setTierOverrides((prev) =>
        applyBulkRerequestTier(prev, effectiveSelected, tier)
      );
      writeLastFlowReviewTier(tier);
    },
    [effectiveSelected]
  );

  const handleChangeReviewerTier = useCallback(
    (handle: string, tier: ReviewModelTier) => {
      setTierOverrides((prev) => setRerequestReviewerTier(prev, handle, tier));
    },
    []
  );

  const handleToggleHandle = useCallback(
    (handle: string) => {
      const wasSelected = selectedSet.has(handle);
      setSelectedHandles((prev) =>
        toggleQuickSelectedReviewer(
          reconcileQuickSelectedReviewers(
            prev,
            candidateHandles,
            MAX_QUICK_SELECT_REVIEWERS
          ),
          handle,
          MAX_QUICK_SELECT_REVIEWERS
        )
      );
      if (wasSelected) {
        setTierOverrides((prev) => pruneRerequestTierOverrides(prev, [handle]));
      }
    },
    [candidateHandles, selectedSet]
  );

  const handleToggleAll = useCallback(() => {
    const nextSelected = toggleAllQuickSelectedReviewers(
      effectiveSelected,
      candidateHandles,
      MAX_QUICK_SELECT_REVIEWERS
    );
    setSelectedHandles(nextSelected);
    if (nextSelected.length === 0) {
      setTierOverrides({});
    }
  }, [effectiveSelected, candidateHandles]);

  const handleConfirmSubmit = useCallback(() => {
    if (busy || submitting || effectiveSelected.length === 0) return;
    const persistTier = uniformTier ?? defaultTier;
    writeLastFlowReviewTier(persistTier);
    void onSubmit(effectiveSelected, resolvedTierMap, persistTier);
  }, [
    busy,
    submitting,
    effectiveSelected,
    uniformTier,
    defaultTier,
    resolvedTierMap,
    onSubmit,
  ]);

  const controlsDisabled = busy || submitting;
  const targetCapCount = Math.min(
    candidateHandles.length,
    MAX_QUICK_SELECT_REVIEWERS
  );
  const allTargetSelected =
    targetCapCount > 0 &&
    candidateHandles.slice(0, targetCapCount).every((h) => selectedSet.has(h));
  const defaultTierLabel = REVIEW_MODEL_TIER_META[defaultTier].label;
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
          <RefreshCw
            className="w-3 h-3 shrink-0"
            style={{ color: "var(--ready-fg)" }}
          />
          <span
            className="text-[10.5px] font-bold tracking-tight truncate"
            style={{ color: "var(--text-secondary)" }}
          >
            재리뷰 대상 · 등급 선택
          </span>
          {candidates.length >= 2 && (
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

        <div className="inline-flex items-center gap-1.5 shrink-0">
          <span
            className="text-[10px] font-semibold"
            style={{ color: "var(--text-muted)" }}
          >
            일괄
          </span>
          <div
            className="inline-flex items-center rounded-lg p-0.5 shrink-0"
            style={{
              background: "var(--input-bg)",
              border: "1px solid var(--divider)",
            }}
            role="group"
            aria-label="재리뷰 AI 모델 등급 일괄 적용"
          >
            {REVIEW_MODEL_TIER_ORDER.map((tier) => {
              const meta = REVIEW_MODEL_TIER_META[tier];
              const active = hasSelection
                ? uniformTier === tier
                : defaultTier === tier;
              return (
                <button
                  key={tier}
                  type="button"
                  disabled={controlsDisabled}
                  onClick={() => handleBulkSelectTier(tier)}
                  title={`전체 선택 리뷰어 일괄 적용 — ${meta.label} (${meta.enLabel}): ${meta.desc}`}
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
      </div>

      {/* Row 2: Selectable Assigned + Favorite/Recent Reviewer Chips */}
      <div className="flex items-center gap-1.5 flex-wrap">
        {candidates.map((item) => {
          const isSelected = selectedSet.has(item.handle);
          const atCap =
            !isSelected &&
            effectiveSelected.length >= MAX_QUICK_SELECT_REVIEWERS;
          const shortStatus = item.status
            ? SHORT_STATUS_LABEL[item.status] ?? item.status
            : null;
          const prevTierLabel = item.requestedTier
            ? REVIEW_MODEL_TIER_META[item.requestedTier]?.label
            : null;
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
                  : `@${item.handle}${shortStatus ? ` · ${shortStatus}` : ""}${
                      prevTierLabel ? ` (이전: ${prevTierLabel})` : ""
                    } ${isSelected ? "선택 해제" : "선택"}`
              }
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
              style={
                isSelected
                  ? {
                      background: "var(--accent)",
                      border: "1px solid var(--accent-border)",
                      color: "#ffffff",
                    }
                  : item.isFavorite && !item.isAssigned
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
              ) : item.isFavorite ? (
                <Star
                  className="w-2.5 h-2.5 shrink-0 fill-current"
                  style={
                    item.isAssigned ? { color: "var(--warn-fg)" } : undefined
                  }
                />
              ) : null}
              <span>@{item.handle}</span>
              {shortStatus && (
                <span className="text-[10px] opacity-75">· {shortStatus}</span>
              )}
            </button>
          );
        })}
      </div>

      {/* Row 3: Per-Reviewer Individual Model Tier Controls (0-DOM when none selected) */}
      {hasSelection && (
        <div
          className="rounded-lg p-1.5 flex flex-col gap-1"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--divider)",
          }}
        >
          {effectiveSelected.map((handle) => {
            const cand = candidateByHandle.get(handle);
            const shortStatus = cand?.status
              ? SHORT_STATUS_LABEL[cand.status] ?? cand.status
              : null;
            const tier = resolvedTierMap[handle] ?? defaultTier;
            const prevTierLabel = cand?.requestedTier
              ? REVIEW_MODEL_TIER_META[cand.requestedTier]?.label
              : null;
            return (
              <div
                key={handle}
                title={
                  prevTierLabel
                    ? `@${handle} 개별 등급 지정 (이전 요청: ${prevTierLabel})`
                    : `@${handle} 개별 등급 지정`
                }
                className="rounded-md px-2 py-1 flex items-center justify-between gap-2"
                style={{
                  background: "var(--card-bg)",
                  border: "1px solid var(--card-border)",
                }}
              >
                <span className="inline-flex items-center gap-1 min-w-0">
                  {cand?.isFavorite && !cand.isAssigned && (
                    <Star
                      className="w-2.5 h-2.5 shrink-0 fill-current"
                      style={{ color: "var(--warn-fg)" }}
                    />
                  )}
                  <span
                    className="text-[11px] font-bold font-mono-code truncate"
                    style={{ color: "var(--text-primary)" }}
                  >
                    @{handle}
                  </span>
                  {shortStatus && (
                    <span
                      className="text-[10px] shrink-0"
                      style={{ color: "var(--text-muted)" }}
                    >
                      · {shortStatus}
                    </span>
                  )}
                </span>
                <div className="inline-flex items-center gap-1 shrink-0">
                  <ReviewerTierSegmentedControl
                    value={tier}
                    onChange={(nextTier) =>
                      handleChangeReviewerTier(handle, nextTier)
                    }
                    size="xs"
                    disabled={controlsDisabled}
                  />
                  <button
                    type="button"
                    disabled={controlsDisabled}
                    onClick={() => handleToggleHandle(handle)}
                    title={`@${handle} 선택 해제`}
                    aria-label={`@${handle} 선택 해제`}
                    className="p-0.5 rounded-full hover:bg-black/15 cursor-pointer disabled:opacity-40"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Row 4: Cancel + Batch Re-request CTA */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={submitting}
          onClick={onCancel}
          className="px-2.5 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer transition-colors disabled:opacity-40 shrink-0"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--divider)",
            color: "var(--text-secondary)",
          }}
        >
          취소
        </button>

        <button
          type="button"
          disabled={controlsDisabled || !hasSelection}
          onClick={handleConfirmSubmit}
          className="flex-1 min-w-0 px-3 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[11px] font-bold cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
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
            {submitting ? (
              <span
                className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse shrink-0"
                style={{ background: "#ffffff" }}
              />
            ) : (
              <RefreshCw className="w-3 h-3 shrink-0" />
            )}
            <span className="truncate">
              {submitting
                ? `${effectiveSelected.length}명에게 재리뷰 요청 중…`
                : hasSelection
                ? `재리뷰 요청 (${effectiveSelected.length}명 · ${ctaTierSummary})`
                : "재리뷰 대상을 선택하세요"}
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
              : `0/${MAX_QUICK_SELECT_REVIEWERS} · ${defaultTierLabel}`}
          </span>
        </button>
      </div>
    </div>
  );
});
