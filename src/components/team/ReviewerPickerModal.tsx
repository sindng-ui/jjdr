import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  GitPullRequest,
  Loader2,
  RefreshCw,
  Search,
  Send,
  Users,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import { flowRecordReviewEvent } from "../../services/tauriFlowBridge";
import { acknowledgeWorktreeFlowSessions } from "../../utils/zenFlowRouting";
import { normalizePath } from "../../workers/dashboardLogic";
import {
  cancelAuthoredTeamReview,
  listAuthoredTeamReviews,
  listRepoReviewers,
  searchGithubReviewers,
  submitTeamReviewRequest,
} from "../../services/tauriBridge";
import type {
  GithubReviewerCandidate,
  ReviewModelTier,
} from "../../types/domain";
import { DEFAULT_REVIEW_MODEL_TIER } from "../../utils/teamSettings";
import {
  collectCompletedCurrentShaReviewers,
  formatReviewRequestOutcomeToast,
  mergeAndSortReviewerCandidates,
  normalizeGithubHandle,
  readFavoriteReviewers,
  readRecentReviewers,
  recordRecentReviewers,
  resolveReviewerTiersPayload,
  toggleFavoriteReviewer,
} from "../../utils/teamReviews";
import {
  collectJjdrRequestedReviewers,
  resolveFavoriteQuickPicks,
  resolveInitialAllReviewersExpanded,
  shouldLazyFetchRepoReviewers,
  shouldShowAllReviewersPanel,
} from "../../utils/reviewerPicker";
import { FavoriteReviewersStrip } from "./FavoriteReviewersStrip";
import { SelectedReviewersTierPanel } from "./SelectedReviewersTierPanel";
import { ReviewerCandidateList } from "./ReviewerCandidateList";

const EMPTY_STRING_SET: ReadonlySet<string> = new Set<string>();
const EMPTY_CANDIDATES: Array<
  GithubReviewerCandidate & { isRecent: boolean; isFavorite: boolean }
> = [];

/**
 * Zero-Blur modal to pick verified GitHub reviewers from assignable repository collaborators /
 * assignees or live GitHub user search, with per-reviewer AI model tier selection (`high`/`medium`/`low`).
 * Arbitrary free-text input is strictly disallowed.
 */
