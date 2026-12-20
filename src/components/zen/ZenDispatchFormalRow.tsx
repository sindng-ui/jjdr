import React, { useCallback } from "react";
import { FileDiff, Pencil, Play, Trash2, Zap } from "lucide-react";
import type { CosmosWorkerNode } from "../../utils/zenDispatchCosmos";
import type { FormalWidthTier } from "../../utils/zenDispatchFormal";
import { getCosmosPrTone } from "./ZenDispatchPlanetNode";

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

interface ZenDispatchFormalRowProps {
  node: CosmosWorkerNode;
  widthTier: FormalWidthTier;
  showProjectBadge: boolean;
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
  widthTier,
  showProjectBadge,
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
  const handleFixClick = useCallback((e: React.MouseEvent) => { e.stopPropagation(); onReviewFix(node); }, [onReviewFix, node]);
  const handleWakeClick = useCallback((e: React.MouseEvent) => { e.stopPropagation(); onWakeAi(node); }, [onWakeAi, node]);
  const handleEditClick = useCallback((e: React.MouseEvent) => { e.stopPropagation(); onEdit(node); }, [onEdit, node]);
  const handleDiffClick = useCallback((e: React.MouseEvent) => { e.stopPropagation(); onDiff(node); }, [onDiff, node]);
  const handleTeardownClick = useCallback((e: React.MouseEvent) => { e.stopPropagation(); onTeardown(node); }, [onTeardown, node]);

  const stripeColor = isSelected
    ? "var(--accent)"
    : isUrgent && tone
    ? tone.fg
    : "transparent";

