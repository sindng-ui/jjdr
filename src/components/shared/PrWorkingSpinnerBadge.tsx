import React from "react";
import {
  formatPrWorkingTooltip,
  type RunningPrWorktreeMatch,
} from "../../utils/prWorkingStatus";

export type PrWorkingSpinnerVariant =
  | "pill"
  | "compact"
  | "scenic"
  | "repo_group";

export interface PrWorkingSpinnerBadgeProps {
  match?: RunningPrWorktreeMatch | null;
  repoWorkingCount?: number;
  variant: PrWorkingSpinnerVariant;
  label?: string;
  onOpenTerminal?: (match: RunningPrWorktreeMatch) => void;
}

const SCENIC_SPINNER_STYLE: React.CSSProperties = {
  borderColor: "rgba(56, 189, 248, 0.28)",
  borderTopColor: "#38bdf8",
  borderRightColor: "#38bdf8",
};

/**
 * Zero-Blur inline spinner badge showing that a local worktree linked to this PR
 * is actively running (`bucket === "running"`). Inherits `.jjdr-run-spinner` BG/idle pause.
 */
export const PrWorkingSpinnerBadge = React.memo(function PrWorkingSpinnerBadge({
  match = null,
  repoWorkingCount = 0,
  variant,
  label,
  onOpenTerminal,
}: PrWorkingSpinnerBadgeProps) {
  if (variant === "repo_group") {
    if (repoWorkingCount <= 0) return null;
    const text = label ?? `수정중 ${repoWorkingCount}`;
    return (
      <span
        title={`이 레포에서 ${repoWorkingCount}개 PR을 수정 중인 워크트리가 실행 중입니다`}
        className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full text-[10px] font-bold shrink-0"
        style={{
          background: "var(--run-soft)",
          border: "1px solid var(--run-border)",
          color: "var(--run-fg)",
        }}
      >
        <span
          className="jjdr-run-spinner jjdr-run-spinner-xs shrink-0"
          aria-hidden="true"
        />
        <span>{text}</span>
      </span>
    );
  }

  if (!match) return null;

  const clickable = Boolean(onOpenTerminal);
  const tooltip = formatPrWorkingTooltip(match, clickable);

  const handleClick = (e: React.MouseEvent) => {
    if (!onOpenTerminal) return;
    e.stopPropagation();
    onOpenTerminal(match);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!onOpenTerminal) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      onOpenTerminal(match);
    }
  };

  if (variant === "scenic") {
    const spinnerEl = (
      <span
        className="jjdr-run-spinner jjdr-run-spinner-xs shrink-0"
        style={SCENIC_SPINNER_STYLE}
        aria-hidden="true"
      />
    );
    if (clickable) {
      return (
        <button
          type="button"
          onClick={handleClick}
          onKeyDown={handleKeyDown}
          title={tooltip}
          aria-label={tooltip}
          className="inline-flex items-center justify-center p-0.5 rounded-full cursor-pointer hover:bg-sky-400/20 shrink-0"
        >
          {spinnerEl}
        </button>
      );
    }
    return (
      <span
        title={tooltip}
        aria-label={tooltip}
        className="inline-flex items-center justify-center shrink-0"
      >
        {spinnerEl}
      </span>
    );
  }

  const isPill = variant === "pill";
  const text = label ?? (isPill ? "수정 중" : "수정중");
  const className = isPill
    ? `inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
        clickable ? "cursor-pointer hover:opacity-85 transition-opacity" : ""
      }`
    : `inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full text-[9.5px] font-bold shrink-0 ${
        clickable ? "cursor-pointer hover:opacity-85 transition-opacity" : ""
      }`;

  const pillStyle: React.CSSProperties = {
    background: "var(--run-soft)",
    border: "1px solid var(--run-border)",
    color: "var(--run-fg)",
  };

  const content = (
    <>
      <span
        className="jjdr-run-spinner jjdr-run-spinner-xs shrink-0"
        aria-hidden="true"
      />
      <span>{text}</span>
    </>
  );

  if (clickable) {
    return (
      <button
        type="button"
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        title={tooltip}
        aria-label={tooltip}
        className={className}
        style={pillStyle}
      >
        {content}
      </button>
    );
  }

  return (
    <span title={tooltip} className={className} style={pillStyle}>
      {content}
    </span>
  );
});
