import React, { useCallback } from "react";
import { FileDiff, Pencil, Play, Trash2, Zap } from "lucide-react";
import type { CosmosWorkerNode } from "../../utils/zenDispatchCosmos";
import {
  formatFormalRowSubtitle,
  type FormalSectionKey,
  type FormalWidthTier,
} from "../../utils/zenDispatchFormal";
import { getCosmosPrTone } from "./ZenDispatchPlanetNode";
import { FlowStageChip } from "../flow/FlowStageChip";

const AUX_BTN_STYLE: React.CSSProperties = {
  background: "var(--input-bg)",
  color: "var(--text-secondary)",
  border: "1px solid var(--pill-border)",
};

const HOVER_OVERLAY_STYLE: React.CSSProperties = {
  background: "var(--modal-bg)",
  borderColor: "var(--card-border)",
  boxShadow: "0 4px 12px rgba(0, 0, 0, 0.24)",
};

const WAKE_BTN_STYLE: React.CSSProperties = {
  background: "var(--accent-soft)",
  color: "var(--accent)",
  border: "1px solid var(--accent-border)",
};

const STAMP_BADGE_STYLE: React.CSSProperties = {
  background: "var(--modal-bg)",
  color: "var(--ready-fg)",
  border: "1.5px solid var(--ready-fg)",
};

const MERGED_BADGE_STYLE: React.CSSProperties = {
  background: "var(--ready-soft)",
  color: "var(--ready-fg)",
  border: "1px solid var(--ready-border)",
};

const EMPTY_SLOT_CHIP_STYLE: React.CSSProperties = {
  background: "transparent",
  color: "var(--text-muted)",
  borderColor: "var(--pill-border)",
};

const ROOT_SLOT_CHIP_STYLE: React.CSSProperties = {
  background: "var(--accent-soft)",
  color: "var(--accent)",
  border: "1px solid var(--accent-border)",
};

const BRANCH_SLOT_CHIP_STYLE: React.CSSProperties = {
  background: "var(--ready-soft)",
  color: "var(--ready-fg)",
  border: "1px solid var(--ready-border)",
};

const INLINE_ROOT_TAG_STYLE: React.CSSProperties = {
  background: "var(--input-bg)",
  color: "var(--text-muted)",
  border: "1px solid var(--divider)",
};

const EMPTY_PILL_STYLE: React.CSSProperties = {
  background: "var(--input-bg)",
  color: "var(--text-muted)",
  border: "1px solid var(--pill-border)",
};

const AGENT_IDLE_PILL_STYLE: React.CSSProperties = {
  background: "var(--input-bg)",
  color: "var(--ready-fg)",
  border: "1px solid var(--divider)",
};

const AGENT_RUNNING_PILL_STYLE: React.CSSProperties = {
  background: "var(--run-soft)",
  color: "var(--run-fg)",
  border: "1px solid var(--run-border)",
};

function getWorkerDotColor(state: CosmosWorkerNode["state"]): string {
  if (state === "ai_idle") return "var(--ready-fg)";
  if (state === "running") return "var(--run-fg)";
  return "var(--text-muted)";
}

function formatAgentReadyLabel(node: CosmosWorkerNode): string {
  const rawAgent = node.worker.aiSession?.agentLabel?.trim();
  const agent = rawAgent
    ? rawAgent.charAt(0).toUpperCase() + rawAgent.slice(1)
    : "AI";
  if (node.state === "ai_idle") return `${agent} 대기`;
  if (node.state === "running") return `${agent} 작업중`;
  return node.worker.worktree.is_merged ? "정리 가능" : "빈 슬롯";
}

function resolveCol1Width(
  showProjectBadge: boolean,
  widthTier: FormalWidthTier,
  projectColWidthPx?: number
): string {
  if (!showProjectBadge) {
    return widthTier === "compact" ? "62px" : "72px";
  }
  if (projectColWidthPx && Number.isFinite(projectColWidthPx)) {
    return `${projectColWidthPx}px`;
  }
  if (widthTier === "wide") return "184px";
  if (widthTier === "medium") return "148px";
  return "118px";
}

interface ZenDispatchFormalRowProps {
  node: CosmosWorkerNode;
  sectionKey: FormalSectionKey;
  isFirst: boolean;
  widthTier: FormalWidthTier;
  showProjectBadge: boolean;
  projectColWidthPx?: number;
  isSelected: boolean;
  isLaunching: boolean;
  isWaking: boolean;
  onSelect: (node: CosmosWorkerNode) => void;
  onReviewFix: (node: CosmosWorkerNode) => void;
  onWakeAi: (node: CosmosWorkerNode) => void;
  onEdit: (node: CosmosWorkerNode) => void;
  onDiff: (node: CosmosWorkerNode) => void;
  onTeardown: (node: CosmosWorkerNode) => void;
}

