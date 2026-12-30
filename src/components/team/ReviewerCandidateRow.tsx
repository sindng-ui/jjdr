import React from "react";
import { Check, Star } from "lucide-react";
import type { GithubReviewerCandidate } from "../../types/domain";

interface ReviewerCandidateRowProps {
  item: GithubReviewerCandidate & { isRecent: boolean; isFavorite: boolean };
  isSelected: boolean;
  atCap: boolean;
  jjdrRequested?: boolean;
  completedCurrentSha?: boolean;
  onToggleReviewer: (login: string) => void;
  onToggleFavorite: (login: string, e: React.MouseEvent) => void;
}

export const ReviewerCandidateRow = React.memo(function ReviewerCandidateRow({
  item,
  isSelected,
  atCap,
  jjdrRequested = false,
  completedCurrentSha = false,
  onToggleReviewer,
  onToggleFavorite,
}: ReviewerCandidateRowProps) {
  return (
    <div
      role="button"
      tabIndex={atCap ? -1 : 0}
      aria-disabled={atCap}
      onClick={() => {
        if (!atCap) onToggleReviewer(item.login);
      }}
      onKeyDown={(e) => {
        if (!atCap && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onToggleReviewer(item.login);
        }
      }}
      className={`w-full text-left px-3 py-2.5 rounded-xl flex items-center justify-between gap-2 transition-opacity ${
        atCap ? "opacity-45 cursor-not-allowed" : "cursor-pointer"
      }`}
      style={{
        background: isSelected ? "var(--accent-soft)" : "var(--input-bg)",
        border: isSelected
          ? "1.5px solid var(--accent-border)"
          : "1px solid var(--divider)",
      }}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span
          className="w-5 h-5 rounded-md flex items-center justify-center shrink-0"
          style={{
            background: isSelected ? "var(--accent)" : "var(--pill-bg)",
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
            {completedCurrentSha && (
              <span
                title="현재 PR 커밋에 이미 리뷰를 완료했습니다 (새 커밋 push 또는 모델 등급 변경 시 재요청 가능)"
                className="text-[10px] px-1.5 py-0.5 rounded-full font-semibold"
                style={{
                  background: "var(--ready-soft)",
                  color: "var(--ready-fg)",
                }}
              >
                현재 커밋 완료
              </span>
            )}
            {jjdrRequested && (
              <span
                title="jjdr에서 현재 리뷰 요청 중인 리뷰어입니다"
                className="text-[10px] px-1.5 py-0.5 rounded-full font-semibold"
                style={{
                  background: "var(--run-soft)",
                  color: "var(--run-fg)",
                }}
              >
                Requested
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
              item.source === "search" ? "var(--pill-bg)" : "var(--ready-soft)",
            color:
              item.source === "search" ? "var(--text-muted)" : "var(--ready-fg)",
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
          onClick={(e) => onToggleFavorite(item.login, e)}
          title={
            item.isFavorite
              ? "즐겨찾기에서 해제"
              : "자주 리뷰 요청하는 동료로 즐겨찾기 고정"
          }
          className="p-1 rounded-lg cursor-pointer hover:opacity-80"
          style={{
            background: item.isFavorite ? "var(--warn-soft)" : "transparent",
            color: item.isFavorite ? "var(--warn-fg)" : "var(--text-faint)",
          }}
        >
          <Star
            className={`w-3.5 h-3.5 ${item.isFavorite ? "fill-current" : ""}`}
          />
        </button>
      </div>
    </div>
  );
});
