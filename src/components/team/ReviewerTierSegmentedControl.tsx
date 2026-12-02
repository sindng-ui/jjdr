import React from "react";
import type { ReviewModelTier } from "../../types/domain";
import {
  REVIEW_MODEL_TIER_META,
  REVIEW_MODEL_TIER_ORDER,
} from "../../utils/teamReviews";

interface ReviewerTierSegmentedControlProps {
  value: ReviewModelTier;
  onChange: (tier: ReviewModelTier) => void;
  size?: "xs" | "sm";
  disabled?: boolean;
}

export const ReviewerTierSegmentedControl = React.memo(
  function ReviewerTierSegmentedControl({
    value,
    onChange,
    size = "xs",
    disabled = false,
  }: ReviewerTierSegmentedControlProps) {
    const padClass = size === "sm" ? "px-2.5 py-1 text-[11px]" : "px-2 py-0.5 text-[10.5px]";

    return (
      <div
        className="inline-flex items-center rounded-full p-0.5 shrink-0"
        style={{
          background: "var(--pill-bg)",
          border: "1px solid var(--pill-border)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {REVIEW_MODEL_TIER_ORDER.map((tier) => {
          const active = value === tier;
          const meta = REVIEW_MODEL_TIER_META[tier];
          return (
            <button
              key={tier}
              type="button"
              disabled={disabled}
              onClick={(e) => {
                e.stopPropagation();
                onChange(tier);
              }}
              title={`${meta.label} (${meta.enLabel}) — ${meta.desc}`}
              className={`${padClass} rounded-full font-bold cursor-pointer transition-colors disabled:opacity-45`}
              style={
                active
                  ? {
                      background: meta.bg,
                      color: meta.fg,
                      border: `1px solid ${meta.border}`,
                    }
                  : {
                      background: "transparent",
                      color: "var(--text-muted)",
                      border: "1px solid transparent",
                    }
              }
            >
              {meta.label}
            </button>
          );
        })}
      </div>
    );
  }
);