export const ZenDispatchFormalRow = React.memo(function ZenDispatchFormalRow({
  node,
  sectionKey,
  isFirst,
  widthTier,
  showProjectBadge,
  projectColWidthPx,
  isSelected,
  isLaunching,
  isWaking,
  onSelect,
  onReviewFix,
  onWakeAi,
  onEdit,
  onDiff,
  onTeardown,
}: ZenDispatchFormalRowProps) {
  const tone = getCosmosPrTone(
    node.reviewStatus,
    node.prNumber,
    node.primaryReviewer,
    node.actionableCount
  );
  const isMerged = node.worker.worktree.is_merged;
  const isMain = node.worker.worktree.is_main;
  const isReserve = sectionKey === "reserve";
  const isUrgent =
    !isMerged &&
    (node.reviewStatus === "changes_requested" ||
      node.reviewStatus === "commented");
  const hasActionable = Boolean(node.authoredReview) && isUrgent;
  const dotColor = getWorkerDotColor(node.state);
  const workerStatusLabel = formatAgentReadyLabel(node);
  const project = node.worker.project;
  const dirtyCount = node.worker.worktree.dirty_count;
  const isCompact = widthTier === "compact";
  const isWide = widthTier === "wide";
  const subtitle = formatFormalRowSubtitle(node);
  const col1Width = resolveCol1Width(
    showProjectBadge,
    widthTier,
    projectColWidthPx
  );
  const pyCls = isReserve ? "py-2" : "py-2.5";

  const handleClick = useCallback(() => onSelect(node), [onSelect, node]);
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        onSelect(node);
      }
    },
    [onSelect, node]
  );
  const handleFixClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onReviewFix(node);
    },
    [onReviewFix, node]
  );
  const handleWakeClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onWakeAi(node);
    },
    [onWakeAi, node]
  );
  const handleEditClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onEdit(node);
    },
    [onEdit, node]
  );
  const handleDiffClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onDiff(node);
    },
    [onDiff, node]
  );
  const handleTeardownClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onTeardown(node);
    },
    [onTeardown, node]
  );

  const tooltip = [
    project.name,
    node.prNumber ? `PR #${node.prNumber}` : null,
    node.prTitle,
    node.displayName || node.worker.worktree.branch,
    node.note ? `메모: ${node.note}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const ctaSizeCls = isCompact ? "w-7 h-7" : "px-2.5 py-1";
  const primaryCta =
    hasActionable && tone ? (
      <button
        type="button"
        onClick={handleFixClick}
        title="리뷰 지적 반영 프롬프트 열기"
        className={`inline-flex items-center justify-center gap-1 rounded-lg text-xs font-extrabold cursor-pointer shrink-0 ${ctaSizeCls}`}
        style={{
          background: tone.bg,
          color: tone.fg,
          border: `1px solid ${tone.border}`,
        }}
      >
        <Zap className="w-3 h-3 shrink-0" />
        {!isCompact && <span>반영</span>}
      </button>
    ) : isMerged && !isMain ? (
      <button
        type="button"
        onClick={handleTeardownClick}
        title="머지된 워크트리 정리"
        className={`inline-flex items-center justify-center gap-1 rounded-lg text-xs font-semibold cursor-pointer shrink-0 ${ctaSizeCls}`}
        style={AUX_BTN_STYLE}
      >
        <Trash2 className="w-3 h-3 shrink-0" />
        {!isCompact && <span>정리</span>}
      </button>
    ) : node.state === "empty" && !isMerged ? (
      <button
        type="button"
        disabled={isWaking}
        onClick={handleWakeClick}
        title="AI 깨우기"
        className={`inline-flex items-center justify-center gap-1 rounded-lg text-xs font-bold cursor-pointer shrink-0 disabled:opacity-50 ${ctaSizeCls}`}
        style={WAKE_BTN_STYLE}
      >
        <Play className="w-3 h-3 shrink-0" />
        {!isCompact && <span>깨우기</span>}
      </button>
    ) : sectionKey === "ready" && node.state !== "running" ? (
      <span
        aria-hidden="true"
        className={`zen-dispatch-formal-dispatch-ghost inline-flex items-center justify-center rounded-lg text-xs font-bold shrink-0 ${ctaSizeCls}`}
      >
        {isCompact ? "↵" : "지시 ↵"}
      </span>
    ) : null;

  const hasRightCta = Boolean(primaryCta);
  const isWakeCta =
    !(hasActionable && tone) &&
    !(isMerged && !isMain) &&
    node.state === "empty" &&
    !isMerged;
  const hoverRightCls = hasRightCta
    ? isCompact
      ? "right-[44px]"
      : isWakeCta
      ? "right-[98px]"
      : "right-[88px]"
    : "right-2.5";

  const hoverAuxOverlay = (
    <div
      className={`zen-dispatch-formal-hover-overlay absolute ${hoverRightCls} top-1/2 -translate-y-1/2 z-20 inline-flex items-center gap-1 px-1.5 py-1 rounded-full border`}
      style={HOVER_OVERLAY_STYLE}
    >
      <button
        type="button"
        onClick={handleEditClick}
        title="워크트리 이름·PR 편집"
        aria-label="워크트리 편집"
        className="inline-flex items-center justify-center w-6 h-6 rounded-full cursor-pointer"
        style={AUX_BTN_STYLE}
      >
        <Pencil className="w-3 h-3" />
      </button>
      <button
        type="button"
        onClick={handleDiffClick}
        title={dirtyCount > 0 ? `Diff 보기 (${dirtyCount}개 변경)` : "Diff 보기"}
        aria-label="Diff 보기"
        className="inline-flex items-center justify-center gap-0.5 px-1.5 h-6 rounded-full text-[11px] font-mono-code cursor-pointer"
        style={AUX_BTN_STYLE}
      >
        <FileDiff className="w-3 h-3" />
        {dirtyCount > 0 && <span>{dirtyCount}</span>}
      </button>
      {!isMain && !isMerged && (
        <button
          type="button"
          onClick={handleTeardownClick}
          title="워크트리 정리"
          aria-label="워크트리 정리"
          className="inline-flex items-center justify-center w-6 h-6 rounded-full cursor-pointer"
          style={AUX_BTN_STYLE}
        >
          <Trash2 className="w-3 h-3" />
        </button>
      )}
    </div>
  );

  const stampBadge = isLaunching ? (
    <span
      className="zen-dispatch-formal-stamp shrink-0 px-2 py-0.5 rounded-full font-mono-code text-[10px] font-black tracking-wider"
      style={STAMP_BADGE_STYLE}
    >
      DISPATCHED!
    </span>
  ) : null;

  const prBadge =
    node.prNumber !== null ? (
      <span
        className="zen-dispatch-pr-num inline-flex items-center px-1.5 py-0.5 rounded-md font-mono-code text-xs font-black leading-none shrink-0"
        style={
          isMerged
            ? MERGED_BADGE_STYLE
            : tone
            ? {
                background: tone.bg,
                color: tone.fg,
                border: `1px solid ${tone.border}`,
              }
            : undefined
        }
      >
        #{node.prNumber}
      </span>
    ) : null;

  const singleScopeSlotChip = prBadge ?? (
    isMerged ? (
      <span
        className="font-mono-code inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-bold leading-none shrink-0"
        style={MERGED_BADGE_STYLE}
      >
        MERGED
      </span>
    ) : node.state === "empty" ? (
      <span
        className="font-mono-code inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-semibold leading-none border border-dashed shrink-0"
        style={EMPTY_SLOT_CHIP_STYLE}
      >
        EMPTY
      </span>
    ) : isMain ? (
      <span
        className="font-mono-code inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-bold leading-none shrink-0"
        style={ROOT_SLOT_CHIP_STYLE}
      >
        ROOT
      </span>
    ) : (
      <span
        className="font-mono-code inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-bold leading-none shrink-0"
        style={BRANCH_SLOT_CHIP_STYLE}
      >
        BRANCH
      </span>
    )
  );

  const statusPill = isMerged ? (
    <span
      className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-mono-code font-bold truncate max-w-[118px]"
      style={MERGED_BADGE_STYLE}
    >
      MERGED
    </span>
  ) : tone ? (
    <span
      className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold truncate max-w-[128px]"
      style={{
        background: tone.bg,
        color: tone.fg,
        border: `1px solid ${tone.border}`,
      }}
    >
      {tone.label}
    </span>
  ) : node.state === "empty" ? (
    <span
      className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium truncate max-w-[118px]"
      style={EMPTY_PILL_STYLE}
    >
      빈 슬롯
    </span>
  ) : (
    <span
      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-mono-code font-semibold truncate max-w-[124px]"
      style={
        node.state === "running"
          ? AGENT_RUNNING_PILL_STYLE
          : AGENT_IDLE_PILL_STYLE
      }
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
          node.state === "running" ? "zen-dispatch-pulsar" : ""
        }`}
        style={{ background: dotColor }}
      />
      <span className="truncate">{workerStatusLabel}</span>
    </span>
  );

  const showStatusPill =
    isWide ||
    (widthTier === "medium" && (isUrgent || node.state === "running"));

  const col1BarColor = isSelected
    ? "var(--accent)"
    : showProjectBadge
    ? project.color
    : isUrgent && tone
    ? tone.fg
    : sectionKey === "ready"
    ? "var(--ready-fg)"
    : "var(--text-faint)";

  const col1BarOpacity =
    isSelected || sectionKey === "urgent" ? 1 : isReserve ? 0.55 : 0.92;

  const col1Bg = isSelected
    ? undefined
    : showProjectBadge
    ? `color-mix(in srgb, ${project.color} ${isReserve ? "6%" : "10%"}, var(--input-bg))`
    : "var(--input-bg)";

  const showInlineRootTag =
    isMain && (showProjectBadge || node.prNumber !== null);

  return (
    <div
      role="button"
      tabIndex={0}
      title={tooltip}
      aria-pressed={isSelected}
      data-formal-card-key={node.cardKey}
      data-active={isSelected ? "true" : "false"}
      data-urgent={sectionKey === "urgent" ? "true" : undefined}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className="zen-dispatch-formal-row relative grid items-stretch cursor-pointer outline-none text-xs"
      style={{
        gridTemplateColumns: `${col1Width} minmax(0, 1fr) auto`,
        background: isSelected ? "var(--accent-soft)" : undefined,
        borderTop: isFirst ? undefined : "1px solid var(--divider)",
      }}
    >
      {/* Col 1: Full-height Project Tinted Identity Zone (All Scope) or Compact Type Slot (Single Scope) */}
      <div
        className={`relative min-w-0 ${
          isCompact ? "pl-3 pr-2" : "pl-3.5 pr-2.5"
        } ${pyCls} border-r flex flex-col justify-center gap-1`}
        style={{
          background: col1Bg,
          borderColor: "var(--divider)",
        }}
        title={
          showProjectBadge
            ? `${project.name}${node.prNumber ? ` #${node.prNumber}` : ""}`
            : undefined
        }
      >
        <span
          aria-hidden="true"
          className="absolute left-0 top-0 bottom-0 w-[3.5px]"
          style={{
            background: col1BarColor,
            opacity: col1BarOpacity,
          }}
        />

        {showProjectBadge ? (
          <>
            <span
              className="font-mono-code text-xs font-extrabold truncate leading-tight"
              style={{
                color: isReserve
                  ? "var(--text-secondary)"
                  : `color-mix(in srgb, ${project.color} 68%, var(--text-primary))`,
              }}
            >
              {project.name}
            </span>
            {prBadge && <div className="flex items-center">{prBadge}</div>}
          </>
        ) : (
          <div className="flex items-center">{singleScopeSlotChip}</div>
        )}
      </div>

      {/* Col 2: Aligned Worktree Name + Non-redundant Subtitle */}
      <div
        className={`min-w-0 ${
          isCompact ? "pl-2.5 pr-1.5" : "pl-3 pr-2"
        } ${pyCls} flex flex-col justify-center`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {node.state === "running" && (
            <span
              className="w-2 h-2 rounded-full shrink-0 zen-dispatch-pulsar"
              style={{ background: "var(--run-fg)" }}
              title={workerStatusLabel}
            />
          )}
          <span
            className={
              isReserve
                ? "text-[13px] font-bold tracking-tight truncate"
                : "text-sm font-extrabold tracking-tight truncate"
            }
            style={{
              color: isReserve ? "var(--text-secondary)" : "var(--text-primary)",
            }}
          >
            {node.label}
          </span>
          {showInlineRootTag && (
            <span
              className="font-mono-code px-1.5 py-0.5 rounded text-[10px] font-bold leading-none shrink-0"
              style={INLINE_ROOT_TAG_STYLE}
            >
              ROOT
            </span>
          )}
          <FlowStageChip
            projectId={project.id}
            projectName={project.name}
            worktreePath={node.worker.worktree.path}
            branch={node.worker.worktree.branch}
            sessionAddress={node.worker.aiSession?.address ?? null}
            showFullLabel={isWide}
            omitPrPrefix={node.prNumber !== null}
            returnToZenInbox={false}
          />
          {stampBadge}
        </div>
        {subtitle && (
          <div
            className="mt-0.5 text-xs truncate"
            style={{ color: "var(--text-muted)" }}
          >
            {subtitle}
          </div>
        )}
      </div>

      {/* Col 3: Status Pill + Primary / Ghost CTA */}
      <div
        className={`flex items-center gap-2 ${
          isCompact ? "pr-2.5" : "pr-3"
        } ${pyCls} shrink-0`}
      >
        {showStatusPill && statusPill}
        {primaryCta}
      </div>

      {hoverAuxOverlay}
    </div>
  );
});
