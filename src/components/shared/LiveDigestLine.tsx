import React from "react";
import {
  formatLiveDigestForStage,
  LIVE_ACTIVITY_STAGE_META,
  type LiveActivityStage,
} from "../../utils/liveDigest";

const STAGE_BADGE_STYLE: Record<LiveActivityStage, React.CSSProperties> = {
  reading: {
    background: LIVE_ACTIVITY_STAGE_META.reading.bgVar,
    color: LIVE_ACTIVITY_STAGE_META.reading.colorVar,
  },
  editing: {
    background: LIVE_ACTIVITY_STAGE_META.editing.bgVar,
    color: LIVE_ACTIVITY_STAGE_META.editing.colorVar,
  },
  running: {
    background: LIVE_ACTIVITY_STAGE_META.running.bgVar,
    color: LIVE_ACTIVITY_STAGE_META.running.colorVar,
  },
  searching: {
    background: LIVE_ACTIVITY_STAGE_META.searching.bgVar,
    color: LIVE_ACTIVITY_STAGE_META.searching.colorVar,
  },
  web: {
    background: LIVE_ACTIVITY_STAGE_META.web.bgVar,
    color: LIVE_ACTIVITY_STAGE_META.web.colorVar,
  },
  agent: {
    background: LIVE_ACTIVITY_STAGE_META.agent.bgVar,
    color: LIVE_ACTIVITY_STAGE_META.agent.colorVar,
  },
  thinking: {
    background: LIVE_ACTIVITY_STAGE_META.thinking.bgVar,
    color: LIVE_ACTIVITY_STAGE_META.thinking.colorVar,
  },
};

const SCENIC_STAGE_BADGE_STYLE: Record<LiveActivityStage, React.CSSProperties> = {
  reading: {
    background: "rgba(56, 189, 248, 0.22)",
    color: "#bae6fd",
  },
  editing: {
    background: "rgba(52, 211, 153, 0.22)",
    color: "#a7f3d0",
  },
  running: {
    background: "rgba(251, 191, 36, 0.22)",
    color: "#fde68a",
  },
  searching: {
    background: "rgba(129, 140, 248, 0.24)",
    color: "#c7d2fe",
  },
  web: {
    background: "rgba(56, 189, 248, 0.22)",
    color: "#bae6fd",
  },
  agent: {
    background: "rgba(192, 132, 252, 0.24)",
    color: "#e9d5ff",
  },
  thinking: {
    background: "rgba(148, 163, 184, 0.22)",
    color: "#e2e8f0",
  },
};

interface LiveDigestLineProps {
  digest: string | null;
  stage?: LiveActivityStage | null;
  fallbackText?: string;
  prefix?: string;
  surface?: "default" | "scenic";
  className?: string;
  textClassName?: string;
}

/**
 * Zero-Blur, 0-subscription, primitive-props-only memoized single-line AI activity presenter.
 * Renders an optional Worker-precomputed tool stage micro-tag (`READ`/`EDIT`/`RUN`/...)
 * beside the de-duplicated live activity text.
 */
export const LiveDigestLine = React.memo(function LiveDigestLine({
  digest,
  stage = null,
  fallbackText,
  prefix,
  surface = "default",
  className = "",
  textClassName = "",
}: LiveDigestLineProps) {
  const effectiveDigest = digest && digest.trim().length > 0 ? digest : null;
  const effectiveStage = effectiveDigest ? stage : null;
  const stageMeta = effectiveStage
    ? LIVE_ACTIVITY_STAGE_META[effectiveStage]
    : null;
  const displayText = effectiveDigest
    ? formatLiveDigestForStage(effectiveDigest, effectiveStage)
    : fallbackText ?? "";

  if (!displayText) return null;

  const fullTooltip = effectiveDigest ?? fallbackText ?? displayText;

  return (
    <span
      className={`inline-flex items-center gap-1 min-w-0 max-w-full ${className}`.trim()}
      title={fullTooltip}
    >
      {prefix && <span className="shrink-0">{prefix}</span>}
      {effectiveStage && stageMeta && (
        <span
          className="shrink-0 px-1 py-[0.5px] rounded text-[9px] font-mono-code font-bold tracking-tight leading-tight"
          style={
            surface === "scenic"
              ? SCENIC_STAGE_BADGE_STYLE[effectiveStage]
              : STAGE_BADGE_STYLE[effectiveStage]
          }
        >
          {stageMeta.label}
        </span>
      )}
      <span className={`truncate min-w-0 ${textClassName}`.trim()}>
        {displayText}
      </span>
    </span>
  );
});
