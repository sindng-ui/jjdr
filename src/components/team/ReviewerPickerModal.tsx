import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  GitPullRequest,
  Loader2,
  RefreshCw,
  Search,
  Send,
  Star,
  Users,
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
import type { GithubReviewerCandidate } from "../../types/domain";
import {
  mergeAndSortReviewerCandidates,
  normalizeGithubHandle,
  readFavoriteReviewers,
  readRecentReviewers,
  recordRecentReviewers,
  toggleFavoriteReviewer,
} from "../../utils/teamReviews";

/**
 * Zero-Blur modal to pick verified GitHub reviewers from assignable repository collaborators /
 * assignees or live GitHub user search. Arbitrary free-text input is strictly disallowed.
 */
export const ReviewerPickerModal = React.memo(function ReviewerPickerModal() {
  const target = useUiStore((s) => s.reviewPickerTarget);
  const setReviewPickerTarget = useUiStore((s) => s.setReviewPickerTarget);
  const showToast = useUiStore((s) => s.showToast);

  const teamSnapshot = useAppStore((s) => s.teamSnapshot);
  const teamSettings = useAppStore((s) => s.settings.team);
  const setAuthoredReviews = useAppStore((s) => s.setAuthoredReviews);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [favoriteHandles, setFavoriteHandles] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [repoCandidates, setRepoCandidates] = useState<GithubReviewerCandidate[]>([]);
  const [searchCandidates, setSearchCandidates] = useState<GithubReviewerCandidate[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [searching, setSearching] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const searchGenRef = useRef(0);
  const maxReviewers = target?.maxReviewers ?? (target?.replaceReviewerId ? 1 : 4);
  const isReplaceMode = Boolean(target?.replaceReviewerId);

  const myGithubId =
    teamSnapshot?.github_id || teamSettings?.github_id_override || null;

  const fetchRepoList = useCallback(
    async (repoUrl: string, alreadyRequested: string[], forceRefresh = false) => {
      setLoadingList(true);
      setLoadError(null);
      try {
        const list = await listRepoReviewers(repoUrl, alreadyRequested, forceRefresh);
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
      if (e.key === "Escape" && !submitting) {
        e.preventDefault();
        setReviewPickerTarget(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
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

  if (!target) return null;
  const { candidate } = target;

  const toggleReviewer = (login: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(login)) {
        return prev.filter((id) => id !== login);
      }
      if (prev.length >= maxReviewers) {
        if (maxReviewers === 1) return [login];
        return prev;
      }
      return [...prev, login];
    });
  };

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
      });

      recordRecentReviewers(candidate.repo_url, res.reviewers_sent);

      void listAuthoredTeamReviews()
        .then(setAuthoredReviews)
        .catch(() => {});

      const who = res.reviewers_sent.map((id) => `@${id}`).join(", ");
      showToast(
        `PR #${candidate.pr_number} GitHub 리뷰 요청 완료: ${who}`,
        "success"
      );
      setReviewPickerTarget(null);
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
      onClick={() => {
        if (!submitting) setReviewPickerTarget(null);
      }}
    >
      <div
        className="w-full max-w-[540px] rounded-[22px] shadow-2xl overflow-hidden flex flex-col max-h-[84vh]"
        style={{
          background: "var(--modal-bg)",
          border: "1px solid var(--modal-border)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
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

        {/* Search & Selected Chips */}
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

          {/* Pinned Favorites quick-pick strip (1-click per teammate, no select-all) */}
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

          {selectedIds.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className="text-[10px] font-semibold shrink-0"
                style={{ color: "var(--text-muted)" }}
              >
                선택됨:
              </span>
              {selectedIds.map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => toggleReviewer(id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer"
                  style={{
                    background: "var(--accent-soft)",
                    border: "1px solid var(--accent-border)",
                    color: "var(--accent)",
                  }}
                >
                  <span>@{id}</span>
                  <X className="w-3 h-3" />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Verified GitHub Reviewers List (No free-text input allowed) */}
        <div className="px-5 py-2 overflow-y-auto flex-1 space-y-1.5 min-h-[180px]">
          {loadingList && repoCandidates.length === 0 ? (
            <div
              className="rounded-xl p-6 text-center text-xs flex flex-col items-center gap-2"
              style={{
                background: "var(--input-bg)",
                color: "var(--text-muted)",
              }}
            >
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: "var(--accent)" }} />
              <span>레포지토리 지정 가능 리뷰어 목록을 불러오는 중...</span>
            </div>
          ) : loadError && visibleCandidates.length === 0 ? (
            <div
              className="rounded-xl p-4 text-xs space-y-1.5"
              style={{
                background: "var(--action-soft)",
                border: "1px solid var(--action-border)",
                color: "var(--action-fg)",
              }}
            >
              <p className="font-bold">지정 가능 리뷰어 목록을 가져오지 못했습니다</p>
              <p className="font-mono-code text-[11px] break-all">{loadError}</p>
              <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                위 검색창에 GitHub ID를 2글자 이상 입력해 실시간 검색으로 선택해 보세요.
              </p>
            </div>
          ) : visibleCandidates.length === 0 ? (
            <div
              className="rounded-xl p-5 text-center text-xs space-y-1"
              style={{
                background: "var(--input-bg)",
                color: "var(--text-muted)",
              }}
            >
              <Users className="w-5 h-5 mx-auto opacity-60" />
              <p className="font-semibold">
                {searching
                  ? "GitHub 사용자 검색 중..."
                  : query.trim().length > 0
                  ? "일치하는 GitHub 사용자가 없습니다."
                  : "표시할 지정 가능 리뷰어가 없습니다."}
              </p>
              <p className="text-[11px]">
                목록에서 선택하거나 2글자 이상 검색해 검증된 GitHub 사용자를 클릭하세요.
              </p>
            </div>
          ) : (
            visibleCandidates.map((item) => {
              const isSelected = selectedIds.includes(item.login);
              const atCap =
                !isSelected &&
                selectedIds.length >= maxReviewers &&
                maxReviewers > 1;
              return (
                <div
                  key={item.login}
                  role="button"
                  tabIndex={atCap ? -1 : 0}
                  aria-disabled={atCap}
                  onClick={() => {
                    if (!atCap) toggleReviewer(item.login);
                  }}
                  onKeyDown={(e) => {
                    if (!atCap && (e.key === "Enter" || e.key === " ")) {
                      e.preventDefault();
                      toggleReviewer(item.login);
                    }
                  }}
                  className={`w-full text-left px-3 py-2.5 rounded-xl flex items-center justify-between gap-2 transition-opacity ${
                    atCap ? "opacity-45 cursor-not-allowed" : "cursor-pointer"
                  }`}
                  style={{
                    background: isSelected
                      ? "var(--accent-soft)"
                      : "var(--input-bg)",
                    border: isSelected
                      ? "1.5px solid var(--accent-border)"
                      : "1px solid var(--divider)",
                  }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-5 h-5 rounded-md flex items-center justify-center shrink-0"
                      style={{
                        background: isSelected
                          ? "var(--accent)"
                          : "var(--pill-bg)",
                        color: isSelected ? "#ffffff" : "var(--text-faint)",
                      }}
                    >
                      {isSelected ? <Check className="w-3.5 h-3.5" /> : null}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-bold font-mono-code truncate">
                          @{item.login}
                        </span>
                        {item.name &&
                          item.name.toLowerCase() !== item.login.toLowerCase() && (
                            <span
                              className="text-[11px] truncate"
                              style={{ color: "var(--text-muted)" }}
                            >
                              ({item.name})
                            </span>
                          )}
                        {item.already_requested && (
                          <span
                            className="text-[10px] px-1.5 py-0.5 rounded-full font-semibold"
                            style={{
                              background: "var(--run-soft)",
                              color: "var(--run-fg)",
                            }}
                          >
                            Already requested
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 text-[10px] font-semibold">
                    {item.isRecent && !item.isFavorite && (
                      <span
                        className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full"
                        style={{
                          background: "var(--pill-bg)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        Recent
                      </span>
                    )}
                    <span
                      className="px-2 py-0.5 rounded-full"
                      style={{
                        background:
                          item.source === "search"
                            ? "var(--pill-bg)"
                            : "var(--ready-soft)",
                        color:
                          item.source === "search"
                            ? "var(--text-muted)"
                            : "var(--ready-fg)",
                      }}
                    >
                      {item.source === "collaborator"
                        ? "Collaborator"
                        : item.source === "assignee"
                        ? "Assignable"
                        : "GitHub Search"}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => handleToggleFavorite(item.login, e)}
                      title={
                        item.isFavorite
                          ? "즐겨찾기에서 해제"
                          : "자주 리뷰 요청하는 동료로 즐겨찾기 고정"
                      }
                      className="p-1 rounded-lg cursor-pointer hover:opacity-80"
                      style={{
                        background: item.isFavorite
                          ? "var(--warn-soft)"
                          : "transparent",
                        color: item.isFavorite
                          ? "var(--warn-fg)"
                          : "var(--text-faint)",
                      }}
                    >
                      <Star
                        className={`w-3.5 h-3.5 ${
                          item.isFavorite ? "fill-current" : ""
                        }`}
                      />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div
          className="px-5 py-3.5 flex items-center justify-between gap-3"
          style={{ borderTop: "1px solid var(--divider)" }}
        >
          <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
            검증된 GitHub 리뷰어만 선택 가능 (주관식 불가)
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
