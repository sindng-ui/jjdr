import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  GitPullRequest,
  Loader2,
  RefreshCw,
  Search,
  Send,
  Star,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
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
  formatReviewRequestOutcomeToast,
  mergeAndSortReviewerCandidates,
  normalizeGithubHandle,
  normalizeRepoKey,
  readFavoriteReviewers,
  readRecentReviewers,
  recordRecentReviewers,
  resolveReviewerTiersPayload,
  toggleFavoriteReviewer,
} from "../../utils/teamReviews";
import { SelectedReviewersTierPanel } from "./SelectedReviewersTierPanel";
import { ReviewerCandidateList } from "./ReviewerCandidateList";

const EMPTY_STRING_SET: ReadonlySet<string> = new Set<string>();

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
    const candRepo = normalizeRepoKey(target.candidate.repo_url);
    const candSha = target.candidate.head_sha.trim().toLowerCase();
    const matched = s.authoredReviews.find(
      (r) =>
        r.request.pr_number === target.candidate.pr_number &&
        normalizeRepoKey(r.request.repo_url) === candRepo
    );
    if (!matched) return "";
    const reqSha = matched.request.head_sha.trim().toLowerCase();
    if (candSha && reqSha && candSha !== reqSha) return "";
    const ids: string[] = [];
    for (const a of matched.assignments) {
      if (
        a.status === "commented" ||
        a.status === "approved" ||
        a.status === "changes_requested"
      ) {
        ids.push(a.reviewer_id.toLowerCase());
      }
    }
    if (ids.length === 0) return "";
    ids.sort();
    return ids.join(",");
  });
  const setAuthoredReviews = useAppStore((s) => s.setAuthoredReviews);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [defaultTier, setDefaultTier] = useState<ReviewModelTier>(
    DEFAULT_REVIEW_MODEL_TIER
  );
  const [tierByReviewer, setTierByReviewer] = useState<
    Record<string, ReviewModelTier>
  >({});
  const [favoriteHandles, setFavoriteHandles] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [repoCandidates, setRepoCandidates] = useState<
    GithubReviewerCandidate[]
  >([]);
  const [searchCandidates, setSearchCandidates] = useState<
    GithubReviewerCandidate[]
  >([]);
  const [loadingList, setLoadingList] = useState(false);
  const [searching, setSearching] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const searchGenRef = useRef(0);
  const maxReviewers =
    target?.maxReviewers ?? (target?.replaceReviewerId ? 1 : 4);
  const isReplaceMode = Boolean(target?.replaceReviewerId);

  const myGithubId = snapshotGithubId || overrideGithubId || null;

  const fetchRepoList = useCallback(
    async (
      repoUrl: string,
      alreadyRequested: string[],
      forceRefresh = false
    ) => {
      setLoadingList(true);
      setLoadError(null);
      try {
        const list = await listRepoReviewers(
          repoUrl,
          alreadyRequested,
          forceRefresh
        );
        setRepoCandidates(list);
      } catch (err) {
        setRepoCandidates([]);
        setLoadError(String(err));
      } finally {
        setLoadingList(false);
      }
    },
    []
  );

  // Load assignable reviewers & per-repo favorites immediately when modal opens
  useEffect(() => {
    if (!target) return;
    setSelectedIds([]);
    setDefaultTier(DEFAULT_REVIEW_MODEL_TIER);
    setTierByReviewer({});
    setFavoriteHandles(readFavoriteReviewers(target.candidate.repo_url));
    setQuery("");
    setSearchCandidates([]);
    setSubmitting(false);
    void fetchRepoList(
      target.candidate.repo_url,
      target.candidate.already_requested_reviewers,
      false
    );
  }, [target, fetchRepoList]);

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
        target.candidate.already_requested_reviewers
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
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!submitting) {
          setReviewPickerTarget(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [target, submitting, setReviewPickerTarget]);

  const recentHandles = useMemo(
    () => (target ? readRecentReviewers(target.candidate.repo_url) : []),
    [target]
  );

  const favoriteQuickPicks = useMemo(() => {
    const me = normalizeGithubHandle(myGithubId);
    return favoriteHandles.filter((h) => h && h !== me);
  }, [favoriteHandles, myGithubId]);

  const visibleCandidates = useMemo(() => {
    if (!target) return [];
    const merged = mergeAndSortReviewerCandidates(
      repoCandidates,
      searchCandidates,
      recentHandles,
      myGithubId,
      favoriteHandles
    );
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

  const toggleReviewer = useCallback(
    (login: string) => {
      setSelectedIds((prev) => {
        if (prev.includes(login)) {
          setTierByReviewer((t) => {
            if (!(login in t)) return t;
            const next = { ...t };
            delete next[login];
            return next;
          });
          return prev.filter((id) => id !== login);
        }
        if (prev.length >= maxReviewers) {
          if (maxReviewers === 1) {
            return [login];
          }
          return prev;
        }
        return [...prev, login];
      });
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
    if (selectedIds.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      if (isReplaceMode && target.replaceReviewerId) {
        await cancelAuthoredTeamReview(
          candidate.repo_url,
          candidate.pr_number,
          target.replaceReviewerId
        ).catch(() => {});
      }

      const reviewerTiersPayload = resolveReviewerTiersPayload(
        selectedIds,
        tierByReviewer,
        defaultTier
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
        reviewer_ids: selectedIds,
        reviewer_tiers: reviewerTiersPayload,
      });

      const skipped = res.skipped_reviewers ?? [];
      if (res.reviewers_sent.length > 0) {
        recordRecentReviewers(candidate.repo_url, res.reviewers_sent);
        useUiStore
          .getState()
          .undismissAuthoredReviewByPr(candidate.repo_url, candidate.pr_number);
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
      showToast(toast.message, toast.tone, toast.durationMs);
      if (res.reviewers_sent.length > 0) {
        setReviewPickerTarget(null);
      }
    } catch (err) {
      showToast(`리뷰 요청 실패: ${String(err)}`, "error", 5000);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(0, 0, 0, 0.56)" }}
    >
      <div
        className="w-full max-w-[600px] rounded-[22px] shadow-2xl overflow-hidden flex flex-col max-h-[78vh]"
        style={{
          background: "var(--modal-bg)",
          border: "1px solid var(--modal-border)",
          color: "var(--text-primary)",
        }}
      >
        {/* Header */}
        <div
          className="px-5 py-4 flex items-start justify-between gap-3"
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
                placeholder="GitHub 리뷰어 필터 또는 2글자 이상 실시간 검색..."
                className="w-full bg-transparent text-xs outline-none"
                style={{ color: "var(--text-primary)" }}
              />
            </div>
            <button
              type="button"
              disabled={loadingList}
              onClick={() =>
                void fetchRepoList(
                  candidate.repo_url,
                  candidate.already_requested_reviewers,
                  true
                )
              }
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

          {favoriteQuickPicks.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className="inline-flex items-center gap-1 text-[10px] font-bold shrink-0"
                style={{ color: "var(--warn-fg)" }}
              >
                <Star className="w-3 h-3 fill-current" />
                즐겨찾기
              </span>
              {favoriteQuickPicks.map((login) => {
                const isSelected = selectedIds.includes(login);
                const atCap =
                  !isSelected &&
                  selectedIds.length >= maxReviewers &&
                  maxReviewers > 1;
                return (
                  <button
                    key={login}
                    type="button"
                    disabled={atCap}
                    onClick={() => toggleReviewer(login)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold font-mono-code cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                    style={{
                      background: isSelected
                        ? "var(--accent)"
                        : "var(--warn-soft)",
                      border: isSelected
                        ? "1px solid var(--accent-border)"
                        : "1px solid var(--divider)",
                      color: isSelected ? "#ffffff" : "var(--text-primary)",
                    }}
                  >
                    {isSelected && <Check className="w-3 h-3" />}
                    <span>@{login}</span>
                  </button>
                );
              })}
            </div>
          )}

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

        {/* Verified GitHub Reviewers List */}
        <ReviewerCandidateList
          loadingList={loadingList}
          repoCandidatesCount={repoCandidates.length}
          loadError={loadError}
          searching={searching}
          query={query}
          visibleCandidates={visibleCandidates}
          selectedIds={selectedIds}
          maxReviewers={maxReviewers}
          completedCurrentShaSet={completedCurrentShaSet}
          onToggleReviewer={toggleReviewer}
          onToggleFavorite={handleToggleFavorite}
        />

        {/* Footer */}
        <div
          className="px-5 py-3.5 flex items-center justify-between gap-3"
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
              disabled={selectedIds.length === 0 || submitting}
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
