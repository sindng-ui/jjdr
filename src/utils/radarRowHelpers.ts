import type { AutoReviewRowStatus } from "./radarAutoReview";

export interface AutoReviewPillStyle {
  bg: string;
  border: string;
  fg: string;
}

const ACTION_PILL_STYLE: AutoReviewPillStyle = {
  bg: "var(--action-soft)",
  border: "1px solid var(--action-border)",
  fg: "var(--action-fg)",
};

const WARN_PILL_STYLE: AutoReviewPillStyle = {
  bg: "var(--warn-soft)",
  border: "1px solid var(--warn-border)",
  fg: "var(--warn-fg)",
};

const RUN_PILL_STYLE: AutoReviewPillStyle = {
  bg: "var(--run-soft)",
  border: "1px solid var(--run-border)",
  fg: "var(--run-fg)",
};

const NEUTRAL_PILL_STYLE: AutoReviewPillStyle = {
  bg: "var(--pill-bg)",
  border: "1px solid var(--pill-border)",
  fg: "var(--text-secondary)",
};

export function getAutoReviewPillStyle(
  tone: AutoReviewRowStatus["tone"]
): AutoReviewPillStyle {
  if (tone === "action") return ACTION_PILL_STYLE;
  if (tone === "warn") return WARN_PILL_STYLE;
  if (tone === "run") return RUN_PILL_STYLE;
  return NEUTRAL_PILL_STYLE;
}
