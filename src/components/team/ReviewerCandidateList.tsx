import React from "react";
import { Loader2, Users } from "lucide-react";
import type { GithubReviewerCandidate } from "../../types/domain";
import { ReviewerCandidateRow } from "./ReviewerCandidateRow";

interface ReviewerCandidateListProps {
  loadingList: boolean;
  repoCandidatesCount: number;
  loadError: string | null;
  searching: boolean;
  query: string;
  visibleCandidates: Array<
    GithubReviewerCandidate & { isRecent: boolean; isFavorite: boolean }
  >;
  selectedIds: string[];
  maxReviewers: number;
  jjdrRequestedSet?: ReadonlySet<string>;
  completedCurrentShaSet?: ReadonlySet<string>;
  onToggleReviewer: (login: string) => void;
  onToggleFavorite: (login: string, e: React.MouseEvent) => void;
}

export const ReviewerCandidateList = React.memo(function ReviewerCandidateList({
  loadingList,
  repoCandidatesCount,
  loadError,
  searching,
  query,
  visibleCandidates,
  selectedIds,
  maxReviewers,
  jjdrRequestedSet,
  completedCurrentShaSet,
  onToggleReviewer,
  onToggleFavorite,
}: ReviewerCandidateListProps) {
  return (
    <div className="px-5 py-2 overflow-y-auto space-y-1.5 min-h-[140px] max-h-[250px]">
      {loadingList && repoCandidatesCount === 0 ? (
        <div
          className="rounded-xl p-6 text-center text-xs flex flex-col items-center gap-2"
          style={{
            background: "var(--input-bg)",
            color: "var(--text-muted)",
          }}
        >
          <Loader2
            className="w-5 h-5 animate-spin"
            style={{ color: "var(--accent)" }}
          />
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
          <p
            className="text-[11px]"
            style={{ color: "var(--text-secondary)" }}
          >
            위 검색창에 GitHub ID를 2글자 이상 입력해 실시간 검색으로 선택해
            보세요.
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
            목록에서 선택하거나 2글자 이상 검색해 검증된 GitHub 사용자를
            클릭하세요.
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
            <ReviewerCandidateRow
              key={item.login}
              item={item}
              isSelected={isSelected}
              atCap={atCap}
              jjdrRequested={
                jjdrRequestedSet?.has(item.login.toLowerCase()) ?? false
              }
              completedCurrentSha={
                completedCurrentShaSet?.has(item.login.toLowerCase()) ?? false
              }
              onToggleReviewer={onToggleReviewer}
              onToggleFavorite={onToggleFavorite}
            />
          );
        })
      )}
    </div>
  );
});
