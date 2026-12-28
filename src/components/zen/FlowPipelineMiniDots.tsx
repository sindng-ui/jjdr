import React from "react";
import type { FlowPipelineDotItem } from "../../utils/zenChillFlows";

interface FlowPipelineMiniDotsProps {
  dots: readonly FlowPipelineDotItem[];
  surface?: "classic" | "scenic";
  className?: string;
}

function dotStatusSymbol(dot: FlowPipelineDotItem): string {
  if (dot.status === "done") return "✓";
  if (dot.status === "skipped") return "–";
  if (dot.status === "awaiting_approval") return "!";
  if (dot.isCurrent || dot.status === "active") return "●";
  return "○";
}

function resolveDotStyle(
  dot: FlowPipelineDotItem,
  surface: "classic" | "scenic"
): React.CSSProperties {
  if (surface === "scenic") {
    if (dot.status === "done") {
      return { background: "#34d399" };
    }
    if (dot.status === "awaiting_approval") {
      return { background: "#f87171" };
    }
    if (dot.isCurrent || dot.status === "active") {
      return { background: "#38bdf8" };
    }
    if (dot.status === "skipped") {
      return {
        background: "transparent",
        border: "1px dashed rgba(203, 213, 225, 0.35)",
      };
    }
    return { background: "rgba(255, 255, 255, 0.22)" };
  }

  if (dot.status === "done") {
    return { background: "var(--ready-fg)" };
  }
  if (dot.status === "awaiting_approval") {
    return { background: "var(--action-fg)" };
  }
  if (dot.isCurrent || dot.status === "active") {
    return { background: "var(--accent)" };
  }
  if (dot.status === "skipped") {
    return {
      background: "transparent",
      border: "1px dashed var(--text-faint)",
      opacity: 0.45,
    };
  }
  return { background: "var(--divider)" };
}

/**
 * Dynamic pipeline mini progress dots (`getEffectiveFlowPipeline`-driven).
 * Renders 4.5px Zero-Blur stage dots compatible with built-in and custom Flow stages.
 */
export const FlowPipelineMiniDots = React.memo(function FlowPipelineMiniDots({
  dots,
  surface = "classic",
  className = "",
}: FlowPipelineMiniDotsProps) {
  if (dots.length === 0) return null;

  const tooltip = dots
    .map((d) => `${d.label} ${dotStatusSymbol(d)}`)
    .join(" · ");

  return (
    <span
      className={`inline-flex items-center gap-[3px] shrink-0 ${className}`}
      title={tooltip}
      aria-label={tooltip}
    >
      {dots.map((dot) => (
        <span
          key={dot.stage}
          className="w-[5px] h-[5px] rounded-full shrink-0"
          style={resolveDotStyle(dot, surface)}
        />
      ))}
    </span>
  );
});
