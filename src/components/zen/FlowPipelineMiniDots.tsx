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
): { gapClass: string; sizeClass: string } {
  if (compact) {
    if (count <= 6) {
      return { gapClass: "gap-[2px]", sizeClass: "w-[4px] h-[4px]" };
    }
    if (count <= 8) {
      return { gapClass: "gap-[1.5px]", sizeClass: "w-[3.5px] h-[3.5px]" };
    }
    return { gapClass: "gap-[1px]", sizeClass: "w-[3px] h-[3px]" };
  }
  if (count <= 6) {
    return { gapClass: "gap-[3px]", sizeClass: "w-[5px] h-[5px]" };
  }
  if (count <= 8) {
    return { gapClass: "gap-[2px]", sizeClass: "w-[4px] h-[4px]" };
  }
  if (count <= 10) {
    return { gapClass: "gap-[1.5px]", sizeClass: "w-[3.5px] h-[3.5px]" };
  }
  return { gapClass: "gap-[1px]", sizeClass: "w-[3px] h-[3px]" };
}

type DotVisualKey = "done" | "awaiting_approval" | "active" | "skipped" | "pending";

const CLASSIC_DOT_STYLES: Record<DotVisualKey, React.CSSProperties> = {
  done: { background: "var(--ready-fg)" },
  awaiting_approval: { background: "var(--action-fg)" },
  active: { background: "var(--accent)" },
  skipped: {
    background: "transparent",
    border: "1px dashed var(--text-faint)",
    opacity: 0.45,
  },
  pending: { background: "var(--divider)" },
};

const SCENIC_DOT_STYLES: Record<DotVisualKey, React.CSSProperties> = {
  done: { background: "#34d399" },
  awaiting_approval: { background: "#f87171" },
  active: { background: "#38bdf8" },
  skipped: {
    background: "transparent",
    border: "1px dashed rgba(203, 213, 225, 0.35)",
  },
  pending: { background: "rgba(255, 255, 255, 0.22)" },
};

function resolveDotStyle(
  dot: FlowPipelineDotItem,
  surface: "classic" | "scenic"
): React.CSSProperties {
  const palette = surface === "scenic" ? SCENIC_DOT_STYLES : CLASSIC_DOT_STYLES;
  if (dot.status === "done") return palette.done;
  if (dot.status === "awaiting_approval") return palette.awaiting_approval;
  if (dot.isCurrent || dot.status === "active") return palette.active;
  if (dot.status === "skipped") return palette.skipped;
  return palette.pending;
}

/**
 * Dynamic pipeline mini progress dots (`getEffectiveFlowPipeline`-driven).
 * Renders 4.5px Zero-Blur stage dots compatible with built-in and custom Flow stages.
 */
export const FlowPipelineMiniDots = React.memo(function FlowPipelineMiniDots({
  dots,
  surface = "classic",
  compact = false,
  className = "",
}: FlowPipelineMiniDotsProps) {
  if (dots.length === 0) return null;

  const tooltip = formatFlowPipelineDotsTooltip(dots);
  const { gapClass, sizeClass } = resolveDotDensityClasses(dots.length, compact);

  return (
    <span
      className={`inline-flex items-center ${gapClass} shrink-0 ${className}`}
      title={tooltip}
      aria-label={tooltip}
    >
      {dots.map((dot) => (
        <span
          key={dot.stage}
          className={`${sizeClass} rounded-full shrink-0`}
          style={resolveDotStyle(dot, surface)}
        />
      ))}
    </span>
  );
});
