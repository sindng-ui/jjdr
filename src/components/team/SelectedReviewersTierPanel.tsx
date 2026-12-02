import React from "react";
import { X } from "lucide-react";
import type { ReviewModelTier } from "../../types/domain";
import { ReviewerTierSegmentedControl } from "./ReviewerTierSegmentedControl";

interface SelectedReviewersTierPanelProps {
  defaultTier: ReviewModelTier;
  onChangeDefaultTier: (tier: ReviewModelTier) => void;
  selectedIds: string[];
  tierByReviewer: Record<string, ReviewModelTier>;
  onChangeReviewerTier: (login: string, tier: ReviewModelTier) => void;
  onRemoveReviewer: (login: string) => void;
  disabled?: boolean;
}

export const SelectedReviewersTierPanel = React.memo(
  function SelectedReviewersTierPanel({
    defaultTier,
    onChangeDefaultTier,
    selectedIds,
    tierByReviewer,
    onChangeReviewerTier,
    onRemoveReviewer,
    disabled = false,
  }: SelectedReviewersTierPanelProps) {
    return (
      <div className="space-y-2">
        {/* Default Model Tier selector for newly picked reviewers */}
        <div
          className="rounded-xl px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--divider)",
          }}
        >
          <div className="min-w-0">
            <span
              className="text-[11px] font-bold"
              style={{ color: "var(--text-secondary)" }}
            >
              기본 AI 모델 등급
            </span>
            <span
              className="text-[10.5px] ml-1.5"
              style={{ color: "var(--text-muted)" }}
            >
              (리뷰어별로 아래에서 개별 변경 가능 · 한도 초과 시 하급 자동 Fallback)
            </span>
          </div>
          <ReviewerTierSegmentedControl
            value={defaultTier}
            onChange={onChangeDefaultTier}
            size="xs"
            disabled={disabled}
          />
        </div>

        {/* Per-Reviewer Selected Rows with Individual Tier Assignment */}
        {selectedIds.length > 0 && (
          <div
            className="rounded-xl p-2.5 space-y-1.5"
            style={{
              background: "var(--accent-soft)",
              border: "1px solid var(--accent-border)",
            }}
          >
            <div
              className="text-[10.5px] font-bold px-1"
              style={{ color: "var(--accent)" }}
            >
              선택된 리뷰어별 모델 등급 ({selectedIds.length}명)
            </div>
            <div className="space-y-1">
              {selectedIds.map((id) => {
                const tier = tierByReviewer[id] ?? defaultTier;
                return (
                  <div
                    key={id}
                    className="rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2"
                    style={{
                      background: "var(--card-bg)",
                      border: "1px solid var(--card-border)",
                    }}
                  >
                    <span
                      className="text-xs font-bold font-mono-code truncate"
                      style={{ color: "var(--text-primary)" }}
                    >
                      @{id}
                    </span>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <ReviewerTierSegmentedControl
                        value={tier}
                        onChange={(nextTier) =>
                          onChangeReviewerTier(id, nextTier)
                        }
                        size="xs"
                        disabled={disabled}
                      />
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => onRemoveReviewer(id)}
                        title={`@${id} 선택 해제`}
                        className="p-1 rounded-full hover:bg-black/15 cursor-pointer disabled:opacity-40"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  }
);
