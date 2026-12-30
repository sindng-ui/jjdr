import React, { useEffect, useState } from "react";
import { Check, Star, X } from "lucide-react";

export interface FavoriteReviewersStripProps {
  favoriteQuickPicks: readonly string[];
  selectedIds: readonly string[];
  maxReviewers: number;
  jjdrRequestedSet: ReadonlySet<string>;
  completedCurrentShaSet: ReadonlySet<string>;
  disabled?: boolean;
  onToggleReviewer: (login: string) => void;
  onRemoveFavorite: (login: string) => void;
}

/**
 * Zero-Blur favorites quick-pick strip rendered inside `ReviewerPickerModal`.
 * Always keeps pinned favorite reviewers visible next to the `★ 즐겨찾기` label, showing
 * an English `Requested` pill only for reviewers actively requested via jjdr (`authoredReviews`
 * `status === "requested"`) and ignoring raw GitHub PR-creation default/CODEOWNERS reviewers,
 * with an opt-in `[편집]` toggle for safe removal.
 */
export const FavoriteReviewersStrip = React.memo(function FavoriteReviewersStrip({
  favoriteQuickPicks,
  selectedIds,
  maxReviewers,
  jjdrRequestedSet,
  completedCurrentShaSet,
  disabled = false,
  onToggleReviewer,
  onRemoveFavorite,
}: FavoriteReviewersStripProps) {
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (favoriteQuickPicks.length === 0) {
      setEditing(false);
    }
  }, [favoriteQuickPicks.length]);

  if (favoriteQuickPicks.length === 0) {
    return (
      <div
        className="flex items-center gap-1.5 text-[11px]"
        style={{ color: "var(--text-muted)" }}
      >
        <Star
          className="w-3 h-3 shrink-0"
          style={{ color: "var(--warn-fg)" }}
        />
        <span>
          자주 요청하는 리뷰어의 <strong>★</strong>를 누르면 다음부터 즐겨찾기만
          깔끔하게 표시됩니다.
        </span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      <span
        className="inline-flex items-center gap-1 text-[10px] font-bold shrink-0"
        style={{ color: "var(--warn-fg)" }}
      >
        <Star className="w-3 h-3 fill-current" />
        즐겨찾기
      </span>

      {favoriteQuickPicks.map((login) => {
        if (editing) {
          return (
            <button
              key={login}
              type="button"
              disabled={disabled}
              onClick={() => onRemoveFavorite(login)}
              title={`@${login} 즐겨찾기에서 해제`}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold font-mono-code cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed hover:opacity-85"
              style={{
                background: "var(--action-soft)",
                border: "1px solid var(--action-border)",
                color: "var(--action-fg)",
              }}
            >
              <span>@{login}</span>
              <X className="w-3 h-3 shrink-0" />
            </button>
          );
        }

        const isSelected = selectedIds.includes(login);
        const atCap =
          !isSelected &&
          selectedIds.length >= maxReviewers &&
          maxReviewers > 1;
        const isJjdrRequested = jjdrRequestedSet.has(login);
        const isCompletedCurrentSha = completedCurrentShaSet.has(login);

        const tooltip = atCap
          ? `최대 ${maxReviewers}명까지 선택할 수 있습니다`
          : isJjdrRequested
          ? `@${login} · jjdr Requested (클릭해 모델 등급 변경 또는 재요청 가능)`
          : isCompletedCurrentSha
          ? `@${login} · 현재 커밋 리뷰 완료 (클릭해 모델 등급 변경·재요청 가능)`
          : `@${login} ${isSelected ? "선택 해제" : "선택"}`;

        return (
          <button
            key={login}
            type="button"
            disabled={disabled || atCap}
            onClick={() => onToggleReviewer(login)}
            title={tooltip}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold font-mono-code cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            style={{
              background: isSelected ? "var(--accent)" : "var(--warn-soft)",
              border: isSelected
                ? "1px solid var(--accent-border)"
                : "1px solid var(--divider)",
              color: isSelected ? "#ffffff" : "var(--text-primary)",
            }}
          >
            {isSelected && <Check className="w-3 h-3 shrink-0" />}
            <span>@{login}</span>
            {isJjdrRequested ? (
              <span
                className="text-[9.5px] font-sans font-semibold px-1.5 py-[1px] rounded-full"
                style={
                  isSelected
                    ? { background: "rgba(255, 255, 255, 0.22)", color: "#ffffff" }
                    : { background: "var(--run-soft)", color: "var(--run-fg)" }
                }
              >
                Requested
              </span>
            ) : isCompletedCurrentSha ? (
              <span
                className="text-[9.5px] font-sans font-semibold px-1.5 py-[1px] rounded-full"
                style={
                  isSelected
                    ? { background: "rgba(255, 255, 255, 0.22)", color: "#ffffff" }
                    : { background: "var(--ready-soft)", color: "var(--ready-fg)" }
                }
              >
                완료
              </span>
            ) : null}
          </button>
        );
      })}

      <button
        type="button"
        disabled={disabled}
        onClick={() => setEditing((v) => !v)}
        title={editing ? "즐겨찾기 편집 완료" : "즐겨찾기에서 리뷰어 해제"}
        className="ml-auto text-[10px] font-semibold px-1.5 py-0.5 rounded-md cursor-pointer hover:opacity-80 disabled:opacity-40 shrink-0"
        style={{
          color: editing ? "var(--accent)" : "var(--text-muted)",
          background: editing ? "var(--accent-soft)" : "transparent",
        }}
      >
        {editing ? "완료" : "편집"}
      </button>
    </div>
  );
});
