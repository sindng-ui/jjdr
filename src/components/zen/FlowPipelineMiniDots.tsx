import React from "react";
import type { FlowPipelineDotItem } from "../../utils/zenChillFlows";

interface FlowPipelineMiniDotsProps {
  dots: readonly FlowPipelineDotItem[];
  surface?: "classic" | "scenic";
  compact?: boolean;
  className?: string;
}

function dotStatusSymbol(dot: FlowPipelineDotItem): string {
  if (dot.status === "done") return "✓";
  if (dot.status === "skipped") return "–";
  if (dot.status === "awaiting_approval") return "!";
  if (dot.isCurrent || dot.status === "active") return "●";
  return "○";
}

export function formatFlowPipelineDotsTooltip(
  dots: readonly FlowPipelineDotItem[]
): string {
  if (dots.length === 0) return "";
  return dots.map((d) => `${d.label} ${dotStatusSymbol(d)}`).join(" · ");
}

function resolveDotDensityClasses(
  count: number,
  compact: boolean
): { gapClass: string; widthClass: string } {
  if (compact) {
    return {
      gapClass: count <= 8 ? "gap-[2px]" : "gap-[1px]",
      widthClass: "w-[40px]",
    };
  }
  return {
    gapClass: count <= 8 ? "gap-[2px]" : "gap-[1.5px]",
    widthClass: "w-[50px]",
  };
}

type DotVisualKey = "done" | "awaiting_approval" | "active" | "skipped" | "pending";

const CLASSIC_DOT_STYLES: Record<DotVisualKey, React.CSSProperties> = {
  done: { background: "var(--ready-fg)", opacity: 0.85 },
  awaiting_approval: { background: "var(--action-fg)" },
  active: { background: "var(--accent)" },
  skipped: {
    background: "transparent",
    borderBottom: "1.5px dashed var(--text-faint)",
    opacity: 0.55,
    borderRadius: 0,
  },
  pending: { background: "var(--divider)" },
};

const SCENIC_DOT_STYLES: Record<DotVisualKey, React.CSSProperties> = {
  done: { background: "#34d399", opacity: 0.85 },
  awaiting_approval: { background: "#f87171" },
  active: { background: "#38bdf8" },
  skipped: {
    background: "transparent",
    borderBottom: "1.5px dashed rgba(203, 213, 225, 0.42)",
    opacity: 0.6,
    borderRadius: 0,
  },
  pending: { background: "rgba(255, 255, 255, 0.22)" },
};

const SEGMENT_CURRENT_CLASSIC_STYLE: React.CSSProperties = {
  flexGrow: 2.2,
  height: "4.5px",
};

const SEGMENT_CURRENT_COMPACT_STYLE: React.CSSProperties = {
  flexGrow: 2.2,
  height: "3.5px",
};

const SEGMENT_BASE_CLASSIC_STYLE: React.CSSProperties = {
  flexGrow: 1,
  height: "3px",
};

const SEGMENT_BASE_COMPACT_STYLE: React.CSSProperties = {
  flexGrow: 1,
  height: "2.5px",
};

const SEGMENT_SKIPPED_STYLE: React.CSSProperties = {
  flexGrow: 1,
  height: "2px",
};

type SegmentStyleKey = DotVisualKey | "doneCurrent";

function buildSegmentStyleMap(
  palette: Record<DotVisualKey, React.CSSProperties>,
  compact: boolean
): Record<SegmentStyleKey, React.CSSProperties> {
  const curGeom = compact
    ? SEGMENT_CURRENT_COMPACT_STYLE
    : SEGMENT_CURRENT_CLASSIC_STYLE;
  const baseGeom = compact
    ? SEGMENT_BASE_COMPACT_STYLE
    : SEGMENT_BASE_CLASSIC_STYLE;
  return {
    done: { ...palette.done, ...baseGeom },
    doneCurrent: { ...palette.done, ...curGeom, opacity: 1 },
    awaiting_approval: { ...palette.awaiting_approval, ...curGeom },
    active: { ...palette.active, ...curGeom },
    skipped: { ...palette.skipped, ...SEGMENT_SKIPPED_STYLE },
    pending: { ...palette.pending, ...baseGeom },
  };
}

const CLASSIC_SEG_STYLES = buildSegmentStyleMap(CLASSIC_DOT_STYLES, false);
const CLASSIC_SEG_COMPACT_STYLES = buildSegmentStyleMap(CLASSIC_DOT_STYLES, true);
const SCENIC_SEG_STYLES = buildSegmentStyleMap(SCENIC_DOT_STYLES, false);
const SCENIC_SEG_COMPACT_STYLES = buildSegmentStyleMap(SCENIC_DOT_STYLES, true);

function resolveDotStyle(
  dot: FlowPipelineDotItem,
  surface: "classic" | "scenic",
  compact: boolean
): React.CSSProperties {
  const table =
    surface === "scenic"
      ? compact
        ? SCENIC_SEG_COMPACT_STYLES
        : SCENIC_SEG_STYLES
      : compact
      ? CLASSIC_SEG_COMPACT_STYLES
      : CLASSIC_SEG_STYLES;

  if (dot.status === "done") {
    return dot.isCurrent ? table.doneCurrent : table.done;
  }
  if (dot.status === "awaiting_approval") return table.awaiting_approval;
  if (dot.isCurrent || dot.status === "active") return table.active;
  if (dot.status === "skipped") return table.skipped;
  return table.pending;
}

/**
 * Dynamic pipeline Segmented Micro-Track (`getEffectiveFlowPipeline`-driven).
 * Elongates the active/current stage segment (~2.2x) for instant peripheral-vision
 * stage recognition while preserving fixed width & Zero-Blur performance.
 */
export const FlowPipelineMiniDots = React.memo(function FlowPipelineMiniDots({
  dots,
  surface = "classic",
  compact = false,
  className = "",
}: FlowPipelineMiniDotsProps) {
  if (dots.length === 0) return null;

  const tooltip = formatFlowPipelineDotsTooltip(dots);
  const { gapClass, widthClass } = resolveDotDensityClasses(dots.length, compact);

  return (
    <span
      className={`inline-flex items-center ${gapClass} ${widthClass} shrink-0 ${className}`}
      title={tooltip}
      aria-label={tooltip}
    >
      {dots.map((dot) => (
        <span
          key={dot.stage}
          className="rounded-full min-w-[3px]"
          style={resolveDotStyle(dot, surface, compact)}
        />
      ))}
    </span>
  );
});