  const tooltip = [
    project.name,
    node.prNumber ? `PR #${node.prNumber}` : null,
    node.prTitle,
    node.displayName || node.worker.worktree.branch,
    node.note ? `메모: ${node.note}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const ctaSizeCls = isCompact ? "w-7 h-7" : "px-2 py-1";
  const primaryCta =
    hasActionable && tone ? (
      <button
        type="button"
        onClick={handleFixClick}
        title="리뷰 지적 반영 프롬프트 열기"
        className={`inline-flex items-center justify-center gap-1 rounded-lg text-xs font-bold cursor-pointer shrink-0 ${ctaSizeCls}`}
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
        className={`inline-flex items-center justify-center gap-1 rounded-lg text-xs font-bold cursor-pointer shrink-0 ${ctaSizeCls}`}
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
        style={{
          background: "var(--accent-soft)",
          color: "var(--accent)",
          border: "1px solid var(--accent-border)",
        }}
      >
        <Play className="w-3 h-3 shrink-0" />
        {!isCompact && <span>깨우기</span>}
      </button>
    ) : null;

  const hasPrimaryCta = Boolean(primaryCta);
  const hoverRightCls = hasPrimaryCta
    ? isCompact
      ? "right-[46px]"
      : "right-[90px]"
    : "right-2";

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
      style={{
        background: "var(--modal-bg)",
        color: "var(--ready-fg)",
        border: "1.5px solid var(--ready-fg)",
      }}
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
            ? {
                background: "var(--ready-soft)",
                color: "var(--ready-fg)",
                border: "1px solid var(--ready-border)",
              }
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

  const statusPill = isMerged ? (
    <span
      className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-mono-code font-bold truncate max-w-full"
      style={{
        background: "var(--ready-soft)",
        color: "var(--ready-fg)",
        border: "1px solid var(--ready-border)",
      }}
    >
      MERGED
    </span>
  ) : tone ? (
    <span
      className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold truncate max-w-full"
      style={{
        background: tone.bg,
        color: tone.fg,
        border: `1px solid ${tone.border}`,
      }}
    >
      {tone.label}
    </span>
  ) : (
    <span
      className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium truncate max-w-full"
      style={{
        background: "var(--input-bg)",
        color: "var(--text-muted)",
        border: "1px solid var(--pill-border)",
      }}
    >
      {node.state === "empty" ? "빈 슬롯" : "일반"}
    </span>
  );

  const statusDot = (
    <span
      className={`w-2 h-2 rounded-full shrink-0 ${
        node.state === "running" ? "zen-dispatch-pulsar" : ""
      }`}
      style={{ background: dotColor }}
      title={workerStatusLabel}
    />
  );

  const prCell = (
    <div className="min-w-0">
      {prBadge ?? (
        <span
          className="font-mono-code text-xs"
          style={{ color: "var(--text-faint)" }}
        >
          —
        </span>
      )}
    </div>
  );

  const rowClassName = isCompact
    ? "zen-dispatch-formal-row relative px-3.5 py-2 cursor-pointer outline-none"
    : widthTier === "medium"
    ? "zen-dispatch-formal-row relative grid grid-cols-[12px_64px_1fr_104px_auto] items-center gap-2 px-3.5 py-2 cursor-pointer outline-none text-xs"
    : "zen-dispatch-formal-row relative grid grid-cols-[12px_74px_1.5fr_132px_104px_84px] items-center gap-2.5 px-4 py-2.5 cursor-pointer outline-none text-xs";

  return (
    <div
      role="button"
      tabIndex={0}
      title={tooltip}
      aria-pressed={isSelected}
      data-formal-card-key={node.cardKey}
      data-active={isSelected ? "true" : "false"}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={rowClassName}
      style={{ background: isSelected ? "var(--accent-soft)" : undefined }}
    >
      <span
        aria-hidden="true"
        className={`absolute left-0 ${
          widthTier === "wide" ? "top-1.5 bottom-1.5" : "top-1 bottom-1"
        } w-[3px] rounded-full`}
        style={{ background: stripeColor }}
      />

      {isCompact ? (
        <>
          <div className="flex items-center gap-1.5 min-w-0">
            {statusDot}
            {prBadge}
            <span
              className="text-xs font-bold truncate flex-1 min-w-0"
              style={{ color: "var(--text-primary)" }}
            >
              {node.label}
            </span>
            {stampBadge}
            {primaryCta}
          </div>
          <div
            className="pl-3.5 mt-0.5 flex items-center gap-1.5 text-[11px] truncate"
            style={{ color: "var(--text-muted)" }}
          >
            {showProjectBadge && (
              <>
                <span className="inline-flex items-center gap-1 shrink-0 min-w-0">
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: project.color }}
                  />
                  <span className="truncate max-w-[96px]">{project.name}</span>
                </span>
                <span className="opacity-45">·</span>
              </>
            )}
            {isUrgent && tone ? (
              <>
                <span className="font-semibold truncate" style={{ color: tone.fg }}>
                  {tone.label}
                </span>
                <span className="opacity-45">·</span>
              </>
            ) : isMerged ? (
              <>
                <span
                  className="font-mono-code font-bold shrink-0"
                  style={{ color: "var(--ready-fg)" }}
                >
                  MERGED
                </span>
                <span className="opacity-45">·</span>
              </>
            ) : node.reviewStatus === "approved" ? (
              <>
                <span
                  className="font-semibold shrink-0"
                  style={{ color: "var(--ready-fg)" }}
                >
                  승인됨
                </span>
                <span className="opacity-45">·</span>
              </>
            ) : null}
            <span className="font-mono-code truncate">{workerStatusLabel}</span>
          </div>
        </>
      ) : widthTier === "medium" ? (
        <>
          {statusDot}
          {prCell}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              {showProjectBadge && (
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: project.color }}
                  title={project.name}
                />
              )}
              <span
                className="font-bold truncate"
                style={{ color: "var(--text-primary)" }}
              >
                {node.label}
              </span>
              {stampBadge}
            </div>
            <div
              className="text-[11px] truncate"
              style={{ color: "var(--text-muted)" }}
            >
              {node.prTitle || node.worker.worktree.branch}
            </div>
          </div>
          <div className="min-w-0">{statusPill}</div>
          <div className="flex items-center justify-end min-w-[30px]">
            {primaryCta}
          </div>
        </>
      ) : (
        <>
          {statusDot}
          {prCell}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: project.color }}
              />
              <span
                className="font-bold truncate"
                style={{ color: "var(--text-primary)" }}
              >
                {node.label}
              </span>
              {showProjectBadge && (
                <span
                  className="font-mono-code text-[11px] shrink-0"
                  style={{ color: "var(--text-muted)" }}
                >
                  ({project.name})
                </span>
              )}
              {stampBadge}
            </div>
            <div
              className="text-[11px] truncate"
              style={{ color: "var(--text-muted)" }}
            >
              {node.prTitle || node.worker.worktree.branch}
              {node.note ? ` · ${node.note}` : ""}
            </div>
          </div>
          <div className="min-w-0">{statusPill}</div>
          <div
            className="flex items-center gap-1.5 font-mono-code text-[11px] truncate"
            style={{ color: "var(--text-muted)" }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ background: dotColor }}
            />
            <span className="truncate">{workerStatusLabel}</span>
          </div>
          <div className="flex items-center justify-end">{primaryCta}</div>
        </>
      )}

      {hoverAuxOverlay}
    </div>
  );
});