export const ReviewerPickerModal = React.memo(function ReviewerPickerModal() {
  const target = useUiStore((s) => s.reviewPickerTarget);
  const setReviewPickerTarget = useUiStore((s) => s.setReviewPickerTarget);
  const showToast = useUiStore((s) => s.showToast);

  const snapshotGithubId = useAppStore((s) => s.teamSnapshot?.github_id ?? null);
  const overrideGithubId = useAppStore(
    (s) => s.settings.team?.github_id_override ?? null
  );
  const completedCurrentShaKey = useAppStore((s) => {
    if (!target) return "";
    const bucket = s.authoredReviewsByPr[target.candidate.pr_number];
    if (!bucket || bucket.length === 0) return "";
    return collectCompletedCurrentShaReviewers(
      bucket,
      target.candidate.repo_url,
      target.candidate.pr_number,
      target.candidate.head_sha
    );
  });
  const jjdrRequestedKey = useAppStore((s) => {
    if (!target) return "";
    const bucket = s.authoredReviewsByPr[target.candidate.pr_number];
    if (!bucket || bucket.length === 0) return "";
    return collectJjdrRequestedReviewers(
      bucket,
      target.candidate.repo_url,
      target.candidate.pr_number
    );
  });
  const setAuthoredReviews = useAppStore((s) => s.setAuthoredReviews);

  const [syncedTarget, setSyncedTarget] = useState<typeof target>(() => target);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [defaultTier, setDefaultTier] = useState<ReviewModelTier>(
    DEFAULT_REVIEW_MODEL_TIER
  );
  const [tierByReviewer, setTierByReviewer] = useState<
    Record<string, ReviewModelTier>
  >({});
  const [favoriteHandles, setFavoriteHandles] = useState<string[]>(() =>
    target ? readFavoriteReviewers(target.candidate.repo_url) : []
  );
  const [query, setQuery] = useState("");
  const [repoCandidates, setRepoCandidates] = useState<
    GithubReviewerCandidate[]
  >([]);
  const [searchCandidates, setSearchCandidates] = useState<
    GithubReviewerCandidate[]
  >([]);
  const [loadingList, setLoadingList] = useState(false);
  const [hasLoadedRepoList, setHasLoadedRepoList] = useState(false);
  const [userExpandedAll, setUserExpandedAll] = useState<boolean>(() => {
    if (!target) return false;
    const appState = useAppStore.getState();
    const currentMyId =
      appState.settings.team?.github_id_override?.trim() ||
      appState.teamSnapshot?.github_id?.trim() ||
      null;
    const initialFavs = readFavoriteReviewers(target.candidate.repo_url);
    const initialPicks = resolveFavoriteQuickPicks(
      initialFavs,
      currentMyId,
      target.candidate.author_id
    );
    return resolveInitialAllReviewersExpanded(initialPicks.length);
  });
  const [searching, setSearching] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const searchGenRef = useRef(0);
  const repoFetchGenRef = useRef(0);
  const syncedTargetRef = useRef<typeof target>(syncedTarget);
  syncedTargetRef.current = syncedTarget;
  const selectedIdsRef = useRef<string[]>([]);
  selectedIdsRef.current = selectedIds;
  const handleSubmitRef = useRef<() => Promise<void>>(async () => {});
  const maxReviewers =
    target?.maxReviewers ?? (target?.replaceReviewerId ? 1 : 4);
  const isReplaceMode = Boolean(target?.replaceReviewerId);

  const myGithubId =
    overrideGithubId?.trim() || snapshotGithubId?.trim() || null;
  const prAuthorId = target?.candidate.author_id?.trim() || null;
  const isDraftPr = Boolean(target?.candidate.is_draft);

  const fetchRepoList = useCallback(
    async (
      repoUrl: string,
      forceRefresh = false,
      authorId?: string | null
    ) => {
      const gen = ++repoFetchGenRef.current;
      setLoadingList(true);
      setLoadError(null);
      try {
        const list = await listRepoReviewers(
          repoUrl,
          [],
          forceRefresh,
          authorId
        );
        if (gen !== repoFetchGenRef.current) return;
        setRepoCandidates(list);
        setHasLoadedRepoList(true);
      } catch (err) {
        if (gen !== repoFetchGenRef.current) return;
        setRepoCandidates([]);
        setLoadError(String(err));
        setHasLoadedRepoList(true);
      } finally {
        if (gen === repoFetchGenRef.current) setLoadingList(false);
      }
    },
    []
  );

  // Invalidate any in-flight async reviewer fetches/searches on unmount
  useEffect(() => {
    return () => {
      repoFetchGenRef.current += 1;
      searchGenRef.current += 1;
    };
  }, []);

  // Re-initialize modal state when target switches while mounted; skip duplicate work on initial mount
  useEffect(() => {
    if (!target) {
      repoFetchGenRef.current += 1;
      searchGenRef.current += 1;
      syncedTargetRef.current = null;
      setSyncedTarget(null);
      setRepoCandidates([]);
      setSearchCandidates([]);
      setHasLoadedRepoList(false);
      setLoadingList(false);
      return;
    }
    if (syncedTargetRef.current === target) {
      return;
    }
    const appState = useAppStore.getState();
    const currentMyId =
      appState.settings.team?.github_id_override?.trim() ||
      appState.teamSnapshot?.github_id?.trim() ||
      null;
    const initialFavs = readFavoriteReviewers(target.candidate.repo_url);
    const initialQuickPicks = resolveFavoriteQuickPicks(
      initialFavs,
      currentMyId,
      target.candidate.author_id
    );
    repoFetchGenRef.current += 1;
    searchGenRef.current += 1;
    setSelectedIds([]);
    selectedIdsRef.current = [];
    setDefaultTier(DEFAULT_REVIEW_MODEL_TIER);
    setTierByReviewer({});
    setFavoriteHandles(initialFavs);
    setQuery("");
    setRepoCandidates([]);
    setSearchCandidates([]);
    setLoadError(null);
    setLoadingList(false);
    setHasLoadedRepoList(false);
    setSubmitting(false);
    setUserExpandedAll(
      resolveInitialAllReviewersExpanded(initialQuickPicks.length)
    );
    syncedTargetRef.current = target;
    setSyncedTarget(target);
  }, [target]);

  // Debounced live GitHub user search when user types >= 2 characters
  useEffect(() => {
    if (!target) return;
    const trimmed = query.trim().replace(/^@/, "");
    if (trimmed.length < 2) {
      setSearchCandidates([]);
      setSearching(false);
      return;
    }

    const gen = ++searchGenRef.current;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void searchGithubReviewers(
        target.candidate.repo_url,
        trimmed,
        [],
        target.candidate.author_id
      )
        .then((items) => {
          if (gen !== searchGenRef.current) return;
          setSearchCandidates(items);
        })
        .catch(() => {
          if (gen !== searchGenRef.current) return;
          setSearchCandidates([]);
        })
        .finally(() => {
          if (gen === searchGenRef.current) setSearching(false);
        });
    }, 300);

    return () => window.clearTimeout(timer);
  }, [target, query]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!submitting) {
          setReviewPickerTarget(null);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === "Enter") {
        if (selectedIds.length > 0 && !submitting && !isDraftPr) {
          e.preventDefault();
          e.stopPropagation();
          void handleSubmitRef.current();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [target, submitting, selectedIds.length, isDraftPr, setReviewPickerTarget]);

  const recentHandles = useMemo(
    () => (target ? readRecentReviewers(target.candidate.repo_url) : []),
    [target]
  );

  const jjdrRequestedSet = useMemo<ReadonlySet<string>>(
    () =>
      jjdrRequestedKey
        ? new Set(jjdrRequestedKey.split(","))
        : EMPTY_STRING_SET,
    [jjdrRequestedKey]
  );

  const favoriteQuickPicks = useMemo(
    () => resolveFavoriteQuickPicks(favoriteHandles, myGithubId, prAuthorId),
    [favoriteHandles, myGithubId, prAuthorId]
  );

  const isTargetSynced = syncedTarget === target;

  const showAllReviewers =
    isTargetSynced &&
    shouldShowAllReviewersPanel({
      hasFavorites: favoriteQuickPicks.length > 0,
      userExpandedAll,
      query,
    });

  // Lazily fetch assignable repository reviewers only when target is synced and full directory panel is visible
  useEffect(() => {
    if (!target) return;
    if (
      !shouldLazyFetchRepoReviewers({
        isTargetSynced,
        showAllPanel: showAllReviewers,
        hasLoadedRepoList,
        loadingList,
      })
    ) {
      return;
    }
    void fetchRepoList(
      target.candidate.repo_url,
      false,
      target.candidate.author_id
    );
  }, [
    target,
    isTargetSynced,
    showAllReviewers,
    hasLoadedRepoList,
    loadingList,
    fetchRepoList,
  ]);

  const visibleCandidates = useMemo(() => {
    if (!target || (repoCandidates.length === 0 && searchCandidates.length === 0)) {
      return EMPTY_CANDIDATES;
    }
    const prAuthor = normalizeGithubHandle(prAuthorId);
    const merged = mergeAndSortReviewerCandidates(
      repoCandidates,
      searchCandidates,
      recentHandles,
      myGithubId,
      favoriteHandles
    ).filter((item) => !prAuthor || normalizeGithubHandle(item.login) !== prAuthor);
    const q = query.trim().replace(/^@/, "").toLowerCase();
    if (!q) return merged;
    return merged.filter(
      (item) =>
        item.login.toLowerCase().includes(q) ||
        (item.name ?? "").toLowerCase().includes(q)
    );
  }, [
    target,
    repoCandidates,
    searchCandidates,
    recentHandles,
    myGithubId,
    prAuthorId,
    favoriteHandles,
    query,
  ]);

  const handleToggleFavorite = useCallback(
    (login: string, e: React.MouseEvent) => {
      e.stopPropagation();
      if (!target) return;
      const updated = toggleFavoriteReviewer(target.candidate.repo_url, login);
      setFavoriteHandles(updated);
    },
    [target]
  );

  const handleRemoveFavorite = useCallback(
    (login: string) => {
      if (!target) return;
      const updated = toggleFavoriteReviewer(target.candidate.repo_url, login);
      setFavoriteHandles(updated);
    },
    [target]
  );

  const toggleReviewer = useCallback(
    (login: string) => {
      const prev = selectedIdsRef.current;
      if (prev.includes(login)) {
        const next = prev.filter((id) => id !== login);
        selectedIdsRef.current = next;
        setSelectedIds(next);
        setTierByReviewer((t) => {
          if (!(login in t)) return t;
          const copy = { ...t };
          delete copy[login];
          return copy;
        });
        return;
      }
      if (prev.length >= maxReviewers) {
        if (maxReviewers === 1) {
          const replacedId = prev[0];
          const next = [login];
          selectedIdsRef.current = next;
          setSelectedIds(next);
          if (replacedId && replacedId !== login) {
            setTierByReviewer((t) => {
              if (!(replacedId in t)) return t;
              const copy = { ...t };
              delete copy[replacedId];
              return copy;
            });
          }
        }
        return;
      }
      const next = [...prev, login];
      selectedIdsRef.current = next;
      setSelectedIds(next);
    },
    [maxReviewers]
  );

  const handleChangeDefaultTier = useCallback((nextTier: ReviewModelTier) => {
    setDefaultTier(nextTier);
    setTierByReviewer({});
  }, []);

  const handleChangeReviewerTier = useCallback(
    (login: string, tier: ReviewModelTier) => {
      setTierByReviewer((prev) => ({ ...prev, [login]: tier }));
    },
    []
  );

  const completedCurrentShaSet = useMemo<ReadonlySet<string>>(
    () =>
      completedCurrentShaKey
        ? new Set(completedCurrentShaKey.split(","))
        : EMPTY_STRING_SET,
    [completedCurrentShaKey]
  );

  if (!target) return null;
  const { candidate } = target;

  const handleSubmit = async () => {
    if (selectedIds.length === 0 || submitting || isDraftPr) return;
    setSubmitting(true);
    try {
      const reviewerTiersPayload = resolveReviewerTiersPayload(
        selectedIds,
        tierByReviewer,
        defaultTier
      );

      // Submit the replacement reviewer FIRST so a failed/skipped request never orphans
      // the PR with zero assigned reviewers by prematurely cancelling the existing reviewer.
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
        reviewer_ids: selectedIds,
        reviewer_tiers: reviewerTiersPayload,
      });

      const skipped = res.skipped_reviewers ?? [];
      const failed = res.failed_reviewers ?? [];
      let replaceCancelErr: string | null = null;
      if (res.reviewers_sent.length > 0) {
        if (isReplaceMode && target.replaceReviewerId) {
          const oldNorm = normalizeGithubHandle(target.replaceReviewerId);
          const sentSame = res.reviewers_sent.some(
            (id) => normalizeGithubHandle(id) === oldNorm
          );
          if (!sentSame) {
            try {
              await cancelAuthoredTeamReview(
                candidate.repo_url,
                candidate.pr_number,
                target.replaceReviewerId
              );
            } catch (cancelErr) {
              replaceCancelErr = String(cancelErr);
            }
          }
        }
        recordRecentReviewers(candidate.repo_url, res.reviewers_sent);
        useUiStore
          .getState()
          .undismissAuthoredReviewByPr(candidate.repo_url, candidate.pr_number);
        if (candidate.worktree_path) {
          const normWt = normalizePath(candidate.worktree_path);
          if (useFlowStore.getState().flowsByWorktree[normWt]) {
            acknowledgeWorktreeFlowSessions(candidate.worktree_path, {
              includeNonPermNeedsYou: true,
            });
            const sentText = res.reviewers_sent.map((r) => `@${r}`).join(", ");
            void flowRecordReviewEvent({
              worktreePath: candidate.worktree_path,
              kind: "requested",
              reviewers: res.reviewers_sent,
              summary: `${sentText} 리뷰 요청`,
              dedupeKey: `req:${candidate.pr_number}:${Date.now()}`,
            })
              .then((tracked) => {
                if (tracked) {
                  useFlowStore
                    .getState()
                    .upsertFlow(candidate.worktree_path, tracked);
                }
              })
              .catch(() => {});
          }
        }
        void listAuthoredTeamReviews()
          .then(setAuthoredReviews)
          .catch(() => {});
      }

      const toast = formatReviewRequestOutcomeToast(
        candidate.pr_number,
        res.reviewers_sent,
        skipped,
        {
          headShaShort: candidate.head_sha.slice(0, 7),
          isRerequest: false,
          tierByReviewer: reviewerTiersPayload,
          fallbackTier: defaultTier,
        }
      );
      if (replaceCancelErr) {
        showToast(
          `${toast.message} (주의: 기존 @${target.replaceReviewerId} 제거 실패 — ${replaceCancelErr})`,
          "error",
          6000
        );
      } else if (failed.length > 0 || res.gh_error) {
        const warnDetail =
          res.gh_error ||
          `권한 없음/지정 불가: ${failed.map((r) => `@${r}`).join(", ")}`;
        showToast(`${toast.message} · ${warnDetail}`, "info", 6000);
      } else {
        showToast(toast.message, toast.tone, toast.durationMs);
      }
      if (res.reviewers_sent.length > 0) {
        setReviewPickerTarget(null);
      }
    } catch (err) {
      showToast(`리뷰 요청 실패: ${String(err)}`, "error", 5000);
    } finally {
      setSubmitting(false);
    }
  };
  handleSubmitRef.current = handleSubmit;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(0, 0, 0, 0.56)" }}
    >
      <div
        className="w-full max-w-[600px] rounded-[22px] shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
        style={{
          background: "var(--modal-bg)",
          border: "1px solid var(--modal-border)",
          color: "var(--text-primary)",
        }}
      >
        {/* Header */}
        <div
          className="px-5 py-4 flex items-start justify-between gap-3 shrink-0"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <GitPullRequest
                className="w-4 h-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <h3 className="text-sm font-extrabold tracking-tight">
                {isReplaceMode
                  ? `Replace @${target.replaceReviewerId} · PR #${candidate.pr_number}`
                  : `Request GitHub Review · PR #${candidate.pr_number}`}
              </h3>
              {candidate.is_draft && (
                <span
                  className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                  style={{
                    background: "var(--warn-soft)",
                    color: "var(--warn-fg)",
                  }}
                >
                  DRAFT
                </span>
              )}
            </div>
            <p
              className="text-xs mt-1 truncate"
              style={{ color: "var(--text-muted)" }}
              title={candidate.pr_title}
            >
              {candidate.pr_title || candidate.head_branch} · {candidate.repo_url}
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={() => setReviewPickerTarget(null)}
            className="p-1.5 rounded-xl cursor-pointer hover:opacity-80"
            style={{
              background: "var(--pill-bg)",
              color: "var(--text-muted)",
            }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Draft PR Warning Banner */}
        {isDraftPr && (
          <div
            className="mx-5 mt-3 rounded-xl px-3.5 py-2.5 text-xs font-medium shrink-0"
            style={{
              background: "var(--warn-soft)",
              border: "1px solid var(--warn-border)",
              color: "var(--warn-fg)",
            }}
          >
            Draft PR에는 자동 리뷰를 요청할 수 없습니다. GitHub에서 <strong>Ready for Review</strong>로 전환한 뒤 다시 요청해 주세요.
          </div>
        )}

        {/* Scrollable Modal Body */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {/* Search, Favorites, & Per-Reviewer Model Tier Selector */}
          <div className="px-5 pt-3.5 pb-2 space-y-2.5">
            <div className="flex items-center gap-2">
              <div
                className="flex-1 flex items-center gap-2 px-3 py-1.5 rounded-xl"
                style={{
                  background: "var(--input-bg)",
                  border: "1px solid var(--input-border)",
                }}
              >
                {searching ? (
                  <Loader2
                    className="w-3.5 h-3.5 shrink-0 animate-spin"
                    style={{ color: "var(--accent)" }}
                  />
                ) : (
                  <Search
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: "var(--text-muted)" }}
                  />
                )}
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="리뷰어 필터 또는 2글자 이상 GitHub 실시간 검색..."
                  className="w-full bg-transparent text-xs outline-none"
                  style={{ color: "var(--text-primary)" }}
                />
              </div>
              <button
                type="button"
                disabled={loadingList}
                onClick={() => {
                  setUserExpandedAll(true);
                  void fetchRepoList(
                    candidate.repo_url,
                    true,
                    candidate.author_id
                  );
                }}
                title="지정 가능 리뷰어 목록 새로고침"
                className="jjdr-pill p-2 rounded-xl cursor-pointer disabled:opacity-45 shrink-0"
                style={{ color: "var(--text-secondary)" }}
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loadingList ? "animate-spin" : ""}`}
                />
              </button>
              <span
                className="text-[11px] font-mono-code font-bold px-2.5 py-1.5 rounded-xl shrink-0"
                style={{
                  background:
                    selectedIds.length === maxReviewers
                      ? "var(--accent-soft)"
                      : "var(--pill-bg)",
                  color:
                    selectedIds.length === maxReviewers
                      ? "var(--accent)"
                      : "var(--text-secondary)",
                }}
              >
                {selectedIds.length}/{maxReviewers}
              </span>
            </div>

            <FavoriteReviewersStrip
              key={`${candidate.repo_url}#${candidate.pr_number}`}
              favoriteQuickPicks={favoriteQuickPicks}
              selectedIds={selectedIds}
              maxReviewers={maxReviewers}
              jjdrRequestedSet={jjdrRequestedSet}
              completedCurrentShaSet={completedCurrentShaSet}
              disabled={submitting}
              onToggleReviewer={toggleReviewer}
              onRemoveFavorite={handleRemoveFavorite}
            />

            <SelectedReviewersTierPanel
              defaultTier={defaultTier}
              onChangeDefaultTier={handleChangeDefaultTier}
              selectedIds={selectedIds}
              tierByReviewer={tierByReviewer}
              onChangeReviewerTier={handleChangeReviewerTier}
              onRemoveReviewer={toggleReviewer}
              disabled={submitting}
            />
          </div>

          {/* Collapsible Full Repository Reviewers Directory Toggle (favorites-first mode) */}
          {favoriteQuickPicks.length > 0 && (
            <div className="px-5 pt-1 pb-2">
              <button
                type="button"
                onClick={() => {
                  if (query.trim().length > 0 && !userExpandedAll) {
                    setQuery("");
                  } else {
                    setUserExpandedAll((prev) => !prev);
                  }
                }}
                className="w-full px-3 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[11px] font-semibold cursor-pointer hover:opacity-85 transition-opacity"
                style={{
                  background: "var(--input-bg)",
                  border: "1px solid var(--divider)",
                  color: "var(--text-secondary)",
                }}
              >
                <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                  {showAllReviewers ? (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <Users
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: "var(--text-muted)" }}
                  />
                  <span className="truncate">
                    {showAllReviewers
                      ? query.trim().length > 0 && !userExpandedAll
                        ? "검색 결과 표시 중 · 클릭해 접기"
                        : "전체 리뷰어 접기"
                      : "전체 리뷰어 보기 · 즐겨찾기 추가"}
                  </span>
                </span>
                <span
                  className="text-[10px] font-mono-code shrink-0"
                  style={{ color: "var(--text-muted)" }}
                >
                  {loadingList
                    ? "불러오는 중..."
                    : hasLoadedRepoList
                    ? `${visibleCandidates.length}명`
                    : "펼쳐서 조회"}
                </span>
              </button>
            </div>
          )}

          {/* Verified GitHub Reviewers List (0-DOM when collapsed) */}
          {showAllReviewers && (
            <ReviewerCandidateList
              loadingList={loadingList}
              repoCandidatesCount={repoCandidates.length}
              loadError={loadError}
              searching={searching}
              query={query}
              visibleCandidates={visibleCandidates}
              selectedIds={selectedIds}
              maxReviewers={maxReviewers}
              jjdrRequestedSet={jjdrRequestedSet}
              completedCurrentShaSet={completedCurrentShaSet}
              onToggleReviewer={toggleReviewer}
              onToggleFavorite={handleToggleFavorite}
            />
          )}
        </div>

        {/* Footer */}
        <div
          className="px-5 py-3.5 flex items-center justify-between gap-3 shrink-0"
          style={{ borderTop: "1px solid var(--divider)" }}
        >
          <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
            검증된 GitHub 리뷰어만 선택 가능 · 리뷰어별 모델 등급 개별 지정
          </span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setReviewPickerTarget(null)}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer"
              style={{
                background: "var(--pill-bg)",
                color: "var(--text-secondary)",
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={selectedIds.length === 0 || submitting || isDraftPr}
              onClick={() => void handleSubmit()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-45 transition-opacity hover:opacity-90"
              style={{
                background: "var(--accent)",
                color: "#ffffff",
              }}
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>
                {isReplaceMode
                  ? "Replace Reviewer"
                  : `Request Review (${selectedIds.length}/${maxReviewers})`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
